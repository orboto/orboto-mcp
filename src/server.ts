/**
 * ORB-244 Phase A/B - MCP server factory.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { VERSION } from './version.js';
import { zodV3Locale } from './zod-v3-compat.js';
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoClient, type OrbotoClientConfig } from './orboto-client.js';
import { registerOrbotoResources } from './resources.js';
import { registerOrbotoPrompts } from './prompts.js';
import { EMPTY_SURFACE_CAPABILITIES, registerEmptySurfaces } from './empty-surfaces.js';
import { registerWithMetrics } from './with-metrics.js';
import { CHANNEL_TOOLSET_INSTRUCTIONS, CHANNEL_TOOLSET_WAKE_INSTRUCTIONS, resolveToolset, toolInToolset, type Toolset } from './toolset.js';
import { createNudgeState } from './session-nudge.js';
import { assertSubscribable, uriForLog } from './session-limits.js';
import { aiStatusToolConfig, makeAiStatusHandler } from './tools/ai-status.js';
import { draftCustomerReplyToolConfig, makeDraftCustomerReplyHandler } from './tools/customer-draft.js';
import { embeddingStatusToolConfig, makeEmbeddingStatusHandler } from './tools/embedding-status.js';
import { aiUsageToolConfig, makeAiUsageHandler } from './tools/ai-usage.js';
import { aiReviewerToolConfig, makeAiReviewerHandler } from './tools/ai-reviewer.js';
import { secretScanToolConfig, makeSecretScanHandler } from './tools/secret-scan.js';
import { secretExposuresToolConfig, makeSecretExposuresHandler } from './tools/secret-exposures.js';
import { sessionStartToolConfig, makeSessionStartHandler } from './tools/session-start.js';
import { sessionDigestToolConfig, makeSessionDigestHandler } from './tools/session-digest.js';
import { laneRereviewToolConfig, makeLaneRereviewHandler } from './tools/lane-rereview.js';
import { CHANNEL_CAPABILITY, CHANNEL_INSTRUCTIONS } from './inbox-channel.js';
import { loadRequiredRules } from './required-rules.js';
import { responseExpandToolConfig, makeResponseExpandHandler } from './tools/response-expand.js';
import { helpToolConfig, makeHelpHandler } from './tools/help.js';
import { apiSearchToolConfig, makeApiSearchHandler } from './tools/api-search.js';
import { apiCallToolConfig, makeApiCallHandler } from './tools/api-call.js';
import {
  listAgentInstructionsToolConfig, makeListAgentInstructionsHandler,
  createAgentInstructionToolConfig, makeCreateAgentInstructionHandler,
  updateAgentInstructionToolConfig, makeUpdateAgentInstructionHandler,
  resetAgentInstructionToolConfig, makeResetAgentInstructionHandler,
  deleteAgentInstructionToolConfig, makeDeleteAgentInstructionHandler,
} from './tools/agent-instructions.js';
import {
  ruleProposeToolConfig, makeRuleProposeHandler, ruleProposalsToolConfig, makeRuleProposalsHandler,
  ruleProposalAcceptToolConfig, makeRuleProposalAcceptHandler, ruleProposalRejectToolConfig, makeRuleProposalRejectHandler,
} from './tools/rule-proposals.js';
import {
  agentHeartbeatToolConfig, makeAgentHeartbeatHandler,
  agentPresenceToolConfig, makeAgentPresenceHandler,
  agentNotifyToolConfig, makeAgentNotifyHandler,
} from './tools/agent-coordination.js';
import {
  agentBroadcastToolConfig, makeAgentBroadcastHandler,
} from './tools/agent-coordination.js';
import { agentMessageWorkToolConfig, makeAgentMessageWorkHandler } from './tools/agent-message-work.js';
import { agentMessagesToolConfig, makeAgentMessagesHandler } from './tools/agent-messages.js';
import { agentWakesToolConfig, makeAgentWakesHandler } from './tools/agent-wakes.js';
import { agentWhoToolConfig, makeAgentWhoHandler } from './tools/agent-who.js';
import { sessionCheckToolConfig, makeSessionCheckHandler } from './tools/session-check.js';
import { knowledgeAskToolConfig, makeKnowledgeAskHandler, knowledgeAddToolConfig, makeKnowledgeAddHandler, knowledgeFindToolConfig, makeKnowledgeFindHandler, knowledgeUndoToolConfig, makeKnowledgeUndoHandler } from './tools/knowledge.js';
import { listProjectsToolConfig, makeListProjectsHandler } from './tools/list-projects.js';
import { getProjectToolConfig, makeGetProjectHandler } from './tools/get-project.js';
import { projectReadinessToolConfig, makeProjectReadinessHandler } from './tools/project-readiness.js';
import { getProjectPrimerToolConfig, makeGetProjectPrimerHandler } from './tools/get-project-primer.js';
import { listTicketsToolConfig, makeListTicketsHandler } from './tools/list-tickets.js';
import { criticalPathToolConfig, makeCriticalPathHandler } from './tools/critical-path.js';
import { analyticsToolConfig, makeAnalyticsHandler } from './tools/analytics.js';
import { portfolioSummaryToolConfig, makePortfolioSummaryHandler } from './tools/portfolio.js';
import { raciToolConfig, makeRaciHandler, setRaciToolConfig, makeSetRaciHandler } from './tools/raci.js';
import { getTicketToolConfig, makeGetTicketHandler } from './tools/get-ticket.js';
import { myTicketsToolConfig, makeMyTicketsHandler } from './tools/my-tickets.js';
import {
  listMilestonesToolConfig, makeListMilestonesHandler,
  getMilestoneToolConfig, makeGetMilestoneHandler,
} from './tools/milestones.js';
import { searchToolConfig, makeSearchHandler } from './tools/search.js';
import { queryToolConfig, makeQueryHandler } from './tools/query.js';
import { customerReportToolConfig, makeCustomerReportHandler } from './tools/customer-report.js';
import { requirementsSpecToolConfig, makeRequirementsSpecHandler } from './tools/requirements-spec.js';
import { specCheckToolConfig, makeSpecCheckHandler } from './tools/spec-check.js';
import {
  wikiIngestUrlToolConfig, makeWikiIngestUrlHandler,
  wikiAskToolConfig, makeWikiAskHandler,
  wikiLintToolConfig, makeWikiLintHandler,
  wikiPlanUpdateToolConfig, makeWikiPlanUpdateHandler,
  wikiApplyPlanToolConfig, makeWikiApplyPlanHandler,
  wikiRecordToolConfig, makeWikiRecordHandler,
  wikiAppendSectionToolConfig, makeWikiAppendSectionHandler,
  wikiFlagStaleToolConfig, makeWikiFlagStaleHandler,
  wikiSaveAnswerToolConfig, makeWikiSaveAnswerHandler, wikiRunsToolConfig, makeWikiRunsHandler } from './tools/wiki.js';
import {
  personalFactListToolConfig, makePersonalFactListHandler,
  personalFactAddToolConfig, makePersonalFactAddHandler,
  personalFactUpdateToolConfig, makePersonalFactUpdateHandler,
  personalFactDeleteToolConfig, makePersonalFactDeleteHandler,
} from './tools/personal-facts.js';
import {
  listDocSpacesToolConfig, makeListDocSpacesHandler,
  getDocToolConfig, makeGetDocHandler,
  createDocSpaceToolConfig, makeCreateDocSpaceHandler,
  updateDocSpaceToolConfig, makeUpdateDocSpaceHandler,
  deleteDocSpaceToolConfig, makeDeleteDocSpaceHandler,
  listDocsInSpaceToolConfig, makeListDocsInSpaceHandler,
  spaceManifestToolConfig, makeSpaceManifestHandler,
  createDocToolConfig, makeCreateDocHandler,
  updateDocToolConfig, makeUpdateDocHandler,
  deleteDocToolConfig, makeDeleteDocHandler,
  moveDocToolConfig, makeMoveDocHandler,
  duplicateDocSpaceToolConfig, makeDuplicateDocSpaceHandler,
  resolveDocSmartLinksToolConfig, makeResolveDocSmartLinksHandler,
} from './tools/docs.js';
import {
  searchDocsToolConfig, makeSearchDocsHandler,
  editDocToolConfig, makeEditDocHandler,
  editDocSectionToolConfig, makeEditDocSectionHandler,
} from './tools/doc-edits.js';
import {
  uploadDocAttachmentToolConfig, uploadDocAttachmentLocalToolConfig, makeUploadDocAttachmentHandler,
  listDocAttachmentsToolConfig, makeListDocAttachmentsHandler,
  deleteDocAttachmentToolConfig, makeDeleteDocAttachmentHandler,
} from './tools/doc-attachments.js';
import {
  listTicketAttachmentsToolConfig, makeListTicketAttachmentsHandler,
  getAttachmentToolConfig, makeGetAttachmentHandler,
} from './tools/ticket-attachments.js';
import {
  exportDocMdToolConfig, makeExportDocMdHandler,
  exportDocPdfToolConfig, makeExportDocPdfHandler,
} from './tools/doc-export.js';
import {
  listDocRevisionsToolConfig, makeListDocRevisionsHandler,
  getDocRevisionToolConfig, makeGetDocRevisionHandler,
  restoreDocRevisionToolConfig, makeRestoreDocRevisionHandler,
} from './tools/doc-revisions.js';
import {
  listDocCommentsToolConfig, makeListDocCommentsHandler,
  postDocCommentToolConfig, makePostDocCommentHandler,
  resolveDocCommentToolConfig, makeResolveDocCommentHandler,
  updateDocCommentToolConfig, makeUpdateDocCommentHandler,
  deleteDocCommentToolConfig, makeDeleteDocCommentHandler,
} from './tools/doc-comments.js';
import {
  updatePublicHolidayToolConfig, makeUpdatePublicHolidayHandler,
  updateCompanyClosureToolConfig, makeUpdateCompanyClosureHandler,
  updateAbsenceToolConfig, makeUpdateAbsenceHandler,
} from './tools/absence-writes.js';
import {
  listCrossProjectLinksToolConfig, makeListCrossProjectLinksHandler,
  addCrossProjectLinkToolConfig, makeAddCrossProjectLinkHandler,
  updateCrossProjectLinkToolConfig, makeUpdateCrossProjectLinkHandler,
  removeCrossProjectLinkToolConfig, makeRemoveCrossProjectLinkHandler,
} from './tools/cross-project-links.ee.js';
import { getTimerToolConfig, makeGetTimerHandler } from './tools/get-timer.js';
import { getChecklistsToolConfig, makeGetChecklistsHandler } from './tools/get-checklists.js';
import { listGitAppInstallationsToolConfig, makeListGitAppInstallationsHandler } from './tools/list-git-app-installations.js';
import { gitRotateTokenToolConfig, makeGitRotateTokenHandler } from './tools/git-rotate-token.js';
import { gitProbeToolConfig, makeGitProbeHandler } from './tools/git-probe.js';
import { ciArtifactsToolConfig, ciControlToolConfig, ciLogToolConfig, ciStatusToolConfig, makeCiArtifactsHandler, makeCiControlHandler, makeCiLogHandler, makeCiStatusHandler } from './tools/ci.js';
import { sentryToolConfig, makeSentryHandler } from './tools/sentry.js';
import { connectorToolConfig, makeConnectorHandler } from './tools/connector.js';
import { designToolConfig, makeDesignHandler } from './tools/design.js';
import {
  createTicketToolConfig, makeCreateTicketHandler,
  updateTicketToolConfig, makeUpdateTicketHandler,
  moveTicketToolConfig, makeMoveTicketHandler,
  closeTicketToolConfig, makeCloseTicketHandler,
  deleteTicketToolConfig, makeDeleteTicketHandler,
  commentToolConfig, makeCommentHandler,
  updateCommentToolConfig, makeUpdateCommentHandler,
  deleteCommentToolConfig, makeDeleteCommentHandler,
  assignToolConfig, makeAssignHandler,
  unassignToolConfig, makeUnassignHandler,
  labelTicketToolConfig, makeLabelTicketHandler,
  unlabelTicketToolConfig, makeUnlabelTicketHandler,
  setMilestoneToolConfig, makeSetMilestoneHandler,
  addTicketDependencyToolConfig, makeAddTicketDependencyHandler,
  removeTicketDependencyToolConfig, makeRemoveTicketDependencyHandler,
  listTicketDependenciesToolConfig, makeListTicketDependenciesHandler,
} from './tools/ticket-writes.js';
import {
  timerStartToolConfig, makeTimerStartHandler,
  timerStopToolConfig, makeTimerStopHandler,
  logTimeToolConfig, makeLogTimeHandler,
  listTimeEntriesToolConfig, makeListTimeEntriesHandler,
  editTimeEntryToolConfig, makeEditTimeEntryHandler,
  deleteTimeEntryToolConfig, makeDeleteTimeEntryHandler,
} from './tools/time-writes.js';
import {
  listUnassignedTimeToolConfig, makeListUnassignedTimeHandler,
  assignTimeEntriesToolConfig, makeAssignTimeEntriesHandler,
  logUnassignedTimeToolConfig, makeLogUnassignedTimeHandler,
  getUnassignedTimerToolConfig, makeGetUnassignedTimerHandler,
  unassignedTimerToolConfig, makeUnassignedTimerHandler,
} from './tools/unassigned-time.js';
import {
  listTicketSchedulesToolConfig, makeListTicketSchedulesHandler,
  scheduleTicketSessionToolConfig, makeScheduleTicketSessionHandler,
  cancelTicketSessionToolConfig, makeCancelTicketSessionHandler,
} from './tools/ticket-schedules.js';
import {
  checkToolConfig, makeCheckHandler,
  uncheckToolConfig, makeUncheckHandler,
  addCheckToolConfig, makeAddCheckHandler,
  removeCheckToolConfig, makeRemoveCheckHandler,
  updateCheckToolConfig, makeUpdateCheckHandler,
  newChecklistToolConfig, makeNewChecklistHandler,
} from './tools/checklist-writes.js';
import {
  listUsersToolConfig, makeListUsersHandler,
  getAuditLogToolConfig, makeGetAuditLogHandler,
  triggerBackupToolConfig, makeTriggerBackupHandler,
} from './tools/admin-writes.js';
import { laneControlToolConfig, makeLaneControlHandler, laneStopToolConfig, makeLaneStopHandler } from './tools/agent-lanes.js';
import { browserGrantsToolConfig, makeBrowserGrantsHandler } from './tools/browser-grants.js';
import { makeOwnAgentsHandler, ownAgentsToolConfig } from './tools/own-agents.js';
import { credentialAgentAccessToolConfig, makeCredentialAgentAccessHandler } from './tools/credential-agent-access.js';
import { browserStandingToolConfig, makeBrowserStandingHandler } from './tools/browser-standing.js';
import { adminApiKeyListToolConfig, adminApiKeyRevokeToolConfig, makeAdminApiKeyListHandler, makeAdminApiKeyRevokeHandler } from './tools/admin-api-keys.js';
import { adminUserAccessToolConfig, makeAdminUserAccessHandler } from './tools/admin-user-access.js';
import { freeBusyToolConfig, makeFreeBusyHandler } from './tools/free-busy.js';
import {
  createFullBackupToolConfig, makeCreateFullBackupHandler,
  listBackupsToolConfig, makeListBackupsHandler,
  downloadBackupToolConfig, makeDownloadBackupHandler,
} from './tools/backup.js';
import {
  importNumberingToolConfig, makeImportNumberingHandler,
  importApplyToolConfig, makeImportApplyHandler,
} from './tools/import-numbering.js';
import {
  importStageToolConfig, makeImportStageHandler,
  importStagingToolConfig, makeImportStagingHandler,
  importCancelToolConfig, makeImportCancelHandler,
} from './tools/import-staging.js';
import { importCharRefsToolConfig, makeImportCharRefsHandler } from './tools/import-char-refs.js';
import {
  primerFactListToolConfig, makePrimerFactListHandler,
  primerFactAddToolConfig, makePrimerFactAddHandler,
  primerFactUpdateToolConfig, makePrimerFactUpdateHandler,
  primerFactSupersedeToolConfig, makePrimerFactSupersedeHandler,
  primerFactVerifyToolConfig, makePrimerFactVerifyHandler,
  primerFactHistoryToolConfig, makePrimerFactHistoryHandler,
  primerFactDeleteToolConfig, makePrimerFactDeleteHandler,
} from './tools/primer-facts.js';

import { whoamiToolConfig, makeWhoamiHandler } from './tools/identity.js';
import {
  claimToolConfig, makeClaimHandler,
  unclaimToolConfig, makeUnclaimHandler,
} from './tools/claim.js';
import { reportFeedbackToolConfig, makeReportFeedbackHandler } from './tools/feedback.js';
import { feedbackReplyToolConfig, makeFeedbackReplyHandler } from './tools/feedback-reply.js';
import {
  listApprovalsToolConfig, makeListApprovalsHandler,
  approvalDecideToolConfig, makeApprovalDecideHandler,
} from './tools/approvals.js';
import {
  reviewFingerprintToolConfig, makeReviewFingerprintHandler,
  reviewPolicyCheckToolConfig, makeReviewPolicyCheckHandler,
  reviewApprovalRecordToolConfig, makeReviewApprovalRecordHandler,
} from './tools/review-policy.js';
import {
  createMilestoneToolConfig, makeCreateMilestoneHandler,
  closeMilestoneToolConfig, makeCloseMilestoneHandler,
  updateMilestoneToolConfig, makeUpdateMilestoneHandler,
} from './tools/milestones.js';
import {
  listTicketStatusesToolConfig, makeListTicketStatusesHandler,
  listLabelsToolConfig, makeListLabelsHandler,
  createLabelToolConfig, makeCreateLabelHandler,
} from './tools/project-listings.js';
import {
  bulkPatchTicketsToolConfig, makeBulkPatchTicketsHandler,
  bulkMoveTicketsToolConfig, makeBulkMoveTicketsHandler,
  bulkCloseTicketsToolConfig, makeBulkCloseTicketsHandler,
  bulkCommentTicketsToolConfig, makeBulkCommentTicketsHandler,
  bulkAssignTicketsToolConfig, makeBulkAssignTicketsHandler,
  bulkUnassignTicketsToolConfig, makeBulkUnassignTicketsHandler,
} from './tools/bulk-writes.js';
import {
  bulkCreateTicketsToolConfig, makeBulkCreateTicketsHandler,
  bulkAddTicketDependenciesToolConfig, makeBulkAddTicketDependenciesHandler,
} from './tools/bulk-create.js';
import {
  askDocsToolConfig, makeAskDocsHandler,
  ingestUrlToolConfig, makeIngestUrlHandler,
  ingestFileToolConfig, makeIngestFileHandler,
} from './tools/docs-ai.js';
import { attachToTicketToolConfig, attachToTicketLocalToolConfig, makeAttachToTicketHandler } from './tools/attach.js';
import { uploadLinkToolConfig, makeUploadLinkHandler } from './tools/upload-link.js';
import { setParentToolConfig, makeSetParentHandler } from './tools/set-parent.js';
import { applyAgentProfile } from './tools/shared.js';
import {
  updateProjectToolConfig, makeUpdateProjectHandler,
  createProjectToolConfig, makeCreateProjectHandler,
  archiveProjectToolConfig, makeArchiveProjectHandler,
} from './tools/update-project.js';
import { checkSimilarToolConfig, makeCheckSimilarHandler } from './tools/check-similar.js';
import {
  workSessionStartToolConfig, makeWorkSessionStartHandler,
  workSessionFinishToolConfig, makeWorkSessionFinishHandler,
  workSessionsToolConfig, makeWorkSessionsHandler,
  workSessionClaimsAddToolConfig, makeWorkSessionClaimsAddHandler,
  workSessionClaimsReleaseToolConfig, makeWorkSessionClaimsReleaseHandler,
  workStartToolConfig, makeWorkStartHandler,
  workFinishToolConfig, makeWorkFinishHandler,
} from './tools/work-sessions.js';
import { workNextToolConfig, makeWorkNextHandler } from './tools/work-next.js';
import {
  listAdminTranslationsToolConfig, makeListAdminTranslationsHandler,
  approveTranslationToolConfig, makeApproveTranslationHandler,
  revertTranslationToolConfig, makeAdminRevertTranslationHandler,
} from './tools/admin-translations.js';
import {
  listAgentDriftToolConfig, makeListAgentDriftHandler,
  resolveAgentDriftToolConfig, makeResolveAgentDriftHandler,
} from './tools/agent-drift.js';
import { printableText } from './tools/printable-text.js';
import { noteTagInstruction, randomNoteTag, setNoteTag } from './printable-content.js';
import { CLI_READS_INSTRUCTION } from './cli-reads.js';

export interface BuildServerOptions extends OrbotoClientConfig {
  /** Optional - passed through to McpServer metadata. Clients
   *  sometimes surface this in their UI. */
  clientDescription?: string;
  /** ORB-2140 - declare the Claude Code channel capability (stdio only); the inbox channel then pushes messages as `notifications/claude/channel`. */
  channel?: boolean;
  /** ORB-2758 - the stdio server on the user's machine: the attachment tools take `filePath`; the HTTP server never sets it. */
  localFiles?: boolean;
  /** ORB-1520 - which manifest to register. `curated` (default) is the
   *  measured high-frequency set + the api_search/api_call escape
   *  hatch; `full` registers every named tool. Entry points resolve
   *  this from ORBOTO_MCP_TOOLSET (stdio) / the per-connection
   *  `?toolset=` query or `x-orboto-toolset` header (http). */
  toolset?: Toolset;
  /** ORB-940 - when present, the server registers
   *  resources/subscribe + resources/unsubscribe handlers that
   *  write into this set. The HTTP transport reads from it to
   *  decide which events to push through. Stdio sessions can pass
   *  their own set if they want live updates; without one, the
   *  resources/subscribe capability stays advertised but no events
   *  ever fire (which is correct - a stdio client without a
   *  bridge wouldn't receive them anyway). */
  subscriptions?: Set<string>;
  /** ORB-3174 - the tag every real server note of this session ends with, stated in the instructions; the HTTP transport passes the random tag it keeps in the session's store row, stdio leaves it to a random one drawn here. */
  noteTag?: string;
}

