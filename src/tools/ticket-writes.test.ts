/**
 * ORB-244 Phase C Group 1 - ticket-mutation tool unit tests.
 *
 * One happy-path + one permission-denied test per tool. The mutation
 * tools share the same resolution chain (project → ticket → optional
 * member/milestone) so the bulk of the surface is covered by the
 * happy paths; the 403 test on each pinpoint how the API's existing
 * PBAC cascade surfaces through the MCP layer.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OrbotoApiError, OrbotoClient } from '../orboto-client.js';
import {
  makeCreateTicketHandler, makeUpdateTicketHandler, makeMoveTicketHandler,
  makeCloseTicketHandler, makeDeleteTicketHandler, makeCommentHandler, makeAssignHandler,
  makeUpdateCommentHandler, makeDeleteCommentHandler,
  makeUnassignHandler, makeSetMilestoneHandler,
  makeAddTicketDependencyHandler, makeRemoveTicketDependencyHandler,
  makeListTicketDependenciesHandler,
  makeLabelTicketHandler, makeUnlabelTicketHandler, updateTicketToolConfig,
} from './ticket-writes.js';
import type { DecisionAnswer } from './comment-response.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{
  ok?: boolean; status?: number; json?: unknown;
}>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = url.toString();
    const m = (init?.method ?? 'GET');
    const b = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url: u, method: m, body: b });
    const r = responses.shift();
    if (!r) throw new Error(`unexpected extra fetch ${m} ${u}`);
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      statusText: 'OK',
      json: async () => ('json' in r ? r.json : {}),
      text: async () => r.json === undefined ? '' : JSON.stringify(r.json),
    } as unknown as Response;
  });
  return calls;
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });

const PROJ = { id: 'p1', key: 'ACME', name: 'Acme', description: null, status: 'active' };
const TICKET = {
  id: 't1', projectId: 'p1', ticketKey: 'ACME-1', ticketNumber: 1,
  title: 'Bug', description: null, status: 'TODO', statusName: 'To Do',
  statusCategory: 'todo', type: 'bug', priority: 'normal',
  estimatedTimeMinutes: 0, dueDate: null, isPrivate: false,
};

describe('orboto_create_ticket and orboto_update_ticket estimate (ORB-3100)', () => {
  it('sends the estimate text on create and shows the stored minutes', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...TICKET, ticketKey: 'ACME-12', title: 'Export', estimatedTimeMinutes: 90 } },
    ]);
    const res = await makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'Export', estimate: '1h30m' });
    expect(calls[1].body).toMatchObject({ title: 'Export', estimate: '1h30m' });
    expect((res.content[0] as { text: string }).text).toContain('Created: [ACME-12] Export (To Do, estimate 1h 30m)');
    expect((res.structuredContent as { estimatedTimeMinutes: number }).estimatedTimeMinutes).toBe(90);
  });

  it('passes the estimate text through an update patch', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, estimatedTimeMinutes: 120 } },
    ]);
    const res = await makeUpdateTicketHandler(client)({ ticketKey: 'ACME-1', patch: { estimate: '2h' } });
    expect(calls.at(-1)?.method).toBe('PATCH');
    expect(calls.at(-1)?.body).toEqual({ estimate: '2h' });
    expect((res.content[0] as { text: string }).text).toContain('estimate 2h');
  });
});

describe('orboto_create_ticket buildsFrom (ORB-3188)', () => {
  it('sends the design handle and names a link the server could not write, the ticket created', async () => {
    const warning = { code: 'design_not_found', handle: 'ACME-D9', errorKey: 'errors.design_reviews.not_found' };
    const calls = stub([
      { json: PROJ },
      { json: { ...TICKET, ticketKey: 'ACME-13', title: 'Build', buildsFromWarning: warning } },
    ]);
    const res = await makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'Build', buildsFrom: 'ACME-D9' });
    expect(calls[1].body).toMatchObject({ title: 'Build', buildsFrom: 'ACME-D9' });
    expect((res.content[0] as { text: string }).text).toContain('Not linked to design ACME-D9 (design_not_found); the ticket was created.');
    expect((res.structuredContent as { buildsFromWarning: unknown }).buildsFromWarning).toEqual(warning);
  });

  it('mirrors the warning codes of the shared schema', () => {
    const canonical = readFileSync(path.resolve(process.cwd(), '../../packages/shared-schema/src/design-reviews.ts'), 'utf8');
    expect(canonical).toContain("code: z.enum(['design_not_found', 'forbidden', 'link_failed'])");
  });
});

describe('orboto_move_ticket and orboto_close_ticket noTime (ORB-3101)', () => {
  it('sends the reason as noTimeReason on a move and a close, and nothing for a blank one', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'DONE' } },
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'DONE' } },
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'DONE' } },
    ]);
    await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'done', noTime: 'reviewed only' });
    expect(calls[2].body).toEqual({ status: 'DONE', noTimeReason: 'reviewed only' });
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', noTime: ' docs only ' });
    expect(calls[5].body).toEqual({ status: 'DONE', noTimeReason: 'docs only' });
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', noTime: '  ' });
    expect(calls[8].body).toEqual({ status: 'DONE' });
  });

  it('surfaces the typed refusal of an agent close without time', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { ok: false, status: 409, json: { error: 'An agent account moves a ticket to Done only with time on it: ... --no-time "<reason>" (field noTimeReason).', errorKey: 'errors.tickets.done_needs_time', errorParams: { flag: '--no-time', field: 'noTimeReason' } } },
    ]);
    await expect(makeCloseTicketHandler(client)({ ticketKey: 'ACME-1' })).rejects.toThrow(/noTimeReason/);
  });
});

describe('orboto_close_ticket resolution (ORB-3340)', () => {
  const STATUSES = [
    { id: 's-todo', name: 'To Do', category: 'todo' },
    { id: 's-done', name: 'Done', category: 'done' },
    { id: 's-wont', name: "Won't Fix", category: 'wont_fix' },
    { id: 's-dup', name: 'duplicate', category: 'wont_fix' },
  ];

  it('done is the default and sends the done category as before, without reading the statuses', async () => {
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: { ...TICKET, status: 'DONE' } }]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'done' });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'PATCH']);
    expect(calls[2].body).toEqual({ status: 'DONE' });
  });

  it('wont_fix moves to the first wont_fix status', async () => {
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: STATUSES }, { json: { ...TICKET, status: 'WONT_FIX' } }]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'wont_fix' });
    expect(calls[2].url).toContain('/projects/p1/ticket-statuses');
    expect(calls[3].body).toEqual({ statusId: 's-wont' });
  });

  it('duplicate moves to the wont_fix status named Duplicate, any case, and runs the gate with it before the comment', async () => {
    const calls = stub([
      { json: PROJ }, { json: TICKET }, { json: STATUSES },
      { json: TICKET },
      { json: { id: 'c1', content: 'dup', isInternal: false, createdAt: 'now' } },
      { json: { ...TICKET, status: 'WONT_FIX' } },
    ]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'duplicate', duplicateOf: 'ACME-2', comment: 'Duplicate of ACME-2' });
    expect(calls[3].body).toEqual({ statusId: 's-dup', duplicateOf: 'ACME-2', doneGateOnly: true });
    expect(calls[4].body).toEqual({ content: 'Duplicate of ACME-2' });
    expect(calls[5].body).toEqual({ statusId: 's-dup', duplicateOf: 'ACME-2' });
  });

  it('duplicate falls back to the first wont_fix status when none is named Duplicate', async () => {
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: STATUSES.slice(0, 3) }, { json: { ...TICKET, status: 'WONT_FIX' } }]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'duplicate', duplicateOf: 'ACME-2' });
    expect(calls[3].body).toEqual({ statusId: 's-wont', duplicateOf: 'ACME-2' });
  });

  it('ORB-3516 - wont_fix skips the Duplicate status where it sorts first, and is refused where it is the only wont_fix status', async () => {
    const first = stub([{ json: PROJ }, { json: TICKET }, { json: [STATUSES[1], STATUSES[3], STATUSES[2]] }, { json: { ...TICKET, status: 'WONT_FIX' } }]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'wont_fix' });
    expect(first[3].body).toEqual({ statusId: 's-wont' });
    const only = stub([{ json: PROJ }, { json: TICKET }, { json: [STATUSES[1], STATUSES[3]] }]);
    await expect(makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'wont_fix' }))
      .rejects.toThrow('The only wont_fix status of the project is "duplicate", which closes a ticket as a duplicate and needs the ticket it repeats: close with resolution duplicate and duplicateOf <original>.');
    expect(only.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('a project without a wont_fix status is refused with its categories and nothing is written', async () => {
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: STATUSES.slice(0, 2) }]);
    await expect(makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'wont_fix', comment: 'gone' }))
      .rejects.toThrow('The project has no wont_fix status, so resolution wont_fix has no target - it has "To Do" (todo), "Done" (done).');
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('ORB-3456 - duplicateOf without a resolution leaves the status to the server and goes with the gate and the close, so the server records the relation', async () => {
    const calls = stub([
      { json: PROJ }, { json: TICKET },
      { json: TICKET },
      { json: { id: 'c1', content: 'same crash', isInternal: false, createdAt: 'now' } },
      { json: { ...TICKET, status: 'WONT_FIX' } },
    ]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', duplicateOf: ' ACME-2 ', comment: 'same crash' });
    expect(calls.some((c) => c.url.endsWith('/ticket-statuses'))).toBe(false);
    expect(calls[2].body).toEqual({ duplicateOf: 'ACME-2', doneGateOnly: true });
    expect(calls[4].body).toEqual({ duplicateOf: 'ACME-2' });
  });

  it('ORB-3456 - orboto_update_ticket sends duplicateOf null, which removes the relation', async () => {
    const parsed = z.object(updateTicketToolConfig.inputSchema).safeParse({ ticketKey: 'ACME-1', patch: { duplicateOf: null } });
    expect(parsed.success && parsed.data.patch).toEqual({ duplicateOf: null });
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: TICKET }]);
    await makeUpdateTicketHandler(client)({ ticketKey: 'ACME-1', patch: { duplicateOf: null } });
    expect(calls[2].method).toBe('PATCH');
    expect(calls[2].body).toEqual({ duplicateOf: null });
  });

  it('ORB-3456 - an explicit resolution with duplicateOf is sent as given, and the server refuses a status that does not close', async () => {
    const calls = stub([
      { json: PROJ }, { json: TICKET },
      { ok: false, status: 400, json: { error: 'duplicateOf needs a status that closes the ticket', errorKey: 'errors.tickets.duplicate_of_needs_close' } },
    ]);
    await expect(makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', resolution: 'done', duplicateOf: 'ACME-2' })).rejects.toThrow(/closes the ticket/);
    expect(calls[2].body).toEqual({ status: 'DONE', duplicateOf: 'ACME-2' });
  });
});

describe('orboto_create_ticket', () => {
  it('creates with body fields, no extra calls when no labels/assignees', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...TICKET, ticketKey: 'ACME-7', title: 'New' } },
    ]);
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'New', priority: 'high',
    });
    expect(calls[1].method).toBe('POST');
    expect(calls[1].url).toBe('https://orboto.example.com/projects/p1/tickets');
    expect(calls[1].body).toMatchObject({ title: 'New', priority: 'high', type: 'task' });
    expect((res.content[0] as { text: string }).text).toContain('Created: [ACME-7]');
  });

  it('attaches labels + assignees INLINE in the create body, with no separate attach POSTs (ORB-1416)', async () => {
    const calls = stub([
      { json: PROJ },                                                        // resolveProjectByKey
      { json: { ...TICKET, ticketKey: 'ACME-8', title: 'Labelled' } },      // POST create (the ONLY POST)
    ]);
    await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Labelled', labels: ['bug', 'ui'],
      assigneeEmails: ['dev@example.com'],
    });
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('https://orboto.example.com/projects/p1/tickets');
    expect(posts[0].body).toMatchObject({
      title: 'Labelled',
      labelNames: ['bug', 'ui'],
      assigneeEmails: ['dev@example.com'],
    });
    expect(calls.some((c) => c.url.includes('/labels/'))).toBe(false);
    expect(calls.some((c) => c.url.includes('/assignees/'))).toBe(false);
  });

  it('resolves milestone name + parent ticket key', async () => {
    const calls = stub([
      { json: PROJ },                                                                  // resolveProjectByKey
      { json: [{ id: 'm1', name: 'v1' }] },                                            // resolveMilestoneId
      { json: PROJ },                                                                  // resolveTicketByKey: project
      { json: { ...TICKET, ticketKey: 'ACME-10' } },                                   // resolveTicketByKey: ticket
      { json: { ...TICKET, ticketKey: 'ACME-11' } },                                   // POST create
    ]);
    await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'sub', milestone: 'v1', parentTicketKey: 'ACME-10',
    });
    expect(calls[4].body).toMatchObject({ milestoneId: 'm1', parentTicketId: 't1' });
  });

  it('surfaces a 403 from the API as an OrbotoApiError', async () => {
    stub([
      { json: PROJ },
      { ok: false, status: 403, json: { error: 'Forbidden - missing ticket:create' } },
    ]);
    await expect(
      makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'x' })
    ).rejects.toBeInstanceOf(OrbotoApiError);
  });

  it('surfaces similarWarnings from POST /tickets in both content + structuredContent (ORB-887)', async () => {
    stub([
      { json: PROJ },
      {
        json: {
          ...TICKET, ticketKey: 'ACME-99', title: 'Auth breaks',
          similarWarnings: [
            { id: 't42', ticketKey: 'ACME-42', title: 'Authentication breaks for SAML', statusName: 'In Progress', statusColor: '#fc0', statusCategory: 'in_progress', similarity: 0.91, matchMode: 'embedding' },
            { id: 't13', ticketKey: 'ACME-13', title: 'Auth flow regressed', statusName: 'Done', statusColor: '#7d7', statusCategory: 'done', similarity: 0.72, matchMode: 'tsvector' },
          ],
        },
      },
    ]);
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Auth breaks',
    });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Created: [ACME-99]');
    expect(text).toContain('Potential duplicates found');
    expect(text).toContain('ACME-42');
    expect(text).toContain('91% AI match');
    expect(text).toContain('ACME-13');
    expect(text).toContain('Done, text match');
    expect(text).not.toContain('72%');
    const sc = res.structuredContent as { similarWarnings: Record<string, unknown>[]; createdTicketKey: string };
    expect(sc.similarWarnings).toHaveLength(2);
    expect(sc.createdTicketKey).toBe('ACME-99');
    expect(sc.similarWarnings.map((w) => w.ticketKey)).not.toContain(sc.createdTicketKey);
    for (const w of sc.similarWarnings) {
      expect(Object.keys(w).sort()).toEqual(['matchMode', 'relation', 'similarity', 'statusCategory', 'ticketKey', 'title']);
    }
    expect(sc.similarWarnings[0]).toEqual({
      ticketKey: 'ACME-42', title: 'Authentication breaks for SAML',
      statusCategory: 'in_progress', similarity: 0.91, matchMode: 'embedding', relation: null,
    });
    expect(sc.similarWarnings[1]).toEqual({
      ticketKey: 'ACME-13', title: 'Auth flow regressed',
      statusCategory: 'done', similarity: null, matchMode: 'tsvector', relation: null,
    });
  });

  it('a degraded duplicate-check is surfaced on the created ticket (ORB-2185)', async () => {
    stub([
      { json: PROJ },
      { json: { ...TICKET, ticketKey: 'ACME-101', duplicateCheckDegraded: true, similarWarnings: [] } },
    ]);
    const res = await makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'degraded check' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Duplicate-check degraded');
    expect((res.structuredContent as { duplicateCheckDegraded?: boolean }).duplicateCheckDegraded).toBe(true);
  });

  it('returns no warning block when similarWarnings is empty', async () => {
    stub([
      { json: PROJ },
      { json: { ...TICKET, ticketKey: 'ACME-100', similarWarnings: [] } },
    ]);
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'totally unrelated work',
    });
    const text = (res.content[0] as { text: string }).text;
    expect(text).not.toContain('duplicates');
    expect(text).not.toContain('⚠');
  });

  it('surfaces languageWarning from POST /tickets in both content + structuredContent (ORB-891)', async () => {
    stub([
      { json: PROJ },
      {
        json: {
          ...TICKET, ticketKey: 'ACME-101', title: 'Authentifizierung schlägt fehl',
          similarWarnings: [],
          languageWarning: { detected: 'de', expected: 'en' },
        },
      },
    ]);
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Authentifizierung schlägt fehl',
    });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Created: [ACME-101]');
    expect(text).toContain('Language mismatch');
    expect(text).toContain('"de"');
    expect(text).toContain('"en"');
    const sc = res.structuredContent as { languageWarning?: { detected: string; expected: string } };
    expect(sc.languageWarning).toEqual({ detected: 'de', expected: 'en' });
  });

  it('combines both similarWarnings and languageWarning when both are present (ORB-891)', async () => {
    stub([
      { json: PROJ },
      {
        json: {
          ...TICKET, ticketKey: 'ACME-102', title: 'duplicate auth',
          similarWarnings: [
            { id: 't1', ticketKey: 'ACME-1', title: 'Auth breaks', statusName: 'Done', statusColor: '#7d7', statusCategory: 'done', similarity: 0.92, matchMode: 'embedding' },
          ],
          languageWarning: { detected: 'de', expected: 'en' },
        },
      },
    ]);
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'duplicate auth',
    });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Potential duplicates found');
    expect(text).toContain('Language mismatch');
    const sc = res.structuredContent as { similarWarnings: unknown[]; languageWarning?: unknown };
    expect(sc.similarWarnings).toHaveLength(1);
    expect(sc.languageWarning).toEqual({ detected: 'de', expected: 'en' });
  });

  it('turns a strict-language 422 into a clear block result, not a thrown error (ORB-990)', async () => {
    const blockBody = JSON.stringify({
      error: 'Ticket language (de) does not match the workspace language (en).',
      languageWarning: { code: 'language_mismatch', severity: 'block', detected: 'de', expected: 'en' },
    });
    let createUrl = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = url.toString();
      const m = init?.method ?? 'GET';
      if (m === 'GET') {
        return { ok: true, status: 200, statusText: 'OK', json: async () => PROJ, text: async () => '' } as unknown as Response;
      }
      createUrl = u;
      return { ok: false, status: 422, statusText: 'Unprocessable', json: async () => ({}), text: async () => blockBody } as unknown as Response;
    });
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Authentifizierung schlägt fehl bei externen Nutzern',
    });
    expect(createUrl).not.toContain('allowLanguageMismatch');
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('blocked');
    expect(text).toContain('allowLanguageMismatch=true');
    const sc = res.structuredContent as { blocked: boolean; languageWarning: { severity: string } };
    expect(sc.blocked).toBe(true);
    expect(sc.languageWarning.severity).toBe('block');
  });

  it('reads the way out from the hint, never from the sentence written for a person (ORB-2200)', async () => {
    const blockBody = JSON.stringify({
      error: 'This ticket looks like it is written in a different language (de) than this project expects (en). If the language is intentional, you can keep the ticket as it is.',
      errorKey: 'errors.tickets.language_mismatch',
      languageWarning: { code: 'language_mismatch', severity: 'block', detected: 'de', expected: 'en' },
      hint: { query: 'allowLanguageMismatch=true' },
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return { ok: true, status: 200, statusText: 'OK', json: async () => PROJ, text: async () => '' } as unknown as Response;
      }
      return { ok: false, status: 422, statusText: 'Unprocessable', json: async () => ({}), text: async () => blockBody } as unknown as Response;
    });
    const res = await makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'Authentifizierung schlägt fehl bei externen Nutzern' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('retry the same call with allowLanguageMismatch=true');
    expect(text).not.toContain('keep the ticket as it is');
    expect((res.structuredContent as { hint: unknown }).hint).toEqual({ query: 'allowLanguageMismatch=true' });
  });

  it('passes allowLanguageMismatch as a query param when the override is set (ORB-990)', async () => {
    let createUrl = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = url.toString();
      const m = init?.method ?? 'GET';
      if (m === 'GET') {
        return { ok: true, status: 200, statusText: 'OK', json: async () => PROJ, text: async () => '' } as unknown as Response;
      }
      createUrl = u;
      return { ok: true, status: 201, statusText: 'Created', json: async () => ({ ...TICKET, ticketKey: 'ACME-9' }), text: async () => '' } as unknown as Response;
    });
    await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Authentifizierung schlägt fehl', allowLanguageMismatch: true,
    });
    expect(createUrl).toContain('allowLanguageMismatch=true');
  });

  it('turns a hard duplicate-block 409 into a duplicateBlocked result listing the candidates (ORB-1471)', async () => {
    const blockBody = JSON.stringify({
      error: 'This ticket looks like a duplicate (98% match to an existing ticket).',
      errorKey: 'errors.tickets.duplicate_blocked',
      threshold: 0.9,
      topSimilarity: 0.98,
      decidingMode: 'embedding',
      decidingTicketKey: 'ACME-7',
      similarWarnings: [
        { id: 't1', ticketKey: 'ACME-7', title: 'Webhook signature mismatch', statusName: 'To Do', statusColor: null, statusCategory: 'todo', similarity: 0.98, matchMode: 'embedding' },
      ],
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const m = init?.method ?? 'GET';
      if (m === 'GET') {
        return { ok: true, status: 200, statusText: 'OK', json: async () => PROJ, text: async () => '' } as unknown as Response;
      }
      return { ok: false, status: 409, statusText: 'Conflict', json: async () => ({}), text: async () => blockBody } as unknown as Response;
    });
    const res = await makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'Webhook signature mismatch' });
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('BLOCKED');
    expect(text).toContain('ACME-7');
    expect(text).toContain('allowDuplicate: true');
    expect(text).toContain('decided by ACME-7, AI embedding match on an OPEN ticket');
    const sc = res.structuredContent as { duplicateBlocked: boolean; decidingMode: string; decidingTicketKey: string; similarWarnings: unknown[] };
    expect(sc.duplicateBlocked).toBe(true);
    expect(sc.decidingMode).toBe('embedding');
    expect(sc.decidingTicketKey).toBe('ACME-7');
    expect(sc.similarWarnings).toHaveLength(1);
  });

  it('passes allowDuplicate as a query param and the justification in the body when overriding (ORB-1471)', async () => {
    let createUrl = '';
    let createBody: Record<string, unknown> = {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const u = url.toString();
      const m = init?.method ?? 'GET';
      if (m === 'GET') {
        return { ok: true, status: 200, statusText: 'OK', json: async () => PROJ, text: async () => '' } as unknown as Response;
      }
      createUrl = u;
      createBody = init?.body ? JSON.parse(init.body as string) : {};
      return { ok: true, status: 201, statusText: 'Created', json: async () => ({ ...TICKET, ticketKey: 'ACME-9' }), text: async () => '' } as unknown as Response;
    });
    await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Webhook signature mismatch',
      allowDuplicate: true, duplicateJustification: 'Different provider - Stripe vs PayPal.',
    });
    expect(createUrl).toContain('allowDuplicate=true');
    expect(createBody.duplicateJustification).toBe('Different provider - Stripe vs PayPal.');
  });

  it('dryRun hits the pre-flight route, creates nothing and reports every verdict (ORB-2162)', async () => {
    const calls = stub([
      { json: PROJ },
      {
        json: {
          ok: false,
          severity: 'block',
          blockedBy: ['labels'],
          verdicts: {
            language: { severity: 'ok', code: null, detected: null, expected: 'en', enforced: false, message: 'Language matches the workspace default (en).' },
            type: { severity: 'ok', value: 'bug', allowed: ['epic', 'story', 'task', 'bug'], message: 'Type "bug" is valid.' },
            labels: { severity: 'block', requested: ['ghost'], resolved: [], unknown: ['ghost'], ambiguous: [], available: ['infra'], message: 'Label "ghost" does not exist on this project. Create it first, then reference it by name.' },
            duplicates: { severity: 'warn', threshold: 0, topSimilarity: 0.41, mode: 'tsvector', message: 'Possible duplicates - review the candidates before creating (top match 41%).', candidates: [{ id: 'x1', ticketKey: 'ACME-3', title: 'Timer reads null', statusName: 'To Do', statusColor: null, statusCategory: 'todo', similarity: 0.41, matchMode: 'tsvector' }] },
          },
        },
      },
    ]);
    const res = await makeCreateTicketHandler(client)({
      projectKey: 'ACME', title: 'Timer reads null after a claim', type: 'bug', labels: ['ghost'], dryRun: true,
    });
    expect(calls[1].method).toBe('POST');
    expect(calls[1].url).toBe('https://orboto.example.com/projects/p1/tickets/preflight');
    expect(calls[1].body).toMatchObject({ title: 'Timer reads null after a claim', type: 'bug', labelNames: ['ghost'] });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Pre-flight BLOCKED for ACME (labels)');
    expect(text).toContain('does not exist on this project');
    expect(text).toContain('ACME-3');
    expect(res.isError).toBeUndefined();
    const structured = res.structuredContent as { preflight: { ok: boolean; blockedBy: string[] } };
    expect(structured.preflight.ok).toBe(false);
    expect(structured.preflight.blockedBy).toEqual(['labels']);
  });

  it('dryRun sends the estimate and prints its verdict (ORB-3100)', async () => {
    const calls = stub([
      { json: PROJ },
      {
        json: {
          ok: false,
          severity: 'block',
          blockedBy: ['estimate'],
          verdicts: {
            language: { severity: 'ok', code: null, detected: null, expected: 'en', enforced: false, message: 'Language matches.' },
            type: { severity: 'ok', value: 'task', allowed: ['epic', 'story', 'task', 'bug'], message: 'Type "task" is valid.' },
            labels: { severity: 'ok', requested: [], resolved: [], unknown: [], ambiguous: [], available: [], message: 'No labels requested.' },
            duplicates: { severity: 'ok', threshold: 0, topSimilarity: 0, mode: 'tsvector', message: 'No similar tickets found - safe to create.', candidates: [] },
            estimate: { severity: 'block', required: true, minutes: null, message: 'An agent account must estimate a task: pass --estimate.' },
          },
        },
      },
    ]);
    const res = await makeCreateTicketHandler(client)({ projectKey: 'ACME', title: 'Wire the export button', estimate: '2h', dryRun: true });
    expect(calls[1].body).toMatchObject({ estimate: '2h' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Pre-flight BLOCKED for ACME (estimate)');
    expect(text).toContain('estimate: An agent account must estimate a task');
  });
});

describe('orboto_update_ticket', () => {
  it('PATCHes only the supplied fields, leaves others untouched', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, title: 'Renamed' } },
    ]);
    await makeUpdateTicketHandler(client)({
      ticketKey: 'ACME-1',
      patch: { title: 'Renamed', priority: 'high' },
    });
    expect(calls[2].method).toBe('PATCH');
    expect(calls[2].body).toEqual({ title: 'Renamed', priority: 'high' });
  });

  it('ORB-3175 - sends labelNames and assigneeEmails, which replace the labels and assignees, and the schema takes them', async () => {
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: TICKET }]);
    const patch = { labelNames: ['alert', 'severity:critical'], assigneeEmails: [] };
    expect(z.object(updateTicketToolConfig.inputSchema).parse({ ticketKey: 'ACME-1', patch }).patch).toEqual(patch);
    await makeUpdateTicketHandler(client)({ ticketKey: 'ACME-1', patch });
    expect(calls[2]).toMatchObject({ method: 'PATCH', body: patch });
    expect(updateTicketToolConfig.description).toContain('REPLACE');
  });
});

describe('orboto_move_ticket', () => {
  it('maps statusCategory → legacy status enum on the wire', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'IN_PROGRESS', statusName: 'In Progress', statusCategory: 'in_progress' } },
    ]);
    await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'in_progress' });
    expect(calls[2].body).toEqual({ status: 'IN_PROGRESS' });
  });

  it('ORB-2687 - keepTimer is sent with a move and the timer the server stopped is reported', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'IN_REVIEW', statusName: 'In Review', statusCategory: 'in_review', timerStopped: false, timerMinutes: 0, timerKept: true } },
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'IN_REVIEW', statusName: 'In Review', statusCategory: 'in_review', timerStopped: true, timerMinutes: 12 } },
    ]);
    const kept = await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'in_review', keepTimer: true });
    expect(calls[2].body).toEqual({ status: 'IN_REVIEW', keepTimer: true });
    expect((kept.content[0] as { text: string }).text).toContain('Timer kept running (keepTimer).');
    expect(kept.structuredContent).toMatchObject({ timerStopped: false, timerKept: true });

    const stopped = await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'in_review' });
    expect(calls[5].body).toEqual({ status: 'IN_REVIEW' });
    expect((stopped.content[0] as { text: string }).text).toContain('Timer stopped: 12 min booked.');
    expect(stopped.structuredContent).toMatchObject({ timerStopped: true, timerMinutes: 12 });
  });

  it('ORB-2687 - a move that answers no timer fields adds none to the structured content', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'IN_PROGRESS', statusName: 'In Progress', statusCategory: 'in_progress' } },
    ]);
    const res = await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'in_progress' });
    expect(res.structuredContent).not.toHaveProperty('timerStopped');
  });

  it('surfaces summaryWarning from the move response in content + structuredContent (ORB-1332)', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      {
        json: {
          ...TICKET, status: 'DONE', statusName: 'Done', statusCategory: 'done',
          summaryWarning: { code: 'missing_transition_summary', message: 'Ticket moved to done without a summary comment - post what changed, the commit SHA, and how to verify.' },
        },
      },
    ]);
    const res = await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'done' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Moved: [ACME-1]');
    expect(text).toContain('without a summary comment');
    const sc = res.structuredContent as { summaryWarning?: { code: string } };
    expect(sc.summaryWarning?.code).toBe('missing_transition_summary');
  });

  it('omits summaryWarning when the move response carries none', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'IN_PROGRESS', statusName: 'In Progress', statusCategory: 'in_progress' } },
    ]);
    const res = await makeMoveTicketHandler(client)({ ticketKey: 'ACME-1', statusCategory: 'in_progress' });
    expect((res.content[0] as { text: string }).text).not.toContain('summary comment');
    expect((res.structuredContent as { summaryWarning?: unknown }).summaryWarning).toBeUndefined();
  });
});

describe('orboto_close_ticket', () => {
  it('runs the close gate, then posts the closing comment, then moves the status (ORB-3101)', async () => {
    const calls = stub([
      { json: PROJ },                                          // resolveTicketByKey: project
      { json: TICKET },                                        // resolveTicketByKey: ticket
      { json: TICKET },
      { json: { id: 'c1', content: 'wrap-up', isInternal: false, createdAt: 'now' } },
      { json: { ...TICKET, status: 'DONE', statusName: 'Done', statusCategory: 'done', timerStopped: true, timerMinutes: 12 } },
    ]);
    const res = await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', comment: 'wrap-up' });
    expect(calls[2].method).toBe('PATCH');
    expect(calls[2].body).toEqual({ status: 'DONE', doneGateOnly: true });
    expect(calls[3].url).toContain('/tickets/t1/comments');
    expect(calls[3].method).toBe('POST');
    expect(calls[4].method).toBe('PATCH');
    expect(calls[4].body).toEqual({ status: 'DONE' });
    expect((res.content[0] as { text: string }).text).toContain('Timer stopped: 12 min booked.');
    expect(res.structuredContent).toMatchObject({ timerStopped: true, timerMinutes: 12 });
  });

  it('posts no comment and moves nothing when the close gate refuses the close (ORB-3101)', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { ok: false, status: 409, json: { error: 'An agent account moves a ticket to Done only with time on it.', errorKey: 'errors.tickets.done_needs_time', errorParams: { flag: '--no-time', field: 'noTimeReason' } } },
    ]);
    await expect(makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', comment: 'wrap-up' })).rejects.toThrow(/done_needs_time|time/);
    expect(calls).toHaveLength(3);
    expect(calls.some((c) => c.url.includes('/comments'))).toBe(false);
  });

  it('sends the declaration and keepTimer with the gate call (ORB-3101)', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: TICKET },
      { json: { id: 'c1', content: 'wrap-up', isInternal: false, createdAt: 'now' } },
      { json: { ...TICKET, status: 'DONE' } },
    ]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', comment: 'wrap-up', noTime: ' docs only ', keepTimer: true });
    expect(calls[2].body).toEqual({ status: 'DONE', doneGateOnly: true, keepTimer: true, noTimeReason: 'docs only' });
  });

  it('skips the comment call when none provided', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'DONE' } },
    ]);
    await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls).toHaveLength(3);
    expect(calls[2].method).toBe('PATCH');
  });

  it('surfaces summaryWarning when closing without a comment (ORB-1332)', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      {
        json: {
          ...TICKET, status: 'DONE', statusName: 'Done', statusCategory: 'done',
          summaryWarning: { code: 'missing_transition_summary', message: 'Ticket moved to done without a summary comment - post what changed, the commit SHA, and how to verify.' },
        },
      },
    ]);
    const res = await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1' });
    expect((res.content[0] as { text: string }).text).toContain('without a summary comment');
    expect((res.structuredContent as { summaryWarning?: { code: string } }).summaryWarning?.code).toBe('missing_transition_summary');
  });

  it('ORB-2687 - reports the timer the server close stopped and the minutes it booked', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'DONE', statusName: 'Done', statusCategory: 'done', timerStopped: true, timerMinutes: 82, workSessionsFinished: 1 } },
    ]);
    const res = await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1' });
    expect((res.content[0] as { text: string }).text).toContain('Timer stopped: 82 min booked, 1 work session(s) finished.');
    expect(res.structuredContent).toMatchObject({ timerStopped: true, timerMinutes: 82, workSessionsFinished: 1 });
  });

  it('ORB-2687 - keepTimer is sent to the server and the kept timer is named', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, status: 'DONE', statusName: 'Done', statusCategory: 'done', timerStopped: false, timerMinutes: 0, timerKept: true } },
    ]);
    const res = await makeCloseTicketHandler(client)({ ticketKey: 'ACME-1', keepTimer: true });
    expect(calls[2].body).toEqual({ status: 'DONE', keepTimer: true });
    expect((res.content[0] as { text: string }).text).toContain('Timer kept running (keepTimer).');
    expect(res.structuredContent).toMatchObject({ timerStopped: false, timerKept: true });
  });
});

describe('orboto_delete_ticket', () => {
  it('resolves the key then hard-DELETEs the ticket by id', async () => {
    const calls = stub([
      { json: PROJ },          // resolveTicketByKey: project by-key
      { json: TICKET },        // resolveTicketByKey: ticket by-key
      { status: 204 },         // DELETE /projects/p1/tickets/t1
    ]);
    const res = await makeDeleteTicketHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls).toHaveLength(3);
    expect(calls[2].method).toBe('DELETE');
    expect(calls[2].url).toContain('/projects/p1/tickets/t1');
    expect(res.structuredContent).toMatchObject({ deleted: true, ticketKey: 'ACME-1', id: 't1' });
  });
});

describe('orboto_comment', () => {
  it('forwards private upload claims without dropping the internal flag', async () => {
    const calls = stub([{ json: PROJ }, { json: TICKET }, { json: { id: 'c1', content: 'private image', isInternal: true, createdAt: 'now' } }]);
    const ids = ['aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'];
    await makeCommentHandler(client)({ ticketKey: 'ACME-1', text: 'private image', isInternal: true, attachmentDraftIds: ids });
    expect(calls[2].body).toEqual({ content: 'private image', isInternal: true, attachmentDraftIds: ids });
  });
  it('posts a regular (non-internal) comment by default', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { id: 'c1', content: 'hi', isInternal: false, createdAt: 'now' } },
    ]);
    await makeCommentHandler(client)({ ticketKey: 'ACME-1', text: 'hi' });
    expect(calls[2].body).toEqual({ content: 'hi', isInternal: false });
  });

  it('surfaces internal flag both on the wire and in the text response', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: { id: 'c1', content: 'shh', isInternal: true, createdAt: 'now' } },
    ]);
    const res = await makeCommentHandler(client)({
      ticketKey: 'ACME-1', text: 'shh', isInternal: true,
    });
    expect((res.content[0] as { text: string }).text).toContain('(internal)');
  });

  it('ORB-3402 - prints the decisionAnswer line and carries it in structuredContent; sent prints no line', async () => {
    const answer = { outcome: 'agent_authored', message: 'Decision not answered: this comment came from an agent session.' };
    stub([{ json: PROJ }, { json: TICKET }, { json: { id: 'c1', content: 'x', isInternal: false, createdAt: 'now', decisionAnswer: answer } }]);
    const res = await makeCommentHandler(client)({ ticketKey: 'ACME-1', text: 'x' });
    expect((res.content[0] as { text: string }).text).toBe(`Posted comment on [ACME-1].\n${answer.message}`);
    expect((res.structuredContent as { decisionAnswer: unknown }).decisionAnswer).toEqual(answer);
    stub([{ json: PROJ }, { json: TICKET }, { json: { id: 'c2', content: 'x', isInternal: false, createdAt: 'now', decisionAnswer: { outcome: 'sent' } } }]);
    const sent = await makeCommentHandler(client)({ ticketKey: 'ACME-1', text: 'x' });
    expect((sent.content[0] as { text: string }).text).toBe('Posted comment on [ACME-1].');
  });

  it('ORB-3402 - the DecisionAnswer mirror matches DecisionAnswerSchema and CommentSchema carries it', async () => {
    const mod = await import(/* @vite-ignore */ fileURLToPath(new URL('../../../../packages/shared-schema/src/agent-comment-events.ts', import.meta.url))) as Record<string, { shape: Record<string, unknown>; safeParse(v: unknown): { success: boolean } }>;
    const mirror: Required<DecisionAnswer> = { outcome: 'agent_authored', message: 'x' };
    expect(Object.keys(mod.DecisionAnswerSchema.shape).sort()).toEqual(Object.keys(mirror).sort());
    expect(mod.DecisionAnswerSchema.safeParse(mirror).success).toBe(true);
    const activity = await import(/* @vite-ignore */ fileURLToPath(new URL('../../../../packages/shared-schema/src/activity.ts', import.meta.url))) as Record<string, { shape: Record<string, unknown> }>;
    expect(Object.keys(activity.CommentSchema.shape)).toContain('decisionAnswer');
  });
});

