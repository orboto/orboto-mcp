/**
 * ORB-3260 - the time-without-a-ticket tools: request shapes, the toolset split (list and assign curated, all five full, none minimal),
 * the paged list, an `all` assign of one stretch with the cursor behind it, per-entry results and the mirrors of the shared-schema shapes.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import { withMetrics } from '../with-metrics.js';
import { CURATED_TOOLS, MINIMAL_TOOLS, UNASSIGNED_TIME_CURATED } from '../toolset.js';
import {
  ASSIGN_TIME_ENTRIES_MAX, UNASSIGNED_TIME_ENTRY_KEYS, UNASSIGNED_TIMER_KEYS,
  assignTimeEntriesToolConfig, getUnassignedTimerToolConfig, listUnassignedTimeToolConfig, logUnassignedTimeToolConfig, unassignedTimerToolConfig,
  makeAssignTimeEntriesHandler, makeGetUnassignedTimerHandler, makeListUnassignedTimeHandler, makeLogUnassignedTimeHandler, makeUnassignedTimerHandler,
} from './unassigned-time.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: unknown[]) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push({ url: url.toString(), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined });
    if (responses.length === 0) throw new Error(`unexpected fetch ${url.toString()}`);
    const json = responses.shift();
    return { ok: true, status: 200, statusText: 'OK', json: async () => json, text: async () => JSON.stringify(json) } as unknown as Response;
  });
  return calls;
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });
const ENTRY = { id: '11111111-1111-4111-8111-111111111111', userId: 'u1', durationMinutes: 30, loggedAt: '2026-06-10T09:00:00Z', description: 'reading', timesheetId: null, source: 'manual', createdAt: '2026-06-10T09:00:05Z' };
const PROJ = { id: 'p1', key: 'ACME', name: 'Acme', description: null, status: 'active' };
const TICKET = { id: 't1', projectId: 'p1', ticketKey: 'ACME-1', title: 'Bug' };

describe('ORB-3260 - unassigned time tools', () => {
  it('lists the caller\'s own entries, or another person\'s through the users route', async () => {
    const calls = stub([{ items: [ENTRY], nextCursor: null, totalMinutes: 30 }, { items: [], nextCursor: null, totalMinutes: 0 }]);
    const own = await makeListUnassignedTimeHandler(client)({ from: '2026-06-01', to: '2026-06-30' });
    expect(calls[0].url).toBe('https://orboto.example.com/time-entries/unassigned?from=2026-06-01&to=2026-06-30&limit=200');
    expect(own.structuredContent).toMatchObject({ totalMinutes: 30, entries: [ENTRY] });
    await makeListUnassignedTimeHandler(client)({ userId: '22222222-2222-4222-8222-222222222222' });
    expect(calls[1].url).toBe('https://orboto.example.com/users/22222222-2222-4222-8222-222222222222/time-entries/unassigned?limit=200');
  });

  it('assigns the given entries to the ticket and reports each failure', async () => {
    const calls = stub([[PROJ], TICKET, { results: [{ id: ENTRY.id, ok: true }, { id: 'x', ok: false, error: 'errors.time.day_locked' }], assigned: 1 }]);
    const out = await makeAssignTimeEntriesHandler(client)({ ticketKey: 'ACME-1', entryIds: [ENTRY.id, 'x'] });
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('https://orboto.example.com/time-entries/assign');
    expect(post.body).toEqual({ entryIds: [ENTRY.id, 'x'], ticketId: 't1' });
    expect((out.content[0] as { text: string }).text).toContain('errors.time.day_locked');
  });

  it('all=true collects the caller\'s own entries of the window first', async () => {
    const calls = stub([[PROJ], TICKET, { items: [ENTRY], nextCursor: null, totalMinutes: 30 }, { results: [{ id: ENTRY.id, ok: true }], assigned: 1 }]);
    await makeAssignTimeEntriesHandler(client)({ ticketKey: 'ACME-1', all: true, from: '2026-06-01', to: '2026-06-30' });
    expect(calls.some((c) => c.url === 'https://orboto.example.com/time-entries/unassigned?from=2026-06-01&to=2026-06-30&limit=200')).toBe(true);
    expect(calls.at(-1)!.body).toEqual({ entryIds: [ENTRY.id], ticketId: 't1' });
  });

  it('logs one entry, or the same entry on several days through the bulk route without a ticket', async () => {
    const calls = stub([ENTRY, { unassignedEntries: [ENTRY, ENTRY], totalMinutes: 60 }]);
    await makeLogUnassignedTimeHandler(client)({ durationMinutes: 30, description: 'reading' });
    expect([calls[0].url, calls[0].body]).toEqual(['https://orboto.example.com/time-entries/unassigned', { durationMinutes: 30, description: 'reading' }]);
    await makeLogUnassignedTimeHandler(client)({ durationMinutes: 30, dates: ['2026-06-01', '2026-06-02'] });
    expect([calls[1].url, calls[1].body]).toEqual(['https://orboto.example.com/time-entries/bulk', { template: { durationMinutes: 30 }, dates: ['2026-06-01', '2026-06-02'] }]);
  });

  it('reads and drives the ticketless timer', async () => {
    const timer = { id: 't', userId: 'u1', startedAt: '2026-06-10T09:00:00Z', pausedAt: null, accumulatedSeconds: 0, description: null };
    const calls = stub([null, timer, { durationMinutes: 12, stopped: true, entry: ENTRY }]);
    expect((await makeGetUnassignedTimerHandler(client)()).structuredContent).toEqual({ timer: null });
    await makeUnassignedTimerHandler(client)({ action: 'start', replace: true });
    expect([calls[1].url, calls[1].body]).toEqual(['https://orboto.example.com/time/unassigned-timer/start', { replace: true }]);
    const stopped = await makeUnassignedTimerHandler(client)({ action: 'stop' });
    expect((stopped.content[0] as { text: string }).text).toContain('logged 12 min without a ticket');
  });

  it('curates the list and the assign tool, keeps the log and timer tools full only and all five out of minimal', () => {
    expect(UNASSIGNED_TIME_CURATED).toEqual(['orboto_list_unassigned_time', 'orboto_assign_time_entries']);
    for (const name of ['orboto_list_unassigned_time', 'orboto_assign_time_entries', 'orboto_log_unassigned_time', 'orboto_get_unassigned_timer', 'orboto_unassigned_timer']) {
      expect(CURATED_TOOLS.has(name), name).toBe(UNASSIGNED_TIME_CURATED.includes(name));
      expect(MINIMAL_TOOLS.has(name), name).toBe(false);
    }
  });

  it('passes the list cursor on and names the next one', async () => {
    const calls = stub([{ items: [ENTRY], nextCursor: 'c2', totalMinutes: 30 }]);
    const out = await makeListUnassignedTimeHandler(client)({ cursor: 'c1' });
    expect(calls[0].url).toBe('https://orboto.example.com/time-entries/unassigned?limit=200&cursor=c1');
    expect((out.content[0] as { text: string }).text).toContain('More: cursor c2');
    expect(out.structuredContent).toMatchObject({ nextCursor: 'c2' });
  });

  it('all=true assigns one stretch of up to 500 from the cursor and answers every result with the cursor behind it, refused entries included', async () => {
    const ids = Array.from({ length: ASSIGN_TIME_ENTRIES_MAX + 1 }, (_, i) => `e${i}`);
    const page = (chunk: string[], next: string | null) => ({ items: chunk.map((id) => ({ ...ENTRY, id })), nextCursor: next, totalMinutes: 0 });
    const stretch = ids.slice(0, ASSIGN_TIME_ENTRIES_MAX);
    const results = stretch.map((id, i) => ({ id, ok: i > 0, ...(i === 0 ? { error: 'errors.time.day_locked' } : {}) }));
    const calls = stub([[PROJ], TICKET, page(ids.slice(0, 200), 'c1'), page(ids.slice(200, 400), 'c2'), page(ids.slice(400, 500), 'c3'), { results, assigned: ASSIGN_TIME_ENTRIES_MAX - 1 }]);
    const out = await makeAssignTimeEntriesHandler(client)({ ticketKey: 'ACME-1', all: true, cursor: 'c0' });
    const lists = calls.filter((c) => c.method === 'GET' && c.url.includes('/time-entries/unassigned')).map((c) => new URL(c.url).searchParams);
    expect(lists.map((q) => [q.get('limit'), q.get('cursor')])).toEqual([['200', 'c0'], ['200', 'c1'], ['100', 'c2']]);
    expect(calls.filter((c) => c.method === 'POST').map((c) => (c.body as { entryIds: string[] }).entryIds)).toEqual([stretch]);
    expect(out.structuredContent).toMatchObject({ assigned: ASSIGN_TIME_ENTRIES_MAX - 1, results, nextCursor: 'c3' });
    expect((out.content[0] as { text: string }).text).toContain('call again with cursor c3');
    const rest = stub([[PROJ], TICKET, page(ids.slice(ASSIGN_TIME_ENTRIES_MAX), null), { results: [{ id: ids[ASSIGN_TIME_ENTRIES_MAX], ok: true }], assigned: 1 }]);
    const next = await makeAssignTimeEntriesHandler(client)({ ticketKey: 'ACME-1', all: true, cursor: 'c3' });
    expect(rest.some((c) => c.url.includes('cursor=c3'))).toBe(true);
    expect(next.structuredContent).toMatchObject({ assigned: 1, nextCursor: null, results: [{ id: ids[ASSIGN_TIME_ENTRIES_MAX], ok: true }] });
  });

  it('answers every entry\'s result for explicit ids', async () => {
    const results = [{ id: ENTRY.id, ok: true }, { id: 'x', ok: false, error: 'errors.time.owner_no_access' }];
    stub([[PROJ], TICKET, { results, assigned: 1 }]);
    const out = await makeAssignTimeEntriesHandler(client)({ ticketKey: 'ACME-1', entryIds: [ENTRY.id, 'x'] });
    expect(out.structuredContent).toMatchObject({ assigned: 1, results, nextCursor: null });
  });

  it('ORB-3607 - a note the secret guard refuses comes back as the 422 with the refusal text, nothing logged', async () => {
    const refusal = { error: 'Store the value in the credential vault and reference it as [[secret:KEY]] (ORB-2230); content carries the location of a credential, never its value.', errorKey: 'errors.content.secret_refused', findings: [{ class: 'labelled_value', line: 1, column: 15, preview: 'Xk…', length: 16, field: 'description' }] };
    const posted: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const instrument = url.toString().includes('/admin/mcp/instrument');
      if (!instrument) posted.push(url.toString());
      return { ok: instrument, status: instrument ? 201 : 422, statusText: '', headers: new Headers(), json: async () => (instrument ? {} : refusal), text: async () => (instrument ? '{}' : JSON.stringify(refusal)) } as unknown as Response;
    });
    const out = await withMetrics(client, 'orboto_log_unassigned_time', undefined, makeLogUnassignedTimeHandler(client))({ durationMinutes: 30, description: 'vpn password: Xk9#mQ2vLp7rT4wZ' });
    expect(posted).toEqual(['https://orboto.example.com/time-entries/unassigned']);
    expect(out.isError).toBe(true);
    const text = (out.content[0] as { text: string }).text;
    expect(text).toContain('orboto API error 422');
    expect(text).toContain('Store the value in the credential vault');
  });

  it('annotates each tool for its worst call', () => {
    expect(listUnassignedTimeToolConfig.annotations).toMatchObject({ readOnlyHint: true });
    expect(getUnassignedTimerToolConfig.annotations).toMatchObject({ readOnlyHint: true });
    expect(assignTimeEntriesToolConfig.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(logUnassignedTimeToolConfig.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(unassignedTimerToolConfig.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it('mirrors the shared-schema shapes and the assign cap', () => {
    const activity = readFileSync(new URL('../../../../packages/shared-schema/src/activity.ts', import.meta.url), 'utf8');
    const shapeKeys = (name: string) => {
      const start = activity.indexOf(`export const ${name} = typedIO(z.object({`);
      const body = activity.slice(start, activity.indexOf('}));', start));
      return [...body.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
    };
    expect(shapeKeys('UnassignedTimeEntrySchema')).toEqual([...UNASSIGNED_TIME_ENTRY_KEYS]);
    expect(shapeKeys('UnassignedTimerSchema')).toEqual([...UNASSIGNED_TIMER_KEYS]);
    const bodies = readFileSync(new URL('../../../../packages/shared-schema/src/unassigned-time.ts', import.meta.url), 'utf8');
    expect(bodies).toContain(`export const ASSIGN_TIME_ENTRIES_MAX = ${ASSIGN_TIME_ENTRIES_MAX};`);
  });
});
