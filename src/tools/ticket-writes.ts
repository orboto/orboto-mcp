import { specReleaseInfo, MILESTONE_REF_PARAM, formatEstimateMinutes, noTimeBody, runDoneGate, closeTarget, duplicateNeedsOriginal, CLOSE_RESOLUTIONS, type CloseResolution } from './shared.js';
import { TicketSpecStateSchema, TicketTypeSchema, isAlreadyAssigned, type TicketSpecState, type TicketType } from './spec-schemas.js';
/**
 * ORB-244 Phase C Group 1 - ticket mutation tools.
 *
 * @see ORB-453
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { trimSimilarEntries } from './similar-projection.js';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import { resolveProjectByKey, resolveTicketByKey, resolveByName, type TicketRow } from './shared.js';
import { resolveMilestoneByNameOrId } from './milestones.js';
import type { BuildsFromWarning } from './design.js';
import { mentionLine, type CommentResponse } from './comment-response.js';
import { testNameLockResult } from './test-name-lock-result.js';

const STATUS_CATEGORIES = ['todo', 'in_progress', 'in_review', 'done', 'wont_fix'] as const;
type StatusCategory = (typeof STATUS_CATEGORIES)[number];

const CATEGORY_TO_LEGACY: Record<StatusCategory, string> = {
  todo: 'TODO',
  in_progress: 'IN_PROGRESS',
  in_review: 'IN_REVIEW',
  done: 'DONE',
  wont_fix: 'WONT_FIX',
};

interface MemberRow {
  userId: string;
  user: { email: string; fullName: string | null };
  role: { name: string };
}

async function resolveAssigneeId(
  client: OrbotoClient,
  projectId: string,
  email: string,
): Promise<string> {
  const members = await client.get<MemberRow[]>(`/projects/${projectId}/members`);
  const m = members.find((x) => x.user.email.toLowerCase() === email.toLowerCase());
  if (!m) throw new Error(`No project member with email "${email}".`);
  return m.userId;
}

/** Resolve a milestone reference (name OR UUID) to its id. Delegates to
 *  the shared resolver so UUID lookups + ambiguous-name rejection behave
 *  identically here and on the milestone CRUD tools (ORB-1058). */
async function resolveMilestoneId(
  client: OrbotoClient,
  projectId: string,
  milestoneNameOrId: string,
): Promise<string> {
  return (await resolveMilestoneByNameOrId(client, projectId, milestoneNameOrId)).id;
}

/** Render the "ticket created/updated" line every mutation tool ends
 *  with - keeps responses uniform and easy to chain. */
function ticketSummaryText(action: string, t: TicketRow): string {
  const estimate = t.estimatedTimeMinutes > 0 ? `, estimate ${formatEstimateMinutes(t.estimatedTimeMinutes)}` : '';
  return `${action}: [${t.ticketKey}] ${t.title} (${t.statusName ?? t.status}${estimate})`;
}

function ticketStructured(t: TicketRow) {
  return {
    key: t.ticketKey,
    title: t.title,
    status: t.statusName ?? t.status,
    statusCategory: t.statusCategory ?? null,
    type: t.type,
    priority: t.priority,
    specState: t.specState ?? 'none',
    ...specReleaseInfo(t),
    deliveryMode: t.deliveryMode ?? 'implementation',
    dueDate: t.dueDate,
    isPrivate: t.isPrivate,
    estimatedTimeMinutes: t.estimatedTimeMinutes ?? 0,
  };
}