describe('orboto_update_comment / orboto_delete_comment (ORB-1285)', () => {
  it('update PATCHes the comment by id with the new content', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { id: 'c1', content: 'fixed', isInternal: false, createdAt: 'now' } },
    ]);
    await makeUpdateCommentHandler(client)({ ticketKey: 'ACME-1', commentId: 'c1', text: 'fixed' });
    expect(calls[2].method).toBe('PATCH');
    expect(calls[2].url).toContain('/tickets/t1/comments/c1');
    expect(calls[2].body).toEqual({ content: 'fixed' });
  });

  it('delete DELETEs the comment by id', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: {} },
    ]);
    const res = await makeDeleteCommentHandler(client)({ ticketKey: 'ACME-1', commentId: 'c1' });
    expect(calls[2].method).toBe('DELETE');
    expect(calls[2].url).toContain('/tickets/t1/comments/c1');
    expect((res.structuredContent as { deleted: boolean }).deleted).toBe(true);
  });
});

describe('orboto_assign / orboto_unassign', () => {
  const MEMBERS = [{ userId: 'u1', user: { email: 'ada@acme', fullName: 'Ada' }, role: { name: 'developer' } }];

  it('assign POSTs to /assignees/:userId', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: MEMBERS },
      { status: 204 }, // POST returns 204
    ]);
    await makeAssignHandler(client)({ ticketKey: 'ACME-1', assigneeEmail: 'ada@acme' });
    expect(calls[3].method).toBe('POST');
    expect(calls[3].url).toContain('/assignees/u1');
  });

  it('assign tolerates legacy already-assigned responses', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: MEMBERS },
      { ok: false, status: 409, json: { error: 'already assigned' } },
    ]);
    expect(await makeAssignHandler(client)({ ticketKey: 'ACME-1', assigneeEmail: 'ada@acme' })).toMatchObject({ structuredContent: { assignedEmail: 'ada@acme' } });
  });

  it('unassign treats 404 as idempotent already-unassigned', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: MEMBERS },
      { ok: false, status: 404, json: { error: 'not assigned' } },
    ]);
    const res = await makeUnassignHandler(client)({ ticketKey: 'ACME-1', assigneeEmail: 'ada@acme' });
    expect((res.content[0] as { text: string }).text).toContain("wasn't assigned");
  });

  it('throws on missing project member', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: [] },
    ]);
    await expect(
      makeAssignHandler(client)({ ticketKey: 'ACME-1', assigneeEmail: 'ghost@acme' })
    ).rejects.toThrow(/No project member with email/);
  });
});

