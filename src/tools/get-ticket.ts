import { specReleaseInfo } from './shared.js';
/**
 * ORB-244 Phase B - `orboto_get_ticket`.
 *
 * @see ORB-272
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import { COMMENT_FULL_COUNT, fetchThread, selectComments, type ShownComment } from './comment-thread.js';
import { duplicateRef, formatDependencySummary, formatDuplicateLines, resolveTicketByKey, workingNowSummary, workingNowText, type TicketDependencySummary, type TicketRow } from './shared.js';

interface TicketSummaryRow {
  id: string;
  ticketKey: string | null;
  title: string;
  status: string;
  statusName?: string;
  statusCategory?: string;
}

/** Matches `CommentSchema` in @orboto/shared-schema. */
interface CommentRow {
  id: string;
  ticketId: string;
  userId: string;
  content: string;
  isInternal: boolean;
  createdAt: string;
  editedAt?: string | null;
  userName?: string | null;
  isAgentWork?: boolean;
}
/** ORB-234 - checklist items can link to another ticket; when they do,
 *  `effectiveCompleted` tracks the linked ticket's status category
 *  automatically ('done' → item checked). `storedCompleted` is the
 *  raw bit on this item's own row. The model wants the effective
 *  value because that's what renders in the UI. */
interface ChecklistItemRow {
  id: string;
  content: string;
  storedCompleted: boolean;
  effectiveCompleted: boolean;
  linkedTicketId: string | null;
  linkedTicketKey: string | null;
  linkedTicketTitle: string | null;
  linkedTicketStatusCategory: string | null;
}
interface ChecklistRow {
  id: string;
  title: string;
  triggersDone: boolean;
  progress: { done: number; total: number };
  items: ChecklistItemRow[];
}
interface GitActivityRow {
  type: string;
  externalId: string;
  title: string;
  authorName: string | null;
  state: string | null;
  createdAt: string;
  url: string | null;
}
/** ORB-1455 - the ticket's attachments, so the agent KNOWS files exist
 *  (and can pull the bytes / view an image via orboto_get_attachment). */
interface AttachmentRow {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt?: string;
  downloadUrl?: string;
}
interface CursorPage<T> { items: T[]; nextCursor: string | null }