export const createTicketToolConfig = {
  title: 'Create a ticket',
  description:
    'Create a ticket in a project. Creating more than ~3 tickets? Use `orboto_bulk_create_tickets` instead - one call, one compact response. Returns the new ticket\'s key (e.g. "ACME-42") so callers can chain follow-ups. **Read the new key from `structuredContent.createdTicketKey` (ORB-1176) - never from `similarWarnings[].ticketKey`, which are OTHER, possibly-duplicate tickets.** The caller must have `ticket:create` on the project. **Duplicate-detection safety-net (ORB-831):** if `similarWarnings` appears in the response with one or more entries, the ticket WAS created but you should review whether to close it as a duplicate of the listed ticket(s) instead. The warnings are advisory - never blocking - but each entry is a ticket the system thinks the new one overlaps with. Prefer `orboto_check_similar` BEFORE creating when you want a dry-run. **Deferred check under load (ORB-1437):** if `duplicateCheckDeferred: true` appears, the project was under a create burst so the duplicate-check was run in the background instead of inline - `similarWarnings` is then empty because it did NOT run synchronously, which is NOT the same as "no duplicates found". A strong match, if any, is posted as an advisory comment on the new ticket a moment later; check the ticket comments before treating it as new work. **Duplicate-check recall (ORB-1121):** when you search/check-similar first, results rank by term co-occurrence - a long, solution-framed title with rare terms can return 0 hits even when a short, symptom-framed dup sharing one distinctive token exists. Probe with a single distinctive STABLE token (file/component/error-string fragment), keep queries SHORT, and search the SYMPTOM not your fix; a 0-result long query is not "no dup". **Language-mismatch warning (ORB-890):** if `languageWarning` appears, the ticket was written in a language different from the workspace default. Consider rewriting in the expected language so search + duplicate-detection stay consistent. Non-blocking. **Before a mass-create (ORB-989):** call `orboto_whoami` first - its `workspaceLocale` field is the language you should write every ticket in. If the same `languageWarning` repeats, write the rest of the batch in the workspace language and continue. **Strict mode (ORB-990):** if the workspace enforces ticket language, a mismatch is rejected (the tool returns a `blocked` result, not a created ticket) - rewrite in the workspace language, or set `allowLanguageMismatch: true` only when the language is genuinely intentional. **Hard duplicate-block (ORB-1471, ORB-2185):** a workspace can REFUSE a create - the tool returns `duplicateBlocked` (no ticket) with the candidates. ONLY an AI-embedding match at/above the threshold against an OPEN ticket blocks; a text match and a closed match stay warnings, and a text match is printed WITHOUT a percentage because a text rank is relative, not a similarity. Extend one of the candidates, or retry with `allowDuplicate: true` AND a `duplicateJustification` (saved as a comment). **Test-name lock (ORB-3455):** an open ticket naming the same failing test refuses the create (`testNameLocked` names it); comment there, same override. `duplicateCheckDegraded: true` = the block was on but only text candidates existed, so nothing could be compared and the create went through unchecked. '
    + '**Pre-flight (ORB-2162):** `dryRun: true` runs the same language, type, label and duplicate checks the write runs and returns their verdicts WITHOUT creating anything - `structuredContent.preflight` carries `ok`, `severity`, `blockedBy` and one verdict per check, each with the exact message the real create would answer with. Use it when a create would otherwise cost a round trip to fix the payload afterwards; re-send the same arguments without `dryRun` once the verdicts are clean. '
    + '**Builds from (ORB-3188):** `buildsFrom` (a design handle: doc key, ticket key or UUID) links the new ticket as a build ticket of that design; a link that cannot be written leaves the ticket created and returns `buildsFromWarning` with its code. '
    + '**Estimate (ORB-3100):** an agent account must pass `estimate` (your own time) for a story, task or bug, else 400 `errors.tickets.estimate_required`. '
    + '**Decision (ORB-3399):** `type: "decision"` is a question to a person; name the person who decides in `assigneeEmails` (an active internal person, not an agent account), else 400 `errors.tickets.decision_needs_decider`. No agent works on it or holds it as R or A (409 `errors.tickets.decision_not_claimable`); its delivery mode is `admin`, and the tickets that depend on it wake when it closes. '
    + '**Test (ORB-3556):** `type: "test"` is a test case; needs test management on (409 `errors.tests.module_not_enabled`), never queued. '
    + '**Parameter notes.** `deliveryMode` (ORB-1608) is the role-aware commit policy that replaced the blanket one-commit-per-ticket rule: implementation/docs expect exactly one linked commit (closing without one is a non-blocking warning); review/admin/epic never expect one - reviews are read-only, admin work carries external evidence, epics derive completion from their children; unset defaults to "epic" when type=epic, "admin" when type=decision, else "implementation". `milestone` takes a key ("ORB-M3"), a name, or a UUID and is looked up in the project including closed milestones - unknown or ambiguous is an error, so pass the key/UUID when a name repeats. `labels` and `assigneeEmails` attach ATOMICALLY inside the create (ORB-1416): an unknown label or non-member email rolls the whole create back with a 400, leaving no orphan ticket - there is no separate attach call to retry.',
  inputSchema: z.object({
    projectKey: z.string().min(1),
    title: z.string().min(1).max(255),
    description: z.string().optional(),
    type: TicketTypeSchema.optional(),
    priority: z.enum(['blocker', 'high', 'normal', 'low', 'trivial']).optional(),
    override: z.boolean().optional(),
    reason: z.string().trim().min(1).max(2000).optional(),
    specState: TicketSpecStateSchema.optional(),
    deliveryMode: z.enum(['implementation', 'docs', 'review', 'admin', 'epic']).optional(),
    milestone: z.string().optional().describe(MILESTONE_REF_PARAM),
    assigneeEmails: z.array(z.string().email()).max(100).optional().describe('Project-member emails.'),
    labels: z.array(z.string()).max(100).optional(),
    parentTicketKey: z.string().optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    isPrivate: z.boolean().optional(),
    allowLanguageMismatch: z.boolean().optional().describe('Override the language block.'),
    allowDuplicate: z.boolean().optional().describe('Override the duplicate block.'),
    duplicateJustification: z.string().optional(),
    dryRun: z.boolean().optional().describe('Pre-flight only: return the verdicts, create nothing.'),
    estimate: z.string().optional().describe('2h, 1h30m, 1.5d'), buildsFrom: z.string().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};

export function makeCreateTicketHandler(client: OrbotoClient) {
  return async (input: {
    projectKey: string; title: string; description?: string;
    type?: TicketType;
    priority?: 'blocker' | 'high' | 'normal' | 'low' | 'trivial';
    override?: boolean;
    reason?: string;
    specState?: TicketSpecState;
    deliveryMode?: 'implementation' | 'docs' | 'review' | 'admin' | 'epic';
    milestone?: string; assigneeEmails?: string[]; labels?: string[];
    parentTicketKey?: string; dueDate?: string; isPrivate?: boolean;
    allowLanguageMismatch?: boolean;
    allowDuplicate?: boolean; duplicateJustification?: string;
    dryRun?: boolean;
    estimate?: string; buildsFrom?: string;
  }): Promise<CallToolResult> => {
    const project = await resolveProjectByKey(client, input.projectKey);

    if (input.dryRun) {
      const parentTicketId = input.parentTicketKey
        ? (await resolveTicketByKey(client, input.parentTicketKey)).id
        : undefined;
      const preflight = await client.post<TicketPreflight>(`/projects/${project.id}/tickets/preflight`, {
        title: input.title,
        description: input.description ?? null,
        ...(input.type ? { type: input.type } : {}),
        ...(input.labels && input.labels.length > 0 ? { labelNames: input.labels } : {}),
        ...(parentTicketId ? { parentTicketId } : {}),
        ...(input.estimate ? { estimate: input.estimate } : {}),
      });
      return preflightResult(preflight, input.projectKey);
    }

    const body: Record<string, unknown> = {
      title: input.title,
      description: input.description ?? null,
      type: input.type ?? 'task',
      priority: input.priority ?? 'normal',
      isPrivate: input.isPrivate ?? false,
      ...(input.override !== undefined ? { override: input.override } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.specState ? { specState: input.specState } : {}),
      ...(input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}),
      ...(input.estimate ? { estimate: input.estimate } : {}),
    };
    if (input.allowDuplicate && input.duplicateJustification) body.duplicateJustification = input.duplicateJustification;
    if (input.dueDate) body.dueDate = input.dueDate;
    if (input.milestone) body.milestoneId = await resolveMilestoneId(client, project.id, input.milestone);
    if (input.parentTicketKey) {
      const parent = await resolveTicketByKey(client, input.parentTicketKey);
      body.parentTicketId = parent.id;
    }
    if (input.labels && input.labels.length > 0) body.labelNames = input.labels;
    if (input.assigneeEmails && input.assigneeEmails.length > 0) body.assigneeEmails = input.assigneeEmails;
    if (input.buildsFrom) body.buildsFrom = input.buildsFrom;

    const qs: string[] = [];
    if (input.allowLanguageMismatch) qs.push('allowLanguageMismatch=true');
    if (input.allowDuplicate) qs.push('allowDuplicate=true');
    const createPath = `/projects/${project.id}/tickets${qs.length ? `?${qs.join('&')}` : ''}`;
    let created: CreatedTicket;
    try {
      created = await client.post<CreatedTicket>(createPath, body);
    } catch (err) {
      const locked = testNameLockResult(err);
      if (locked) return locked;
      const dup = duplicateBlockResult(err);
      if (dup) return dup;
      const blocked = languageBlockResult(err, 'Ticket create');
      if (blocked) return blocked;
      throw err;
    }

    const warnings = created.similarWarnings ?? [];
    const langWarning = created.languageWarning;
    const deferred = created.duplicateCheckDeferred === true;
    const degraded = created.duplicateCheckDegraded === true;
    const baseText = ticketSummaryText('Created', created);
    const parts: string[] = [baseText];
    if (deferred) {
      parts.push(
        `\nℹ Duplicate-check deferred - the project is under high create load, so the check runs in the background. `
        + `An empty duplicate list here does NOT mean "no duplicates". If a strong match is found, an advisory comment `
        + `will be posted on [${created.ticketKey}] shortly; review it before treating this as new work.`,
      );
    }
    if (degraded) {
      parts.push(
        `\nℹ Duplicate-check degraded - the workspace blocks duplicates, but this check found only full-text candidates. `
        + `A text rank is relative (the best match always scores 1.000), so nothing could be compared with the threshold and the create was allowed. `
        + `Read the candidates below yourself; if embeddings are missing workspace-wide, tell the operator (orboto_embedding_status).`,
      );
    }
    if (warnings.length > 0) {
      parts.push(
        `\n⚠ Potential duplicates found - review before treating this as new work:\n${
          warnings.map((w) => `  - [${w.ticketKey ?? w.id.slice(0, 8)}] "${w.title}" (${formatSimilarity(w)})`).join('\n')
        }\n  If one of these covers the work, close [${created.ticketKey}] as a duplicate via orboto_close_ticket.`,
      );
    }
    if (langWarning) {
      parts.push(
        `\n⚠ Language mismatch - this ticket reads as "${langWarning.detected}" but the workspace default is "${langWarning.expected}". Consider rewriting in ${langWarning.expected.toUpperCase()} to keep search + duplicate-detection consistent across the project.`,
      );
    }
    const buildsFrom = created.buildsFromWarning;
    if (buildsFrom) parts.push(`\n⚠ Not linked to design ${buildsFrom.handle} (${buildsFrom.code}); the ticket was created. Link it with PUT /design-subjects/{design}/build-tickets/{ticket} (orboto_api_call).`);
    const text = parts.join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        ...ticketStructured(created),
        createdTicketKey: created.ticketKey,
        similarWarnings: trimSimilarEntries(warnings),
        ...(deferred ? { duplicateCheckDeferred: true } : {}),
        ...(degraded ? { duplicateCheckDegraded: true } : {}),
        ...(langWarning ? { languageWarning: langWarning } : {}), ...(buildsFrom ? { buildsFromWarning: buildsFrom } : {}),
      },
    };
  };
}