/** ORB-1090 - the workspace's configurable working-rules, used as the
 *  fallback when the live fetch fails (offline / pre-1086 instance).
 *  On success these are replaced by the live assembled blocks so admin
 *  edits propagate to every new MCP connection. */
const FALLBACK_WORKING_RULES = [
  'The following are BINDING operating rules, not guidelines - follow every one exactly, on every action, without being reminded; skipping, deferring, or "interpreting" them means the task is not done.',
  'Workflow is STRICT: claim -> commit -> close, one ticket = one commit, every time (not only when reminded). Before touching code, claim an existing ticket or create one (`orboto_claim` / `orboto_create_ticket`) - never do silent, unticketed work. When the task is done make exactly ONE commit (with the ticket key in the subject), push it, then move the ticket to in_review/done with a one-line summary (`orboto_move_ticket` + `orboto_comment`). Do not leave finished work uncommitted.',
  'When you write a git commit that touches a ticket, put the ticket key (e.g. `ORB-42`) in parentheses at the END of the subject line - `feat(auth): add token rotation (ORB-42)`. The orboto git-activity parser links the commit by that key.',
  'Use sub-tickets for steps large enough to need their own commit / time tracking / review, and checklists for one-liners inside a single ticket\'s scope. Big features (Epic + 3+ phase tickets): create a milestone FIRST, then the Epic, then phase tickets as children on that milestone.',
].join(' ');