export const getTicketToolConfig = {
  title: 'Get a ticket',
  description:
    'A ticket\'s decision card: description, status, priority, milestone, assignees, labels, dates, checklist progress, parent, open dependency edges and COUNTS of what is omitted (`include` opts blocks in). Comments: newest first, 3 newest in full, older shortened; `full` all, `commentId` one. Input: ticket key like "ACME-42".',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    include: z.array(z.enum(['comments', 'git', 'attachments', 'children', 'raci', 'checklistItems'])).max(20)
      .optional()
      .describe('Blocks to inline.'),
    full: z.boolean().optional().describe('Comments in full.'),
    commentId: z.string().optional().describe('One comment (id or prefix).'),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

type IncludeBlock = 'comments' | 'git' | 'attachments' | 'children' | 'raci' | 'checklistItems';

export function makeGetTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey, include, full: fullComments, commentId }: { ticketKey: string; include?: IncludeBlock[]; full?: boolean; commentId?: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const inc = new Set<IncludeBlock>(commentId ? [...(include ?? []), 'comments'] : (include ?? []));

    const parentId = ticket.parentTicketId ?? null;

    const [enriched, parent, childrenPage, attachments, thread, checklists, gitActivity] = await Promise.all([
      client.get<TicketRow>(`/projects/${ticket.projectId}/tickets/${ticket.id}`).catch(swallow404<TicketRow | null>(null)),
      parentId
        ? client.get<TicketSummaryRow>(`/projects/${ticket.projectId}/tickets/${parentId}`).catch(swallow404<TicketSummaryRow | null>(null))
        : Promise.resolve(null),
      client.get<CursorPage<TicketSummaryRow>>(
        `/projects/${ticket.projectId}/tickets?parentTicketId=${ticket.id}&includeClosedMilestones=true&limit=50`,
      ).catch(swallow404<CursorPage<TicketSummaryRow>>({ items: [], nextCursor: null })),
      client.get<AttachmentRow[]>(`/tickets/${ticket.id}/attachments`).catch(swallow404<AttachmentRow[]>([])),
      inc.has('comments') ? fetchThread(client, ticket.id) : Promise.resolve([] as CommentRow[]),
      inc.has('checklistItems')
        ? client.get<ChecklistRow[]>(`/tickets/${ticket.id}/checklists`).catch(swallow404<ChecklistRow[]>([]))
        : Promise.resolve([] as ChecklistRow[]),
      inc.has('git')
        ? client.get<GitActivityRow[]>(`/tickets/${ticket.id}/git-activity`).catch(swallow404<GitActivityRow[]>([]))
        : Promise.resolve([] as GitActivityRow[]),
    ]);

    const selected = selectComments(thread, { full: fullComments, commentId });
    if (selected.error) return { isError: true, content: [{ type: 'text', text: selected.error }] };
    const comments = selected.shown;
    const commentTotal = thread.length;
    const children = childrenPage.items;
    const full = enriched ?? ticket;

    const commentCount = full.commentCount ?? (inc.has('comments') ? commentTotal : 0);
    const gitCount = full.gitActivityCount ?? (inc.has('git') ? gitActivity.length : 0);
    const omitted: string[] = [];
    if (!inc.has('comments') && commentCount > 0) omitted.push(`comments (${commentCount})`);
    if (!inc.has('git') && gitCount > 0) omitted.push(`git (${gitCount})`);
    if (!inc.has('attachments') && attachments.length > 0) omitted.push(`attachments (${attachments.length})`);
    if (!inc.has('children') && children.length > 0) omitted.push(`children (${children.length})`);
    if (!inc.has('checklistItems') && (full.checklistProgress?.total ?? 0) > 0) omitted.push(`checklistItems (${full.checklistProgress!.total})`);
    const includeHint = omitted.length > 0
      ? `Omitted blocks: ${omitted.join(', ')}. Re-call orboto_get_ticket with include: ["comments"|"git"|"attachments"|"children"|"raci"|"checklistItems"] for the ones you need.`
      : undefined;

    return {
      content: [{ type: 'text', text: formatTicket(full, inc, comments, commentTotal, ticketKey, checklists, gitActivity, parent, children, attachments, includeHint) }],
      structuredContent: {
        id: full.id,
        key: full.ticketKey,
        title: full.title,
        status: full.statusName ?? full.status,
        statusCategory: full.statusCategory ?? null,
        milestone: full.milestoneId
          ? { id: full.milestoneId, name: full.milestoneName ?? null }
          : null,
        priority: full.priority,
        type: full.type,
        specState: full.specState ?? 'none',
        ...specReleaseInfo(full),
        deliveryMode: full.deliveryMode ?? 'implementation',
        dueDate: full.dueDate,
        startDate: full.startDate,
        isPrivate: full.isPrivate,
        estimatedTimeMinutes: full.estimatedTimeMinutes,
        loggedMinutes: full.loggedMinutes ?? 0,
        waitingForGitIngestion: full.waitingForGitIngestion ?? false,
        description: full.description ?? null,
        parentTicket: parent ? {
          key: parent.ticketKey,
          title: parent.title,
          status: parent.statusName ?? parent.status,
          statusCategory: parent.statusCategory ?? null,
        } : null,
        childCount: children.length,
        webUrl: full.webUrl ?? null,
        ...(full.sourceSystem || full.sourceKey ? { source: { system: full.sourceSystem ?? null, key: full.sourceKey ?? null, id: full.sourceId ?? null } } : {}),
        blockedBy: {
          openCount: full.blockedByOpenCount ?? 0,
          tickets: (full.blockedByOpen ?? []).map(dependencyEdge),
        },
        blocks: {
          openCount: full.blocksOpenCount ?? 0,
          tickets: (full.blocksOpen ?? []).map(dependencyEdge),
        },
        ...(full.duplicateOf ? { duplicateOf: duplicateRef(full.duplicateOf) } : full.duplicateOfHidden ? { duplicateOfHidden: true } : {}),
        ...((full.duplicatesCount ?? 0) > 0 ? { duplicates: { count: full.duplicatesCount, tickets: (full.duplicates ?? []).map(duplicateRef) } } : {}),
        ...(inc.has('children') ? {
          children: children.map((c) => ({
            key: c.ticketKey,
            title: c.title,
            status: c.statusName ?? c.status,
            statusCategory: c.statusCategory ?? null,
          })),
        } : {}),
        assignees: full.assignees ?? [],
        workingNow: workingNowSummary(full.workingNow),
        ...(inc.has('raci') ? {
          raci: (full.raci ?? []).map((r) => ({ userId: r.userId, fullName: r.fullName, role: r.role })),
        } : {}),
        labels: (full.labels ?? []).map((l) => l.name),
        commentCount,
        gitActivityCount: gitCount,
        attachmentCount: attachments.length,
        checklistProgress: full.checklistProgress ?? { done: 0, total: 0 },
        ...(includeHint ? { includeHint } : {}),
        ...(inc.has('comments') ? {
          comments: comments.map(({ row: c, excerpt, length, rest }) => ({
            id: c.id,
            author: c.userName ?? null,
            body: excerpt,
            bodyLength: length,
            ...(rest > 0 ? { bodyTruncated: true } : {}),
            createdAt: c.createdAt,
            editedAt: c.editedAt ?? null,
            isInternal: c.isInternal,
          })),
          commentTotal,
          commentsHasMore: false,
        } : {}),
        ...(inc.has('checklistItems') ? {
          checklists: checklists.map((cl) => ({
            title: cl.title,
            triggersDone: cl.triggersDone,
            progress: cl.progress,
            items: cl.items.map((i) => ({
              content: i.content,
              done: i.effectiveCompleted,
              linkedTicket: i.linkedTicketKey ? {
                key: i.linkedTicketKey,
                title: i.linkedTicketTitle,
                statusCategory: i.linkedTicketStatusCategory,
              } : null,
            })),
          })),
        } : {}),
        ...(inc.has('git') ? {
          gitActivity: gitActivity.map((g) => ({
            type: g.type,
            state: g.state,
            title: g.title,
            url: g.url,
            author: g.authorName,
            createdAt: g.createdAt,
          })),
        } : {}),
        ...(inc.has('attachments') ? {
          attachments: attachments.map((a) => ({
            id: a.id,
            filename: a.filename,
            contentType: a.contentType,
            sizeBytes: a.sizeBytes,
            downloadUrl: a.downloadUrl ?? `/attachments/${a.id}`,
          })),
        } : {}),
      },
    };
  };
}

