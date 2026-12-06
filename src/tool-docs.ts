/**
 * ORB-1741 - the manifest diet (epic ORB-1691).
 *
 * @see ORB-1520
 */

/** Soft cap for a wire description; the ratchet in manifest-size.test.ts
 *  enforces the aggregate outcome. */
export const SUMMARY_MAX_CHARS = 220;

/**
 * Hand-written one-liners for tools whose first sentence exceeds the cap
 * (measured 2026-08-28: 6 of 172). Keep each under SUMMARY_MAX_CHARS and
 * name the key inputs.
 */
const SUMMARY_OVERRIDES: Record<string, string> = {
  orboto_create_full_backup:
    'Start a full backup job.',
  orboto_get_ticket:
    'Fetch a ticket by key: fields, checklists, comments.',
  orboto_requirements_spec:
    'Requirements spec from a project\'s tickets.',
  orboto_update_doc_space:
    'Name, description, icon, project, access.',
  orboto_search_docs:
    'Full-text doc search with snippets.',
  orboto_critical_path:
    'Blocking chain of a project or milestone.',
  /** ORB-2237 - shortened summaries that pay for `orboto_feedback_reply`; each tool's full text stays in `getToolDoc`. */
  orboto_agent_broadcast:
    'Message every agent in a workspace, project or topic scope.',
  orboto_api_search:
    'Find the REST endpoint for what no named tool covers.',
  orboto_get_doc:
    'A doc\'s Markdown content plus its backlinks.',
  orboto_primer_fact_list:
    'Project facts feeding the AI primer.',
  orboto_bulk_move_tickets:
    'Move every matching ticket to the same status category.',
  orboto_resolve_doc_smart_links:
    'Resolve smart links to their entities.',
  orboto_admin_translation_revert:
    'Restore the pre-translation text.',
  /** ORB-3078 - shortened summaries that pay for `orboto_credential_agent_access`; each tool's full text stays in `getToolDoc`. */
  orboto_browser_standing_allows:
    'List or revoke a browser session\'s standing allows.',
  orboto_admin_api_key_revoke:
    'Revoke an account\'s API key by id.',
  orboto_delete_ticket:
    'DESTRUCTIVE, IRREVERSIBLE hard-delete of a ticket and its history.',
  orboto_lane_rereview:
    'Ask a review lane to review a ticket\'s delivery again.',
  orboto_browser_grants:
    'Lend your paired browser to your agent; list, revoke.',
  orboto_wiki_plan_update:
    'Plan wiki page edits WITHOUT writing.',
  orboto_session_digest:
    'What a session did: tickets, commits, receipts, claims, mail.',
  orboto_set_raci:
    'Set a person\'s RACI role on a ticket.',
  orboto_primer_fact_supersede:
    'Replace a wrong fact; the old one stays in history.',
  orboto_review_policy_check:
    'Read a ticket\'s review policy BEFORE spawning a review.',
  orboto_get_attachment:
    'Fetch an attachment\'s content by id.',
  orboto_admin_api_key_list:
    'Every API key with owner, prefix, use and expiry.',
  orboto_list_ticket_statuses:
    'A project\'s workflow statuses.',
  orboto_get_audit_log:
    'Recent audit events.',
  orboto_primer_fact_history:
    'A fact and the versions it replaced.',
  orboto_wiki_ingest_url:
    'A public URL as a SOURCE doc of the space.',
  /** ORB-3117 - shortened summaries that pay for `orboto_ai_reviewer`; each tool's full text stays in `getToolDoc`. */
  orboto_credential_agent_access:
    'Agents that may reveal a credential, and candidates.',
  orboto_ci_status:
    'CI runs of a commit, branch, tag or PR.',
  orboto_ingest_file:
    'Upload a PDF, DOCX, Markdown or text file into `spaceId`.',
  orboto_update_company_closure:
    'Update a workspace-wide closure.',
  orboto_reset_agent_instruction:
    'Restore a seeded rule block to its shipped text.',
  orboto_close_milestone:
    'As completed or archived.',
  orboto_secret_exposures:
    'Secret guard incidents: masked preview, what to rotate.',
  orboto_upload_link:
    'Single-use upload link for a ticket or doc; give its URL to the person (50 MB, no login).',
  orboto_ingest_url:
    'Store a public URL as a Markdown doc in `spaceId`.',
  orboto_work_session_claims_add:
    'Add resource claims to your session.',
  orboto_wiki_save_answer:
    'Save a wiki answer as a page with citations.',
  orboto_unclaim:
    'Unassign yourself; the ticket goes back to `todo`.',
  orboto_primer_fact_add:
    'Record a project fact with evidence.',
  orboto_edit_doc:
    'Exact string replacements in a doc.',
  orboto_project_readiness:
    'Setup checks before autonomous work, with fixes.',
  orboto_review_approval_record:
    'Record your verdict on a review fingerprint.',
  /** ORB-3147 - shorter summaries that keep the manifest clear of its ceiling; each tool's full text stays in `getToolDoc`. */
  orboto_import_cancel:
    'Cancel an import staging or a staged import.',
  orboto_wiki_ask:
    'Retrieval-augmented Q&A over the docs, or one space.',
  orboto_bulk_assign_tickets:
    'Add an assignee to many tickets (keys or query).',
  orboto_wiki_apply_plan:
    'Commit a planned wiki update.',
  orboto_ask_docs:
    'Ask the wiki through RAG.',
  orboto_move_doc:
    'Reparent, reorder or move a doc into another space.',
  orboto_delete_doc_comment:
    'DESTRUCTIVE - deletes a doc comment and every reply under it.',
  orboto_work_sessions:
    'Visible work leases and pending spec tasks.',
  orboto_admin_translation_list:
    'Tickets the AI auto-translate rewrote.',
  orboto_delete_doc_attachment:
    'DESTRUCTIVE - deletes a doc attachment and its stored file.',
  orboto_update_comment:
    'Edit a comment you wrote (super-admins: any).',
  orboto_work_session_claims_release:
    'Drop some or all resource claims; lease and timer stay.',
  orboto_agent_wakes:
    'Who woke this account\'s sessions and at what cost.',
  orboto_list_approvals:
    'A ticket\'s sign-off requests.',
  orboto_review_fingerprint:
    'Hash the submitted diff server-side.',
  orboto_list_backups:
    'Recent backup runs.',
  orboto_bulk_patch_tickets:
    'PATCH many tickets (keys or query) at once.',
  orboto_list_agent_instructions:
    'ADMIN: rule BLOCKS at a scope for editing, not rules to follow.',
  orboto_set_milestone:
    'Move a ticket to another milestone, or off with null.',
  orboto_check_similar:
    'Duplicate check before orboto_create_ticket.',
  orboto_bulk_unassign_tickets:
    'Remove an assignee from many tickets.',
  orboto_work_session_start:
    'Take a ticket\'s work lease in a role and start its timer.',
  orboto_work_session_finish:
    'End a work session: book time, release the lease.',
  orboto_admin_translation_approve:
    'Approve an auto-translated ticket.',
  orboto_bulk_comment_tickets:
    'Comment on every ticket in `ticketKeys` or `query`.',
  orboto_rule_proposal_accept:
    'Adopt a rule proposal, as is or edited.',
  orboto_list_docs_in_space:
    'A space\'s doc pages, flat.',
  orboto_raci:
    'A project\'s RACI matrix.',
  orboto_bulk_close_tickets:
    'Close every matching ticket.',
  /** ORB-3340 - the close names its resolutions; this summary, the bulk texts and the dropped min bounds pay for `resolution` on both close tools. */
  orboto_close_ticket:
    'Close as done, wont_fix or duplicate.',
  orboto_remove_cross_project_link:
    'DESTRUCTIVE - drops a cross-project link between two tickets.',
  orboto_archive_project:
    'Out of rotation, no data deleted.',
  orboto_list_doc_comments:
    'A doc\'s comments, oldest first.',
  orboto_list_cross_project_links:
    'A ticket\'s cross-project links, both ways.',
  orboto_admin_agent_drift_list:
    'Agent drift events with aggregate metrics.',
  orboto_list_ticket_attachments:
    'A ticket\'s attachments with download URLs.',
  orboto_remove_ticket_dependency:
    'Drop the edge from `ticketKey` to `dependsOnKey`.',
  orboto_download_backup:
    'A backup run as a base64 resource.',
  orboto_api_call:
    'One REST request to an endpoint without a named tool.',
  orboto_agent_heartbeat:
    'Register or refresh this agent\'s presence and status.',
  orboto_update_public_holiday:
    'Fix a public holiday\'s name or date.',
  orboto_list_labels:
    'The project\'s labels.',
  orboto_list_tickets:
    'A project\'s tickets by status, milestone or assignee.',
  orboto_query:
    'Tickets matching an OQL (or Jira-style JQL) query.',
  orboto_update_cross_project_link:
    'Toggle statusSyncEnabled on a cross-project link.',
  orboto_customer_report:
    'The customer project report as Markdown.',
  orboto_portfolio_summary:
    'Cross-project rollup.',
  orboto_whoami:
    'The user of this server\'s API key.',
  orboto_personal_fact_list:
    'Your personal primer facts.',
  orboto_get_checklists:
    'A ticket\'s checklists.',
  orboto_response_expand:
    'What a previous response omitted.',
  orboto_wiki_flag_stale:
    'Set or clear a page\'s "may be outdated" flag.',
  orboto_get_project:
    'A project with milestones, labels and members.',
  orboto_claim:
    'Assign yourself, move to in_progress, start a timer.',
  orboto_export_doc_pdf:
    'A doc as PDF, a base64 resource attachment.',
  orboto_list_doc_attachments:
    'A doc\'s attachments with download URLs.',
  /** ORB-3188 - shorter wire summaries that buy the room of `orboto_design` (concept ORB-D205, 8.3), shortened again for the `decision` ticket type (ORB-3399); each full text stays in `getToolDoc`. */
  orboto_lane_stop:
    'Stop a lane now: interrupts the turn, releases the work session; paused until resume.',
  orboto_lane_pause:
    'Pause a lane at its next turn boundary (session held) or resume it; orboto_lane_stop interrupts now.',
  orboto_connector:
    'Connector links: source link, list, health, sync.',
  orboto_ci_log:
    'CI log of a job (jobId) or of a run\'s jobs (runId).',
  /** ORB-3505 - shorter wire summaries that pay for `orboto_ci_control` and the new CI parameters; each full text stays in `getToolDoc`. */
  orboto_free_busy:
    'Free/busy capacity of users.',
  orboto_update_absence:
    'Edit your absence request before review.',
  orboto_admin_agent_drift_resolve:
    'Mark an agent drift event handled.',
  orboto_ci_artifacts:
    'A CI run\'s artifacts.',
  orboto_ci_control:
    'Cancel, rerun or delete a CI run, job or artifact.',
  orboto_delete_doc_space:
    'DESTRUCTIVE - deletes the space and every doc in it.',
  orboto_list_git_app_installations:
    'GitHub App installations and their projects.',
  orboto_list_ticket_dependencies:
    'A ticket\'s blockedBy and blocks dependencies.',
  orboto_ai_usage:
    'AI calls, tokens and errors over a date range.',
  orboto_rule_proposal_reject:
    'Reject a rule proposal, with a reason.',
  orboto_message_work:
    'List, inspect or mutate message work.',
  orboto_knowledge_ask:
    'Ask the wikis before a person; cite docs by key.',
  orboto_import_numbering:
    'A staged import\'s renumbered numbers.',
  /** ORB-3206 - shorter summaries that pay for `from` and the dry-run sentence of `orboto_import_char_refs`; each tool's full text stays in `getToolDoc`. */
  orboto_knowledge_add:
    'File a durable fact in a project or the Operations wiki.',
  orboto_who:
    'Live agent sessions and their role addresses.',
  orboto_edit_doc_section:
    'Replace one doc section by heading.',
  /** ORB-3258 - shorter wire summaries that pay for `orboto_own_agents`; each tool's full text stays in `getToolDoc`. */
  orboto_search:
    'Search tickets, comments and docs; `types` adds more kinds.',
  orboto_work_next:
    'Reserve the next ready ticket of a project for a role.',
  /** ORB-3260 - shorter wire summaries that pay for the five time-without-a-ticket tools; each tool's full text stays in `getToolDoc`. */
  orboto_admin_user_access:
    'Access email to accounts, or a reset link to one.',
  orboto_primer_fact_verify:
    'Pin or unpin a fact.',
  orboto_update_check:
    'A checklist item\'s text, assignee or due date.',
  orboto_knowledge_find:
    'Wiki pages that answer a task.',
  orboto_update_agent_instruction:
    'Patch a rule block.',
  orboto_list_ticket_schedules:
    'Working sessions scheduled on a ticket.',
  orboto_ai_reviewer:
    'Effective AI reviewer per feature and why.',
  orboto_my_tickets:
    'Your assigned tickets, by status category.',
  orboto_get_milestone:
    'Metadata and ticket count per status.',
  orboto_embedding_status:
    'AI search embedding diagnostics.',
  orboto_create_project:
    'Create a project.',
  orboto_list_doc_revisions:
    'A doc\'s saved revisions.',
  orboto_get_doc_revision:
    'One saved revision in full.',
  orboto_assign:
    'Add a project member as an assignee.',
  orboto_remove_check:
    'Delete a checklist item.',
  orboto_update_milestone:
    'Patch a milestone\'s fields.',
  orboto_label_ticket:
    'Attach an existing label by name.',
  orboto_export_doc_md:
    'The doc body as Markdown.',
  orboto_new_checklist:
    'A new checklist on a ticket.',
  orboto_trigger_backup:
    'Trigger a backup job by name.',
  orboto_get_project_primer:
    'The project\'s session primer.',
  orboto_wiki_lint:
    'Find inconsistencies in a wiki space.',
  orboto_list_milestones:
    'A project\'s milestones, newest first.',
  orboto_duplicate_doc_space:
    'Fork a doc space with its doc tree.',
};