describe('orboto_set_milestone', () => {
  it('resolves milestone name + sends milestoneId', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: [{ id: 'm1', name: 'v1' }] },
      { json: { ...TICKET, milestoneId: 'm1' } },
    ]);
    await makeSetMilestoneHandler(client)({ ticketKey: 'ACME-1', milestone: 'v1' });
    expect(calls[3].body).toEqual({ milestoneId: 'm1' });
  });

  it('null milestone clears the milestone', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: { ...TICKET, milestoneId: null } },
    ]);
    await makeSetMilestoneHandler(client)({ ticketKey: 'ACME-1', milestone: null });
    expect(calls[2].body).toEqual({ milestoneId: null });
  });

  it('resolves a milestone passed as a UUID + sends that id (ORB-1058)', async () => {
    const MS_UUID = '11111111-1111-1111-1111-111111111111';
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: [{ id: MS_UUID, name: 'v1' }] },
      { json: { ...TICKET, milestoneId: MS_UUID } },
    ]);
    await makeSetMilestoneHandler(client)({ ticketKey: 'ACME-1', milestone: MS_UUID });
    expect(calls[3].body).toEqual({ milestoneId: MS_UUID });
  });

  it('rejects an ambiguous milestone name listing every candidate UUID (ORB-1058)', async () => {
    stub([
      { json: PROJ },
      { json: TICKET },
      { json: [{ id: 'm1', name: 'dup' }, { id: 'm2', name: 'dup' }] },
    ]);
    let err: Error | undefined;
    try {
      await makeSetMilestoneHandler(client)({ ticketKey: 'ACME-1', milestone: 'dup' });
    } catch (e) {
      err = e as Error;
    }
    expect(err?.message).toMatch(/ambiguous/i);
    expect(err?.message).toContain('m1');
    expect(err?.message).toContain('m2');
  });
});