type CreatedTicket = TicketRow & {
  similarWarnings?: SimilarWarning[]; languageWarning?: LanguageWarning; duplicateCheckDeferred?: boolean; duplicateCheckDegraded?: boolean;
  buildsFromWarning?: BuildsFromWarning;
};

interface SimilarWarning {
  id: string;
  ticketKey: string | null;
  title: string;
  statusName: string | null;
  statusColor: string | null;
  statusCategory: string | null;
  similarity: number;
  matchMode: 'tsvector' | 'embedding';
}

interface PreflightVerdict {
  severity: 'ok' | 'warn' | 'block';
  message: string;
}

interface TicketPreflight {
  ok: boolean;
  severity: 'ok' | 'warn' | 'block';
  blockedBy: string[];
  verdicts: {
    language: PreflightVerdict & { code: string | null; detected: string | null; expected: string; enforced: boolean; hint?: { query: string } };
    type: PreflightVerdict & { value: string | null; allowed: string[] };
    labels: PreflightVerdict & { unknown: string[]; ambiguous: Array<{ name: string; matches: string[] }>; resolved: string[]; available: string[] };
    duplicates: PreflightVerdict & { threshold: number; topSimilarity: number; candidates: SimilarWarning[] };
    estimate?: PreflightVerdict & { required: boolean; minutes: number | null };
  };
}

/**
 * ORB-2162 - render the dry run: one line per verdict plus the next step.
 * Never an error result - a blocking verdict is the answer the caller asked
 * for, not a failed call.
 */
function preflightResult(preflight: TicketPreflight, projectKey: string): CallToolResult {
  const icon = { ok: '✓', warn: '⚠', block: '⛔' } as const;
  const lines = [
    preflight.ok
      ? `✓ Pre-flight clean for ${projectKey} - re-send the same arguments without dryRun to create the ticket.`
      : `⛔ Pre-flight BLOCKED for ${projectKey} (${preflight.blockedBy.join(', ')}) - nothing was created. Fix the payload and run the pre-flight again.`,
    `  ${icon[preflight.verdicts.language.severity]} language: ${preflight.verdicts.language.message}${preflight.verdicts.language.hint ? ` Keep it only on purpose: ${preflight.verdicts.language.hint.query}.` : ''}`,
    `  ${icon[preflight.verdicts.type.severity]} type: ${preflight.verdicts.type.message}`,
    `  ${icon[preflight.verdicts.labels.severity]} labels: ${preflight.verdicts.labels.message}`,
    `  ${icon[preflight.verdicts.duplicates.severity]} duplicates: ${preflight.verdicts.duplicates.message}`,
    ...(preflight.verdicts.estimate ? [`  ${icon[preflight.verdicts.estimate.severity]} estimate: ${preflight.verdicts.estimate.message}`] : []),
  ];
  for (const c of preflight.verdicts.duplicates.candidates) {
    lines.push(`      - [${c.ticketKey ?? c.id.slice(0, 8)}] "${c.title}" (${formatSimilarity(c)})`);
  }
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: {
      preflight: {
        ok: preflight.ok,
        severity: preflight.severity,
        blockedBy: preflight.blockedBy,
        verdicts: {
          ...preflight.verdicts,
          duplicates: {
            ...preflight.verdicts.duplicates,
            candidates: trimSimilarEntries(preflight.verdicts.duplicates.candidates),
          },
        },
      },
    },
  };
}

