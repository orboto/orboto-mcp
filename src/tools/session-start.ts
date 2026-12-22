/**
 * ORB-1093 - `orboto_session_start`: a re-orientation digest for the
 * start of a session AND right after a context compaction, the points
 * where coding agents lose the thread. Composes the workspace
 * working-rules + the caller's in-progress work + timer into one
 * briefing so the agent re-anchors on how to work and what it was
 * doing. Read-only.
 *
 * @see ORB-1605, ORB-1607, ORB-1818
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OrbotoClient } from '../orboto-client.js';
import { resolveTicketByKey, type TicketRow , applyAgentProfile, mcpInstanceToken, localSessionHost, presenceRefusal, exitedPredecessor } from './shared.js';
import { machineId, shortHost } from '../session-origin.js';
import { AgentSessionScopeInputSchema, type AgentSessionScope } from './agent-session-scope.js';
import { PROCESS_OWNER, PROTECT_TEXT_META, storePayload } from '../response-budget.js';
import { loadRequiredRules } from '../required-rules.js';
import { GIT_HEALTH_REASON_TEXT, probePendingLine } from './git-health-reasons.js';
import { channelStartLines } from '../inbox-channel.js';
import { rememberDeclaredScope } from '../session-scope-memory.js';
import { declareEnvProjectScope, envProjectScope, supervisorScopePending } from '../project-scope.js';
import { checkoutRepository } from '../checkout-repository.js';
import { agentHeadText } from '../agent-head.js';
import { agentContextKey } from '../agent-context.js';

export const sessionStartToolConfig = {
  title: 'Load the rules + re-orient',
  description:
    'THE canonical way to LOAD the binding workspace rules you must follow. Run it FIRST in a session and AFTER every context compaction. Returns the rules in full (above the full-text bound: one title per rule plus every must-read rule in full, the rest via `rulesOnly: true`); a compact "unchanged" ack only on a repeat inside the same agent context. Also returns your in-progress tickets (LANDED, IDLE = a linked commit but no move for days: finished work never handed to review), your timer and unhealthy git connections. Not orboto_list_agent_instructions - that one edits rule blocks for admins. Registers this session (a heartbeat on its instance row), otherwise read-only. '
    + '**Parameters.** `rulesOnly: true` returns ONLY the complete rules text, never truncated. `projectId` adds that project\'s rules. `ticketKey` ("ACME-42") bundles that ticket\'s primer, detail, dependencies, checklists, git health and other agent sessions. `forceRules: true` returns the full text inline even above the bound or after an ack - use it whenever the rules are NOT in your context. `agentKind` (coding, orchestrator, reviewer, runner) and `modelTier` (frontier, standard, small) target rule blocks and per-tier text. `scope` { projectKeys, ticketKeys, role } declares this session\'s responsibility; session.ref is what peers pass as toSessionRef (ORB-2136). `previous` (adopt | end) answers a second-start refusal (ORB-2553); it comes only when the scope overlaps another live session of the account in this checkout (the keys in errorParams.overlap) - a scope that shares no project or ticket with it runs beside it (ORB-2639). '
    + 'Also carries the Knowledge block (ORB-2225: the wiki index of your declared projects and the Operations wiki; ask with orboto_knowledge_ask before a person, file durable facts with orboto_knowledge_add) and the Responsibilities block (ORB-2542: who owns the topics of your projects, orboto_who before agent mail). Right after the rules come Where knowledge lives (ORB-2575: a decision or project fact goes to orboto_primer_fact_add with evidence, live at once, and a fact a person pinned stays; a lesson to orboto_knowledge_add; ask the wiki before a person) and the Project facts of your declared projects.',
  inputSchema: z.object({
    projectId: z.guid().optional(),
    ticketKey: z.string().min(3).optional(),
    forceRules: z.boolean().optional(),
    rulesOnly: z.boolean().optional(),
    agentKind: z.string().min(1).max(32).optional(),
    modelTier: z.string().min(1).max(32).optional(),
    scope: AgentSessionScopeInputSchema.optional(),
    previous: z.enum(['adopt', 'end']).optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

interface SessionRegistration {
  sessionId: string; scope: AgentSessionScope | null; reconnects?: number; lastReconnectAt?: string | null;
  /** ORB-2584 - whether mail wakes this session, the scope an earlier process left behind and the lines for both. */
  wake?: string; scopeExpired?: unknown; notes?: string[];
  /** ORB-2593 - the scope the earlier process of the same conversation declared and this one carries on. */
  scopeContinued?: unknown;
  /** ORB-2553 - what a start with `previous` did to the session it ran into. */
  takeover?: { action: 'adopted' | 'ended'; shortId: string; movedMessages: number; movedLeases: string[]; releasedTickets: string[]; movedDismissals?: number };
  /** ORB-2639 - every overlapping session the start took over. */
  takeovers?: Array<{ action: 'adopted' | 'ended'; shortId: string; movedMessages: number; movedLeases: string[]; releasedTickets: string[]; movedDismissals?: number }>;
  /** ORB-2684 - the projects the checkout maps to and what the inbox holds after the beat. */
  checkoutProjectKeys?: string[];
  inbox?: { view: string; projectKeys: string[]; hint: string | null };
}

