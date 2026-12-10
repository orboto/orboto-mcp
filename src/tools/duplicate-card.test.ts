/**
 * ORB-3516 - orboto_get_ticket names both ends of a duplicate relation, the reference mirrors the `duplicateOf` and `duplicates` items of
 * `TicketSchema` (loaded from source at run time, since this package does not depend on shared-schema), and a close as duplicate without the
 * ticket it repeats is answered before any request.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { OrbotoClient } from '../orboto-client.js';
import { makeGetTicketHandler } from './get-ticket.js';
import { makeCloseTicketHandler } from './ticket-writes.js';
import { makeBulkCloseTicketsHandler } from './bulk-writes.js';
import type { TicketDuplicateRef } from './shared.js';

interface SharedShape { shape: Record<string, unknown>; safeParse(value: unknown): { success: boolean } }

async function ticketSchema(): Promise<SharedShape> {
  const mod: Record<string, SharedShape> = await import(/* @vite-ignore */ fileURLToPath(new URL('../../../../packages/shared-schema/src/tickets.ts', import.meta.url)));
  return mod.TicketSchema!;
}

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{ json: unknown }>) {
  const calls: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    calls.push(url.toString());
    const r = responses.shift();
    if (!r) throw new Error(`unexpected extra fetch to ${url}`);
    return { ok: true, status: 200, statusText: 'OK', json: async () => r.json, text: async () => '' } as unknown as Response;
  });
  return calls;
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });
const PROJ = { id: '33333333-3333-4333-8333-333333333333', key: 'ACME', name: 'Acme', description: '', status: 'active' };
const ORIGINAL: TicketDuplicateRef = { id: '11111111-1111-4111-8111-111111111111', ticketKey: 'ACME-1', title: 'First report', projectId: PROJ.id };
const COPY: TicketDuplicateRef = { id: '22222222-2222-4222-8222-222222222222', ticketKey: 'ACME-3', title: 'Same crash', projectId: PROJ.id };
const ticket = (extra: Record<string, unknown>) => ({
  id: '44444444-4444-4444-8444-444444444444', projectId: PROJ.id, ticketKey: 'ACME-2', title: 'Crash on save', status: 'WONT_FIX', statusName: 'Duplicate', statusCategory: 'wont_fix',
  type: 'bug', priority: 'normal', estimatedTimeMinutes: 0, dueDate: null, milestoneId: null, isPrivate: false, assignees: [], parentTicketId: null, ...extra,
});

describe('ORB-3516 - duplicate reference drift', () => {
  it('the MCP reference has exactly the fields of the TicketSchema items, and both parse there', async () => {
    const schema = await ticketSchema();
    const shape = schema.shape as Record<string, { safeParse(value: unknown): { success: boolean }; unwrap(): { element: { shape: Record<string, unknown> } } }>;
    expect(Object.keys(schema.shape)).toEqual(expect.arrayContaining(['duplicateOf', 'duplicateOfHidden', 'duplicates', 'duplicatesCount']));
    expect(shape.duplicateOf!.safeParse(ORIGINAL).success).toBe(true);
    expect(shape.duplicates!.safeParse([COPY]).success).toBe(true);
    const keys: Array<keyof TicketDuplicateRef> = ['id', 'ticketKey', 'title', 'projectId'];
    expect(Object.keys(shape.duplicates!.unwrap().element.shape).sort()).toEqual([...keys].sort());
    expect(Object.keys(ORIGINAL).sort()).toEqual([...keys].sort());
  });
});

describe('ORB-3516 - orboto_get_ticket', () => {
  it('the card and the structured content name the original and the duplicates, with the count of the ones not listed', async () => {
    const row = ticket({ duplicateOf: ORIGINAL, duplicatesCount: 3, duplicates: [COPY] });
    stub([{ json: PROJ }, { json: row }, { json: row }, { json: { items: [], nextCursor: null } }, { json: [] }]);
    const res = await makeGetTicketHandler(client)({ ticketKey: 'ACME-2' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Duplicate of: [ACME-1] First report');
    expect(text).toContain('Duplicates: 3 - [ACME-3] Same crash (2 not listed: hidden from you or past the first 20)');
    expect(res.structuredContent).toMatchObject({ duplicateOf: { key: 'ACME-1', title: 'First report' }, duplicates: { count: 3, tickets: [{ key: 'ACME-3', title: 'Same crash' }] } });
  });

  it('a hidden original is named as such, and a ticket without a relation carries neither line nor key', async () => {
    const hidden = ticket({ duplicateOf: null, duplicateOfHidden: true, duplicatesCount: 0, duplicates: [] });
    stub([{ json: PROJ }, { json: hidden }, { json: hidden }, { json: { items: [], nextCursor: null } }, { json: [] }]);
    const res = await makeGetTicketHandler(client)({ ticketKey: 'ACME-2' });
    expect((res.content[0] as { text: string }).text).toContain('Duplicate of: a ticket you cannot see');
    expect(res.structuredContent).toMatchObject({ duplicateOfHidden: true });
    expect(res.structuredContent).not.toHaveProperty('duplicates');

    vi.restoreAllMocks();
    const bare = ticket({ duplicateOf: null, duplicatesCount: 0, duplicates: [] });
    stub([{ json: PROJ }, { json: bare }, { json: bare }, { json: { items: [], nextCursor: null } }, { json: [] }]);
    const plain = await makeGetTicketHandler(client)({ ticketKey: 'ACME-2' });
    expect((plain.content[0] as { text: string }).text).not.toMatch(/Duplicate of|Duplicates:/);
    expect(plain.structuredContent).not.toHaveProperty('duplicateOf');
    expect(plain.structuredContent).not.toHaveProperty('duplicateOfHidden');
  });
});

describe('ORB-3516 - a close as duplicate names the original', () => {
  it('orboto_close_ticket and orboto_bulk_close_tickets refuse resolution duplicate without it, before any request', async () => {
    const calls = stub([]);
    const one = await makeCloseTicketHandler(client)({ ticketKey: 'ACME-2', resolution: 'duplicate' });
    expect(one.isError).toBe(true);
    expect((one.content[0] as { text: string }).text).toContain('resolution duplicate needs the ticket this one repeats');
    const many = await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-2', 'ACME-3'], resolution: 'duplicate' });
    expect(many.isError).toBe(true);
    expect(many.structuredContent).toEqual({ refused: 'duplicate_link_required' });
    expect(calls).toEqual([]);
  });
});
