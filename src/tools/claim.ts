/**
 * ORB-799 - composite ticket-lifecycle tools.
 *
 * @see ORB-179, ORB-181
 */
import { specGateFailure } from './spec-schemas.js';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import { mcpInstanceToken, resolveTicketByKey, type TicketRow } from './shared.js';

interface UserRow {
  id: string;
  email: string;
  fullName: string | null;
  isBot?: boolean;
}

interface ActiveTimer {
  id: string;
  userId: string;
  ticketId: string;
  ticketTitle?: string;
  startedAt: string;
  leaseId?: string | null;
}

interface TicketWithAssignees extends Omit<TicketRow, 'assignees'> {
  assignees?: Array<{ id?: string; userId?: string; email: string; fullName: string }>;
}

const CATEGORY_TO_LEGACY = {
  todo: 'TODO',
  in_progress: 'IN_PROGRESS',
  in_review: 'IN_REVIEW',
  done: 'DONE',
  wont_fix: 'WONT_FIX',
} as const;

/** ORB-3454 - the text of a 409 errors.projects.wip_limit_reached: the project is at its WIP limit, with the tickets In Progress and the oldest untouched ones. */
export function wipRefusal(body: string): string | undefined {
  let b: { errorKey?: string; error?: string } | null;
  try { b = JSON.parse(body); } catch { return undefined; }
  return b?.errorKey === 'errors.projects.wip_limit_reached' ? b.error ?? 'The project is at its WIP limit.' : undefined;
}

export const claimToolConfig = {
  title: 'Claim a ticket',
  description:
    'Assign yourself and move to in_progress in one server transaction (POST /projects/:projectId/tickets/:id/claim), then start a timer. Repeated claims recheck the specification gate. Worker bots need ready, or override=true with a reason; enabled epics are blocked. sole removes the other assignees in the same transaction. A refusal changes nothing (no assignment, RACI role, status or lease); at the project WIP limit the answer names the tickets occupying a slot. force permits reopening done tickets. noTimer skips time tracking. On human accounts a different active timer is stopped first and its elapsed time booked to that ticket. Agent claims open one lease timer per ticket, accruing side by side. agentSessionToken defaults to this connection. The server attributes the timer to the session of this connection only (ORB-2550): a token that is not its own is refused 403, a session another harness process owns 409.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    override: z.boolean().optional().describe('Spec override; needs reason.'),
    reason: z.string().trim().min(1).max(2000).optional(),
    sole: z.boolean().optional().describe('Unassign others after move.'),
    force: z.boolean().optional().describe('Reopen done.'),
    noTimer: z.boolean().optional(),
    agentSessionToken: z.string().optional().describe('Own session only; default this connection\'s.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeClaimHandler(client: OrbotoClient) {
  return async ({ ticketKey, sole, force, override, reason, noTimer, agentSessionToken }: {
    ticketKey: string; override?: boolean; reason?: string; sole?: boolean; force?: boolean; noTimer?: boolean; agentSessionToken?: string;
  }, extra?: { sessionId?: string }): Promise<CallToolResult> => {
    const me = await client.get<UserRow>('/users/me');
    const current = await resolveTicketByKey(client, ticketKey) as TicketWithAssignees;
    const alreadyAssigned = (current.assignees ?? []).some((a) => (a.userId ?? a.id) === me.id);
    const currentCategory = current.statusCategory;

    if (currentCategory === 'done' && !force) {
      throw new Error(
        `Refusing to claim [${current.ticketKey}]: status is "done". Pass force=true to reopen + claim.`,
      );
    }

    let finalTicket: TicketWithAssignees;
    try {
      finalTicket = await client.post<TicketWithAssignees>(`/projects/${current.projectId}/tickets/${current.id}/claim`, { sole, force, override, reason });
    } catch (error) {
      const gate = error instanceof OrbotoApiError && error.status === 409 ? specGateFailure(error.body) : undefined;
      if (gate) return gate;
      const wip = error instanceof OrbotoApiError && error.status === 409 ? wipRefusal(error.body) : undefined;
      if (wip !== undefined) return { isError: true, content: [{ type: 'text', text: `Not claimed [${current.ticketKey}]: ${wip} Nothing changed.` }] };
      throw error;
    }

    let timerStarted = false;
    let timerWarning: string | null = null;
    const effectiveToken = agentSessionToken ?? (me.isBot ? mcpInstanceToken(undefined, extra) : undefined);
    if (!noTimer) {
      try {
        if (effectiveToken) {
          await client.post('/time/timer/start', { ticketId: current.id, agentSessionToken: effectiveToken, lease: true, claim: true });
          timerStarted = true;
        } else {
          const active = await client.get<ActiveTimer | null>('/time/timer').catch(() => null);
          if (active && active.ticketId === current.id) {
            timerStarted = true;
          } else {
            const replace = !!active && !!active.ticketId && !active.leaseId;
            await client.post('/time/timer/start', { ticketId: current.id, lease: true, claim: true, ...(replace ? { replace: true } : {}) });
            timerStarted = true;
          }
        }
      } catch (err) {
        if (err instanceof OrbotoApiError && err.status === 409 && err.body.includes('errors.time.claim_not_held')) {
          timerWarning = 'The claim was taken from you before the timer started; no timer started on this ticket, and a timer on another ticket keeps running.';
        } else if (err instanceof OrbotoApiError && err.status === 409) {
          timerWarning = err.body.includes('errors.time.unassigned_timer_running')
            ? 'Your timer without a ticket is running; could not start one here. Stop it with orboto_unassigned_timer (action stop) first.'
            : 'A timer is already running on another ticket; could not start one here. Run `orboto_timer_stop` first.';
        } else {
          timerWarning = err instanceof Error ? err.message : String(err);
        }
      }
    }

    const noop =
      alreadyAssigned &&
      currentCategory === 'in_progress' &&
      !sole &&
      (noTimer || timerStarted);

    const lines = [
      `Claimed [${finalTicket.ticketKey}] ${finalTicket.title}`,
      `  status: ${finalTicket.statusName ?? finalTicket.status}`,
      noTimer ? '  timer: skipped (noTimer=true)' : `  timer: ${timerStarted ? 'started' : 'not started'}`,
      timerWarning ? `  warning: ${timerWarning}` : null,
      noop ? '  (no-op - already claimed + in_progress)' : null,
    ].filter((l): l is string => l !== null);

    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        ticketKey: finalTicket.ticketKey,
        status: finalTicket.statusName ?? finalTicket.status,
        statusCategory: finalTicket.statusCategory,
        assignedSelf: true,
        soleTakeover: sole === true,
        timerStarted,
        timerWarning,
        noop,
      },
    };
  };
}