interface Me { email?: string; fullName?: string; locale?: string; workspaceLocale?: string }
interface Ticket {
  ticketKey: string;
  title: string;
  status?: string;
  statusName?: string;
  projectId?: string;
  landedIdle?: boolean;
  landedIdleWorkingDays?: number | null;
}
interface Timer { ticketId?: string | null; ticketKey?: string; startedAt?: string }
interface GitConnectionHealth {
  connectionId: string;
  name: string;
  provider: string;
  connected: boolean;
  healthy: boolean;
  lastEventAt: string | null;
  reason: string | null;
  outboundReachable: boolean | null;
  inboundDelivering: boolean | null;
  deliveryError: string | null;
  lastProbeAt: string | null;
  probePending?: boolean;
  nextProbeAt?: string | null;
}
interface ChecklistItemRow {
  content: string;
  effectiveCompleted: boolean;
  linkedTicketKey: string | null;
  linkedTicketTitle: string | null;
  linkedTicketStatusCategory: string | null;
}
interface ChecklistRow {
  title: string;
  triggersDone: boolean;
  progress: { done: number; total: number };
  items: ChecklistItemRow[];
}
interface DependencyEdge {
  ticketKey: string | null;
  title: string | null;
  statusName: string | null;
  statusCategory: string | null;
  external?: boolean;
  resolved?: boolean;
}
interface PrimerJsonResponse {
  markdown: string;
  totalTokens: number;
  truncatedSections: string[];
}
interface ActiveAgentRow {
  userId: string;
  userEmail: string;
  userFullName: string | null;
  status: string;
  workingOnTicket: { id: string; key: string | null; title: string } | null;
  lastSeenAt: string;
}

const MAX_GIT_HEALTH_PROJECTS = 8;

/** ORB-1607 - build the `--ticket` one-shot bundle. Never throws: an
 *  unresolvable/unauthorized ticket key comes back as a text error
 *  section instead of failing the whole digest (the rules + in-progress
 *  work above it are still useful on their own). */