interface LanguageWarning {
  code?: 'language_mismatch';
  severity?: 'warn' | 'block';
  detected: string;
  expected: string;
}

interface SummaryWarning {
  code: 'missing_transition_summary';
  message: string;
}

/** Append the summaryWarning (ORB-1332) to a move/close result - extra text
 *  line + the structured field - so both the model's prose read and any
 *  structured consumer see it. No-op when the backend didn't warn. */
function withSummaryWarning(
  result: CallToolResult,
  warning: SummaryWarning | undefined,
): CallToolResult {
  if (!warning) return result;
  const existing = result.content[0];
  const baseText = existing && existing.type === 'text' ? existing.text : '';
  return {
    content: [{ type: 'text', text: `${baseText}\n⚠ ${warning.message}` }],
    structuredContent: { ...(result.structuredContent ?? {}), summaryWarning: warning },
  };
}

interface DeliveryModeWarning {
  code: 'no_commit_linked' | 'git_delivery_failing';
  message: string;
}

/** Append the deliveryModeWarning (ORB-1608) to a move/close result - same
 *  shape as `withSummaryWarning` above, sibling advisory. Chainable: both
 *  can append onto the same result independently. No-op when the backend
 *  didn't warn. */
function withDeliveryModeWarning(
  result: CallToolResult,
  warning: DeliveryModeWarning | undefined,
): CallToolResult {
  if (!warning) return result;
  const existing = result.content[0];
  const baseText = existing && existing.type === 'text' ? existing.text : '';
  return {
    content: [{ type: 'text', text: `${baseText}\n⚠ ${warning.message}` }],
    structuredContent: { ...(result.structuredContent ?? {}), deliveryModeWarning: warning },
  };
}

/**
 * ORB-990 - turn a strict-language 422 into a clear, non-throwing tool
 * result. The backend body is `{ error, languageWarning }`; we surface
 * the block reason and tell the agent how to proceed (rewrite, or retry
 * with the override) instead of letting the raw API error bubble up.
 * Returns null if the error isn't a language-enforcement 422.
 */
function languageBlockResult(err: unknown, verb: string): CallToolResult | null {
  if (!(err instanceof OrbotoApiError) || err.status !== 422) return null;
  let parsed: { error?: string; languageWarning?: LanguageWarning; hint?: { query?: string } } = {};
  try { parsed = JSON.parse(err.body) as typeof parsed; } catch { /* non-JSON body */ }
  if (!parsed.languageWarning) return null;
  const lw = parsed.languageWarning;
  const retry = `retry the same call with ${parsed.hint?.query ?? 'allowLanguageMismatch=true'}`;
  const text = `⛔ ${verb} blocked - strict ticket-language enforcement is on.\n` +
    `This content reads as "${lw.detected}" but the workspace language is "${lw.expected}".\n` +
    `Rewrite it in ${lw.expected.toUpperCase()}, or - only if you are sure the language is intentional - ${retry}.`;
  return {
    content: [{ type: 'text', text }],
    structuredContent: { blocked: true, languageWarning: lw, ...(parsed.hint ? { hint: parsed.hint } : {}) },
    isError: true,
  };
}

/**
 * ORB-1471 - turn the hard duplicate-block 409 into a clear, non-throwing
 * tool result that surfaces the candidate list VERBATIM plus the exact
 * override recipe. The backend body is
 * `{ error, errorKey, similarWarnings, threshold, topSimilarity }`.
 * Returns null if the error isn't a duplicate-block 409.
 */
function duplicateBlockResult(err: unknown): CallToolResult | null {
  if (!(err instanceof OrbotoApiError) || err.status !== 409) return null;
  let parsed: {
    error?: string; errorKey?: string;
    similarWarnings?: SimilarWarning[]; threshold?: number; topSimilarity?: number;
    decidingMode?: 'embedding'; decidingTicketKey?: string | null;
  } = {};
  try { parsed = JSON.parse(err.body) as typeof parsed; } catch { /* non-JSON body */ }
  if (!parsed.similarWarnings) return null;
  const candidates = parsed.similarWarnings;
  const lines = candidates.map((w) => `  - [${w.ticketKey ?? w.id.slice(0, 8)}] "${w.title}" (${formatSimilarity(w)})`);
  const decidedBy = parsed.decidingTicketKey
    ? `${parsed.decidingTicketKey}, AI embedding match`
    : 'an AI embedding match';
  const text =
    `⛔ Ticket create BLOCKED - this looks like a duplicate (top match ${Math.round((parsed.topSimilarity ?? 0) * 100)}%, block threshold ${Math.round((parsed.threshold ?? 0) * 100)}%, decided by ${decidedBy} on an OPEN ticket).\n` +
    `Existing tickets it overlaps with:\n${lines.join('\n')}\n` +
    `Extend or comment on one of these instead. If you have confirmed NONE of them cover this work, retry orboto_create_ticket with allowDuplicate: true AND a duplicateJustification explaining why it is not a duplicate (it is saved as a comment on the new ticket).`;
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      duplicateBlocked: true,
      threshold: parsed.threshold ?? null,
      topSimilarity: parsed.topSimilarity ?? null,
      decidingMode: parsed.decidingMode ?? 'embedding',
      decidingTicketKey: parsed.decidingTicketKey ?? null,
      similarWarnings: trimSimilarEntries(candidates),
    },
    isError: true,
  };
}

/** ORB-2185 - a full-text rank is relative, so a text match is never a percentage. */
function formatSimilarity(w: SimilarWarning): string {
  const score = w.matchMode === 'embedding' ? `${Math.round(w.similarity * 100)}% AI match` : 'text match';
  return w.statusName ? `${w.statusName}, ${score}` : score;
}

