/**
 * ORB-3260 - time without a ticket: list and assign unassigned entries, log unassigned time and run the ticketless timer; all five are in the full
 * toolset, the list and the assign tool also in curated (`UNASSIGNED_TIME_CURATED` in toolset.ts). An agent actor never writes unassigned time and gets 403 errors.time.unassigned_agent.
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OrbotoClient } from '../orboto-client.js';
import { resolveTicketByKey } from './shared.js';

/** Mirrors `UnassignedTimeEntrySchema` of shared-schema, pinned by the drift test. */
export interface UnassignedTimeEntry {
  id: string;
  userId: string;
  durationMinutes: number;
  loggedAt: string;
  description: string | null;
  timesheetId: string | null;
  source: 'lease' | 'timer' | 'manual' | null;
  createdAt: string;
}

/** Mirrors `UnassignedTimerSchema` of shared-schema, pinned by the drift test. */
export interface UnassignedTimer {
  id: string;
  userId: string;
  startedAt: string;
  pausedAt: string | null;
  accumulatedSeconds: number;
  description: string | null;
}

export const UNASSIGNED_TIME_ENTRY_KEYS = ['id', 'userId', 'durationMinutes', 'loggedAt', 'description', 'timesheetId', 'source', 'createdAt'] as const;
export const UNASSIGNED_TIMER_KEYS = ['id', 'userId', 'startedAt', 'pausedAt', 'accumulatedSeconds', 'description'] as const;
/** Mirrors `ASSIGN_TIME_ENTRIES_MAX` of shared-schema. */
export const ASSIGN_TIME_ENTRIES_MAX = 500;

interface UnassignedPage { items: UnassignedTimeEntry[]; nextCursor: string | null; totalMinutes: number }
interface AssignResult { results: Array<{ id: string; ok: boolean; error?: string }>; assigned: number }


function query(params: Record<string, string | number | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
  return qs.toString();
}

function entryLine(e: UnassignedTimeEntry): string {
  return `- ${e.durationMinutes} min - ${e.loggedAt}${e.description ? ` - ${e.description}` : ''} (id ${e.id})`;
}

export const listUnassignedTimeToolConfig = {
  title: 'List unassigned time',
  description:
    'Your time logged without a ticket. Newest first, with the total minutes of the filtered set. Your own by default; `userId` reads another person\'s when you are a super-admin, a timesheet approver or hold admin:timesheets:read or admin:users:read (404 otherwise; an agent key reads only its own account\'s). Assign them with orboto_assign_time_entries.',
  inputSchema: z.object({
    from: z.string().optional(),
    to: z.string().optional(),
    userId: z.string().optional(),
    cursor: z.string().optional(),
  }).shape,
  annotations: { readOnlyHint: true },
};

export function makeListUnassignedTimeHandler(client: OrbotoClient) {
  return async ({ from, to, userId, cursor }: { from?: string; to?: string; userId?: string; cursor?: string }): Promise<CallToolResult> => {
    const qs = query({ from, to, limit: 200, cursor });
    const page = userId
      ? await client.get<UnassignedPage>(`/users/${encodeURIComponent(userId)}/time-entries/unassigned?${qs}`)
      : await client.get<UnassignedPage>(`/time-entries/unassigned?${qs}`);
    const head = page.items.length
      ? `${page.items.length} unassigned entr${page.items.length === 1 ? 'y' : 'ies'} (${page.totalMinutes} min in the filtered set):`
      : 'No unassigned time entries.';
    const tail = page.nextCursor ? [`More: cursor ${page.nextCursor}`] : [];
    return {
      content: [{ type: 'text', text: [head, ...page.items.map(entryLine), ...tail].join('\n') }],
      structuredContent: { entries: page.items, totalMinutes: page.totalMinutes, nextCursor: page.nextCursor },
    };
  };
}