async function buildTicketBundle(
  client: OrbotoClient,
  ticketKey: string,
): Promise<{ lines: string[]; structured: Record<string, unknown>; projectId?: string }> {
  let resolved: TicketRow;
  try {
    resolved = await resolveTicketByKey(client, ticketKey);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      lines: ['', `## Ticket bundle: ${ticketKey}`, `Could not load this ticket: ${message}`],
      structured: { ticketKey, error: message },
    };
  }

  const [enriched, checklists, deps, primer, gitHealthConnections, activeSessions] = await Promise.all([
    client.get<TicketRow>(`/projects/${resolved.projectId}/tickets/${resolved.id}`).catch(() => resolved),
    client.get<ChecklistRow[]>(`/tickets/${resolved.id}/checklists`)
      .then((r) => (Array.isArray(r) ? r : []))
      .catch(() => [] as ChecklistRow[]),
    client
      .get<{ blockedBy: DependencyEdge[]; blocks: DependencyEdge[] }>(`/projects/${resolved.projectId}/tickets/${resolved.id}/dependencies`)
      .then((r) => ({
        blockedBy: Array.isArray(r?.blockedBy) ? r.blockedBy : [],
        blocks: Array.isArray(r?.blocks) ? r.blocks : [],
      }))
      .catch(() => ({ blockedBy: [] as DependencyEdge[], blocks: [] as DependencyEdge[] })),
    client.get<PrimerJsonResponse>(`/projects/${resolved.projectId}/ai-primer?format=json`).catch(() => null),
    client
      .get<{ connections: GitConnectionHealth[] }>(`/projects/${resolved.projectId}/git-health`)
      .then((r) => (Array.isArray(r?.connections) ? r.connections : []))
      .catch(() => [] as GitConnectionHealth[]),
    client.get<ActiveAgentRow[]>('/v1/agent/presence').catch(() => [] as ActiveAgentRow[]),
  ]);
  const full = enriched?.ticketKey ? enriched : resolved;
  const sessions = Array.isArray(activeSessions) ? activeSessions : [];
  const connections = Array.isArray(gitHealthConnections) ? gitHealthConnections : [];
  const sessionsOnTicket = sessions.filter((s) => s.workingOnTicket?.key === full.ticketKey);
  const unhealthy = connections.filter((c) => !c.healthy);
  const probePending = connections.filter((c) => c.healthy && c.probePending);
  const bundleProjectKey = full.ticketKey?.slice(0, full.ticketKey.lastIndexOf('-')) ?? '<KEY>';

  const lines: string[] = ['', `## Ticket bundle: ${full.ticketKey}`];

  lines.push('', '### Project primer');
  lines.push(primer?.markdown?.trim() || '(primer unavailable)');

  lines.push('', '### Ticket');
  lines.push(`[${full.ticketKey}] ${full.title}`);
  lines.push(`Status: ${full.statusName ?? full.status}  Priority: ${full.priority}  Type: ${full.type}`);
  if (full.description) lines.push('', full.description);

  lines.push('', '### Checklists');
  if (checklists.length === 0) lines.push('(none)');
  else {
    for (const cl of checklists) {
      lines.push(`${cl.title} (${cl.progress.done}/${cl.progress.total})${cl.triggersDone ? ' · triggers done' : ''}`);
      for (const i of cl.items) {
        const link = i.linkedTicketKey ? ` ↪ [${i.linkedTicketKey}] (${i.linkedTicketStatusCategory ?? 'unknown'})` : '';
        lines.push(`- [${i.effectiveCompleted ? 'x' : ' '}] ${i.content}${link}`);
      }
    }
  }

  lines.push('', '### Dependencies');
  const fmtDeps = (edges: DependencyEdge[]) =>
    edges.length === 0 ? '(none)' : edges.map((e) => `- [${e.ticketKey ?? '?'}] ${e.title ?? `External dependency (access restricted)${e.resolved ? ' - resolved' : ' - still open'}`}${e.statusName ? ` - ${e.statusName}` : ''}`).join('\n');
  lines.push('Blocked by:', fmtDeps(deps.blockedBy), 'Blocks:', fmtDeps(deps.blocks));

  if (unhealthy.length > 0) {
    lines.push('', '### Git connection health - WARNING');
    for (const c of unhealthy) {
      lines.push(`- "${c.name}" (${c.provider}) - ${GIT_HEALTH_REASON_TEXT[c.reason ?? ''] ?? c.reason ?? 'unknown reason'}`);
    }
  }
  if (probePending.length > 0) {
    lines.push('', '### Git connection health - not probed yet', ...probePending.map((c) => probePendingLine(bundleProjectKey, c)));
  }

  lines.push('', '### Active agent sessions on this ticket');
  lines.push(
    sessionsOnTicket.length === 0
      ? '(none visible - non-admin callers only see their own sessions)'
      : sessionsOnTicket.map((s) => `- ${s.userFullName ?? s.userEmail} - ${s.status}, last seen ${s.lastSeenAt}`).join('\n'),
  );

  return {
    lines,
    projectId: resolved.projectId,
    structured: {
      ticketKey: full.ticketKey,
      title: full.title,
      status: full.statusName ?? full.status,
      priority: full.priority,
      type: full.type,
      description: full.description ?? null,
      primer: primer ? { markdown: primer.markdown, totalTokens: primer.totalTokens, truncatedSections: primer.truncatedSections } : null,
      checklists: checklists.map((cl) => ({
        title: cl.title,
        progress: cl.progress,
        items: cl.items.map((i) => ({ content: i.content, done: i.effectiveCompleted })),
      })),
      dependencies: {
        blockedBy: deps.blockedBy.map((e) => ({ ticketKey: e.ticketKey, title: e.title, statusName: e.statusName, external: e.external, resolved: e.resolved })),
        blocks: deps.blocks.map((e) => ({ ticketKey: e.ticketKey, title: e.title, statusName: e.statusName, external: e.external, resolved: e.resolved })),
      },
      gitHealth: {
        unhealthy, healthyCount: connections.length - unhealthy.length,
        ...(probePending.length ? { probePending: probePending.map((c) => ({ connectionId: c.connectionId, name: c.name, nextProbeAt: c.nextProbeAt ?? null })) } : {}),
      },
      activeSessions: sessionsOnTicket.map((s) => ({ userFullName: s.userFullName, userEmail: s.userEmail, status: s.status, lastSeenAt: s.lastSeenAt })),
    },
  };
}

/** ORB-2575 - GET /project-facts: the rendered layers and facts blocks plus their counts. */
interface ProjectFactsBlock {
  source: string;
  projects: Array<{ projectKey: string; total: number; facts: unknown[] }>;
  workspace: { total: number; facts: unknown[] };
  unknown: string[];
  text: string;
}

/** ORB-2575 - the facts block stays small; the rest is one expand away, like the Knowledge block. */
export const PROJECT_FACTS_BLOCK_CHARS = 3000;

export function projectFactsLines(text: string, owner: object = PROCESS_OWNER): { lines: string[]; handle?: string } {
  if (text.length <= PROJECT_FACTS_BLOCK_CHARS) return { lines: text.split('\n') };
  const cut = text.slice(0, PROJECT_FACTS_BLOCK_CHARS);
  const kept = cut.slice(0, Math.max(cut.lastIndexOf('\n'), 0));
  const handle = storePayload('orboto_session_start', {
    structuredContent: { projectFacts: text }, text,
    omitted: [{ path: 'projectFacts', kind: 'string', omittedChars: text.length - kept.length }],
  }, Date.now(), owner);
  return {
    handle,
    lines: [...kept.split('\n'), `(Project facts cut at ${kept.length} of ${text.length} characters: orboto_response_expand { handle: "${handle}", path: "projectFacts" }, or orboto_get_project_primer.)`],
  };
}

