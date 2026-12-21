/**
 * ORB-1727 - `orboto_messages`: fetch + ack the caller's agent inbox.
 *
 * The store-and-forward half of agent messaging (epic ORB-1726): send via
 * `orboto_agent_notify` (which now persists a durable inbox row), receive
 * HERE. While mail is pending, every tool response carries a one-line
 * pointer to this tool (appended centrally in with-metrics.ts from the
 * api's `x-orboto-agent-mail` response header - no polling anywhere).
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OrbotoClient } from '../orboto-client.js';
import { makeAgentMessageWorkHandler } from './agent-message-work.js';
import { mcpInstanceToken } from './shared.js';
import { printableJson } from './printable-text.js';
import { TRANSLATE_LOCALE_PATTERN, translateMessages } from './agent-messages-translate.js';

interface Party { userId: string; email: string; sessionId: string | null; role: string | null; label: string }
const PartySchema = z.object({ userId: z.string(), email: z.string(), sessionId: z.string().nullable(), role: z.string().nullable(), label: z.string() });

interface AgentMessage {
  id: string;
  fromUserId: string;
  toUserId: string;
  fromSessionId: string | null;
  toSessionId: string | null;
  from: Party;
  to: Party;
  kind: string;
  subject: string;
  payload: Record<string, unknown> | null;
  threadId: string | null;
  projectKey: string | null;
  createdAt: string;
  deliveredAt: string | null;
  readAt: string | null;
  dismissed: { reason: string; note: string | null; duplicateOf: string | null; createdAt: string; coveredBy?: string; inheritedFrom?: string } | null;
  excerpt?: string;
  excerptChars?: number;
  payloadChars?: number;
  own?: boolean;
  repeatCount?: number;
  lastRepeatedAt?: string | null;
  reminderCount?: number;
  priority?: 'normal' | 'urgent';
  escalationStep?: number;
}

const ESCALATED = ['', 'escalated: mail and channels', 'escalated: deputy'];

/** ORB-2563 - `[urgent]`, `sent N times` and `reminder N` next to a message, the same words the CLI prints; ORB-2564 - the ladder step it reached; ORB-2702 - a collapsed comment entry counts its comments. */
export function repeatMarks(m: Pick<AgentMessage, 'repeatCount' | 'reminderCount' | 'priority' | 'escalationStep'> & Partial<Pick<AgentMessage, 'subject' | 'lastRepeatedAt'>>): string {
  const comments = m.subject?.startsWith('comment:') && m.repeatCount && m.repeatCount > 1;
  const marks = [
    m.priority === 'urgent' ? 'urgent' : '',
    comments ? `${m.repeatCount} comments${m.lastRepeatedAt ? `, last ${m.lastRepeatedAt}` : ''}` : m.repeatCount && m.repeatCount > 1 ? `sent ${m.repeatCount} times` : '',
    m.reminderCount ? `reminder ${m.reminderCount}` : '',
    ESCALATED[m.escalationStep ?? 0] ?? '',
  ].filter(Boolean);
  return marks.length ? ` [${marks.join(', ')}]` : '';
}

interface InboxCounts { unread: number; olderThan7Days: number }

/** ORB-2684 - what the session's inbox holds, as GET /v1/agent/messages reports it. */
interface InboxView { view: string; projectKeys: string[]; hint: string | null }

/** ORB-2684 - the line a session without declared keys reads under its inbox; nothing for a declared or explicit view. */
export function inboxViewLine(inbox: InboxView | undefined): string | null {
  if (!inbox?.hint) return null;
  const holds = inbox.view === 'checkout' && inbox.projectKeys.length ? `mail addressed to it, broadcasts and mail of ${inbox.projectKeys.join(', ')} (its checkout)` : 'mail addressed to it and broadcasts';
  return `Inbox view: ${inbox.view} - this session lists ${holds}. ${inbox.hint}`;
}

interface DismissInput { ids: string[]; reason: 'not_mine' | 'obsolete' | 'duplicate'; note?: string; duplicateOf?: string }

/** ORB-2548 - the compact page an MCP inbox read returns by default, sized so it fits the 4,000-character budget. */
export const COMPACT_PAGE_LIMIT = 4;

const UNREGISTERED_INBOX_HINT = 'Not registered: only account mail is listed. Register with orboto_session_start to see the mail addressed to your session.';

