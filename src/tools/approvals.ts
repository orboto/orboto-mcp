/**
 * ORB-1223 - approval / sign-off gate tools.
 *
 *   - orboto_list_approvals   - list a ticket's approval / sign-off requests.
 *   - orboto_approval_decide  - cast an approve/reject vote on a pending request.
 *
 * Policy configuration stays out of the MCP surface (admin config, like the
 * other project-settings surfaces the agent tools deliberately don't expose).
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { type OrbotoClient } from '../orboto-client.js';
import { resolveTicketByKey, type TicketRow } from './shared.js';

interface ApprovalRequestSummary {
  id: string;
  toStatusName: string;
  policyName: string;
  mode: string;
  status: string;
  requiredApprovals: number;
  currentStep: number;
  approveCount: number;
  rejectCount: number;
  requestedBy: string | null;
  canApprove?: boolean;
  approverRemoved?: boolean;
  votes: Array<{ voterId: string | null; voterRemoved?: boolean; decision: string; comment: string | null }>;
}

function fmt(r: ApprovalRequestSummary): string {
  return `  ${r.id} → "${r.toStatusName}" [${r.status}] ${r.approveCount}/${r.requiredApprovals} approvals (${r.policyName})${r.canApprove ? ' - you can vote' : ''}${r.approverRemoved ? ' - blocked: an approver of the policy was removed or it has none left, someone who manages approvals must replace, delete or add a step' : ''}`;
}

export const listApprovalsToolConfig = {
  title: 'List sign-off requests',
  description:
    'List a ticket\'s sign-off requests, the gates on status transitions. Shows each request\'s target status, mode, approval progress, and whether YOU can vote on it right now. Use this before `orboto_approval_decide`.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

export function makeListApprovalsHandler(client: OrbotoClient) {
  return async ({ ticketKey }: { ticketKey: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey) as TicketRow;
    const rows = await client.get<ApprovalRequestSummary[]>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}/approval-requests`,
    );
    const text = rows.length === 0
      ? `No approval requests on [${ticket.ticketKey}].`
      : `Approval requests on [${ticket.ticketKey}]:\n${rows.map(fmt).join('\n')}`;
    return { content: [{ type: 'text', text }], structuredContent: { ticketKey: ticket.ticketKey, requests: rows } };
  };
}

export const approvalDecideToolConfig = {
  title: 'Decide a sign-off',
  description:
    'Approve or reject a pending sign-off request. You must be an eligible approver (a policy role, a named user, or a RACI role on the ticket) - otherwise the API returns 403; while the policy lost an approver or has no step it returns 409 approver_removed (nobody can approve until it changes). A single reject resolves the request; enough approvals unblock the transition (the requester then re-applies the status move). If the ticket has several pending requests, pass `requestId`.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    decision: z.enum(['approve', 'reject']),
    comment: z.string().optional().describe('Recorded on the vote and sent to the requester.'),
    requestId: z.guid().optional().describe('Needed when several requests are pending.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};

export function makeApprovalDecideHandler(client: OrbotoClient) {
  return async ({ ticketKey, decision, comment, requestId }: {
    ticketKey: string; decision: 'approve' | 'reject'; comment?: string; requestId?: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey) as TicketRow;
    const rows = await client.get<ApprovalRequestSummary[]>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}/approval-requests`,
    );
    const pending = rows.filter((r) => r.status === 'pending');
    const target = requestId ? pending.find((r) => r.id === requestId) : pending.find((r) => r.canApprove) ?? pending[0];
    if (!target) {
      throw new Error(`No pending approval request to decide on [${ticket.ticketKey}]${requestId ? ` (requestId ${requestId} not pending)` : ''}.`);
    }
    const updated = await client.post<ApprovalRequestSummary>(
      `/projects/${ticket.projectId}/approval-requests/${target.id}/decision`,
      { decision, comment: comment ?? null },
    );
    return {
      content: [{
        type: 'text',
        text: `Recorded ${decision} on request for "${updated.toStatusName}" - now ${updated.status} (${updated.approveCount}/${updated.requiredApprovals}).`,
      }],
      structuredContent: { ticketKey: ticket.ticketKey, request: updated },
    };
  };
}