/** Runtime registry: tool name -> full guidance text, captured at
 *  registration. Module-global on purpose - the HTTP transport builds one
 *  server per session but the docs are identical, so re-capture is an
 *  idempotent Map.set. */
const toolDocs = new Map<string, string>();

export function captureToolDoc(toolName: string, fullDescription: string): void {
  toolDocs.set(toolName, fullDescription);
}

export function getToolDoc(toolName: string): string | undefined {
  return toolDocs.get(toolName);
}

export function listToolDocNames(): string[] {
  return [...toolDocs.keys()].sort();
}

/**
 * One-sentence wire summary: the override when one exists, else the
 * first sentence (sentence-end followed by whitespace/EOL). A first
 * sentence still over the cap falls back to a word-boundary cut - the
 * summary must never silently exceed what the ratchet budgets for.
 */
export function summarizeToolDescription(toolName: string, full: string): string {
  const override = SUMMARY_OVERRIDES[toolName];
  if (override) return override;
  const match = full.match(/^[\s\S]*?[.!?](?=\s|$)/);
  let first = (match ? match[0] : full).trim();
  if (first.length > SUMMARY_MAX_CHARS) {
    const cut = first.slice(0, SUMMARY_MAX_CHARS - 3);
    first = `${cut.slice(0, cut.lastIndexOf(' '))}...`;
  }
  return first;
}