interface KnowledgeIndex {
  source: string;
  spaces: Array<{
    spaceKey: string | null; spaceName: string; projectKey: string | null; pages: number; sources: number; openLintIssues: number; indexDoc: { key: string | null } | null;
    emit?: { broaderThanProject: boolean; skippedLast30Days: number; note: string | null } | null;
  }>;
  missing: Array<{ projectKey: string | null; reason: string; setupCommand: string | null }>;
  text: string;
}

/** ORB-2225 - the Knowledge block stays small; the rest is one expand away. */
export const KNOWLEDGE_BLOCK_CHARS = 1500;

export function knowledgeLines(text: string, owner: object = PROCESS_OWNER): { lines: string[]; handle?: string } {
  if (text.length <= KNOWLEDGE_BLOCK_CHARS) return { lines: text.split('\n') };
  const cut = text.slice(0, KNOWLEDGE_BLOCK_CHARS);
  const kept = cut.slice(0, Math.max(cut.lastIndexOf('\n'), 0));
  const handle = storePayload('orboto_session_start', {
    structuredContent: { knowledge: text }, text,
    omitted: [{ path: 'knowledge', kind: 'string', omittedChars: text.length - kept.length }],
  }, Date.now(), owner);
  return {
    handle,
    lines: [...kept.split('\n'), `(Knowledge block cut at ${kept.length} of ${text.length} characters: orboto_response_expand { handle: "${handle}", path: "knowledge" }, or GET /knowledge.)`],
  };
}

function knowledgeSummary(index: KnowledgeIndex, handle: string | undefined): Record<string, unknown> {
  return {
    source: index.source,
    spaces: index.spaces.map((s) => ({
      spaceKey: s.spaceKey ?? s.spaceName, projectKey: s.projectKey, indexDocKey: s.indexDoc?.key ?? null, pages: s.pages, sources: s.sources, openLintIssues: s.openLintIssues,
      ...(s.emit?.note ? { emitNote: s.emit.note, emitSkippedLast30Days: s.emit.skippedLast30Days } : {}),
    })),
    missing: index.missing,
    ...(handle ? { handle } : {}),
  };
}

/** ORB-2209 - a declared scope stays with the instance token; the agent declares it once per terminal. */
/** ORB-2639 - what `previous` replaces: the session the refusal names, and every further overlapping one by short id. */
export function overlappingTarget(alsoOverlapping: string): string {
  const ids = alsoOverlapping.split(/[\s,]+/).filter(Boolean);
  return ids.length ? `it and ${ids.length} more: ${ids.join(', ')} - all of them` : 'it';
}

/** ORB-2553 - what the start did to the session it ran into. */
export function takeoverLine(t: NonNullable<SessionRegistration['takeover']>): string {
  const dismissals = t.movedDismissals ? `${t.movedDismissals} ticket-ready dismissal(s)` : '';
  if (t.action === 'ended') return `Ended the previous session ${t.shortId} in this repository${t.releasedTickets.length ? `; its leases on ${t.releasedTickets.join(', ')} are released` : ''}${dismissals ? `; its ${dismissals} moved here` : ''}.`;
  return `Adopted session ${t.shortId}: ${t.movedMessages} unread message(s)${dismissals ? `, ${dismissals}` : ''}${t.movedLeases.length ? ` and the leases on ${t.movedLeases.join(', ')}` : ''} moved here, it is ended.`;
}

export function identityLine(registration: Pick<SessionRegistration, 'reconnects' | 'lastReconnectAt'>): string {
  const count = registration.reconnects ?? 0;
  const kept = count > 0 ? ` It survived ${count} reconnect(s), the last at ${registration.lastReconnectAt ?? 'an unknown time'}.` : '';
  return `This scope stays with this session across reconnects and restarts; declare it again only to change it.${kept}`;
}