export const updateTicketToolConfig = {
  title: 'Update a ticket',
  description:
    'Patch one or more fields on a ticket. Patchable: title, description, customerSummary, type, priority, specState, deliveryMode, dueDate, startDate, isPrivate, estimate (`2h`, `1.5d`), estimatedTimeMinutes, labelNames, assigneeEmails. `labelNames` and `assigneeEmails` REPLACE the ticket\'s labels and assignees (ORB-3175): `[]` clears, an omitted field stays as it is, and an unknown label or an email of no project member refuses the whole patch with a 400. `customerSummary` is the customer-facing text shown in the customer project report instead of the internal description; null or empty falls back to an AI distillation or the title. `deliveryMode` is the role-aware commit policy (ORB-1608) - see `orboto_create_ticket` for the mode semantics. Use `orboto_move_ticket` for status, `orboto_set_milestone` for milestone, `orboto_assign` / `orboto_unassign` to add or remove one member, and `orboto_label_ticket` / `orboto_unlabel_ticket` to add or remove one label.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    patch: z.object({
      title: z.string().min(1).max(255).optional(),
      description: z.string().optional(),
      customerSummary: z.string().max(2000).nullable().optional().describe('Report text; null uses AI/title.'),
      type: TicketTypeSchema.optional(),
      priority: z.enum(['blocker', 'high', 'normal', 'low', 'trivial']).optional(),
      specState: TicketSpecStateSchema.optional(),
      deliveryMode: z.enum(['implementation', 'docs', 'review', 'admin', 'epic']).optional(),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      isPrivate: z.boolean().optional(),
      estimatedTimeMinutes: z.number().int().nonnegative().optional(),
      estimate: z.string().optional(),
      labelNames: z.array(z.string()).max(100).optional().describe('Replaces all labels; [] clears.'), assigneeEmails: z.array(z.string()).max(100).optional().describe('Replaces all assignees; [] clears.'),
      duplicateOf: z.null().optional(),
    }).refine((p) => Object.keys(p).length > 0, { message: 'patch must include at least one field' }),
    allowLanguageMismatch: z.boolean().optional().describe('Retry a language block.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeUpdateTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey, patch, allowLanguageMismatch }: {
    ticketKey: string;
    patch: Record<string, unknown>;
    allowLanguageMismatch?: boolean;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const patchPath = `/projects/${ticket.projectId}/tickets/${ticket.id}${allowLanguageMismatch ? '?allowLanguageMismatch=true' : ''}`;
    let updated: TicketRow & { languageWarning?: LanguageWarning };
    try {
      updated = await client.patch<TicketRow & { languageWarning?: LanguageWarning }>(patchPath, patch);
    } catch (err) {
      const blocked = languageBlockResult(err, 'Ticket update');
      if (blocked) return blocked;
      throw err;
    }
    const langWarning = updated.languageWarning;
    const parts = [ticketSummaryText('Updated', updated)];
    if (langWarning) {
      parts.push(
        `\n⚠ Language mismatch - this ticket reads as "${langWarning.detected}" but the workspace default is "${langWarning.expected}". Consider rewriting in ${langWarning.expected.toUpperCase()} to keep search + duplicate-detection consistent.`,
      );
    }
    return {
      content: [{ type: 'text', text: parts.join('\n') }],
      structuredContent: {
        ...ticketStructured(updated),
        ...(langWarning ? { languageWarning: langWarning } : {}),
      },
    };
  };
}

export const moveTicketToolConfig = {
  title: 'Move a ticket',
  description:
    'Move a ticket to a status category. The API picks the project\'s first status with it. Needs `ticket:change_status`. Moving to `in_review` or `done` without a just-posted summary comment returns a non-blocking `summaryWarning` (ORB-1332): post what changed, the commit SHA and how to verify; `orboto_close_ticket` with a `comment` avoids it. Moving an `implementation`/`docs` ticket to `done` with zero linked commits returns a non-blocking `deliveryModeWarning` (ORB-1608/1642), omitted without a git connection; its codes are explained on `orboto_close_ticket`. **Timer (ORB-2687):** `in_review`, `done` and `wont_fix` stop and book your own running timer on the ticket (a close also finishes your work sessions); `keepTimer: true` keeps them. **Agent close gate (ORB-3101):** an agent account moves into `done` only with booked time on the ticket (your timer books with the move) or `noTime`, the reason there is none; otherwise `errors.tickets.done_needs_time`.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    statusCategory: z.enum(STATUS_CATEGORIES),
    keepTimer: z.boolean().optional(),
    noTime: z.string().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

interface CloseTimerFields { timerStopped?: boolean; timerMinutes?: number; workSessionsFinished?: number; timerKept?: boolean; timerRefused?: string }

function timerLine(r: CloseTimerFields): string | null {
  if (r.timerKept) return 'Timer kept running (keepTimer).';
  if (r.timerRefused) return `Timer not stopped: ${r.timerRefused}.`;
  if (r.timerStopped) return `Timer stopped: ${r.timerMinutes ?? 0} min booked${r.workSessionsFinished ? `, ${r.workSessionsFinished} work session(s) finished` : ''}.`;
  return null;
}

function timerStructured(r: CloseTimerFields) {
  return {
    timerStopped: r.timerStopped ?? false,
    timerMinutes: r.timerMinutes ?? 0,
    ...(r.workSessionsFinished ? { workSessionsFinished: r.workSessionsFinished } : {}),
    ...(r.timerKept ? { timerKept: true } : {}),
    ...(r.timerRefused ? { timerRefused: r.timerRefused } : {}),
  };
}

export function makeMoveTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey, statusCategory, keepTimer, noTime }: {
    ticketKey: string; statusCategory: StatusCategory; keepTimer?: boolean; noTime?: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const updated = await client.patch<TicketRow & CloseTimerFields & { summaryWarning?: SummaryWarning; deliveryModeWarning?: DeliveryModeWarning }>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}`,
      { status: CATEGORY_TO_LEGACY[statusCategory], ...(keepTimer ? { keepTimer: true } : {}), ...noTimeBody(noTime) },
    );
    const timer = timerLine(updated);
    return withDeliveryModeWarning(withSummaryWarning({
      content: [{ type: 'text', text: [ticketSummaryText('Moved', updated), ...(timer ? [timer] : [])].join('\n') }],
      structuredContent: { ...ticketStructured(updated), ...(updated.timerStopped === undefined ? {} : timerStructured(updated)) },
    }, updated.summaryWarning), updated.deliveryModeWarning);
  };
}

export const closeTicketToolConfig = {
  title: 'Close a ticket',
  description:
    'Close a ticket as `resolution` (done, wont_fix, duplicate), optionally after a comment. `done` (default) moves to the done status; `wont_fix` to the first wont_fix status; `duplicate` to the wont_fix status named "Duplicate", else the first wont_fix one (ORB-3340), and only with `duplicateOf` (ORB-3516: the Duplicate status refuses a ticket without the one it repeats); use it for superseded, rejected or duplicate work. **`duplicateOf` (ORB-3456):** key of the ticket this one repeats (any project you belong to), recorded as a confirmed duplicate. Without `resolution` an open ticket moves to Duplicate, a closed one keeps status and closedAt; self and cycles are refused. `orboto_update_ticket` `patch.duplicateOf: null` or a reopen removes it. More than ~3 tickets? Use `orboto_bulk_close_tickets`. A `comment` doubles as the transition summary and suppresses the ORB-1332 `summaryWarning` (no comment and none in the last few minutes returns it, non-blocking). **Timer (ORB-2687):** the close stops and books your own running timer and finishes your own work sessions on the ticket (answers `timerStopped`, `timerMinutes`); `keepTimer: true` keeps both. Other users\' and sessions\' timers are never touched. **Agent close gate (ORB-3101):** an agent account moves into `done` only with booked time on the ticket (your timer books with the move) or `noTime`, the reason there is none; otherwise `errors.tickets.done_needs_time`. **Delivery-mode warning (ORB-1608/1642):** an `implementation`/`docs` ticket closed with zero linked commits returns a non-blocking `deliveryModeWarning`, omitted when the project has no git connection. `no_commit_linked` = healthy connection, link a commit or change deliveryMode via `orboto_update_ticket`; `git_delivery_failing` = the connection looks unhealthy, check it first.',
  inputSchema: z.object({
    ticketKey: z.string(),
    comment: z.string().optional(),
    keepTimer: z.boolean().optional(), noTime: z.string().optional(),
    resolution: z.enum(CLOSE_RESOLUTIONS).optional(),
    duplicateOf: z.string().optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeCloseTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey, comment, keepTimer, noTime, resolution, duplicateOf }: { ticketKey: string; comment?: string; keepTimer?: boolean; noTime?: string; resolution?: CloseResolution; duplicateOf?: string }): Promise<CallToolResult> => {
    const original = duplicateOf?.trim() ?? '';
    if (resolution === 'duplicate' && !original) return duplicateNeedsOriginal('orboto_close_ticket');
    const ticket = await resolveTicketByKey(client, ticketKey);
    const target = original && !resolution ? {} : await closeTarget(client, ticket.projectId, resolution);
    const extra = { ...(keepTimer ? { keepTimer: true } : {}), ...noTimeBody(noTime), ...(original ? { duplicateOf: original } : {}) };
    if (comment) await runDoneGate(client, ticket, extra, target);
    if (comment) await client.post(`/tickets/${ticket.id}/comments`, { content: comment });
    const updated = await client.patch<TicketRow & CloseTimerFields & { summaryWarning?: SummaryWarning; deliveryModeWarning?: DeliveryModeWarning }>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}`,
      { ...target, ...extra },
    );
    const timer = timerLine(updated);
    return withDeliveryModeWarning(withSummaryWarning({
      content: [{ type: 'text', text: [ticketSummaryText('Closed', updated), ...(timer ? [timer] : [])].join('\n') }],
      structuredContent: { ...ticketStructured(updated), ...timerStructured(updated) },
    }, updated.summaryWarning), updated.deliveryModeWarning);
  };
}