function swallow404<T>(fallback: T): (err: unknown) => T {
  return (err) => {
    if (err instanceof OrbotoApiError && err.status === 404) return fallback;
    throw err;
  };
}

function dependencyEdge(e: TicketDependencySummary): Record<string, unknown> {
  return {
    key: e.ticketKey,
    title: e.title,
    status: e.statusName ?? null,
    ...(e.external ? { external: true } : {}),
  };
}

function formatTicket(
  ticket: TicketRow,
  inc: Set<IncludeBlock>,
  comments: ShownComment[],
  commentTotal: number,
  ticketKey: string,
  checklists: ChecklistRow[],
  gitActivity: GitActivityRow[],
  parent: TicketSummaryRow | null,
  children: TicketSummaryRow[],
  attachments: AttachmentRow[],
  includeHint: string | undefined,
): string {
  const header = [
    `[${ticket.ticketKey}] ${ticket.title}`,
    `Status: ${ticket.statusName ?? ticket.status}  Priority: ${ticket.priority}  Type: ${ticket.type}`,
    ticket.deliveryMode && ticket.deliveryMode !== 'implementation'
      ? `Delivery mode: ${ticket.deliveryMode}`
      : null,
    ticket.waitingForGitIngestion
      ? '⏳ Waiting for Git ingestion - this project has an active git connection but no commits/PRs have landed for this ticket yet. Closing verification may be blocked on stalled ingestion, not on unfinished work - check manually before assuming it is unlinked.'
      : null,
    ticket.milestoneId ? `Milestone: ${ticket.milestoneName ?? '(unnamed)'}` : null,
    ticket.dueDate ? `Due: ${ticket.dueDate}` : null,
    parent ? `Parent: [${parent.ticketKey}] ${parent.title} (${parent.statusName ?? parent.status})` : null,
    children.length > 0
      ? `Sub-tickets: ${children.length} (${children.filter((c) => c.statusCategory !== 'done' && c.statusCategory !== 'wont_fix').length} open)`
      : null,
    ticket.assignees && ticket.assignees.length > 0
      ? `Assignees: ${ticket.assignees.map((a) => a.fullName || a.email).join(', ')}`
      : 'Assignees: (unassigned)',
    ticket.workingNow ? `Working now: ${workingNowText(ticket.workingNow)}` : null,
    ticket.raci && ticket.raci.some((r) => r.role !== 'R')
      ? `RACI: ${(['A', 'R', 'C', 'I'] as const)
          .map((role) => {
            const people = ticket.raci!.filter((r) => r.role === role);
            return people.length ? `${role}: ${people.map((p) => p.fullName || p.email).join(', ')}` : null;
          })
          .filter(Boolean)
          .join(' · ')}`
      : null,
    ticket.labels && ticket.labels.length > 0
      ? `Labels: ${ticket.labels.map((l) => l.name).join(', ')}`
      : null,
    ticket.branchName ? `Branch: ${ticket.branchName}` : null,
    ticket.sourceSystem || ticket.sourceKey ? `Source: ${[ticket.sourceSystem, ticket.sourceKey].filter(Boolean).join(' ')}` : null,
    ticket.webUrl ? `Link: ${ticket.webUrl}` : null,
    formatDependencySummary('Blocked by', ticket.blockedByOpenCount, ticket.blockedByOpen),
    formatDependencySummary('Blocks', ticket.blocksOpenCount, ticket.blocksOpen),
    ...formatDuplicateLines(ticket),
  ].filter((s): s is string => s !== null);

  if (inc.has('children') && children.length > 0) {
    header.push('', 'Children:');
    for (const c of children) {
      header.push(`  - [${c.ticketKey}] ${c.title} (${c.statusName ?? c.status})`);
    }
  }

  const description = ticket.description
    ? ['', '## Description', ticket.description]
    : [];

  const checklistLines: string[] = [];
  if (!inc.has('checklistItems') && (ticket.checklistProgress?.total ?? 0) > 0) {
    checklistLines.push('', `Checklists: ${ticket.checklistProgress!.done}/${ticket.checklistProgress!.total} done`);
  }
  if (inc.has('checklistItems') && checklists.length > 0) {
    checklistLines.push('', '## Checklists');
    for (const cl of checklists) {
      const progressLabel = `${cl.progress.done}/${cl.progress.total}`;
      checklistLines.push(
        `### ${cl.title} (${progressLabel})${cl.triggersDone ? ' · triggers done' : ''}`,
      );
      for (const i of cl.items) {
        const link = i.linkedTicketKey
          ? ` ↪ [${i.linkedTicketKey}] ${i.linkedTicketTitle ?? ''} (${i.linkedTicketStatusCategory ?? 'unknown'})`
          : '';
        checklistLines.push(`- [${i.effectiveCompleted ? 'x' : ' '}] ${i.content}${link}`);
      }
    }
  }

  const commentLines: string[] = [];
  if (!inc.has('comments') && (ticket.commentCount ?? 0) > 0) {
    commentLines.push('', `Comments: ${ticket.commentCount}`);
  }
  if (inc.has('comments') && comments.length > 0) {
    const shortened = comments.some((c) => c.rest > 0);
    commentLines.push('', `## Comments (${commentTotal}, newest first${shortened ? `; the ${COMMENT_FULL_COUNT} newest in full, full: true prints all` : ''})`);
    for (const { row: c, excerpt, length, rest } of comments) {
      commentLines.push(
        `**${c.userName ?? '(unknown author)'}** - ${c.createdAt}${c.isInternal ? ' [internal]' : ''} - ${length} chars - ${c.id}`,
        excerpt,
      );
      if (rest > 0) commentLines.push(`... ${rest} more characters: orboto_get_ticket { ticketKey: "${ticketKey}", commentId: "${c.id}" }`);
      commentLines.push('');
    }
  }

  const gitLines: string[] = [];
  if (!inc.has('git') && (ticket.gitActivityCount ?? 0) > 0) {
    gitLines.push('', `Git activity: ${ticket.gitActivityCount}`);
  }
  if (inc.has('git') && gitActivity.length > 0) {
    gitLines.push('', `## Git activity (${gitActivity.length})`);
    for (const g of gitActivity) {
      gitLines.push(`- ${g.type} ${g.state ? `[${g.state}]` : ''} ${g.title}${g.url ? ` - ${g.url}` : ''}`);
    }
  }

  const attachmentLines: string[] = [];
  if (!inc.has('attachments') && attachments.length > 0) {
    attachmentLines.push('', `Attachments: ${attachments.length}`);
  }
  if (inc.has('attachments') && attachments.length > 0) {
    attachmentLines.push('', `## Attachments (${attachments.length})`);
    for (const a of attachments) {
      const kb = Math.round(a.sizeBytes / 1024);
      attachmentLines.push(`- ${a.filename} (${kb} KB, ${a.contentType}) id=${a.id}`);
    }
    attachmentLines.push('Use orboto_get_attachment with an id to view an image or fetch bytes.');
  }

  const hintLines = includeHint ? ['', includeHint] : [];

  return [...header, ...description, ...checklistLines, ...commentLines, ...gitLines, ...attachmentLines, ...hintLines].join('\n');
}