/** ORB-2552 - Claude Code 2.1.301 keeps the first 2048 UTF-16 characters of a server's instructions and appends "… [truncated]" (measured on the claude.ai connector, docs/agent-access-paths.md). */
export const CLIENT_INSTRUCTIONS_CAP = 2048;

/** ORB-2552 - the mandatory first action, always the first characters of every tool-carrying instructions block. */
export const MANDATORY_FIRST_ACTION =
  'FIRST ACTION, before anything else: call `orboto_session_start` - it returns the binding rules (also `orboto://rules`) and your in-progress work; call it again after a compaction. Non-negotiables: claim or create a ticket before touching code, one commit per ticket with the key in the subject, push after each commit, never mark work done that is not done.';

function staticMcpHints(toolset: Toolset): string {
  if (toolset === 'minimal') {
    return [
      'orboto is a ticket + project management system; ticket keys look like `PROJ-123`.',
      'This is the MINIMAL manifest (12 tools). Every other endpoint: find it with `orboto_api_search`, run it with `orboto_api_call`. Bigger manifests: `?toolset=curated|full` (HTTP) or ORBOTO_MCP_TOOLSET (stdio).',
      'A 403 is the API refusing, not this server.',
    ].join(' ');
  }
  return [
    'orboto is a ticket and project system; ticket keys look like `PROJ-123`.',
    CLI_READS_INSTRUCTION,
    'Without a shell: `orboto_list_projects` lists projects; a project\'s conventions, once: `orboto_get_project_primer(<KEY>)`; "what am I working on?" is `orboto_my_tickets`, "anything about X?" is `orboto_search`.',
    toolset === 'full'
      ? '`orboto_get_ticket` includes checklists inline, `orboto_get_checklists` returns only the items.'
      : 'CURATED manifest; the ENTIRE REST API stays reachable: `orboto_api_search` finds an endpoint, `orboto_api_call` runs it; all tools: `?toolset=full` (HTTP) or ORBOTO_MCP_TOOLSET=full (stdio).',
    'Resources: orboto://ticket/<key>, orboto://doc/<id>, orboto://project/<key>, orboto://search/<query>.',
    '`orboto_list_agent_instructions` is admin-only, not for reading the rules.',
    'A 403 is the API refusing, not this server.',
  ].join(' ');
}

