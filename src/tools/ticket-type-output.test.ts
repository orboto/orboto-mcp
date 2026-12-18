/**
 * ORB-3556 - the MCP output passes a ticket's type through as text: a test and a type a newer API adds (`zz`) render like any other, so a
 * consumer reads an unknown type as other (docs/api-versioning.md).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import { makeGetTicketHandler } from './get-ticket.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{ json: unknown }>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const r = responses.shift();
    if (!r) throw new Error(`unexpected extra fetch to ${url}`);
    return { ok: true, status: 200, statusText: 'OK', json: async () => r.json, text: async () => '' } as unknown as Response;
  });
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });
const PROJ = { id: 'p1', key: 'ACME', name: 'Acme', description: '', status: 'active' };
const ticket = (type: string) => ({
  id: 't1', projectId: 'p1', ticketKey: 'ACME-1', title: 'Login works', status: 'TODO', statusName: 'To Do', statusCategory: 'todo',
  type, priority: 'normal', estimatedTimeMinutes: 0, dueDate: null, milestoneId: null, isPrivate: false, assignees: [], parentTicketId: null, workingNow: null,
});

describe('ORB-3556 - orboto_get_ticket passes the type through', () => {
  it.each(['test', 'zz'])('renders a ticket of type %s', async (type) => {
    stub([{ json: PROJ }, { json: ticket(type) }, { json: ticket(type) }, { json: { items: [], nextCursor: null } }, { json: [] }]);
    const res = await makeGetTicketHandler(client)({ ticketKey: 'ACME-1' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Login works');
    expect(text).toContain(type);
  });
});
