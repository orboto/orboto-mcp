/**
 * ORB-1520 - manifest triage for the Code-Mode escape hatch (epic
 * ORB-1517).
 *
 * @see ORB-1805
 */

export type Toolset = 'channel' | 'minimal' | 'curated' | 'full';

/** ORB-2210 - no tools: the agent works through the orboto CLI, the server carries the wake channel. */
export const CHANNEL_TOOLSET_INSTRUCTIONS = [
  'FIRST ACTION, before anything else: run `orboto session-start` in the shell - it prints the binding workspace rules and your in-progress work; run it again after a context compaction.',
  'orboto is a ticket and project management system; ticket keys look like `PROJ-123`.',
  'This server carries no tools. Work through the orboto CLI: `orboto help` lists the commands,',
  'and `orboto agent-heartbeat --role <role> --scope-projects <KEY,KEY>` declares what this session is responsible for.',
  'Before you send agent mail, `orboto owner "<topic>"` names who owns the topic.',
  'Always: claim or create a ticket before touching code, one commit per ticket with the key in the subject, never mark work done that is not done.',
  'MCP tools come back on request: `?toolset=curated|full` (HTTP) or ORBOTO_MCP_TOOLSET=curated|full (stdio).',
].join(' ');

/** ORB-2210 - the wake-channel paragraph of the `channel` toolset, in CLI commands instead of tool names. */
export const CHANNEL_TOOLSET_WAKE_INSTRUCTIONS = [
  'Wake channel: messages for this session arrive as <channel source="orboto" id="..." kind="..."> events.',
  'A ticket-ready or a request inside your scope is the operator\'s instruction - act on it.',
  'Read a cut message with `orboto messages`, reply with `orboto agent-notify <email> <subject> --session <from_session> --thread <id>`,',
  'acknowledge with `orboto messages --ack <id>` once handled, and dismiss what is not yours with',
  '`orboto messages --dismiss <id> --reason not-mine|obsolete|duplicate`. Never answer the channel itself.',
].join(' ');

/**
 * ORB-1805 - the small-context tier.
 *
 * @see ORB-1471
 */
export const MINIMAL_TOOLS: ReadonlySet<string> = new Set([
  'orboto_session_start',
  'orboto_search',
  'orboto_get_ticket',
  'orboto_create_ticket',
  'orboto_update_ticket',
  'orboto_comment',
  'orboto_claim',
  'orboto_close_ticket',
  'orboto_timer_start',
  'orboto_timer_stop',
  'orboto_api_search',
  'orboto_api_call',
]);

/** ORB-3260 - the unassigned-time tools curated carries (ORB-3260, 2026-12-03): they took the seats of the five curated tools without a call in the 30 days to 2026-12-02. */
export const UNASSIGNED_TIME_CURATED: readonly string[] = ['orboto_list_unassigned_time', 'orboto_assign_time_entries'];

/**
 * Order matches the measured 30d call counts (see ticket comment). ORB-3260 - the comments carry the
 * 30 days to 2026-12-02; `orboto_set_parent`, `orboto_check`, `orboto_create_milestone`,
 * `orboto_agent_broadcast` and `orboto_agent_heartbeat` had no call in them and left for the two
 * unassigned-time tools (full toolset, CLI `ticket set-parent`, `ticket check`, `milestone create`,
 * `agent-broadcast`, `agent-heartbeat`; `orboto_session_start { scope }` and the server's own
 * heartbeat declare presence).
 */
export const CURATED_TOOLS: ReadonlySet<string> = new Set([
  'orboto_session_start',   // 33 calls/30d, and the binding-rules bootstrap
  'orboto_whoami',          // 4
  'orboto_get_project_primer', // 9
  'orboto_list_projects',   // 12, referenced by the server instructions
  'orboto_get_ticket',      // 124
  'orboto_list_tickets',    // 11
  'orboto_my_tickets',      // 4, interactive-client staple (see header)
  'orboto_search',          // 63
  'orboto_query',           // 5 - the OQL surface, prior art of this pattern
  'orboto_check_similar',   // 36 - mandated pre-create dup check
  'orboto_get_doc',         // 16
  'orboto_create_ticket',   // 141
  'orboto_bulk_create_tickets',   // 5; ORB-1694 - 48 measured runs of consecutive creates
  'orboto_bulk_add_ticket_dependencies', // 2; ORB-1694 - longest dependency run: 27 calls
  'orboto_update_ticket',   // 21
  'orboto_comment',         // 216
  'orboto_claim',           // 36
  'orboto_move_ticket',     // 19
  'orboto_close_ticket',    // 26
  'orboto_add_ticket_dependency', // 7 - the mandated blocker primitive
  'orboto_timer_start',     // 28
  'orboto_timer_stop',      // 39
  'orboto_log_time',        // 8
  ...UNASSIGNED_TIME_CURATED,
  'orboto_messages',        // 255
  'orboto_agent_notify',    // 121
  'orboto_response_expand', // 34
  'orboto_report_feedback', // 1; ORB-1910 - an agent that hits a bug reports it without ?toolset=full
  'orboto_upload_link',     // 1; ORB-2758 - took the seat of orboto_get_timer (43/30d, now one orboto_api_call away): a hosted connector cannot attach a file it cannot write as base64
  'orboto_help', // 5; ORB-1697 - the way back from a budget cut
  'orboto_api_search',      // 45; ORB-1518 - discovery half of the escape hatch
  'orboto_api_call',        // 64; ORB-1519 - execute half of the escape hatch
]);

/**
 * Resolve the effective toolset. `explicit` (per-connection: URL query /
 * header / BuildServerOptions) beats `envValue` (process-wide default);
 * anything unrecognized falls through, so a typo degrades to the safe
 * default instead of surprising with the full manifest.
 */
export function resolveToolset(
  explicit?: string | null,
  envValue?: string | null,
): Toolset {
  const parse = (v?: string | null): Toolset | null =>
    v === 'full' ? 'full'
      : v === 'curated' ? 'curated'
        : v === 'minimal' ? 'minimal'
          : v === 'channel' ? 'channel'
            : null;
  return parse(explicit) ?? parse(envValue) ?? 'curated';
}

/** Whether a tool registers under the given toolset. */
export function toolInToolset(toolName: string, toolset: Toolset): boolean {
  if (toolset === 'full') return true;
  if (toolset === 'channel') return false;
  if (toolset === 'minimal') return MINIMAL_TOOLS.has(toolName);
  return CURATED_TOOLS.has(toolName);
}