export function makeSessionStartHandler(client: OrbotoClient, opts: { channel?: boolean; agentContext?: () => string } = {}) {
  const currentContext = opts.agentContext ?? (() => agentContextKey());
  let delivered: { context: string; hash: string } | undefined;

  return async (
    input: { projectId?: string; ticketKey?: string; forceRules?: boolean; rulesOnly?: boolean; agentKind?: string; modelTier?: string; scope?: AgentSessionScope | null; previous?: 'adopt' | 'end' } = {},
    extra?: unknown,
  ): Promise<CallToolResult> => {
    const instanceToken = mcpInstanceToken(undefined, extra as { sessionId?: string } | undefined);
    const rulesParams = new URLSearchParams();
    if (input.projectId) rulesParams.set('projectId', input.projectId);
    applyAgentProfile(rulesParams, { agentKind: input.agentKind, modelTier: input.modelTier });
    const wantsFullRules = input.forceRules === true || input.rulesOnly === true;
    const context = currentContext();
    if (context && delivered?.context === context && !wantsFullRules) rulesParams.set('knownRulesHash', delivered.hash);
    const rulesQs = rulesParams.toString();
    const rulesPath = rulesQs ? `/agent-instructions?${rulesQs}` : '/agent-instructions';

    if (input.rulesOnly) {
      const rules = await loadRequiredRules(client, rulesPath);
      if (context && rules.rulesHash) delivered = { context, hash: rules.rulesHash };
      const text = rules.instructions ?? '';
      return {
        _meta: { [PROTECT_TEXT_META]: true },
        content: [{
          type: 'text',
          text: [
            '# orboto working rules - complete',
            `Hash ${rules.rulesHash ?? '(unknown)'}. Follow these; they are binding.`,
            '',
            text || '(no workspace rules configured)',
          ].join('\n'),
        }],
        structuredContent: {
          rules: rules.instructions ?? '',
          rulesHash: rules.rulesHash ?? null,
          rulesUnchanged: false,
          rulesDelivery: 'full',
          rulesChars: (rules.instructions ?? '').length,
        },
      };
    }

    const toRegistration = (r: SessionRegistration | null) => (r && typeof r.sessionId === 'string' ? {
      sessionId: r.sessionId, scope: r.scope ?? null, reconnects: r.reconnects, lastReconnectAt: r.lastReconnectAt,
      wake: r.wake, scopeExpired: r.scopeExpired ?? null, scopeContinued: r.scopeContinued ?? null, notes: Array.isArray(r.notes) ? r.notes.filter((n) => typeof n === 'string') : [],
      ...(r.takeover ? { takeover: r.takeover } : {}),
      ...(r.takeovers?.length ? { takeovers: r.takeovers } : {}),
      checkoutProjectKeys: Array.isArray(r.checkoutProjectKeys) ? r.checkoutProjectKeys : [],
      ...(r.inbox ? { inbox: r.inbox } : {}),
    } : null);
    let refusal: string | null = null;
    let alsoOverlapping = '';
    const refused = (err: unknown) => {
      const found = presenceRefusal(err);
      refusal = found?.message ?? refusal;
      if (found && typeof found.params.alsoOverlapping === 'string') alsoOverlapping = found.params.alsoOverlapping.trim();
      return null;
    };
    const host = localSessionHost(extra as { sessionId?: string } | undefined);
    const pending = supervisorScopePending();
    const fallbackScope = input.scope === undefined && !pending ? envProjectScope() : null;
    const repository = pending || !host ? null : checkoutRepository();
    const startBody = {
      start: true, ...(input.previous ? { previous: input.previous } : {}), ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(fallbackScope ? { fallbackScope } : {}), ...(host ? { clientInfo: { host } } : {}), ...(repository ? { repository } : {}),
    };
    const beat = (body: Record<string, unknown>) => client.post<SessionRegistration>('/v1/agent/heartbeat', body, { instanceToken }).then(toRegistration);
    let exitedLine: string | null = null;
    let registration = await beat(startBody).catch(async (err: unknown) => {
      const dead = exitedPredecessor(presenceRefusal(err), { machine: machineId(), host: shortHost() });
      if (!dead) return refused(err);
      const again = await beat({ ...startBody, previous: 'end' }).catch(refused);
      if (again) exitedLine = dead.line;
      return again;
    });
    if ((input.scope !== undefined || fallbackScope) && registration?.scope) rememberDeclaredScope(instanceToken, registration.scope);
    if (fallbackScope && registration && !registration.scope) {
      const declared = await declareEnvProjectScope(client, instanceToken) as (SessionRegistration & { refusal?: string }) | null;
      if (declared?.refusal) refusal = declared.refusal;
      registration = toRegistration(declared) ?? (declared?.refusal ? null : registration);
    }
    let inferredFrom: string | null = null;
    const inferred = input.scope === undefined && !fallbackScope && registration && !registration.scope && registration.checkoutProjectKeys.length === 1 ? registration.checkoutProjectKeys[0] : null;
    if (inferred) {
      const declared = await beat({ start: true, scope: { role: 'worker', projectKeys: [inferred] }, scopeDefault: true, ...(repository ? { repository } : {}) }).catch(refused);
      if (declared?.scope) {
        registration = declared;
        rememberDeclaredScope(instanceToken, declared.scope);
        inferredFrom = `inferred from the checkout's origin remote ${repository ? `${repository.owner}/${repository.name}` : ''}`.trim();
      }
    }
    const [me, rules, assigned, timer, inboxRaw, knowledge, owners, projectFacts] = await Promise.all([
      client.get<Me>('/users/me').catch(() => null),
      loadRequiredRules(client, rulesPath, rulesParams.get('knownRulesHash') ?? undefined),
      client.get<{ items?: Ticket[] } | Ticket[]>('/users/me/assigned-tickets?statuses=IN_PROGRESS,IN_REVIEW&limit=20').catch(() => ({ items: [] })),
      client.get<Timer>('/time/timer').catch(() => null),
      client.get<{ messages?: Array<{ id: string; fromUserId: string; from?: { label?: string }; kind: string; subject: string; createdAt: string }> }>('/v1/agent/messages?limit=10', { instanceToken })
        .then((r) => (Array.isArray(r?.messages) ? r.messages : []))
        .catch(() => []),
      client.get<KnowledgeIndex>('/knowledge', { instanceToken })
        .then((r) => (typeof r?.text === 'string' && Array.isArray(r.spaces) && Array.isArray(r.missing) ? r : null))
        .catch(() => null),
      client.get<{ text?: string; entries?: unknown[]; total?: number }>('/responsibilities/block', { instanceToken })
        .then((r) => (typeof r?.text === 'string' && r.text ? { text: r.text, scoped: Array.isArray(r.entries) ? r.entries.length : 0, total: r.total ?? 0 } : null))
        .catch(() => null),
      client.get<ProjectFactsBlock>('/project-facts', { instanceToken })
        .then((r) => (typeof r?.text === 'string' && r.text.trim() && Array.isArray(r.projects) && Array.isArray(r.unknown) ? r : null))
        .catch(() => null),
    ]);
    const pendingMessages = inboxRaw.map((m) => ({ id: m.id, fromUserId: m.fromUserId, from: m.from?.label ?? m.fromUserId, kind: m.kind, subject: m.subject, createdAt: m.createdAt }));
    const tickets: Ticket[] = Array.isArray(assigned) ? assigned : (assigned?.items ?? []);

    const projectIds = [...new Set(tickets.map((t) => t.projectId).filter((id): id is string => !!id))].slice(0, MAX_GIT_HEALTH_PROJECTS);
    const gitHealthByProject = await Promise.all(
      projectIds.map(async (projectId) => ({
        projectId,
        connections: await client
          .get<{ connections: GitConnectionHealth[] }>(`/projects/${projectId}/git-health`)
          // ORB-1697 - `.catch` covers a rejected request, not a 200 whose
          // body lacks `connections` (an older instance, or a shape change).
          // Without the guard, an optional warning section takes the whole
          // digest down at the moment the agent has the least context.
          .then((r) => (Array.isArray(r?.connections) ? r.connections : []))
          .catch(() => [] as GitConnectionHealth[]),
      })),
    );
    const gitHealthWithConnections = gitHealthByProject.filter((p) => p.connections.length > 0);
    const unhealthyWarnings = gitHealthWithConnections.flatMap((p) =>
      p.connections
        .filter((c) => !c.healthy)
        .map((c) => `- Project ${p.projectId}: connection "${c.name}" (${c.provider}) is unhealthy - ${GIT_HEALTH_REASON_TEXT[c.reason ?? ''] ?? c.reason ?? 'unknown reason'}. If closing a ticket here depends on commit/PR ingestion, verify manually - ingestion may be stalled.`),
    );
    const projectKeyOf = (projectId: string) => {
      const key = tickets.find((t) => t.projectId === projectId && t.ticketKey)?.ticketKey;
      return key ? key.slice(0, key.lastIndexOf('-')) : projectId;
    };
    const probePendingNotes = gitHealthWithConnections.flatMap((p) =>
      p.connections.filter((c) => c.healthy && c.probePending).map((c) => probePendingLine(projectKeyOf(p.projectId), c)),
    );

    const bundle = input.ticketKey ? await buildTicketBundle(client, input.ticketKey) : null;

    const scopeProjectId = bundle?.projectId;
    const scopedTickets = scopeProjectId
      ? tickets.filter((t) => !t.projectId || t.projectId === scopeProjectId)
      : tickets;
    const elsewhereCount = tickets.length - scopedTickets.length;

    const lines: string[] = [agentHeadText(), '', '# orboto session start'];
    if (me) lines.push(`You are ${me.fullName ?? me.email}${me.email ? ` (${me.email})` : ''}.`);
    if (me?.workspaceLocale || me?.locale) lines.push(`Write tickets / comments / docs in: ${me.workspaceLocale ?? me.locale}.`);
    const rulesText = rules.instructions ?? '';
    const indexEntries = Array.isArray(rules.rulesIndex) ? rules.rulesIndex.filter((e) => typeof e?.title === 'string' && e.title.length > 0) : [];
    const rulesIndex = indexEntries.map((e) => e.title);
    const mustRead = indexEntries.filter((e) => e.mustRead === true && typeof e.body === 'string' && e.body.trim().length > 0);
    const deliverIndex = !rules.rulesUnchanged && input.forceRules !== true && rules.rulesDelivery === 'index' && rulesIndex.length > 0 && rulesText.length > 0;
    const deliverFull = !rules.rulesUnchanged && !deliverIndex && rulesText.length > 0;
    const rulesChars = rules.rulesChars ?? rulesText.length;
    const HOW_TO_READ_RULES =
      'Call orboto_session_start { rulesOnly: true } for the complete rule text (one call, never truncated). '
      + 'Do that whenever you do not already hold this exact rulesHash.';
    let rulesHandle: string | undefined;
    lines.push('', '## Working rules - follow these');
    if (rules.rulesUnchanged) {
      lines.push(
        `Unchanged since this agent context received them in full (hash ${rules.rulesHash}), so they were left out to save context.`,
        'If the rules are NOT in your context right now, call this tool again with rulesOnly=true (rules alone) or forceRules=true (rules plus this digest) and read them in full. Do not proceed on a half-remembered rule set.',
      );
    } else if (deliverIndex) {
      rulesHandle = storePayload('orboto_session_start', {
        structuredContent: { rules: rules.instructions ?? '' },
        text: rules.instructions ?? '',
        omitted: [{ path: 'rules', kind: 'string', omittedChars: rulesText.length }],
      }, Date.now(), client);
      lines.push(
        `${rulesIndex.length} rule(s) bind you (${rulesChars} characters, hash ${rules.rulesHash}). The set is above the full-text bound, so the titles are printed and the ${mustRead.length} must-read rule(s) in full.`,
        `${HOW_TO_READ_RULES} Read any rule below whose title touches what you are about to do BEFORE you do it. (orboto_response_expand { handle: "${rulesHandle}", path: "rules" } serves the same text from this process for 15 minutes.)`,
        ...indexEntries.map((e, i) => `${i + 1}. ${e.title}${mustRead.includes(e) ? ' (must read, in full below)' : ''}`),
      );
      for (const e of mustRead) lines.push('', `### Must read: ${e.title}`, String(e.body).trim());
    } else {
      lines.push(rulesText || '(no workspace rules configured)');
    }
    const factsBlock = projectFacts ? projectFactsLines(projectFacts.text.trim(), client) : null;
    if (factsBlock) lines.push('', ...factsBlock.lines);
    lines.push('', '## Your in-progress work');
    if (tickets.length === 0) lines.push('No tickets currently assigned to you - claim or create one before you start coding.');
    else {
      for (const t of scopedTickets) {
        const landed = t.landedIdle
          ? ` - LANDED, IDLE ${t.landedIdleWorkingDays ?? '?'} working day(s): a commit is linked but the ticket never moved. Verify it is finished, then move it to review (orboto_work_finish / move_ticket) instead of re-implementing it.`
          : '';
        lines.push(`- ${t.ticketKey} [${t.statusName ?? t.status}] ${t.title}${landed}`);
      }
    }
    if (elsewhereCount > 0) {
      lines.push(`(+ ${elsewhereCount} open ticket(s) assigned to you in other projects - call orboto_my_tickets to list them.)`);
    }
    if (unhealthyWarnings.length > 0) {
      lines.push('', '## Git connection health - WARNING', ...unhealthyWarnings);
    }
    if (probePendingNotes.length > 0) {
      lines.push('', '## Git connection health - not probed yet', ...probePendingNotes);
    }
    lines.push('', '## Timer');
    lines.push(timer?.ticketId ? `Running on ${timer.ticketKey ?? timer.ticketId} since ${timer.startedAt ?? 'earlier'}.` : 'No timer running.');
    const knowledgeBlock = knowledge?.text ? knowledgeLines(knowledge.text, client) : null;
    if (knowledgeBlock) lines.push('', ...knowledgeBlock.lines);
    if (owners) lines.push('', owners.text);
    lines.push('', '## This session');
    const scopeText = registration?.scope
      ? [registration.scope.role ? `role ${registration.scope.role}` : null, registration.scope.projectKeys?.length ? `projects ${registration.scope.projectKeys.join(', ')}` : null, registration.scope.ticketKeys?.length ? `tickets ${registration.scope.ticketKeys.join(', ')}` : null].filter(Boolean).join('; ')
      : registration
        ? `no scope declared - ${registration.inbox?.hint ?? 'this session gets only mail addressed to it, broadcasts and mail of its checkout\'s project'} With MCP: pass scope: { role, projectKeys }`
        : 'registration failed - only account mail is listed; retry orboto_session_start or check mcp:use';
    if (refusal) lines.push(`ref ${instanceToken}. Not registered: ${refusal}`, `With MCP: pass scope: { role, projectKeys }; another live session in this repository whose scope overlaps runs beside this one once the scope shares none of its keys, or pass previous: "adopt" or "end" to replace ${overlappingTarget(alsoOverlapping)}.`);
    else lines.push(`ref ${instanceToken}${registration ? `, instance ${registration.sessionId.slice(0, 8)}` : ''}. ${scopeText}. Peers reach exactly this session with orboto_agent_notify { toSessionRef: "${registration ? registration.sessionId.slice(0, 8) : instanceToken}" }.`);
    if (inferredFrom) lines.push(`Scope ${inferredFrom}; pass scope: { role, projectKeys } to declare another.`);
    if (exitedLine) lines.push(exitedLine);
    else if (registration?.takeovers?.length) lines.push(...registration.takeovers.map(takeoverLine));
    else if (registration?.takeover) lines.push(takeoverLine(registration.takeover));
    const roleAddresses = registration?.scope?.role ? (registration.scope.projectKeys ?? []).map((k) => `${registration.scope!.role}@${k}`) : [];
    if (roleAddresses.length) lines.push(`Address form: peers reach this session and every other ${registration!.scope!.role} of the project with orboto_agent_notify { to: "${roleAddresses[0]}" } (${roleAddresses.join(', ')}); address a role, never a session id copied from a log.`);
    if (registration?.scope) lines.push(identityLine(registration));
    for (const note of registration?.notes ?? []) lines.push(note);
    if (opts.channel) lines.push('', ...channelStartLines());
    if (pendingMessages.length > 0) {
      lines.push('', '## Agent messages - unread');
      for (const m of pendingMessages) lines.push(`- [${m.kind}] ${m.subject} (from ${m.from}, ${m.createdAt}, id ${m.id})`);
      lines.push('Handle them, then acknowledge via orboto_messages { ackIds: [...] }; reply via orboto_agent_notify with threadId.');
    }
    if (bundle) lines.push(...bundle.lines);
    lines.push('', 'Re-run this after any context compaction to re-sync.');
    const result: CallToolResult = {
      ...(deliverFull ? { _meta: { [PROTECT_TEXT_META]: true } } : {}),
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        rules: deliverFull ? (rules.instructions ?? '') : '',
        rulesHash: rules.rulesHash ?? null,
        rulesUnchanged: rules.rulesUnchanged === true,
        rulesDelivery: rules.rulesUnchanged ? 'ack' : deliverIndex ? 'index' : 'full',
        ...(deliverIndex
          ? { rulesIndex, rulesChars, rulesHandle, rulesHowToRead: HOW_TO_READ_RULES, mustRead: mustRead.map((e) => e.title) }
          : {}),
        ...(rules.rulesUnchanged ? { rulesHowToRead: HOW_TO_READ_RULES } : {}),
        inProgress: scopedTickets.map((t) => ({
          ticketKey: t.ticketKey,
          title: t.title,
          status: t.statusName ?? t.status ?? null,
          ...(t.landedIdle ? { landedIdle: true, landedIdleWorkingDays: t.landedIdleWorkingDays ?? null } : {}),
        })),
        ...(elsewhereCount > 0 ? { inProgressElsewhereCount: elsewhereCount } : {}),
        timer: timer?.ticketId ? { ticketKey: timer.ticketKey ?? null, startedAt: timer.startedAt ?? null } : null,
        session: {
          ref: instanceToken, id: registration?.sessionId ?? null, scope: registration?.scope ?? null,
          reconnects: registration?.reconnects ?? 0, reconnectedAt: registration?.lastReconnectAt ?? null,
          ...(registration?.wake ? { wake: registration.wake } : {}), scopeExpired: registration?.scopeExpired ?? null,
          scopeContinued: registration?.scopeContinued ?? null,
          ...(refusal ? { refused: refusal } : {}),
          ...(registration?.takeover ? { takeover: registration.takeover } : {}),
          ...(registration?.takeovers?.length ? { takeovers: registration.takeovers } : {}),
        },
        gitHealth: {
          unhealthy: gitHealthWithConnections
            .map((p) => ({ projectId: p.projectId, connections: p.connections.filter((c) => !c.healthy) }))
            .filter((p) => p.connections.length > 0),
          healthyCount: gitHealthWithConnections.reduce(
            (n, p) => n + p.connections.filter((c) => c.healthy).length,
            0,
          ),
          ...(probePendingNotes.length ? {
            probePending: gitHealthWithConnections.flatMap((p) => p.connections.filter((c) => c.healthy && c.probePending)
              .map((c) => ({ projectId: p.projectId, connectionId: c.connectionId, name: c.name, nextProbeAt: c.nextProbeAt ?? null }))),
          } : {}),
        },
        ...(knowledge ? { knowledge: knowledgeSummary(knowledge, knowledgeBlock?.handle) } : {}),
        ...(projectFacts ? {
          projectFacts: {
            source: projectFacts.source,
            projects: projectFacts.projects.map((p) => ({ projectKey: p.projectKey, total: p.total, shown: Array.isArray(p.facts) ? p.facts.length : 0 })),
            workspace: { total: projectFacts.workspace?.total ?? 0, shown: Array.isArray(projectFacts.workspace?.facts) ? projectFacts.workspace.facts.length : 0 },
            unknown: projectFacts.unknown,
            ...(factsBlock?.handle ? { handle: factsBlock.handle } : {}),
          },
        } : {}),
        ...(owners ? { responsibilities: { scoped: owners.scoped, total: owners.total } } : {}),
        ...(pendingMessages.length > 0 ? { pendingMessages } : {}),
        ...(bundle ? { ticketBundle: bundle.structured } : {}),
      },
    };
    if (context && deliverFull && rules.rulesHash) delivered = { context, hash: rules.rulesHash };
    return result;
  };
}