describe('orboto_add_ticket_dependency / remove / list - ORB-453', () => {
  const TICKET_B = { ...TICKET, id: 't2', ticketKey: 'ACME-2', ticketNumber: 2, title: 'Other' };

  it('add resolves both ticket keys then POSTs dependsOnId', async () => {
    const calls = stub([
      { json: PROJ },           // resolve ACME-1 project
      { json: TICKET },         // resolve ACME-1 ticket
      { json: PROJ },           // resolve ACME-2 project
      { json: TICKET_B },       // resolve ACME-2 ticket
      { status: 204 },          // POST /dependencies
    ]);
    await makeAddTicketDependencyHandler(client)({ ticketKey: 'ACME-1', dependsOnKey: 'ACME-2' });
    expect(calls[4].method).toBe('POST');
    expect(calls[4].url).toContain(`/projects/p1/tickets/t1/dependencies`);
    expect(calls[4].body).toEqual({ dependsOnId: 't2' });
  });

  it('add treats 409 as idempotent', async () => {
    stub([
      { json: PROJ }, { json: TICKET },
      { json: PROJ }, { json: TICKET_B },
      { ok: false, status: 409, json: { error: 'edge already exists' } },
    ]);
    const res = await makeAddTicketDependencyHandler(client)({ ticketKey: 'ACME-1', dependsOnKey: 'ACME-2' });
    expect((res.content[0] as { text: string }).text).toContain('already depends on');
  });

  it('remove sends DELETE on /dependencies/:dependsOnId', async () => {
    const calls = stub([
      { json: PROJ }, { json: TICKET },
      { json: PROJ }, { json: TICKET_B },
      { status: 204 },
    ]);
    await makeRemoveTicketDependencyHandler(client)({ ticketKey: 'ACME-1', dependsOnKey: 'ACME-2' });
    expect(calls[4].method).toBe('DELETE');
    expect(calls[4].url).toContain(`/projects/p1/tickets/t1/dependencies/t2`);
  });

  it('remove treats 404 as idempotent already-absent', async () => {
    stub([
      { json: PROJ }, { json: TICKET },
      { json: PROJ }, { json: TICKET_B },
      { ok: false, status: 404, json: { error: 'not found' } },
    ]);
    const res = await makeRemoveTicketDependencyHandler(client)({ ticketKey: 'ACME-1', dependsOnKey: 'ACME-2' });
    expect((res.content[0] as { text: string }).text).toContain("didn't depend on");
  });

  it('list returns both directions formatted', async () => {
    stub([
      { json: PROJ }, { json: TICKET },
      { json: {
        blockedBy: [{ id: 't2', ticketKey: 'ACME-2', title: 'Other', projectId: 'p1', statusName: 'In Progress', statusCategory: 'in_progress', external: false, resolved: false }],
        blocks: [],
      } },
    ]);
    const res = await makeListTicketDependenciesHandler(client)({ ticketKey: 'ACME-1' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Blocked by');
    expect(text).toContain('[ACME-2] Other');
    expect(text).toContain('Blocks');
    expect(text).toContain('_(none)_');
  });

  it('list renders an opaque placeholder for an unreadable cross-project stub, never "null"', async () => {
    stub([
      { json: PROJ }, { json: TICKET },
      { json: {
        blockedBy: [{
          id: 'foreign-1', ticketKey: null, title: null, projectId: null,
          statusId: null, statusName: null, statusColor: null, statusCategory: null,
          external: true, resolved: false,
        }],
        blocks: [],
      } },
    ]);
    const res = await makeListTicketDependenciesHandler(client)({ ticketKey: 'ACME-1' });
    const text = (res.content[0] as { text: string }).text;
    expect(text).not.toContain('null');
    expect(text).toContain('External dependency (access restricted)');
    expect(text).toContain('still open');
  });
});

describe('orboto_label_ticket / orboto_unlabel_ticket (ORB-1043)', () => {
  const LABELS = [{ id: 'lb1', name: 'bug' }, { id: 'lb2', name: 'Security' }];

  it('label resolves the name and POSTs to /tickets/:id/labels/:labelId', async () => {
    const calls = stub([
      { json: PROJ },                 // resolveTicketByKey: project
      { json: TICKET },               // resolveTicketByKey: ticket
      { json: LABELS },               // GET labels
      { status: 204 },                // POST attach
    ]);
    await makeLabelTicketHandler(client)({ ticketKey: 'ACME-1', label: 'security' });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toContain(`/projects/tickets/${TICKET.id}/labels/lb2`);
  });

  it('unlabel DELETEs the resolved label', async () => {
    const calls = stub([
      { json: PROJ },
      { json: TICKET },
      { json: LABELS },
      { status: 204 },
    ]);
    await makeUnlabelTicketHandler(client)({ ticketKey: 'ACME-1', label: 'bug' });
    const del = calls.find((c) => c.method === 'DELETE')!;
    expect(del.url).toContain(`/projects/tickets/${TICKET.id}/labels/lb1`);
  });

  it('errors on an unknown label name, pointing to create_label', async () => {
    stub([{ json: PROJ }, { json: TICKET }, { json: LABELS }]);
    await expect(
      makeLabelTicketHandler(client)({ ticketKey: 'ACME-1', label: 'nope' }),
    ).rejects.toThrow(/orboto_create_label/);
  });
});