export const deleteTicketToolConfig = {
  title: 'Permanently delete a ticket',
  description:
    'DESTRUCTIVE, IRREVERSIBLE hard-delete of a ticket (by key): row and history gone, a `ticket.deleted` event + webhook fire. Strongly prefer moving the ticket to `wont_fix` (orboto_move_ticket) or closing it instead - wont_fix keeps the history and analytics intact. Only hard-delete a ticket that should truly never have existed (accidental duplicate, spam). Caller must have `ticket:delete`.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeDeleteTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey }: { ticketKey: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    await client.delete(`/projects/${ticket.projectId}/tickets/${ticket.id}`);
    const key = ticket.ticketKey ?? ticketKey;
    return {
      content: [{ type: 'text', text: `Permanently deleted ${key}. This cannot be undone.` }],
      structuredContent: { deleted: true, ticketKey: key, id: ticket.id },
    };
  };
}

export const commentToolConfig = {
  title: 'Post a comment',
  description:
    'Post Markdown. isInternal=true hides it from guests. Attachment drafts are claimed atomically with the comment; never use public ticket uploads for private comments. Mention a person with the markup `@[Full Name](user:<uuid>)` - the UUIDs come from `orboto_list_users`. The response reports `mentions` (tokens that resolved to a user, who is then notified) and `unresolvedMentions` (tokens that named nobody); a mention is never silently dropped. On a decision, `decisionAnswer` says whether the comment woke the asking session; a comment from an agent session never answers a decision.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    text: z.string().min(1),
    isInternal: z.boolean().optional().describe('Default false: guests can read.'),
    attachmentDraftIds: z.array(z.guid()).max(20).optional().describe('Private /attachment-drafts/tickets/:ticketId uploads only.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};

export function makeCommentHandler(client: OrbotoClient) {
  return async ({ ticketKey, text, isInternal, attachmentDraftIds }: {
    ticketKey: string; text: string; isInternal?: boolean; attachmentDraftIds?: string[];
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const created = await client.post<CommentResponse>(
      `/tickets/${ticket.id}/comments`,
      { content: text, isInternal: isInternal ?? false, ...(attachmentDraftIds ? { attachmentDraftIds } : {}) },
    );
    const mentions = mentionLine(created);
    return {
      content: [{
        type: 'text',
        text: [
          `Posted comment on [${ticket.ticketKey}]${created.isInternal ? ' (internal)' : ''}.`,
          ...(mentions ? [mentions] : []),
          ...(created.decisionAnswer?.message ? [created.decisionAnswer.message] : []),
        ].join('\n'),
      }],
      structuredContent: {
        ticketKey: ticket.ticketKey,
        commentId: created.id,
        isInternal: created.isInternal,
        createdAt: created.createdAt,
        mentions: created.mentions ?? [],
        unresolvedMentions: created.unresolvedMentions ?? [],
        ...(created.decisionAnswer ? { decisionAnswer: created.decisionAnswer } : {}),
      },
    };
  };
}

export const updateCommentToolConfig = {
  title: 'Edit a ticket comment',
  description:
    'Edit the text of a comment you authored (super-admins can edit any). Markdown. The prior text is snapshotted into the comment\'s revision history. Pass the commentId - from orboto_comment\'s response or orboto_get_ticket.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    commentId: z.guid(),
    text: z.string().min(1).describe('New comment body.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeUpdateCommentHandler(client: OrbotoClient) {
  return async ({ ticketKey, commentId, text }: {
    ticketKey: string; commentId: string; text: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const updated = await client.patch<CommentResponse>(
      `/tickets/${ticket.id}/comments/${commentId}`,
      { content: text },
    );
    return {
      content: [{ type: 'text', text: `Edited comment ${commentId.slice(0, 8)} on [${ticket.ticketKey}].` }],
      structuredContent: { ticketKey: ticket.ticketKey, commentId: updated.id, editedAt: updated.createdAt },
    };
  };
}

export const deleteCommentToolConfig = {
  title: 'Delete a ticket comment',
  description:
    'Delete a comment. You can always delete your own; deleting another user\'s comment needs the `comment:delete_others` permission in the project (super-admins always can). Pass the commentId - from orboto_comment\'s response or orboto_get_ticket.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    commentId: z.guid(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeDeleteCommentHandler(client: OrbotoClient) {
  return async ({ ticketKey, commentId }: { ticketKey: string; commentId: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    await client.delete(`/tickets/${ticket.id}/comments/${commentId}`);
    return {
      content: [{ type: 'text', text: `Deleted comment ${commentId.slice(0, 8)} on [${ticket.ticketKey}].` }],
      structuredContent: { ticketKey: ticket.ticketKey, commentId, deleted: true },
    };
  };
}

export const assignToolConfig = {
  title: 'Assign a user',
  description:
    'Add a project member as an assignee on a ticket. Multi-assignee is supported - this adds, it does not replace. Use `orboto_unassign` to remove.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    assigneeEmail: z.string().email(),
    override: z.boolean().optional(),
    reason: z.string().trim().min(1).max(2000).optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeAssignHandler(client: OrbotoClient) {
  return async ({ ticketKey, assigneeEmail, override, reason }: {
    ticketKey: string; assigneeEmail: string; override?: boolean; reason?: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const userId = await resolveAssigneeId(client, ticket.projectId, assigneeEmail);
    await client.post(`/projects/${ticket.projectId}/tickets/${ticket.id}/assignees/${userId}`, { override, reason }).catch((error) => {
      if (!(error instanceof OrbotoApiError) || error.status !== 409 || !isAlreadyAssigned(error.body)) throw error;
    });
    return {
      content: [{ type: 'text', text: `Assigned ${assigneeEmail} to [${ticket.ticketKey}].` }],
      structuredContent: { ticketKey: ticket.ticketKey, assignedEmail: assigneeEmail },
    };
  };
}

export const unassignToolConfig = {
  title: 'Unassign a user',
  description: 'Remove a project member as an assignee. The ticket can become unassigned.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    assigneeEmail: z.string().email(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeUnassignHandler(client: OrbotoClient) {
  return async ({ ticketKey, assigneeEmail }: {
    ticketKey: string; assigneeEmail: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const userId = await resolveAssigneeId(client, ticket.projectId, assigneeEmail);
    try {
      await client.delete(`/projects/${ticket.projectId}/tickets/${ticket.id}/assignees/${userId}`);
    } catch (err) {
      if (err instanceof OrbotoApiError && err.status === 404) {
        return {
          content: [{ type: 'text', text: `${assigneeEmail} wasn't assigned to [${ticket.ticketKey}].` }],
          structuredContent: { ticketKey: ticket.ticketKey, alreadyUnassigned: true },
        };
      }
      throw err;
    }
    return {
      content: [{ type: 'text', text: `Unassigned ${assigneeEmail} from [${ticket.ticketKey}].` }],
      structuredContent: { ticketKey: ticket.ticketKey, unassignedEmail: assigneeEmail },
    };
  };
}

async function resolveLabelId(client: OrbotoClient, projectId: string, name: string): Promise<string> {
  const labels = await client.get<Array<{ id: string; name: string }>>(`/projects/${projectId}/labels`);
  const { match, ambiguous } = resolveByName(labels, name, (l) => l.name);
  if (ambiguous) {
    const list = ambiguous.map((l) => `"${l.name}" (${l.id})`).join(', ');
    throw new Error(`Label name "${name}" is ambiguous - ${ambiguous.length} labels match: ${list}.`);
  }
  if (!match) {
    throw new Error(`No label named "${name}" in this project. Create it first with orboto_create_label.`);
  }
  return match.id;
}

export const labelTicketToolConfig = {
  title: 'Add a label',
  description:
    'Attach an existing label (by name) to a ticket. The label must already exist - create it with orboto_create_label first. Idempotent: a label already on the ticket is a no-op. Needs ticket:edit.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    label: z.string().min(1),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeLabelTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey, label }: { ticketKey: string; label: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const labelId = await resolveLabelId(client, ticket.projectId, label);
    await client.post(`/projects/tickets/${ticket.id}/labels/${labelId}`, {});
    return {
      content: [{ type: 'text', text: `Added label "${label}" to [${ticket.ticketKey}].` }],
      structuredContent: { ticketKey: ticket.ticketKey, label },
    };
  };
}

export const unlabelTicketToolConfig = {
  title: 'Remove a label',
  description: 'Detach a label (by name) from a ticket. Idempotent: a label not on the ticket is a no-op. Needs ticket:edit.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    label: z.string().min(1),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeUnlabelTicketHandler(client: OrbotoClient) {
  return async ({ ticketKey, label }: { ticketKey: string; label: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const labelId = await resolveLabelId(client, ticket.projectId, label);
    await client.delete(`/projects/tickets/${ticket.id}/labels/${labelId}`);
    return {
      content: [{ type: 'text', text: `Removed label "${label}" from [${ticket.ticketKey}].` }],
      structuredContent: { ticketKey: ticket.ticketKey, label, removed: true },
    };
  };
}

export const setMilestoneToolConfig = {
  title: 'Set a ticket\'s milestone',
  description:
    'Move a ticket to another milestone, or off every milestone with null. Resolves the milestone by key (e.g. "ORB-M3"), name, OR UUID within the ticket\'s project (including closed/archived). If two milestones share a name, pass the key or UUID - an ambiguous name is rejected, not silently guessed.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    milestone: z.string().nullable().optional().describe('Key ("ORB-M3"), name or UUID (key if ambiguous); null removes it.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeSetMilestoneHandler(client: OrbotoClient) {
  return async ({ ticketKey, milestone }: {
    ticketKey: string; milestone?: string | null;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    let milestoneId: string | null = null;
    if (milestone) {
      milestoneId = await resolveMilestoneId(client, ticket.projectId, milestone);
    }
    const updated = await client.patch<TicketRow>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}`,
      { milestoneId },
    );
    return {
      content: [{
        type: 'text',
        text: milestoneId
          ? `Moved [${ticket.ticketKey}] to milestone "${milestone}".`
          : `Removed [${ticket.ticketKey}] from any milestone.`,
      }],
      structuredContent: ticketStructured(updated),
    };
  };
}

interface DependencyEdge {
  id: string;
  ticketKey: string | null;
  title: string | null;
  projectId: string | null;
  statusName: string | null;
  statusCategory: string | null;
  external?: boolean;
  resolved?: boolean;
}

export const addTicketDependencyToolConfig = {
  title: 'Add a ticket dependency',
  description:
    'Mark `ticketKey` as blocked by `dependsOnKey`. Wiring more than ~3 edges? Use `orboto_bulk_add_ticket_dependencies` instead. ORB-1614: the two tickets may live in DIFFERENT projects, as long as you can read both - the API 403s with a forbidden error otherwise. Self-dependencies and cycles (including cycles that span projects) are rejected.',
  inputSchema: z.object({
    ticketKey: z.string().min(3).describe('The blocked ticket.'),
    dependsOnKey: z.string().min(3).describe('The blocker; may be in another project.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
};

export function makeAddTicketDependencyHandler(client: OrbotoClient) {
  return async ({ ticketKey, dependsOnKey }: {
    ticketKey: string; dependsOnKey: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const dependsOn = await resolveTicketByKey(client, dependsOnKey);
    try {
      await client.post(
        `/projects/${ticket.projectId}/tickets/${ticket.id}/dependencies`,
        { dependsOnId: dependsOn.id },
      );
    } catch (err) {
      if (err instanceof OrbotoApiError && err.status === 409) {
        return {
          content: [{ type: 'text', text: `[${ticket.ticketKey}] already depends on [${dependsOn.ticketKey}].` }],
          structuredContent: { ticketKey: ticket.ticketKey, dependsOnKey: dependsOn.ticketKey, alreadyExisted: true },
        };
      }
      throw err;
    }
    return {
      content: [{
        type: 'text',
        text: `[${ticket.ticketKey}] now depends on [${dependsOn.ticketKey}] - must complete first.`,
      }],
      structuredContent: {
        ticketKey: ticket.ticketKey,
        dependsOnKey: dependsOn.ticketKey,
      },
    };
  };
}

export const removeTicketDependencyToolConfig = {
  title: 'Remove a ticket dependency',
  description: 'Drop the dependency edge from `ticketKey` to `dependsOnKey`. Idempotent - removing an edge that isn\'t there returns the same success.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
    dependsOnKey: z.string().min(3),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
};

export function makeRemoveTicketDependencyHandler(client: OrbotoClient) {
  return async ({ ticketKey, dependsOnKey }: {
    ticketKey: string; dependsOnKey: string;
  }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const dependsOn = await resolveTicketByKey(client, dependsOnKey);
    try {
      await client.delete(
        `/projects/${ticket.projectId}/tickets/${ticket.id}/dependencies/${dependsOn.id}`,
      );
    } catch (err) {
      if (err instanceof OrbotoApiError && err.status === 404) {
        return {
          content: [{ type: 'text', text: `[${ticket.ticketKey}] didn't depend on [${dependsOn.ticketKey}].` }],
          structuredContent: { ticketKey: ticket.ticketKey, dependsOnKey: dependsOn.ticketKey, alreadyAbsent: true },
        };
      }
      throw err;
    }
    return {
      content: [{
        type: 'text',
        text: `Removed dependency [${ticket.ticketKey}] → [${dependsOn.ticketKey}].`,
      }],
      structuredContent: {
        ticketKey: ticket.ticketKey,
        dependsOnKey: dependsOn.ticketKey,
      },
    };
  };
}

export const listTicketDependenciesToolConfig = {
  title: 'List a ticket\'s dependencies',
  description:
    'A ticket\'s dependencies both ways: `blockedBy` (finish first) and `blocks`. ORB-1614: an edge to a ticket you cannot read comes back as an opaque stub (no title/key/status - just whether it is still open); `external` marks another project.',
  inputSchema: z.object({
    ticketKey: z.string().min(3),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

/** ORB-1614 - a stubbed cross-project entry has `title: null`; render a
 *  fixed, non-identifying placeholder instead of the literal "null". */
function fmtDependencyEntry(e: DependencyEdge): string {
  const key = e.ticketKey ?? e.id.slice(0, 8);
  if (e.title == null) {
    return `- [${key}] External dependency (access restricted)${e.resolved ? ' - resolved' : ' - still open'}`;
  }
  return `- [${key}] ${e.title}${e.statusName ? ` - ${e.statusName}` : ''}`;
}

export function makeListTicketDependenciesHandler(client: OrbotoClient) {
  return async ({ ticketKey }: { ticketKey: string }): Promise<CallToolResult> => {
    const ticket = await resolveTicketByKey(client, ticketKey);
    const data = await client.get<{ blockedBy: DependencyEdge[]; blocks: DependencyEdge[] }>(
      `/projects/${ticket.projectId}/tickets/${ticket.id}/dependencies`,
    );
    const fmt = (edges: DependencyEdge[]) =>
      edges.length === 0 ? '_(none)_' : edges.map(fmtDependencyEntry).join('\n');
    const lines = [
      `# Dependencies for [${ticket.ticketKey}]`,
      '',
      '## Blocked by (must complete first)',
      fmt(data.blockedBy),
      '',
      '## Blocks (waiting on this ticket)',
      fmt(data.blocks),
    ];
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        ticketKey: ticket.ticketKey,
        blockedBy: data.blockedBy.map((e) => ({ ticketKey: e.ticketKey, title: e.title, statusName: e.statusName, external: e.external, resolved: e.resolved })),
        blocks: data.blocks.map((e) => ({ ticketKey: e.ticketKey, title: e.title, statusName: e.statusName, external: e.external, resolved: e.resolved })),
      },
    };
  };
}
