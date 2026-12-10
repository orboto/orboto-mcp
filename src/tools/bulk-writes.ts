/**
 * ORB-799 - bulk-* writes.
 *
 * @see ORB-1, ORB-2
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import { resolveTicketByKey, noTimeBody, runDoneGate, blockersHintOfBody, closeTarget, duplicateNeedsOriginal, CLOSE_RESOLUTIONS, type CloseResolution, type CloseTarget, type TicketRow } from './shared.js';
import { isAlreadyAssigned, TicketTypeSchema } from './spec-schemas.js';

const STATUS_CATEGORIES = ['todo', 'in_progress', 'in_review', 'done', 'wont_fix'] as const;
type StatusCategory = (typeof STATUS_CATEGORIES)[number];

const CATEGORY_TO_LEGACY: Record<StatusCategory, string> = {
  todo: 'TODO',
  in_progress: 'IN_PROGRESS',
  in_review: 'IN_REVIEW',
  done: 'DONE',
  wont_fix: 'WONT_FIX',
};

interface MemberRow { userId: string; user: { email: string } }

const TICKET_KEY_ARRAY = z.array(z.string().min(3)).min(1).max(200).optional();
/** ORB-2054 - the target set can be an OQL query instead of a key list. */
const QUERY_SOURCE = z.string().min(1).max(8000).optional()
  .describe('OQL, not keys; max 200.');
const QUERY_PROJECT = z.string().optional()
  .describe('For `query`.');
/** Matches per call the MCP loop will process; above that the server-side bulk route is the right tool. */
export const BULK_QUERY_MAX = 200;

/** Resolve `query` to ticket keys through POST /query, paging until the cap. */
export async function resolveQueryKeys(client: OrbotoClient, query: string, projectKey?: string): Promise<string[]> {
  const oql = projectKey ? `project = ${projectKey} AND (${query})` : query;
  const keys: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await client.post<{ items: Array<{ ticketKey?: string; id: string }>; nextCursor: string | null }>('/query', {
      oql, syntax: 'oql', limit: 100, ...(cursor ? { cursor } : {}),
    });
    for (const t of page.items) keys.push(t.ticketKey ?? t.id);
    if (keys.length > BULK_QUERY_MAX) {
      throw new Error(`The query matches more than ${BULK_QUERY_MAX} tickets - narrow it, or call POST /projects/{id}/tickets/bulk with \`query\` (dryRun first) for a server-side run.`);
    }
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  if (keys.length === 0) throw new Error('The query matched no tickets.');
  return keys;
}

interface TargetInput { ticketKeys?: string[]; query?: string; projectKey?: string }

/** One of ticketKeys / query, resolved to the key list the loops iterate. */
async function targetKeys(client: OrbotoClient, input: TargetInput): Promise<string[]> {
  if ((input.ticketKeys ? 1 : 0) + (input.query ? 1 : 0) !== 1) {
    throw new Error('Give exactly one of ticketKeys or query.');
  }
  return input.query ? resolveQueryKeys(client, input.query, input.projectKey) : (input.ticketKeys as string[]);
}

interface BulkOutcome {
  successful: string[];
  failed: Array<{ ticketKey: string; error: string }>;
  skipped: string[];
  dryRun: boolean;
}

function emptyOutcome(dryRun: boolean): BulkOutcome {
  return { successful: [], failed: [], skipped: [], dryRun };
}

function bulkResult(action: string, outcome: BulkOutcome): CallToolResult {
  const lines = [
    `${outcome.dryRun ? '[dry-run] ' : ''}${action} - ${outcome.successful.length} ok, ${outcome.failed.length} failed${outcome.skipped.length ? `, ${outcome.skipped.length} skipped` : ''}.`,
  ];
  if (outcome.failed.length > 0) {
    lines.push('');
    lines.push('Failed:');
    for (const f of outcome.failed) lines.push(`  - ${f.ticketKey}: ${f.error}`);
  }
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: outcome as unknown as Record<string, unknown>,
  };
}