export const unclaimToolConfig = {
  title: 'Unclaim a ticket',
  description:
    'Inverse of `orboto_claim`: unassign yourself and move the ticket back to `todo`. Idempotent - if the caller wasn\'t an assignee, the unassign step is a no-op and the status move still happens. Ends your claim timer on the ticket and books it.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeUnclaimHandler(client: OrbotoClient) {
  return async ({ ticketKey }: { ticketKey: string }): Promise<CallToolResult> => {
    const me = await client.get<UserRow>('/users/me');
    const ticket = await resolveTicketByKey(client, ticketKey) as TicketWithAssignees;
    let alreadyUnassigned = false;
    try {
      await client.delete(`/projects/${ticket.projectId}/tickets/${ticket.id}/assignees/${me.id}`);
    } catch (err) {
      if (err instanceof OrbotoApiError && err.status === 404) {
        alreadyUnassigned = true;
      } else {
        throw err;
      }
    }
    const updated = await client.patch<TicketWithAssignees>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}`,
      { status: CATEGORY_TO_LEGACY.todo },
    );
    return {
      content: [{
        type: 'text',
        text: `Unclaimed [${updated.ticketKey}] - moved to ${updated.statusName ?? updated.status}${alreadyUnassigned ? ' (was not assigned)' : ''}.`,
      }],
      structuredContent: {
        ticketKey: updated.ticketKey,
        status: updated.statusName ?? updated.status,
        statusCategory: updated.statusCategory,
        alreadyUnassigned,
      },
    };
  };
}