const INSTRUCTIONS_BUDGET = CLIENT_INSTRUCTIONS_CAP;
const RULES_HEADING = 'Working rules for this workspace:\n';
const TRUNCATION_MARKER =
  '\n\n[... rules truncated at the client cap; the COMPLETE rules: orboto_session_start or orboto://rules ...]';

export function assembleInstructions(head: string, workingRules: string, budget = INSTRUCTIONS_BUDGET): string {
  const full = `${head}\n\n${RULES_HEADING}${workingRules}`;
  if (full.length <= budget) return full;
  const room = budget - head.length - RULES_HEADING.length - TRUNCATION_MARKER.length - 2;
  let kept = '';
  if (room > 0) {
    for (const line of workingRules.split('\n')) {
      if (kept.length + line.length + 1 > room) break;
      kept += (kept ? '\n' : '') + line;
    }
  }
  return kept ? `${head}\n\n${RULES_HEADING}${kept}${TRUNCATION_MARKER}` : `${head}${TRUNCATION_MARKER}`;
}

/**
 * ORB-2837 - the listed annotations leave out `idempotentHint: false`, the MCP default, so the manifest carries no hint a client already
 * assumes. ORB-3121 - a read-only tool lists neither `idempotentHint` nor `destructiveHint`: the MCP spec gives both meaning only when
 * `readOnlyHint` is false.
 */
export function withoutDefaultHints<T>(config: T): T {
  const annotations = (config as { annotations?: Record<string, unknown> } | undefined)?.annotations;
  if (!annotations) return config;
  if (annotations.readOnlyHint === true) {
    if (!('idempotentHint' in annotations) && !('destructiveHint' in annotations)) return config;
    const { idempotentHint: _idempotent, destructiveHint: _destructive, ...readOnly } = annotations;
    return { ...config, annotations: readOnly };
  }
  if (annotations.idempotentHint !== false) return config;
  const { idempotentHint: _default, ...rest } = annotations;
  return { ...config, annotations: rest };
}