function errMessage(err: unknown): string {
  if (err instanceof OrbotoApiError) {
    if (err.status === 403) return 'Forbidden - caller lacks permission on this ticket.';
    if (err.status === 404) return 'Not found.';
    const blockers = blockersHintOfBody(err.body);
    if (blockers) return `HTTP ${err.status}: ${((JSON.parse(err.body) as { error?: string }).error ?? 'blocked').slice(0, 400)}${blockers}`;
    return `HTTP ${err.status}: ${err.body || '(empty body)'}`;
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** Resolve N keys to N TicketRows. On any failure, record the ticketKey
 *  + error in `failed` and continue; downstream loops skip those. */
async function resolveBatch(
  client: OrbotoClient,
  ticketKeys: string[],
  outcome: BulkOutcome,
): Promise<Map<string, TicketRow>> {
  const resolved = new Map<string, TicketRow>();
  for (const k of ticketKeys) {
    try {
      const t = await resolveTicketByKey(client, k);
      resolved.set(k, t);
    } catch (err) {
      outcome.failed.push({ ticketKey: k, error: errMessage(err) });
    }
  }
  return resolved;
}

export const bulkPatchTicketsToolConfig = {
  title: 'Patch many tickets',
  description:
    'PATCH every ticket in `ticketKeys` or `query` with the same `patch` body. The patch shape mirrors `orboto_update_ticket`: title, description, type, priority, dueDate, startDate, isPrivate, estimate, estimatedTimeMinutes. To move many tickets between status categories, use `orboto_bulk_move_tickets` instead. Returns `{successful, failed, skipped, dryRun}` so the caller can branch on partial failures.',
  inputSchema: z.object({
    ticketKeys: TICKET_KEY_ARRAY,
    query: QUERY_SOURCE,
    projectKey: QUERY_PROJECT,
    patch: z.object({
      title: z.string().min(1).max(255).optional(),
      description: z.string().optional(),
      type: TicketTypeSchema.optional(),
      priority: z.enum(['blocker', 'high', 'normal', 'low', 'trivial']).optional(),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      isPrivate: z.boolean().optional(),
      estimatedTimeMinutes: z.number().int().nonnegative().optional(),
      estimate: z.string().optional(),
    }).refine((p) => Object.keys(p).length > 0, { message: 'patch must include at least one field' }),
    dryRun: z.boolean().optional().describe('Check access to every ticket without patching.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
};

export function makeBulkPatchTicketsHandler(client: OrbotoClient) {
  return async ({ ticketKeys, query, projectKey, patch, dryRun }: {
    ticketKeys?: string[];
    query?: string;
    projectKey?: string;
    patch: Record<string, unknown>;
    dryRun?: boolean;
  }): Promise<CallToolResult> => {
    const outcome = emptyOutcome(dryRun === true);
    const resolved = await resolveBatch(client, await targetKeys(client, { ticketKeys, query, projectKey }), outcome);
    for (const [k, t] of resolved) {
      if (dryRun) { outcome.skipped.push(k); continue; }
      try {
        await client.patch(`/projects/${t.projectId}/tickets/${t.id}`, patch);
        outcome.successful.push(k);
      } catch (err) {
        outcome.failed.push({ ticketKey: k, error: errMessage(err) });
      }
    }
    return bulkResult(`bulk_patch (${Object.keys(patch).join(',')})`, outcome);
  };
}

export const bulkMoveTicketsToolConfig = {
  title: 'Move many tickets',
  description:
    'Move every ticket in `ticketKeys` (or `query` selects) to the same status category (todo/in_progress/in_review/done/wont_fix), each onto its project\'s first status with that category. A move to in_review, done or wont_fix stops your own timer on the ticket; `keepTimer` keeps it. An agent account moves into done only with booked time or `noTime`, the reason there is none (ORB-3101). Returns the per-ticket outcome.',
  inputSchema: z.object({
    ticketKeys: TICKET_KEY_ARRAY,
    query: QUERY_SOURCE,
    projectKey: QUERY_PROJECT,
    statusCategory: z.enum(STATUS_CATEGORIES),
    keepTimer: z.boolean().optional(),
    noTime: z.string().optional(),
    dryRun: z.boolean().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeBulkMoveTicketsHandler(client: OrbotoClient) {
  return async ({ ticketKeys, query, projectKey, statusCategory, keepTimer, noTime, dryRun }: {
    ticketKeys?: string[];
    query?: string;
    projectKey?: string; statusCategory: StatusCategory; keepTimer?: boolean; noTime?: string; dryRun?: boolean;
  }): Promise<CallToolResult> => {
    const outcome = emptyOutcome(dryRun === true);
    const resolved = await resolveBatch(client, await targetKeys(client, { ticketKeys, query, projectKey }), outcome);
    const legacy = CATEGORY_TO_LEGACY[statusCategory];
    for (const [k, t] of resolved) {
      if (dryRun) { outcome.skipped.push(k); continue; }
      try {
        await client.patch(`/projects/${t.projectId}/tickets/${t.id}`, { status: legacy, ...(keepTimer ? { keepTimer: true } : {}), ...noTimeBody(noTime) });
        outcome.successful.push(k);
      } catch (err) {
        outcome.failed.push({ ticketKey: k, error: errMessage(err) });
      }
    }
    return bulkResult(`bulk_move → ${statusCategory}`, outcome);
  };
}

export const bulkCloseTicketsToolConfig = {
  title: 'Close many tickets',
  description:
    'Close every matching ticket, optionally with a shared `comment`; `resolution` done (default) or wont_fix as on `orboto_close_ticket` (ORB-3340); duplicate is refused here, since each duplicate names its own original (`orboto_close_ticket` `duplicateOf`, ORB-3516). Mirrors `orboto.mjs bulk-close`. The close gate runs before the comment, so a refused close posts none. Each close stops your own timer and work sessions on the ticket (ORB-2687); `keepTimer` keeps them. An agent account closes only with booked time or `noTime`, the reason there is none (ORB-3101).',
  inputSchema: z.object({
    ticketKeys: TICKET_KEY_ARRAY,
    query: QUERY_SOURCE,
    projectKey: QUERY_PROJECT,
    comment: z.string().optional(),
    keepTimer: z.boolean().optional(),
    noTime: z.string().optional(),
    resolution: z.enum(CLOSE_RESOLUTIONS).optional(),
    dryRun: z.boolean().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
};

export function makeBulkCloseTicketsHandler(client: OrbotoClient) {
  return async ({ ticketKeys, query, projectKey, comment, keepTimer, noTime, resolution, dryRun }: {
    ticketKeys?: string[];
    query?: string;
    projectKey?: string; comment?: string; keepTimer?: boolean; noTime?: string; resolution?: CloseResolution; dryRun?: boolean;
  }): Promise<CallToolResult> => {
    if (resolution === 'duplicate') return duplicateNeedsOriginal('orboto_bulk_close_tickets');
    const outcome = emptyOutcome(dryRun === true);
    const resolved = await resolveBatch(client, await targetKeys(client, { ticketKeys, query, projectKey }), outcome);
    const targets = new Map<string, Promise<CloseTarget>>();
    for (const [k, t] of resolved) {
      if (dryRun) { outcome.skipped.push(k); continue; }
      try {
        if (!targets.has(t.projectId)) targets.set(t.projectId, closeTarget(client, t.projectId, resolution));
        const target = await targets.get(t.projectId)!;
        if (comment) {
          await runDoneGate(client, t, { ...(keepTimer ? { keepTimer: true } : {}), ...noTimeBody(noTime) }, target);
          await client.post(`/tickets/${t.id}/comments`, { content: comment });
        }
        await client.patch(`/projects/${t.projectId}/tickets/${t.id}`, { ...target, ...(keepTimer ? { keepTimer: true } : {}), ...noTimeBody(noTime) });
        outcome.successful.push(k);
      } catch (err) {
        outcome.failed.push({ ticketKey: k, error: errMessage(err) });
      }
    }
    return bulkResult(comment ? 'bulk_close + comment' : 'bulk_close', outcome);
  };
}

export const bulkCommentTicketsToolConfig = {
  title: 'Comment on many tickets',
  description:
    'Append the same comment to every ticket in `ticketKeys` or `query`. Useful for "I am back-propagating decision X to all affected tickets" workflows. `isInternal=true` hides from external/guest users.',
  inputSchema: z.object({
    ticketKeys: TICKET_KEY_ARRAY,
    query: QUERY_SOURCE,
    projectKey: QUERY_PROJECT,
    text: z.string().min(1),
    isInternal: z.boolean().optional(),
    dryRun: z.boolean().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};

export function makeBulkCommentTicketsHandler(client: OrbotoClient) {
  return async ({ ticketKeys, query, projectKey, text, isInternal, dryRun }: {
    ticketKeys?: string[];
    query?: string;
    projectKey?: string; text: string; isInternal?: boolean; dryRun?: boolean;
  }): Promise<CallToolResult> => {
    const outcome = emptyOutcome(dryRun === true);
    const resolved = await resolveBatch(client, await targetKeys(client, { ticketKeys, query, projectKey }), outcome);
    for (const [k, t] of resolved) {
      if (dryRun) { outcome.skipped.push(k); continue; }
      try {
        await client.post(`/tickets/${t.id}/comments`, {
          content: text,
          isInternal: isInternal ?? false,
        });
        outcome.successful.push(k);
      } catch (err) {
        outcome.failed.push({ ticketKey: k, error: errMessage(err) });
      }
    }
    return bulkResult('bulk_comment', outcome);
  };
}

/** Resolve email → userId once per project. The bulk operation may
 *  touch tickets across multiple projects; we memoize the lookup so we
 *  don't refetch the members list for every ticket. */
async function makeAssigneeResolver(client: OrbotoClient, email: string) {
  const cache = new Map<string, string>();
  return async (projectId: string): Promise<string> => {
    const cached = cache.get(projectId);
    if (cached) return cached;
    const members = await client.get<MemberRow[]>(`/projects/${projectId}/members`);
    const m = members.find((x) => x.user.email.toLowerCase() === email.toLowerCase());
    if (!m) throw new Error(`No project member with email "${email}" in this project.`);
    cache.set(projectId, m.userId);
    return m.userId;
  };
}

export const bulkAssignTicketsToolConfig = {
  title: 'Bulk assign',
  description:
    'Add `assigneeEmail` as assignee on every ticket in `ticketKeys` or `query`. Multi-assignee: this adds, never replaces. Idempotent: a 409 (already assigned) counts as success.',
  inputSchema: z.object({
    ticketKeys: TICKET_KEY_ARRAY,
    query: QUERY_SOURCE,
    projectKey: QUERY_PROJECT,
    assigneeEmail: z.string().email(),
    dryRun: z.boolean().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeBulkAssignTicketsHandler(client: OrbotoClient) {
  return async ({ ticketKeys, query, projectKey, assigneeEmail, dryRun }: {
    ticketKeys?: string[];
    query?: string;
    projectKey?: string; assigneeEmail: string; dryRun?: boolean;
  }): Promise<CallToolResult> => {
    const outcome = emptyOutcome(dryRun === true);
    const resolved = await resolveBatch(client, await targetKeys(client, { ticketKeys, query, projectKey }), outcome);
    const resolveAssignee = await makeAssigneeResolver(client, assigneeEmail);
    for (const [k, t] of resolved) {
      if (dryRun) { outcome.skipped.push(k); continue; }
      try {
        const userId = await resolveAssignee(t.projectId);
        try {
          await client.post(`/projects/${t.projectId}/tickets/${t.id}/assignees/${userId}`, {});
        } catch (err) {
          if (err instanceof OrbotoApiError && err.status === 409 && isAlreadyAssigned(err.body)) {
            outcome.successful.push(k);
            continue;
          }
          throw err;
        }
        outcome.successful.push(k);
      } catch (err) {
        outcome.failed.push({ ticketKey: k, error: errMessage(err) });
      }
    }
    return bulkResult(`bulk_assign ${assigneeEmail}`, outcome);
  };
}

export const bulkUnassignTicketsToolConfig = {
  title: 'Bulk unassign',
  description:
    'Remove `assigneeEmail` from every ticket in `ticketKeys` or `query`. Idempotent: a 404 (was not assigned) counts as success.',
  inputSchema: z.object({
    ticketKeys: TICKET_KEY_ARRAY,
    query: QUERY_SOURCE,
    projectKey: QUERY_PROJECT,
    assigneeEmail: z.string().email(),
    dryRun: z.boolean().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeBulkUnassignTicketsHandler(client: OrbotoClient) {
  return async ({ ticketKeys, query, projectKey, assigneeEmail, dryRun }: {
    ticketKeys?: string[];
    query?: string;
    projectKey?: string; assigneeEmail: string; dryRun?: boolean;
  }): Promise<CallToolResult> => {
    const outcome = emptyOutcome(dryRun === true);
    const resolved = await resolveBatch(client, await targetKeys(client, { ticketKeys, query, projectKey }), outcome);
    const resolveAssignee = await makeAssigneeResolver(client, assigneeEmail);
    for (const [k, t] of resolved) {
      if (dryRun) { outcome.skipped.push(k); continue; }
      try {
        const userId = await resolveAssignee(t.projectId);
        try {
          await client.delete(`/projects/${t.projectId}/tickets/${t.id}/assignees/${userId}`);
        } catch (err) {
          if (err instanceof OrbotoApiError && err.status === 404) {
            outcome.successful.push(k);
            continue;
          }
          throw err;
        }
        outcome.successful.push(k);
      } catch (err) {
        outcome.failed.push({ ticketKey: k, error: errMessage(err) });
      }
    }
    return bulkResult(`bulk_unassign ${assigneeEmail}`, outcome);
  };
}