export const agentMessagesToolConfig = {
  title: 'Agent inbox',
  description: 'Your inbox as THIS session sees it. It holds mail to this session, account mail inside your declared scope, broadcasts; sibling-session mail and own sends stay out (includeOwnSends lists your sends with recipient session, delivered/read state, thread), all:true is the account view in full (ORB-2136). Default: the newest 4 unread, newest first, a header plus 300 payload characters each, then `N unread, M older than 7 days`; limit, since (ISO time or message id) and project (key or UUID, unscoped mail included) narrow it. Server-side filters (ORB-2548): direction sent (only your sends, any read state), threadId (that message and its answers), kind; nextCursor continues the page (cursor). Before orboto_session_start only account mail is listed; register to see mail addressed to your session (ORB-2347). messageWork carries durable work ownership (mutation schema: orboto_api_search) - claim before executing. ackIds (message ids) acks: it completes an unclaimed request; claimed work with open steps is refused until messageWork completes or blocks it. dismiss: not_mine hides it here and tells the sender, obsolete/duplicate close it for the account (note or duplicateOf required; an account ticket-ready only hides, older ones too, and for same-scope successors (7 days); orboto messages --bulk dismiss from a session does the same, ORB-3601). Never leave mail you read and judged. Reply via orboto_agent_notify with threadId (toSessionRef = from.sessionId). translate (a locale such as de) returns each shown subject and text translated through POST /ai/translate, code, links and ticket keys kept (ORB-3433).',
  inputSchema: z.object({
    messageWork: z.record(z.string(), z.unknown()).optional()
      .describe('Work envelope {messageId, mutation, cursor, limit, openOnly}.'),
    all: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).optional(),
    since: z.string().optional(),
    project: z.string().min(1).max(64).optional(),
    includeOwnSends: z.boolean().default(false),
    direction: z.enum(['received', 'sent']).optional(),
    threadId: z.guid().optional(),
    kind: z.enum(['request', 'error', 'info', 'complete']).optional(),
    cursor: z.string().max(500).optional(),
    translate: z.string().min(2).max(8).optional(),
    ackIds: z.array(z.guid()).max(200).optional(),
    dismiss: z.object({
      ids: z.array(z.guid()).min(1).max(200),
      reason: z.enum(['not_mine', 'obsolete', 'duplicate']),
      note: z.string().max(500).optional(),
      duplicateOf: z.guid().optional(),
    }).optional(),
  }).shape,
  outputSchema: z.object({
    work: z.record(z.string(), z.unknown()).optional(),
    sessionId: z.string().nullable().optional(),
    messages: z.array(z.object({
      id: z.string(),
      fromUserId: z.string(),
      from: PartySchema,
      to: PartySchema,
      kind: z.string(),
      subject: z.string(),
      payload: z.record(z.string(), z.unknown()).nullable(),
      threadId: z.string().nullable(),
      projectKey: z.string().nullable(),
      createdAt: z.string(),
      deliveredAt: z.string().nullable().optional(),
      readAt: z.string().nullable(),
      own: z.boolean().optional(),
      dismissed: z.object({
        reason: z.string(), note: z.string().nullable(), duplicateOf: z.string().nullable(), createdAt: z.string(),
        coveredBy: z.string().optional(), inheritedFrom: z.string().optional(),
      }).nullable(),
    })),
    acked: z.number().int(),
    dismissed: z.number().int().optional(),
    closed: z.number().int().optional(),
    nextCursor: z.string().nullable().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
};

/** ORB-2502 - the compact view: the header, the first 300 payload characters indented, and how much was left out. */
function compactLines(m: AgentMessage, header: string): string[] {
  const excerpt = m.excerpt ?? '';
  const rest = (m.payloadChars ?? 0) - (m.excerptChars ?? Array.from(excerpt).length);
  return [
    header,
    ...(excerpt ? excerpt.replace(/\n+$/, '').split('\n').map((line) => `  ${line}`) : []),
    ...(rest > 0 ? [`  ... ${rest} more characters (all:true prints everything)`] : []),
  ];
}

/** ORB-2547 - an own send's state at the recipient. */
function sentState(m: AgentMessage): string {
  if (m.readAt) return `read ${m.readAt}`;
  return m.deliveredAt ? `delivered ${m.deliveredAt}, unread` : 'not delivered yet';
}

export function makeAgentMessagesHandler(client: OrbotoClient) {
  return async (args: { all?: boolean; limit?: number; since?: string; project?: string; includeOwnSends?: boolean; direction?: 'received' | 'sent'; threadId?: string; kind?: string; cursor?: string; translate?: string; ackIds?: string[]; dismiss?: DismissInput; messageWork?: Parameters<ReturnType<typeof makeAgentMessageWorkHandler>>[0] }, extra?: unknown): Promise<CallToolResult> => {
    if (args.translate !== undefined && !TRANSLATE_LOCALE_PATTERN.test(args.translate)) throw new Error('translate takes a language tag such as de, pt-BR or zh-Hant.');
    if (args.messageWork) {
      if (args.ackIds?.length) throw new Error('Use a separate explicit ACK call.');
      if (args.translate !== undefined) throw new Error('translate reads the inbox list; call it without messageWork.');
      const result = await makeAgentMessageWorkHandler(client)(args.messageWork, extra as { sessionId?: string } | undefined);
      return { content: result.content, structuredContent: { messages: [], acked: 0, work: result.structuredContent } };
    }
    let dismissedCount = 0;
    let closedCount = 0;
    let feedbackSent = 0;
    let collapsedClosed = 0;
    if (args.dismiss) {
      const res = await client.post<{ dismissed: number; closed: number; feedbackSent: number; collapsedClosed?: number }>('/v1/agent/messages/dismiss', {
        ...args.dismiss,
        instanceToken: mcpInstanceToken(undefined, extra as { sessionId?: string } | undefined),
      });
      dismissedCount = res.dismissed;
      closedCount = res.closed;
      feedbackSent = res.feedbackSent;
      collapsedClosed += res.collapsedClosed ?? 0;
    }
    let acked = 0;
    let escalationsStopped = 0;
    if (args.ackIds && args.ackIds.length > 0) {
      const res = await client.post<{ acked: number; escalationsStopped?: number; collapsedClosed?: number }>('/v1/agent/messages/ack', { ids: args.ackIds, instanceToken: mcpInstanceToken(undefined, extra as { sessionId?: string } | undefined) });
      acked = res.acked;
      escalationsStopped = res.escalationsStopped ?? 0;
      collapsedClosed += res.collapsedClosed ?? 0;
    }
    const compact = !args.all;
    const q = new URLSearchParams();
    if (args.all) q.set('all', 'true');
    q.set('limit', String(args.limit ?? (compact ? COMPACT_PAGE_LIMIT : 50)));
    if (compact) q.set('compact', 'true');
    if (args.since) q.set('since', args.since);
    if (args.project) q.set('project', args.project);
    if (args.direction) q.set('direction', args.direction);
    if (args.threadId) q.set('threadId', args.threadId);
    if (args.kind) q.set('kind', args.kind);
    if (args.cursor) q.set('cursor', args.cursor);
    const instanceToken = mcpInstanceToken(undefined, extra as { sessionId?: string } | undefined);
    if (args.includeOwnSends) q.set('includeOwn', 'true');
    else if (args.direction !== 'sent') q.set('excludeRef', instanceToken);
    const listed = await client.get<{ messages: AgentMessage[]; sessionId?: string | null; counts?: InboxCounts; nextCursor?: string | null; inbox?: InboxView }>(`/v1/agent/messages?${q.toString()}`, { instanceToken });
    const { sessionId, counts, nextCursor, inbox } = listed;
    const messages = args.translate ? await translateMessages(client, listed.messages, args.translate, compact ? 'excerpt' : 'payload') : listed.messages;
    const header = (m: AgentMessage) => `${m.own ? `[sent] ${sentState(m)} ` : ''}[${m.kind}]${m.projectKey ? ` [${m.projectKey}]` : ''}${repeatMarks(m)} ${m.subject} (from ${m.from?.label ?? m.fromUserId} to ${m.to?.label ?? m.toUserId}, ${m.createdAt}, id ${m.id}${m.threadId ? `, thread ${m.threadId}` : ''})`;
    const lines = messages.length === 0
      ? [acked > 0 ? `Acknowledged ${acked} message(s). Inbox empty.` : 'Inbox empty.']
      : messages.flatMap((m) => (compact ? compactLines(m, header(m)) : [`${header(m)}${m.payload ? ` payload: ${printableJson(m.payload)}` : ''}`]));
    if (messages.length === 0 && args.direction === 'sent') lines[0] = 'Nothing sent matches.';
    if (messages.length > 0) {
      lines.push(`Acknowledge with ackIds once handled; reply via orboto_agent_notify with threadId (toSessionRef = the sender's instance short id reaches that session only).`);
    }
    if (args.translate && messages.length > 0) lines.push(`Subjects and texts translated to ${args.translate} through /ai/translate; call without translate for the original.`);
    if (compact && counts) lines.push(`${counts.unread} unread, ${counts.olderThan7Days} older than 7 days (all, limit N, since)`);
    if (nextCursor) lines.push(`More messages: call again with cursor "${nextCursor}".`);
    if (args.dismiss) {
      lines.unshift(`Dismissed ${dismissedCount} message(s) as ${args.dismiss.reason}${closedCount > 0 ? `, ${closedCount} closed for the account` : ''}${feedbackSent > 0 ? `, ${feedbackSent} sender(s) told about the misroute` : ''}.`);
    }
    if (escalationsStopped > 0) lines.unshift(`Stopped the urgent escalation of ${escalationsStopped} message(s).`);
    if (collapsedClosed > 0) lines.unshift(`Closed ${collapsedClosed} older repeat(s) of the collapsed comment entries with them.`);
    if (sessionId) lines.push(`This session: ${sessionId.slice(0, 8)} (ref ${instanceToken}).`);
    else lines.push(UNREGISTERED_INBOX_HINT);
    const view = inboxViewLine(inbox);
    if (view) lines.push(view);
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        sessionId: sessionId ?? null,
        messages: messages.map((m) => ({
          id: m.id, fromUserId: m.fromUserId, from: m.from, to: m.to, kind: m.kind, subject: m.subject,
          payload: compact ? null : m.payload, threadId: m.threadId, projectKey: m.projectKey ?? null,
          createdAt: m.createdAt, readAt: m.readAt, dismissed: m.dismissed ?? null,
          ...(m.own ? { own: true, deliveredAt: m.deliveredAt ?? null } : {}),
        })),
        acked,
        dismissed: dismissedCount,
        closed: closedCount,
        nextCursor: nextCursor ?? null,
        ...(inbox ? { inbox } : {}),
      },
    };
  };
}