export async function buildOrbotoMcpServer(opts: BuildServerOptions): Promise<McpServer> {
  z.config(zodV3Locale());
  const client = new OrbotoClient(opts);
  const noteTag = opts.noteTag ?? randomNoteTag();
  setNoteTag(client, noteTag);
  const toolset = resolveToolset(opts.toolset, process.env.ORBOTO_MCP_TOOLSET);

  let workingRules = FALLBACK_WORKING_RULES;
  let requireSessionStart = toolset !== 'channel';
  if (toolset !== 'channel') {
    try {
      const connectParams = new URLSearchParams();
      applyAgentProfile(connectParams);
      const connectQs = connectParams.toString();
      const res = await loadRequiredRules(client, `/agent-instructions${connectQs ? `?${connectQs}` : ''}`);
      if (res?.instructions?.trim()) workingRules = res.instructions.trim();
      requireSessionStart = res.requireSessionStart ?? true;
    } catch {
      workingRules = 'Workspace rules are unavailable. Built-in hints are not a substitute. Call orboto_session_start with forceRules and retry after connectivity or authentication recovers.';
    }
  }

  const channelHint = opts.channel ? [CHANNEL_INSTRUCTIONS] : [];
  const server = new McpServer(
    { name: 'orboto', version: VERSION },
    {
      capabilities: {
        ...(toolset === 'channel' ? EMPTY_SURFACE_CAPABILITIES : { resources: { subscribe: true, listChanged: true } }),
        ...(opts.channel ? { experimental: { [CHANNEL_CAPABILITY]: {} } } : {}),
      },
      instructions: printableText(toolset === 'channel'
        ? [CHANNEL_TOOLSET_INSTRUCTIONS, ...(opts.channel ? [CHANNEL_TOOLSET_WAKE_INSTRUCTIONS] : [])].join('\n\n')
        : toolset === 'minimal'
        ? [MANDATORY_FIRST_ACTION, ...channelHint, staticMcpHints(toolset), noteTagInstruction(noteTag)].join('\n\n')
        : assembleInstructions(
          [MANDATORY_FIRST_ACTION, ...channelHint, staticMcpHints(toolset), noteTagInstruction(noteTag)].join('\n\n'),
          workingRules,
        )),
    },
  );

  setNoteTag(server, noteTag);
  const nudgeState = createNudgeState(requireSessionStart);

  const regAll = registerWithMetrics(server, client, opts.userAgentSuffix, nudgeState);
  const reg: typeof regAll = (toolName, config, handler) => {
    if (!toolInToolset(toolName, toolset)) return;
    const titled = toolset === 'minimal' && config && 'title' in config
      ? (() => { const { title: _title, ...rest } = config; return rest; })()
      : config;
    regAll(toolName, withoutDefaultHints(titled), handler);
  };

  reg('orboto_ai_status', aiStatusToolConfig, makeAiStatusHandler(client));
  reg('orboto_draft_customer_reply', draftCustomerReplyToolConfig, makeDraftCustomerReplyHandler(client));
  reg('orboto_embedding_status', embeddingStatusToolConfig, makeEmbeddingStatusHandler(client));
  reg('orboto_ai_usage', aiUsageToolConfig, makeAiUsageHandler(client));
  reg('orboto_ai_reviewer', aiReviewerToolConfig, makeAiReviewerHandler(client));
  reg('orboto_secret_scan', secretScanToolConfig, makeSecretScanHandler(client));
  reg('orboto_secret_exposures', secretExposuresToolConfig, makeSecretExposuresHandler(client));
  reg('orboto_session_start', sessionStartToolConfig, makeSessionStartHandler(client, { channel: opts.channel }));
  reg('orboto_response_expand', responseExpandToolConfig, makeResponseExpandHandler(client));
  reg('orboto_help', helpToolConfig, makeHelpHandler());
  reg('orboto_api_search', apiSearchToolConfig, makeApiSearchHandler(client));
  reg('orboto_api_call', apiCallToolConfig, makeApiCallHandler(client));
  reg('orboto_list_agent_instructions', listAgentInstructionsToolConfig, makeListAgentInstructionsHandler(client));
  reg('orboto_create_agent_instruction', createAgentInstructionToolConfig, makeCreateAgentInstructionHandler(client));
  reg('orboto_update_agent_instruction', updateAgentInstructionToolConfig, makeUpdateAgentInstructionHandler(client));
  reg('orboto_reset_agent_instruction', resetAgentInstructionToolConfig, makeResetAgentInstructionHandler(client));
  reg('orboto_delete_agent_instruction', deleteAgentInstructionToolConfig, makeDeleteAgentInstructionHandler(client));
  reg('orboto_rule_propose', ruleProposeToolConfig, makeRuleProposeHandler(client));
  reg('orboto_rule_proposals', ruleProposalsToolConfig, makeRuleProposalsHandler(client));
  reg('orboto_rule_proposal_accept', ruleProposalAcceptToolConfig, makeRuleProposalAcceptHandler(client));
  reg('orboto_rule_proposal_reject', ruleProposalRejectToolConfig, makeRuleProposalRejectHandler(client));
  reg('orboto_agent_heartbeat', agentHeartbeatToolConfig, makeAgentHeartbeatHandler(client));
  reg('orboto_agent_presence', agentPresenceToolConfig, makeAgentPresenceHandler(client));
  reg('orboto_who', agentWhoToolConfig, makeAgentWhoHandler(client));
  reg('orboto_agent_notify', agentNotifyToolConfig, makeAgentNotifyHandler(client));
  reg('orboto_message_work', agentMessageWorkToolConfig, makeAgentMessageWorkHandler(client));
  reg('orboto_messages', agentMessagesToolConfig, makeAgentMessagesHandler(client));
  reg('orboto_agent_wakes', agentWakesToolConfig, makeAgentWakesHandler(client));
  reg('orboto_session_check', sessionCheckToolConfig, makeSessionCheckHandler(client));
  reg('orboto_session_digest', sessionDigestToolConfig, makeSessionDigestHandler(client));
  reg('orboto_knowledge_ask', knowledgeAskToolConfig, makeKnowledgeAskHandler(client));
  reg('orboto_knowledge_find', knowledgeFindToolConfig, makeKnowledgeFindHandler(client));
  reg('orboto_knowledge_add', knowledgeAddToolConfig, makeKnowledgeAddHandler(client));
  reg('orboto_knowledge_undo', knowledgeUndoToolConfig, makeKnowledgeUndoHandler(client));
  reg('orboto_agent_broadcast', agentBroadcastToolConfig, makeAgentBroadcastHandler(client));
  reg('orboto_list_projects', listProjectsToolConfig, makeListProjectsHandler(client));
  reg('orboto_get_project', getProjectToolConfig, makeGetProjectHandler(client));
  reg('orboto_get_project_primer', getProjectPrimerToolConfig, makeGetProjectPrimerHandler(client));
  reg('orboto_list_tickets', listTicketsToolConfig, makeListTicketsHandler(client));
  reg('orboto_critical_path', criticalPathToolConfig, makeCriticalPathHandler(client));
  reg('orboto_analytics', analyticsToolConfig, makeAnalyticsHandler(client));
  reg('orboto_portfolio_summary', portfolioSummaryToolConfig, makePortfolioSummaryHandler(client));
  reg('orboto_get_ticket', getTicketToolConfig, makeGetTicketHandler(client));
  reg('orboto_get_checklists', getChecklistsToolConfig, makeGetChecklistsHandler(client));
  reg('orboto_my_tickets', myTicketsToolConfig, makeMyTicketsHandler(client));
  reg('orboto_list_milestones', listMilestonesToolConfig, makeListMilestonesHandler(client));
  reg('orboto_get_milestone', getMilestoneToolConfig, makeGetMilestoneHandler(client));
  reg('orboto_search', searchToolConfig, makeSearchHandler(client));
  reg('orboto_query', queryToolConfig, makeQueryHandler(client));
  reg('orboto_customer_report', customerReportToolConfig, makeCustomerReportHandler(client));
  reg('orboto_requirements_spec', requirementsSpecToolConfig, makeRequirementsSpecHandler(client));
  reg('orboto_spec_check', specCheckToolConfig, makeSpecCheckHandler(client));
  reg('orboto_list_doc_spaces', listDocSpacesToolConfig, makeListDocSpacesHandler(client));
  reg('orboto_get_doc', getDocToolConfig, makeGetDocHandler(client));
  reg('orboto_search_docs', searchDocsToolConfig, makeSearchDocsHandler(client));
  reg('orboto_edit_doc', editDocToolConfig, makeEditDocHandler(client));
  reg('orboto_edit_doc_section', editDocSectionToolConfig, makeEditDocSectionHandler(client));
  reg('orboto_create_doc_space', createDocSpaceToolConfig, makeCreateDocSpaceHandler(client));
  reg('orboto_update_doc_space', updateDocSpaceToolConfig, makeUpdateDocSpaceHandler(client));
  reg('orboto_delete_doc_space', deleteDocSpaceToolConfig, makeDeleteDocSpaceHandler(client));
  reg('orboto_list_docs_in_space', listDocsInSpaceToolConfig, makeListDocsInSpaceHandler(client));
  reg('orboto_space_manifest', spaceManifestToolConfig, makeSpaceManifestHandler(client));
  reg('orboto_create_doc', createDocToolConfig, makeCreateDocHandler(client));
  reg('orboto_update_doc', updateDocToolConfig, makeUpdateDocHandler(client));
  reg('orboto_delete_doc', deleteDocToolConfig, makeDeleteDocHandler(client));
  reg('orboto_move_doc', moveDocToolConfig, makeMoveDocHandler(client));
  reg('orboto_upload_doc_attachment', opts.localFiles ? uploadDocAttachmentLocalToolConfig : uploadDocAttachmentToolConfig, makeUploadDocAttachmentHandler(client, { localFiles: opts.localFiles }));
  reg('orboto_upload_link', uploadLinkToolConfig, makeUploadLinkHandler(client));
  reg('orboto_list_doc_attachments', listDocAttachmentsToolConfig, makeListDocAttachmentsHandler(client));
  reg('orboto_delete_doc_attachment', deleteDocAttachmentToolConfig, makeDeleteDocAttachmentHandler(client));
  reg('orboto_list_ticket_attachments', listTicketAttachmentsToolConfig, makeListTicketAttachmentsHandler(client));
  reg('orboto_get_attachment', getAttachmentToolConfig, makeGetAttachmentHandler(client));
  reg('orboto_export_doc_md', exportDocMdToolConfig, makeExportDocMdHandler(client));
  reg('orboto_export_doc_pdf', exportDocPdfToolConfig, makeExportDocPdfHandler(client));
  reg('orboto_list_doc_revisions', listDocRevisionsToolConfig, makeListDocRevisionsHandler(client));
  reg('orboto_get_doc_revision', getDocRevisionToolConfig, makeGetDocRevisionHandler(client));
  reg('orboto_restore_doc_revision', restoreDocRevisionToolConfig, makeRestoreDocRevisionHandler(client));
  reg('orboto_list_doc_comments', listDocCommentsToolConfig, makeListDocCommentsHandler(client));
  reg('orboto_post_doc_comment', postDocCommentToolConfig, makePostDocCommentHandler(client));
  reg('orboto_resolve_doc_comment', resolveDocCommentToolConfig, makeResolveDocCommentHandler(client));
  reg('orboto_update_doc_comment', updateDocCommentToolConfig, makeUpdateDocCommentHandler(client));
  reg('orboto_delete_doc_comment', deleteDocCommentToolConfig, makeDeleteDocCommentHandler(client));
  reg('orboto_update_public_holiday', updatePublicHolidayToolConfig, makeUpdatePublicHolidayHandler(client));
  reg('orboto_update_company_closure', updateCompanyClosureToolConfig, makeUpdateCompanyClosureHandler(client));
  reg('orboto_update_absence', updateAbsenceToolConfig, makeUpdateAbsenceHandler(client));
  reg('orboto_list_cross_project_links', listCrossProjectLinksToolConfig, makeListCrossProjectLinksHandler(client));
  reg('orboto_add_cross_project_link', addCrossProjectLinkToolConfig, makeAddCrossProjectLinkHandler(client));
  reg('orboto_update_cross_project_link', updateCrossProjectLinkToolConfig, makeUpdateCrossProjectLinkHandler(client));
  reg('orboto_remove_cross_project_link', removeCrossProjectLinkToolConfig, makeRemoveCrossProjectLinkHandler(client));
  reg('orboto_duplicate_doc_space', duplicateDocSpaceToolConfig, makeDuplicateDocSpaceHandler(client));
  reg('orboto_resolve_doc_smart_links', resolveDocSmartLinksToolConfig, makeResolveDocSmartLinksHandler(client));
  reg('orboto_wiki_ingest_url', wikiIngestUrlToolConfig, makeWikiIngestUrlHandler(client));
  reg('orboto_wiki_ask', wikiAskToolConfig, makeWikiAskHandler(client));
  reg('orboto_wiki_lint', wikiLintToolConfig, makeWikiLintHandler(client));
  reg('orboto_wiki_runs', wikiRunsToolConfig, makeWikiRunsHandler(client));
  reg('orboto_wiki_plan_update', wikiPlanUpdateToolConfig, makeWikiPlanUpdateHandler(client));
  reg('orboto_wiki_apply_plan', wikiApplyPlanToolConfig, makeWikiApplyPlanHandler(client));
  reg('orboto_wiki_record', wikiRecordToolConfig, makeWikiRecordHandler(client));
  reg('orboto_wiki_append_section', wikiAppendSectionToolConfig, makeWikiAppendSectionHandler(client));
  reg('orboto_wiki_flag_stale', wikiFlagStaleToolConfig, makeWikiFlagStaleHandler(client));
  reg('orboto_wiki_save_answer', wikiSaveAnswerToolConfig, makeWikiSaveAnswerHandler(client));
  reg('orboto_personal_fact_list', personalFactListToolConfig, makePersonalFactListHandler(client));
  reg('orboto_personal_fact_add', personalFactAddToolConfig, makePersonalFactAddHandler(client));
  reg('orboto_personal_fact_update', personalFactUpdateToolConfig, makePersonalFactUpdateHandler(client));
  reg('orboto_personal_fact_delete', personalFactDeleteToolConfig, makePersonalFactDeleteHandler(client));
  reg('orboto_get_timer', getTimerToolConfig, makeGetTimerHandler(client));
  reg('orboto_list_git_app_installations', listGitAppInstallationsToolConfig, makeListGitAppInstallationsHandler(client));
  reg('orboto_git_rotate_token', gitRotateTokenToolConfig, makeGitRotateTokenHandler(client));
  reg('orboto_git_probe', gitProbeToolConfig, makeGitProbeHandler(client));
  reg('orboto_ci_status', ciStatusToolConfig, makeCiStatusHandler(client));
  reg('orboto_ci_log', ciLogToolConfig, makeCiLogHandler(client));
  reg('orboto_ci_artifacts', ciArtifactsToolConfig, makeCiArtifactsHandler(client));
  reg('orboto_ci_control', ciControlToolConfig, makeCiControlHandler(client));
  reg('orboto_sentry', sentryToolConfig, makeSentryHandler(client));
  reg('orboto_connector', connectorToolConfig, makeConnectorHandler(client));
  reg('orboto_design', designToolConfig, makeDesignHandler(client));

  reg('orboto_create_ticket', createTicketToolConfig, makeCreateTicketHandler(client));
  reg('orboto_update_ticket', updateTicketToolConfig, makeUpdateTicketHandler(client));
  reg('orboto_move_ticket', moveTicketToolConfig, makeMoveTicketHandler(client));
  reg('orboto_close_ticket', closeTicketToolConfig, makeCloseTicketHandler(client));
  reg('orboto_delete_ticket', deleteTicketToolConfig, makeDeleteTicketHandler(client));
  reg('orboto_comment', commentToolConfig, makeCommentHandler(client));
  reg('orboto_update_comment', updateCommentToolConfig, makeUpdateCommentHandler(client));
  reg('orboto_delete_comment', deleteCommentToolConfig, makeDeleteCommentHandler(client));
  reg('orboto_assign', assignToolConfig, makeAssignHandler(client));
  reg('orboto_unassign', unassignToolConfig, makeUnassignHandler(client));
  reg('orboto_label_ticket', labelTicketToolConfig, makeLabelTicketHandler(client));
  reg('orboto_unlabel_ticket', unlabelTicketToolConfig, makeUnlabelTicketHandler(client));
  reg('orboto_set_milestone', setMilestoneToolConfig, makeSetMilestoneHandler(client));

  reg('orboto_raci', raciToolConfig, makeRaciHandler(client));
  reg('orboto_set_raci', setRaciToolConfig, makeSetRaciHandler(client));

  reg('orboto_add_ticket_dependency', addTicketDependencyToolConfig, makeAddTicketDependencyHandler(client));
  reg('orboto_remove_ticket_dependency', removeTicketDependencyToolConfig, makeRemoveTicketDependencyHandler(client));
  reg('orboto_list_ticket_dependencies', listTicketDependenciesToolConfig, makeListTicketDependenciesHandler(client));

  reg('orboto_timer_start', timerStartToolConfig, makeTimerStartHandler(client));
  reg('orboto_timer_stop', timerStopToolConfig, makeTimerStopHandler(client));
  reg('orboto_log_time', logTimeToolConfig, makeLogTimeHandler(client));
  reg('orboto_list_time_entries', listTimeEntriesToolConfig, makeListTimeEntriesHandler(client));
  reg('orboto_edit_time_entry', editTimeEntryToolConfig, makeEditTimeEntryHandler(client));
  reg('orboto_delete_time_entry', deleteTimeEntryToolConfig, makeDeleteTimeEntryHandler(client));
  reg('orboto_list_unassigned_time', listUnassignedTimeToolConfig, makeListUnassignedTimeHandler(client));
  reg('orboto_assign_time_entries', assignTimeEntriesToolConfig, makeAssignTimeEntriesHandler(client));
  reg('orboto_log_unassigned_time', logUnassignedTimeToolConfig, makeLogUnassignedTimeHandler(client));
  reg('orboto_get_unassigned_timer', getUnassignedTimerToolConfig, makeGetUnassignedTimerHandler(client));
  reg('orboto_unassigned_timer', unassignedTimerToolConfig, makeUnassignedTimerHandler(client));

  reg('orboto_list_ticket_schedules', listTicketSchedulesToolConfig, makeListTicketSchedulesHandler(client));
  reg('orboto_schedule_ticket_session', scheduleTicketSessionToolConfig, makeScheduleTicketSessionHandler(client));
  reg('orboto_cancel_ticket_session', cancelTicketSessionToolConfig, makeCancelTicketSessionHandler(client));

  reg('orboto_check', checkToolConfig, makeCheckHandler(client));
  reg('orboto_uncheck', uncheckToolConfig, makeUncheckHandler(client));
  reg('orboto_add_check', addCheckToolConfig, makeAddCheckHandler(client));
  reg('orboto_remove_check', removeCheckToolConfig, makeRemoveCheckHandler(client));
  reg('orboto_update_check', updateCheckToolConfig, makeUpdateCheckHandler(client));
  reg('orboto_new_checklist', newChecklistToolConfig, makeNewChecklistHandler(client));

  reg('orboto_list_users', listUsersToolConfig, makeListUsersHandler(client));
  reg('orboto_free_busy', freeBusyToolConfig, makeFreeBusyHandler(client));
  reg('orboto_get_audit_log', getAuditLogToolConfig, makeGetAuditLogHandler(client));
  reg('orboto_trigger_backup', triggerBackupToolConfig, makeTriggerBackupHandler(client));
  reg('orboto_lane_pause', laneControlToolConfig, makeLaneControlHandler(client));
  reg('orboto_lane_stop', laneStopToolConfig, makeLaneStopHandler(client));
  reg('orboto_browser_grants', browserGrantsToolConfig, makeBrowserGrantsHandler(client));
  reg('orboto_own_agents', ownAgentsToolConfig, makeOwnAgentsHandler(client));
  reg('orboto_credential_agent_access', credentialAgentAccessToolConfig, makeCredentialAgentAccessHandler(client));
  reg('orboto_browser_standing_allows', browserStandingToolConfig, makeBrowserStandingHandler(client));
  reg('orboto_admin_api_key_list', adminApiKeyListToolConfig, makeAdminApiKeyListHandler(client));
  reg('orboto_admin_api_key_revoke', adminApiKeyRevokeToolConfig, makeAdminApiKeyRevokeHandler(client));
  reg('orboto_admin_user_access', adminUserAccessToolConfig, makeAdminUserAccessHandler(client));
  reg('orboto_create_full_backup', createFullBackupToolConfig, makeCreateFullBackupHandler(client));
  reg('orboto_list_backups', listBackupsToolConfig, makeListBackupsHandler(client));
  reg('orboto_download_backup', downloadBackupToolConfig, makeDownloadBackupHandler(client));
  reg('orboto_import_numbering', importNumberingToolConfig, makeImportNumberingHandler(client));
  reg('orboto_import_apply', importApplyToolConfig, makeImportApplyHandler(client));
  reg('orboto_import_stage', importStageToolConfig, makeImportStageHandler(client));
  reg('orboto_import_staging', importStagingToolConfig, makeImportStagingHandler(client));
  reg('orboto_import_cancel', importCancelToolConfig, makeImportCancelHandler(client));
  reg('orboto_import_char_refs', importCharRefsToolConfig, makeImportCharRefsHandler(client));

  reg('orboto_primer_fact_list', primerFactListToolConfig, makePrimerFactListHandler(client));
  reg('orboto_primer_fact_add', primerFactAddToolConfig, makePrimerFactAddHandler(client));
  reg('orboto_primer_fact_update', primerFactUpdateToolConfig, makePrimerFactUpdateHandler(client));
  reg('orboto_primer_fact_supersede', primerFactSupersedeToolConfig, makePrimerFactSupersedeHandler(client));
  reg('orboto_primer_fact_verify', primerFactVerifyToolConfig, makePrimerFactVerifyHandler(client));
  reg('orboto_primer_fact_history', primerFactHistoryToolConfig, makePrimerFactHistoryHandler(client));
  reg('orboto_primer_fact_delete', primerFactDeleteToolConfig, makePrimerFactDeleteHandler(client));

  reg('orboto_whoami', whoamiToolConfig, makeWhoamiHandler(client));
  reg('orboto_claim', claimToolConfig, makeClaimHandler(client));
  reg('orboto_unclaim', unclaimToolConfig, makeUnclaimHandler(client));
  reg('orboto_report_feedback', reportFeedbackToolConfig, makeReportFeedbackHandler(client));
  reg('orboto_feedback_reply', feedbackReplyToolConfig, makeFeedbackReplyHandler(client));
  reg('orboto_list_approvals', listApprovalsToolConfig, makeListApprovalsHandler(client));
  reg('orboto_approval_decide', approvalDecideToolConfig, makeApprovalDecideHandler(client));
  reg('orboto_review_fingerprint', reviewFingerprintToolConfig, makeReviewFingerprintHandler(client));
  reg('orboto_review_policy_check', reviewPolicyCheckToolConfig, makeReviewPolicyCheckHandler(client));
  reg('orboto_review_approval_record', reviewApprovalRecordToolConfig, makeReviewApprovalRecordHandler(client));
  reg('orboto_create_milestone', createMilestoneToolConfig, makeCreateMilestoneHandler(client));
  reg('orboto_close_milestone', closeMilestoneToolConfig, makeCloseMilestoneHandler(client));
  reg('orboto_update_milestone', updateMilestoneToolConfig, makeUpdateMilestoneHandler(client));
  reg('orboto_list_ticket_statuses', listTicketStatusesToolConfig, makeListTicketStatusesHandler(client));
  reg('orboto_list_labels', listLabelsToolConfig, makeListLabelsHandler(client));
  reg('orboto_create_label', createLabelToolConfig, makeCreateLabelHandler(client));
  reg('orboto_bulk_patch_tickets', bulkPatchTicketsToolConfig, makeBulkPatchTicketsHandler(client));
  reg('orboto_bulk_move_tickets', bulkMoveTicketsToolConfig, makeBulkMoveTicketsHandler(client));
  reg('orboto_bulk_close_tickets', bulkCloseTicketsToolConfig, makeBulkCloseTicketsHandler(client));
  reg('orboto_bulk_create_tickets', bulkCreateTicketsToolConfig, makeBulkCreateTicketsHandler(client));
  reg('orboto_bulk_add_ticket_dependencies', bulkAddTicketDependenciesToolConfig, makeBulkAddTicketDependenciesHandler(client));
  reg('orboto_bulk_comment_tickets', bulkCommentTicketsToolConfig, makeBulkCommentTicketsHandler(client));
  reg('orboto_bulk_assign_tickets', bulkAssignTicketsToolConfig, makeBulkAssignTicketsHandler(client));
  reg('orboto_bulk_unassign_tickets', bulkUnassignTicketsToolConfig, makeBulkUnassignTicketsHandler(client));
  reg('orboto_ask_docs', askDocsToolConfig, makeAskDocsHandler(client));
  reg('orboto_ingest_url', ingestUrlToolConfig, makeIngestUrlHandler(client));
  reg('orboto_ingest_file', ingestFileToolConfig, makeIngestFileHandler(client));
  reg('orboto_attach_to_ticket', opts.localFiles ? attachToTicketLocalToolConfig : attachToTicketToolConfig, makeAttachToTicketHandler(client, { localFiles: opts.localFiles }));
  reg('orboto_set_parent', setParentToolConfig, makeSetParentHandler(client));
  reg('orboto_update_project', updateProjectToolConfig, makeUpdateProjectHandler(client));
  reg('orboto_project_readiness', projectReadinessToolConfig, makeProjectReadinessHandler(client));
  reg('orboto_create_project', createProjectToolConfig, makeCreateProjectHandler(client));
  reg('orboto_archive_project', archiveProjectToolConfig, makeArchiveProjectHandler(client));
  reg('orboto_check_similar', checkSimilarToolConfig, makeCheckSimilarHandler(client));
  reg('orboto_work_session_start', workSessionStartToolConfig, makeWorkSessionStartHandler(client));
  reg('orboto_work_start', workStartToolConfig, makeWorkStartHandler(client));
  reg('orboto_work_session_finish', workSessionFinishToolConfig, makeWorkSessionFinishHandler(client));
  reg('orboto_work_finish', workFinishToolConfig, makeWorkFinishHandler(client));
  reg('orboto_work_next', workNextToolConfig, makeWorkNextHandler(client));
  reg('orboto_work_sessions', workSessionsToolConfig, makeWorkSessionsHandler(client));
  reg('orboto_work_session_claims_add', workSessionClaimsAddToolConfig, makeWorkSessionClaimsAddHandler(client));
  reg('orboto_work_session_claims_release', workSessionClaimsReleaseToolConfig, makeWorkSessionClaimsReleaseHandler(client));
  reg('orboto_admin_translation_list', listAdminTranslationsToolConfig, makeListAdminTranslationsHandler(client));
  reg('orboto_admin_translation_approve', approveTranslationToolConfig, makeApproveTranslationHandler(client));
  reg('orboto_admin_translation_revert', revertTranslationToolConfig, makeAdminRevertTranslationHandler(client));
  reg('orboto_admin_agent_drift_list', listAgentDriftToolConfig, makeListAgentDriftHandler(client));
  reg('orboto_admin_agent_drift_resolve', resolveAgentDriftToolConfig, makeResolveAgentDriftHandler(client));
  reg('orboto_lane_rereview', laneRereviewToolConfig, makeLaneRereviewHandler(client));

  if (toolset === 'channel') {
    registerEmptySurfaces(server);
    return server;
  }
  registerOrbotoResources(server, client);
  registerOrbotoPrompts(server);

  if (opts.subscriptions) {
    const subs = opts.subscriptions;
    server.server.setRequestHandler(SubscribeRequestSchema, async (req) => {
      assertSubscribable(subs, req.params.uri);
      subs.add(req.params.uri);
      try { process.stderr.write(`[orboto-mcp] subscribe → ${uriForLog(req.params.uri)} (total subs: ${subs.size})\n`); } catch { /* ignore */ }
      return {};
    });
    server.server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
      subs.delete(req.params.uri);
      try { process.stderr.write(`[orboto-mcp] unsubscribe → ${uriForLog(req.params.uri)} (remaining: ${subs.size})\n`); } catch { /* ignore */ }
      return {};
    });
  }

  return server;
}