export const assignTimeEntriesToolConfig = {
  title: 'Assign time',
  description:
    'Assign time to a ticket. Each entry on its own: `entryIds` (max 500), or `all: true` with `from`/`to` (YYYY-MM-DD) for your own entries of that window, 500 per call from `cursor`; `nextCursor` continues behind them. You need time:log on the ticket\'s active project; the person who logged each entry too, on an open day (an approved timesheet locks it). Another person\'s entry needs a super-admin or timesheet approver. Answers the count and each entry\'s result with its error key (errors.time.entry_not_found, forbidden_destination, owner_no_access, day_locked, errors.common.retry_conflict).',
  inputSchema: z.object({
    ticketKey: z.string(),
    entryIds: z.array(z.string()).max(ASSIGN_TIME_ENTRIES_MAX).optional(),
    all: z.boolean().optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    cursor: z.string().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};

/** Up to `ASSIGN_TIME_ENTRIES_MAX` own unassigned entry ids of the window from `cursor`, each page no longer than what is still wanted, so `nextCursor` sits right after the last id (null when the window ends there). */
async function ownEntryStretch(client: OrbotoClient, from?: string, to?: string, cursor?: string): Promise<{ ids: string[]; nextCursor: string | null }> {
  const ids: string[] = [];
  let next: string | null = cursor ?? null;
  do {
    const page: UnassignedPage = await client.get<UnassignedPage>(`/time-entries/unassigned?${query({ from, to, limit: Math.min(200, ASSIGN_TIME_ENTRIES_MAX - ids.length), cursor: next ?? undefined })}`);
    ids.push(...page.items.map((e) => e.id));
    next = page.nextCursor;
  } while (next && ids.length < ASSIGN_TIME_ENTRIES_MAX);
  return { ids, nextCursor: next };
}

export function makeAssignTimeEntriesHandler(client: OrbotoClient) {
  return async ({ ticketKey, entryIds, all, from, to, cursor }: { ticketKey: string; entryIds?: string[]; all?: boolean; from?: string; to?: string; cursor?: string }): Promise<CallToolResult> => {
    if (!all && (!entryIds || entryIds.length === 0)) throw new Error('Pass entryIds, or all=true with from/to.');
    const ticket = await resolveTicketByKey(client, ticketKey);
    const { ids, nextCursor } = all ? await ownEntryStretch(client, from, to, cursor) : { ids: entryIds!, nextCursor: null };
    if (ids.length === 0) {
      return { content: [{ type: 'text', text: 'No unassigned time entries to assign.' }], structuredContent: { ticketKey: ticket.ticketKey, assigned: 0, results: [], nextCursor: null } };
    }
    const out = await client.post<AssignResult>('/time-entries/assign', { entryIds: ids, ticketId: ticket.id });
    const refused = out.results.filter((r) => !r.ok);
    const lines = [
      `Assigned ${out.assigned} of ${ids.length} to [${ticket.ticketKey}].`,
      ...refused.map((r) => `- ${r.id}: ${r.error}`),
      ...(nextCursor ? [`More in the window: call again with cursor ${nextCursor}.`] : []),
    ];
    return { content: [{ type: 'text', text: lines.join('\n') }], structuredContent: { ticketKey: ticket.ticketKey, assigned: out.assigned, results: out.results, nextCursor } };
  };
}

export const logUnassignedTimeToolConfig = {
  title: 'Log time without a ticket',
  description:
    'Log time without a ticket. For a person who has no ticket for it yet (no project yet, or the ticket is not known); assign it later with orboto_assign_time_entries. `loggedAt` (ISO datetime) defaults to now; `dates` (YYYY-MM-DD list) books the same entry on several days in one call. Not for agents: an agent key or bot account gets 403 errors.time.unassigned_agent; a scoped key needs time:log-unassigned. A day inside an approved timesheet is refused.',
  inputSchema: z.object({
    durationMinutes: z.number().int().positive(),
    description: z.string().optional(),
    loggedAt: z.string().optional(),
    dates: z.array(z.string()).max(200).optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false },
};

export function makeLogUnassignedTimeHandler(client: OrbotoClient) {
  return async ({ durationMinutes, description, loggedAt, dates }: { durationMinutes: number; description?: string; loggedAt?: string; dates?: string[] }): Promise<CallToolResult> => {
    if (dates && dates.length > 0) {
      const template: Record<string, unknown> = { durationMinutes };
      if (description !== undefined) template.description = description;
      const booked = await client.post<{ unassignedEntries: UnassignedTimeEntry[]; totalMinutes: number }>('/time-entries/bulk', { template, dates });
      return {
        content: [{ type: 'text', text: `Logged ${durationMinutes} min without a ticket on ${booked.unassignedEntries.length} day(s) (${booked.totalMinutes} min total).` }],
        structuredContent: { entries: booked.unassignedEntries, totalMinutes: booked.totalMinutes },
      };
    }
    const body: Record<string, unknown> = { durationMinutes };
    if (description !== undefined) body.description = description;
    if (loggedAt) body.loggedAt = loggedAt;
    const entry = await client.post<UnassignedTimeEntry>('/time-entries/unassigned', body);
    return {
      content: [{ type: 'text', text: `Logged ${entry.durationMinutes} min without a ticket${entry.description ? ` - ${entry.description}` : ''} (id ${entry.id}).` }],
      structuredContent: { entry },
    };
  };
}

export const getUnassignedTimerToolConfig = {
  title: 'Get the ticketless timer',
  description: 'Your ticketless timer, or null. Started, paused, accumulated seconds and note; orboto_get_timer never answers it.',
  inputSchema: z.object({}).shape,
  annotations: { readOnlyHint: true },
};

export function makeGetUnassignedTimerHandler(client: OrbotoClient) {
  return async (): Promise<CallToolResult> => {
    const timer = await client.get<UnassignedTimer | null>('/time/unassigned-timer');
    return {
      content: [{ type: 'text', text: timer ? `Timer without a ticket ${timer.pausedAt ? 'paused' : 'running'} since ${timer.startedAt}${timer.description ? ` - ${timer.description}` : ''}.` : 'No timer without a ticket is running.' }],
      structuredContent: { timer },
    };
  };
}

export const unassignedTimerToolConfig = {
  title: 'Run the ticketless timer',
  description:
    'Run a timer without a ticket. `start` (`description` is the note of the entry) (a running ticket timer answers 409 unless replace=true, which books it first), `pause`, `resume`, `stop` (books an unassigned entry from 30 seconds on; assign it with orboto_assign_time_entries). A person runs one timer. Not for agents (403 errors.time.unassigned_agent).',
  inputSchema: z.object({
    action: z.enum(['start', 'pause', 'resume', 'stop']),
    description: z.string().optional(),
    replace: z.boolean().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false },
};

export function makeUnassignedTimerHandler(client: OrbotoClient) {
  return async ({ action, description, replace }: { action: 'start' | 'pause' | 'resume' | 'stop'; description?: string; replace?: boolean }): Promise<CallToolResult> => {
    if (action === 'stop') {
      const res = await client.post<{ durationMinutes: number; stopped: boolean; entry: UnassignedTimeEntry | null }>('/time/unassigned-timer/stop', {});
      const text = !res.stopped ? 'No timer without a ticket is running.'
        : res.entry ? `Timer stopped - logged ${res.durationMinutes} min without a ticket (id ${res.entry.id}).` : 'Timer stopped - it ran under 30 seconds, nothing booked.';
      return { content: [{ type: 'text', text }], structuredContent: res };
    }
    const body: Record<string, unknown> = {};
    if (action === 'start' && description) body.description = description;
    if (action === 'start' && replace) body.replace = true;
    const timer = action === 'start' ? await client.post<UnassignedTimer>('/time/unassigned-timer/start', body)
      : action === 'pause' ? await client.post<UnassignedTimer>('/time/unassigned-timer/pause', body)
        : await client.post<UnassignedTimer>('/time/unassigned-timer/resume', body);
    return { content: [{ type: 'text', text: `Timer without a ticket ${action === 'pause' ? 'paused' : 'running'} (started ${timer.startedAt}).` }], structuredContent: { timer } };
  };
}
