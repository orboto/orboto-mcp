/**
 * ORB-799 - `orboto_claim` / `orboto_unclaim` unit tests.
 *
 * Covers the composite happy paths, the idempotent re-claim shortcut,
 * the `sole=true` destructive take-over, the `force=true` reopen-done
 * guard, and the `noTimer=true` skip. The timer-warning branch (where
 * a 409 surfaces from `/time/timer/start`) is exercised in the
 * dedicated test below.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbotoApiError, OrbotoClient } from '../orboto-client.js';
import { makeClaimHandler, makeUnclaimHandler } from './claim.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{
  ok?: boolean; status?: number; json?: unknown; text?: string;
}>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push({
      url: url.toString(),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const r = responses.shift();
    if (!r) throw new Error(`unexpected extra fetch ${init?.method ?? 'GET'} ${url}`);
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      statusText: 'OK',
      json: async () => ('json' in r ? r.json : {}),
      text: async () => r.text ?? '',
    } as unknown as Response;
  });
  return calls;
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });

const ME = { id: 'me1', email: 'agent-e@orboto.io', fullName: 'Agent E' };
const PROJ = { id: 'p1', key: 'ACME', name: 'Acme', description: null, status: 'active' };
const TICKET_TODO = {
  id: 't1', projectId: 'p1', ticketKey: 'ACME-1', ticketNumber: 1,
  title: 'Bug', description: null, status: 'TODO', statusName: 'To Do',
  statusCategory: 'todo', type: 'bug', priority: 'normal',
  estimatedTimeMinutes: 0, dueDate: null, isPrivate: false, assignees: [],
};

const IN_PROGRESS = { ...TICKET_TODO, status: 'IN_PROGRESS', statusName: 'In Progress', statusCategory: 'in_progress' };
const CLAIM_URL = 'https://orboto.example.com/projects/p1/tickets/t1/claim';
const WIP_REFUSAL = { error: 'ACME is at its WIP limit', errorKey: 'errors.projects.wip_limit_reached', errorParams: { count: 15, limit: 15 } };

describe('orboto_claim', () => {
  it('happy path: one claim call assigns self and moves to in_progress, then the timer starts (no active timer)', async () => {
    const calls = stub([
      { json: ME },                                                            // /users/me
      { json: PROJ },                                                          // resolveTicketByKey: by-key project
      { json: TICKET_TODO },                                                   // resolveTicketByKey: ticket
      { json: IN_PROGRESS },                                                   // POST claim
      { json: null },                                                          // GET /time/timer (no active)
      { json: { id: 'tm1', ticketId: 't1', startedAt: '2026-05-14T16:00:00Z' } }, // POST timer/start
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls[3]).toMatchObject({ method: 'POST', url: CLAIM_URL, body: {} });
    expect(calls.some((c) => c.method === 'PATCH' || c.method === 'DELETE' || c.url.includes('/assignees/'))).toBe(false);
    expect(calls[5]).toMatchObject({ method: 'POST', url: 'https://orboto.example.com/time/timer/start', body: { ticketId: 't1', lease: true } });
    expect(res.structuredContent).toMatchObject({ ticketKey: 'ACME-1', statusCategory: 'in_progress', timerStarted: true, timerWarning: null, noop: false });
  });

  it('idempotent re-claim goes through the claim route again and keeps the running timer', async () => {
    const mine = { ...IN_PROGRESS, assignees: [{ userId: 'me1', email: 'agent-e@orboto.io', fullName: 'Agent E' }] };
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: mine },
      { json: mine },
      { json: { ticketId: 't1' } }, // GET /time/timer - already on same ticket
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls).toHaveLength(5);
    expect(calls[3]).toMatchObject({ method: 'POST', url: CLAIM_URL });
    expect(calls.some((c) => c.url.includes('/timer/start'))).toBe(false);
    expect(res.structuredContent).toMatchObject({ ticketKey: 'ACME-1', noop: true });
  });

  it('sole, force, override and reason go to the claim route, which removes the others in its transaction', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: { ...TICKET_TODO, status: 'DONE', statusName: 'Done', statusCategory: 'done', assignees: [{ userId: 'other1', email: 'a@x', fullName: 'A' }] } },
      { json: IN_PROGRESS },
    ]);
    await makeClaimHandler(client)({ ticketKey: 'ACME-1', sole: true, force: true, override: true, reason: 'agreed', noTimer: true });
    expect(calls.map((c) => [c.method, c.url, c.body]).slice(3)).toEqual([['POST', CLAIM_URL, { sole: true, force: true, override: true, reason: 'agreed' }]]);
  });

  it('ORB-3454 - a WIP limit refusal changes nothing: no rollback call, no timer', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: { ...TICKET_TODO, assignees: [{ userId: 'other1', email: 'a@x', fullName: 'A' }] } },
      { ok: false, status: 409, text: JSON.stringify(WIP_REFUSAL) },
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1', sole: true });
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toBe('Not claimed [ACME-1]: ACME is at its WIP limit Nothing changed.');
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://orboto.example.com', '')}`).slice(3)).toEqual(['POST /projects/p1/tickets/t1/claim']);
  });

  it('refuses to claim a done ticket without force=true', async () => {
    stub([
      { json: ME },
      { json: PROJ },
      { json: { ...TICKET_TODO, status: 'DONE', statusName: 'Done', statusCategory: 'done' } },
    ]);
    await expect(
      makeClaimHandler(client)({ ticketKey: 'ACME-1' }),
    ).rejects.toThrow(/Refusing to claim/);
  });

  it('noTimer=true skips the timer interaction', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { json: IN_PROGRESS },
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1', noTimer: true });
    expect(calls.some((c) => c.url.includes('/timer'))).toBe(false);
    expect(res.structuredContent).toMatchObject({ timerStarted: false });
  });

  it('timer 409 → the claim stands, timerWarning surfaces', async () => {
    stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { json: IN_PROGRESS },
      { json: null },                                                          // GET /time/timer - empty
      { ok: false, status: 409, json: { error: 'timer already running' } },    // POST /timer/start fails
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(res.structuredContent).toMatchObject({ ticketKey: 'ACME-1', timerStarted: false });
    expect((res.structuredContent as { timerWarning: string }).timerWarning).toMatch(/timer is already running/i);
  });
});

describe('orboto_claim - ORB-3102 lease', () => {
  it('leaves a lease timer of the session on another ticket running and opens its own lease', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { json: IN_PROGRESS },
      { json: { id: 'tm0', ticketId: 't9', startedAt: '2026-05-14T15:00:00Z', leaseId: 'l9' } },
      { json: { id: 'tm1', ticketId: 't1', startedAt: '2026-05-14T16:00:00Z', leaseId: 'l1' } },
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls.some((c) => c.url.includes('/time/timer/stop'))).toBe(false);
    expect(calls[5]).toMatchObject({ method: 'POST', url: 'https://orboto.example.com/time/timer/start', body: { ticketId: 't1', lease: true } });
    expect(res.structuredContent).toMatchObject({ timerStarted: true, timerWarning: null });
  });
});

describe('orboto_claim - ORB-3102 person timer on another ticket', () => {
  it('asks the server to replace the person\'s explicit timer in the start itself, never with a stop request of its own (ORB-3454)', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { json: IN_PROGRESS },
      { json: { id: 'tm0', ticketId: 't9', ticketTitle: 'Other', startedAt: '2026-05-14T15:00:00Z' } },
      { json: { id: 'tm1', ticketId: 't1', startedAt: '2026-05-14T16:00:00Z' } },
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls.some((c) => c.url.includes('/time/timer/stop'))).toBe(false);
    expect(calls[5]).toMatchObject({ method: 'POST', url: 'https://orboto.example.com/time/timer/start', body: { ticketId: 't1', lease: true, claim: true, replace: true } });
    expect(res.structuredContent).toMatchObject({ timerStarted: true, timerWarning: null });
  });

  it('a start refused because the claim was lost sends no stop, so the other timer keeps running (ORB-3454)', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { json: IN_PROGRESS },
      { json: { id: 'tm0', ticketId: 't9', ticketTitle: 'Other', startedAt: '2026-05-14T15:00:00Z' } },
      { ok: false, status: 409, text: JSON.stringify({ error: 'errors.time.claim_not_held', message: 'not held' }) },
    ]);
    const res = await makeClaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls.some((c) => c.url.includes('/time/timer/stop'))).toBe(false);
    expect(res.structuredContent).toMatchObject({ timerStarted: false });
    expect(String((res.structuredContent as { timerWarning?: string }).timerWarning)).toContain('claim was taken');
  });
});

describe('orboto_unclaim', () => {
  it('unassigns self + moves to todo', async () => {
    const calls = stub([
      { json: ME },
      { json: PROJ },
      { json: { ...TICKET_TODO, status: 'IN_PROGRESS', statusName: 'In Progress', statusCategory: 'in_progress' } },
      { ok: true, status: 204 },                                               // DELETE assignees/me
      { json: { ...TICKET_TODO, status: 'TODO', statusName: 'To Do', statusCategory: 'todo' } },
    ]);
    const res = await makeUnclaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(calls[3]).toMatchObject({ method: 'DELETE', url: 'https://orboto.example.com/projects/p1/tickets/t1/assignees/me1' });
    expect(calls[4]).toMatchObject({ method: 'PATCH', body: { status: 'TODO' } });
    expect(res.structuredContent).toMatchObject({
      ticketKey: 'ACME-1',
      alreadyUnassigned: false,
    });
  });

  it('idempotent: 404 on unassign is treated as alreadyUnassigned', async () => {
    stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { ok: false, status: 404, json: { error: 'not assigned' } },
      { json: { ...TICKET_TODO, statusCategory: 'todo' } },
    ]);
    const res = await makeUnclaimHandler(client)({ ticketKey: 'ACME-1' });
    expect(res.structuredContent).toMatchObject({ alreadyUnassigned: true });
  });

  it('surfaces non-404 errors from the unassign delete', async () => {
    stub([
      { json: ME },
      { json: PROJ },
      { json: TICKET_TODO },
      { ok: false, status: 500, json: { error: 'boom' } },
    ]);
    await expect(
      makeUnclaimHandler(client)({ ticketKey: 'ACME-1' }),
    ).rejects.toBeInstanceOf(OrbotoApiError);
  });
});
