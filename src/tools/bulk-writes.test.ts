/**
 * ORB-799 - bulk-* tools unit tests.
 *
 * Each tool gets one happy-path test (all keys succeed, structured
 * outcome shape correct) and one partial-failure test (a mix of
 * resolvable + 403/404 keys to verify the `failed` list shape).
 *
 * Resolution chain per ticket: GET /projects/by-key/PROJ +
 * GET /projects/:id/tickets/by-key/:N. We mock both per ticket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import {
  makeBulkPatchTicketsHandler,
  makeBulkMoveTicketsHandler,
  makeBulkCloseTicketsHandler,
  makeBulkCommentTicketsHandler,
  makeBulkAssignTicketsHandler,
  makeBulkUnassignTicketsHandler,
} from './bulk-writes.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{ ok?: boolean; status?: number; json?: unknown }>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push({
      url: url.toString(),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const r = responses.shift();
    if (!r) throw new Error(`unexpected extra fetch`);
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      statusText: 'OK',
      json: async () => ('json' in r ? r.json : {}),
      text: async () => ('json' in r ? JSON.stringify(r.json) : ''),
    } as unknown as Response;
  });
  return calls;
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });

const PROJ = { id: 'p1', key: 'ACME', name: 'Acme', description: null, status: 'active' };
function ticket(n: number) {
  return {
    id: `t${n}`, projectId: 'p1', ticketKey: `ACME-${n}`, ticketNumber: n,
    title: `Ticket ${n}`, status: 'TODO', statusName: 'To Do', statusCategory: 'todo',
    type: 'task', priority: 'normal', estimatedTimeMinutes: 0, dueDate: null, isPrivate: false,
  };
}

function resolveOK(n: number) {
  return [
    { json: PROJ },
    { json: ticket(n) },
  ];
}

describe('orboto_bulk_patch_tickets', () => {
  it('PATCHes each ticket with the supplied body', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { json: ticket(1) }, // PATCH 1
      { json: ticket(2) }, // PATCH 2
    ]);
    const res = await makeBulkPatchTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      patch: { priority: 'high' },
    });
    const patchCalls = calls.filter((c) => c.method === 'PATCH');
    expect(patchCalls).toHaveLength(2);
    expect(patchCalls[0].body).toEqual({ priority: 'high' });
    expect(res.structuredContent).toMatchObject({
      successful: ['ACME-1', 'ACME-2'],
      failed: [],
      skipped: [],
      dryRun: false,
    });
  });

  it('dryRun=true resolves but does not PATCH', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
    ]);
    const res = await makeBulkPatchTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      patch: { priority: 'high' },
      dryRun: true,
    });
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(res.structuredContent).toMatchObject({
      successful: [],
      skipped: ['ACME-1', 'ACME-2'],
      dryRun: true,
    });
  });

  it('records per-ticket failures in `failed` and continues', async () => {
    stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { json: ticket(1) },                                                     // PATCH 1 OK
      { ok: false, status: 403, json: { error: 'forbidden' } },                // PATCH 2 fails
    ]);
    const res = await makeBulkPatchTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      patch: { priority: 'high' },
    });
    expect(res.structuredContent).toMatchObject({
      successful: ['ACME-1'],
      failed: [{ ticketKey: 'ACME-2', error: expect.stringMatching(/Forbidden/) }],
    });
  });

  it('records resolution failures in `failed` and continues with the rest', async () => {
    stub([
      ...resolveOK(1),
      { ok: false, status: 404, json: { error: 'not found' } },                // ACME-2 by-key project fails
      { json: ticket(1) },                                                     // PATCH 1 OK
    ]);
    const res = await makeBulkPatchTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      patch: { priority: 'high' },
    });
    expect(res.structuredContent).toMatchObject({
      successful: ['ACME-1'],
      failed: [{ ticketKey: 'ACME-2' }],
    });
  });
});

describe('orboto_bulk_move_tickets', () => {
  it('PATCHes status mapped to legacy enum', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { json: ticket(1) },
      { json: ticket(2) },
    ]);
    await makeBulkMoveTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      statusCategory: 'in_review',
    });
    const patchCalls = calls.filter((c) => c.method === 'PATCH');
    expect(patchCalls[0].body).toEqual({ status: 'IN_REVIEW' });
    expect(patchCalls[1].body).toEqual({ status: 'IN_REVIEW' });
  });
});

describe('orboto_bulk_move_tickets keepTimer (ORB-2687)', () => {
  it('sends keepTimer with every status PATCH and omits it by default', async () => {
    const calls = stub([
      ...resolveOK(1),
      { json: ticket(1) },
      ...resolveOK(2),
      { json: ticket(2) },
    ]);
    await makeBulkMoveTicketsHandler(client)({ ticketKeys: ['ACME-1'], statusCategory: 'done', keepTimer: true });
    await makeBulkMoveTicketsHandler(client)({ ticketKeys: ['ACME-2'], statusCategory: 'done' });
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches[0].body).toEqual({ status: 'DONE', keepTimer: true });
    expect(patches[1].body).toEqual({ status: 'DONE' });
  });
});

describe('orboto_bulk_move_tickets and orboto_bulk_close_tickets noTime (ORB-3101)', () => {
  it('sends the reason as noTimeReason with every status PATCH', async () => {
    const calls = stub([
      ...resolveOK(1),
      { json: ticket(1) },
      ...resolveOK(2),
      { json: { ...ticket(2), status: 'DONE' } },
    ]);
    await makeBulkMoveTicketsHandler(client)({ ticketKeys: ['ACME-1'], statusCategory: 'done', noTime: 'duplicates' });
    await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-2'], noTime: 'config only' });
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches[0].body).toEqual({ status: 'DONE', noTimeReason: 'duplicates' });
    expect(patches[1].body).toEqual({ status: 'DONE', noTimeReason: 'config only' });
  });
});

describe('orboto_bulk_close_tickets', () => {
  it('runs the close gate, then POSTs the comment, then PATCHes when comment is set', async () => {
    const calls = stub([
      ...resolveOK(1),
      { json: ticket(1) },                                                            // gate
      { json: { id: 'c1', content: 'closed', isInternal: false, createdAt: 'now' } }, // POST comment
      { json: { ...ticket(1), status: 'DONE' } },                                     // PATCH
    ]);
    await makeBulkCloseTicketsHandler(client)({
      ticketKeys: ['ACME-1'],
      comment: 'closing the loop',
    });
    const gateCall = calls.find((c) => c.method === 'PATCH');
    const commentCall = calls.find((c) => c.url.includes('/comments'));
    const patchCall = calls.filter((c) => c.method === 'PATCH')[1];
    expect(commentCall).toBeDefined();
    expect(gateCall?.body).toEqual({ status: 'DONE', doneGateOnly: true });
    expect(patchCall?.body).toEqual({ status: 'DONE' });
    expect(calls.indexOf(gateCall!)).toBeLessThan(calls.indexOf(commentCall!));
    expect(calls.indexOf(commentCall!)).toBeLessThan(calls.indexOf(patchCall!));
  });

  it('posts no comment on a ticket whose close the gate refuses and still closes the others (ORB-3101)', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { ok: false, status: 409, json: { error: 'needs time', errorKey: 'errors.tickets.done_needs_time' } },
      { json: ticket(2) },
      { json: { id: 'c2', content: 'closed', isInternal: false, createdAt: 'now' } },
      { json: { ...ticket(2), status: 'DONE' } },
    ]);
    await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-1', 'ACME-2'], comment: 'closing the loop' });
    expect(calls.filter((c) => c.url.includes('/comments'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes('/comments'))[0].url).toContain('/tickets/t2/comments');
  });

  it('ORB-2687 - keepTimer is sent with every close PATCH and omitted by default', async () => {
    const calls = stub([
      ...resolveOK(1),
      { json: { ...ticket(1), status: 'DONE' } },
      ...resolveOK(2),
      { json: { ...ticket(2), status: 'DONE' } },
    ]);
    await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-1'], keepTimer: true });
    await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-2'] });
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches[0].body).toEqual({ status: 'DONE', keepTimer: true });
    expect(patches[1].body).toEqual({ status: 'DONE' });
  });

  it('ORB-3340 - a resolution reads the statuses once per project and closes every ticket into that status', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { json: [{ id: 's-done', name: 'Done', category: 'done' }, { id: 's-wont', name: "Won't Fix", category: 'wont_fix' }, { id: 's-dup', name: 'Duplicate', category: 'wont_fix' }] },
      { json: { ...ticket(1), status: 'WONT_FIX' } },
      { json: { ...ticket(2), status: 'WONT_FIX' } },
    ]);
    const res = await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-1', 'ACME-2'], resolution: 'wont_fix' });
    expect(calls.filter((c) => c.url.includes('/ticket-statuses'))).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ statusId: 's-wont' }, { statusId: 's-wont' }]);
    expect((res.structuredContent as { successful: string[] }).successful).toEqual(['ACME-1', 'ACME-2']);
  });

  it('ORB-3340 - a project without a wont_fix status fails each of its tickets and writes nothing', async () => {
    const calls = stub([
      ...resolveOK(1),
      { json: [{ id: 's-done', name: 'Done', category: 'done' }] },
    ]);
    const res = await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-1'], resolution: 'wont_fix', comment: 'gone' });
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
    expect(JSON.stringify(res.structuredContent)).toContain('no wont_fix status');
  });

  it('ORB-3339 - a close refused by open blockers names them and the way to drop one, on bulk close and bulk move', async () => {
    const refusal = { ok: false, status: 409, json: { error: 'Cannot close - 1 blocker(s) still open: ACME-9 "Fix"', errorKey: 'errors.tickets.cannot_close_blockers', errorParams: { count: 1, names: 'ACME-9 "Fix"', blockers: [{ id: 't9', ticketKey: 'ACME-9' }] } } };
    stub([...resolveOK(1), refusal, ...resolveOK(1), refusal]);
    const closed = await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-1'] });
    const moved = await makeBulkMoveTicketsHandler(client)({ ticketKeys: ['ACME-1'], statusCategory: 'wont_fix' });
    for (const res of [closed, moved]) {
      const text = (res.content[0] as { text: string }).text;
      expect(text).toContain('ACME-1: HTTP 409: Cannot close - 1 blocker(s) still open: ACME-9 "Fix"');
      expect(text).toContain('Open blockers: ACME-9.');
      expect(text).toContain('orboto_remove_ticket_dependency');
      expect(text).not.toContain('errorParams');
    }
  });

  it('without comment, only PATCHes status=DONE', async () => {
    const calls = stub([
      ...resolveOK(1),
      { json: { ...ticket(1), status: 'DONE' } },
    ]);
    await makeBulkCloseTicketsHandler(client)({ ticketKeys: ['ACME-1'] });
    expect(calls.some((c) => c.url.includes('/comments'))).toBe(false);
  });
});

describe('orboto_bulk_comment_tickets', () => {
  it('POSTs the same comment on each ticket', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { json: { id: 'c1', content: 'x', isInternal: false, createdAt: 'now' } },
      { json: { id: 'c2', content: 'x', isInternal: false, createdAt: 'now' } },
    ]);
    await makeBulkCommentTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      text: 'heads up',
      isInternal: true,
    });
    const commentCalls = calls.filter((c) => c.url.includes('/comments'));
    expect(commentCalls).toHaveLength(2);
    expect(commentCalls[0].body).toEqual({ content: 'heads up', isInternal: true });
  });
});

describe('orboto_bulk_assign_tickets', () => {
  it('resolves email → userId once per project, then POSTs assignee', async () => {
    const calls = stub([
      ...resolveOK(1),
      ...resolveOK(2),
      { json: [{ userId: 'u1', user: { email: 'who@orboto.io', fullName: 'Who' }, role: { name: 'dev' } }] }, // members for p1
      { json: {} },                                                                                         // POST assignees t1
      { json: {} },                                                                                         // POST assignees t2 (member cache hit)
    ]);
    const res = await makeBulkAssignTicketsHandler(client)({
      ticketKeys: ['ACME-1', 'ACME-2'],
      assigneeEmail: 'who@orboto.io',
    });
    expect(calls.filter((c) => c.url.includes('/members'))).toHaveLength(1);
    expect(res.structuredContent).toMatchObject({
      successful: ['ACME-1', 'ACME-2'],
      failed: [],
    });
  });

  it('treats 409 (already assigned) as success', async () => {
    stub([
      ...resolveOK(1),
      { json: [{ userId: 'u1', user: { email: 'who@orboto.io', fullName: 'Who' }, role: { name: 'dev' } }] },
      { ok: false, status: 409, json: { error: 'already assigned' } },
    ]);
    const res = await makeBulkAssignTicketsHandler(client)({
      ticketKeys: ['ACME-1'],
      assigneeEmail: 'who@orboto.io',
    });
    expect(res.structuredContent).toMatchObject({
      successful: ['ACME-1'],
      failed: [],
    });
  });

  it.each([
    ['errors.tickets.decision_not_claimable', 'A decision is answered by a person.'],
    ['errors.tickets.spec_not_ready', 'The specification is not ready.'],
  ])('reports any other 409 as failed with its errorKey: %s (ORB-3399)', async (errorKey, error) => {
    stub([
      ...resolveOK(1),
      { json: [{ userId: 'u1', user: { email: 'bot@orboto.io', fullName: 'Bot' }, role: { name: 'dev' } }] },
      { ok: false, status: 409, json: { error, errorKey } },
    ]);
    const res = await makeBulkAssignTicketsHandler(client)({ ticketKeys: ['ACME-1'], assigneeEmail: 'bot@orboto.io' });
    const out = res.structuredContent as { successful: string[]; failed: Array<{ ticketKey: string; error: string }> };
    expect(out.successful).toEqual([]);
    expect(out.failed).toHaveLength(1);
    expect(out.failed[0].ticketKey).toBe('ACME-1');
    expect(out.failed[0].error).toContain(errorKey);
  });

  it('treats a 409 with errorKey already_assigned as success', async () => {
    stub([
      ...resolveOK(1),
      { json: [{ userId: 'u1', user: { email: 'who@orboto.io', fullName: 'Who' }, role: { name: 'dev' } }] },
      { ok: false, status: 409, json: { error: 'User is already assigned', errorKey: 'errors.tickets.already_assigned' } },
    ]);
    const res = await makeBulkAssignTicketsHandler(client)({ ticketKeys: ['ACME-1'], assigneeEmail: 'who@orboto.io' });
    expect(res.structuredContent).toMatchObject({ successful: ['ACME-1'], failed: [] });
  });
});

describe('orboto_bulk_unassign_tickets', () => {
  it('DELETEs each assignee, treats 404 as success', async () => {
    stub([
      ...resolveOK(1),
      { json: [{ userId: 'u1', user: { email: 'who@orboto.io', fullName: 'Who' }, role: { name: 'dev' } }] },
      { ok: false, status: 404, json: { error: 'not assigned' } },
    ]);
    const res = await makeBulkUnassignTicketsHandler(client)({
      ticketKeys: ['ACME-1'],
      assigneeEmail: 'who@orboto.io',
    });
    expect(res.structuredContent).toMatchObject({
      successful: ['ACME-1'],
      failed: [],
    });
  });
});

describe('query-driven bulk targets', () => {
  it('resolves the query through POST /query (paged) and then patches each match', async () => {
    const calls = stub([
      { json: { items: [ticket(1)], nextCursor: 'c2' } },
      { json: { items: [ticket(2)], nextCursor: null } },
      ...resolveOK(1),
      ...resolveOK(2),
      { json: ticket(1) },
      { json: ticket(2) },
    ]);
    const res = await makeBulkPatchTicketsHandler(client)({
      query: 'status = todo AND labels = "triage"',
      projectKey: 'ACME',
      patch: { priority: 'high' },
    });
    const queryCalls = calls.filter((c) => c.url.endsWith('/query'));
    expect(queryCalls).toHaveLength(2);
    expect(queryCalls[0].body).toMatchObject({ oql: 'project = ACME AND (status = todo AND labels = "triage")', limit: 100 });
    expect(queryCalls[1].body).toMatchObject({ cursor: 'c2' });
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
    expect(res.structuredContent).toMatchObject({ successful: ['ACME-1', 'ACME-2'], failed: [] });
  });

  it('refuses both or neither source, an empty match, and more than the per-call cap', async () => {
    await expect(makeBulkMoveTicketsHandler(client)({ ticketKeys: ['ACME-1'], query: 'x', statusCategory: 'done' }))
      .rejects.toThrow(/exactly one/);
    await expect(makeBulkMoveTicketsHandler(client)({ statusCategory: 'done' })).rejects.toThrow(/exactly one/);
    stub([{ json: { items: [], nextCursor: null } }]);
    await expect(makeBulkCloseTicketsHandler(client)({ query: 'status = todo' })).rejects.toThrow(/matched no tickets/);
    stub([{ json: { items: Array.from({ length: 100 }, (_, i) => ticket(i + 1)), nextCursor: 'c2' } },
      { json: { items: Array.from({ length: 100 }, (_, i) => ticket(i + 101)), nextCursor: 'c3' } },
      { json: { items: [ticket(201)], nextCursor: null } }]);
    await expect(makeBulkCommentTicketsHandler(client)({ query: 'status = todo', text: 'hi' })).rejects.toThrow(/more than 200/);
  });
});
