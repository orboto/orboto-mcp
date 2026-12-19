/** ORB-2272, ORB-2274 - an orboto_api_call on a tail route is logged under the tool name it stands in for; leaf module. */

interface TailLabel {
  method: string;
  path: RegExp;
  label: string;
}

const SEG = '[^/]+';

export const TAIL_LABELS: readonly TailLabel[] = [
  { method: 'GET', path: new RegExp(`^/capacity/resources(/${SEG}(/queue)?)?$`), label: 'orboto_capacity_list' },
  { method: 'GET', path: new RegExp(`^/capacity/claims(/${SEG})?$`), label: 'orboto_capacity_list' },
  { method: 'POST', path: /^\/capacity\/claims$/, label: 'orboto_capacity_claim' },
  { method: 'POST', path: new RegExp(`^/capacity/claims/${SEG}/renew$`), label: 'orboto_capacity_renew' },
  { method: 'POST', path: new RegExp(`^/capacity/claims/${SEG}/release$`), label: 'orboto_capacity_release' },
  { method: 'GET', path: /^\/capacity\/windows$/, label: 'orboto_capacity_windows' },
  { method: 'GET', path: /^\/capacity\/metrics$/, label: 'orboto_capacity_stats' },
  { method: 'GET', path: new RegExp(`^/capacity/resources/${SEG}/plan$`), label: 'orboto_capacity_plan' },
  { method: 'POST', path: new RegExp(`^/capacity/resources/${SEG}/plan$`), label: 'orboto_capacity_plan' },
  { method: 'POST', path: /^\/capacity\/seeds\/nightly-unity$/, label: 'orboto_capacity_seed' },
  { method: 'GET', path: /^\/admin\/chat-bot\/(connections(\/[^/]+\/(health|slack-manifest))?|routes|links|settings|deliveries)$/, label: 'orboto_chat_bot_status' },
  { method: 'GET', path: new RegExp(`^/(chat-bot/connections|chat-bot/links/mine|projects/${SEG}/chat-bot/routes)$`), label: 'orboto_chat_bot_status' },
  { method: 'POST', path: /^\/admin\/chat-bot\/(connections(\/[^/]+\/(rotate-credentials|slack-install|discord-commands|unpin))?|links\/[^/]+\/revoke|deliveries\/[^/]+\/retry)$/, label: 'orboto_chat_bot_admin' },
  { method: 'PATCH', path: /^\/admin\/chat-bot\/(connections\/[^/]+|settings)$/, label: 'orboto_chat_bot_admin' },
  { method: 'DELETE', path: /^\/admin\/chat-bot\/connections\/[^/]+$/, label: 'orboto_chat_bot_admin' },
  { method: 'POST', path: new RegExp(`^/projects/${SEG}/chat-bot/routes(/${SEG}/send-test)?$`), label: 'orboto_chat_bot_route' },
  { method: 'PATCH', path: new RegExp(`^/projects/${SEG}/chat-bot/routes/${SEG}$`), label: 'orboto_chat_bot_route' },
  { method: 'DELETE', path: new RegExp(`^/projects/${SEG}/chat-bot/routes/${SEG}$`), label: 'orboto_chat_bot_route' },
  { method: 'POST', path: /^\/chat-bot\/links\/(confirm|[^/]+\/revoke)$/, label: 'orboto_chat_bot_link' },
  { method: 'GET', path: /^\/admin\/integrations\/lexware(\/(readiness|events|deliveries))?$/, label: 'orboto_lexware_connection' },
  { method: 'POST', path: /^\/admin\/integrations\/lexware\/test$/, label: 'orboto_lexware_connection' },
  { method: 'POST', path: /^\/admin\/integrations\/lexware(\/(rotate-key|subscriptions))?$/, label: 'orboto_lexware_admin' },
  { method: 'PATCH', path: /^\/admin\/integrations\/lexware$/, label: 'orboto_lexware_admin' },
  { method: 'DELETE', path: /^\/admin\/integrations\/lexware(\/subscriptions)?$/, label: 'orboto_lexware_admin' },
  { method: 'GET', path: new RegExp(`^/customers/${SEG}/lexware-contact$`), label: 'orboto_lexware_contact' },
  { method: 'PUT', path: new RegExp(`^/customers/${SEG}/lexware-contact$`), label: 'orboto_lexware_contact' },
  { method: 'DELETE', path: new RegExp(`^/customers/${SEG}/lexware-contact$`), label: 'orboto_lexware_contact' },
  { method: 'POST', path: new RegExp(`^/customers/${SEG}/lexware-billing-runs(/preview|/${SEG}/refresh)?$`), label: 'orboto_lexware_billing_run' },
  { method: 'GET', path: new RegExp(`^/customers/${SEG}/lexware-billing-runs(/summary)?$`), label: 'orboto_lexware_billing_run' },
  { method: 'GET', path: /^\/admin\/integrations\/lexware\/billing-runs$/, label: 'orboto_lexware_billing_run' },
  { method: 'POST', path: /^\/v1\/agent\/broadcast\/live$/, label: 'orboto_agent_notice' },
  { method: 'GET', path: new RegExp(`^/v1/agent/broadcasts/live(/${SEG})?$`), label: 'orboto_agent_notice_status' },
  { method: 'GET', path: new RegExp(`^/v1/agent/messages/${SEG}/attachments(/${SEG}/url)?$`), label: 'orboto_agent_message_attachments' },
  { method: 'GET', path: /^\/admin\/agents\/transfers$/, label: 'orboto_agent_transfers' },
  { method: 'DELETE', path: new RegExp(`^/admin/agents/transfers/${SEG}$`), label: 'orboto_agent_transfers' },
  { method: 'GET', path: new RegExp(`^/admin/agents/identities/${SEG}/query-rate-limit$`), label: 'orboto_agent_query_rate_limit' },
  { method: 'POST', path: new RegExp(`^/projects/${SEG}/change-key$`), label: 'orboto_project_change_key' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/change-key/check$`), label: 'orboto_project_change_key' },
  { method: 'POST', path: new RegExp(`^/projects/${SEG}/git-repositories$`), label: 'orboto_project_repository_create' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/git-repositories/sources$`), label: 'orboto_project_repository_create' },
  { method: 'PATCH', path: new RegExp(`^/projects/${SEG}/git-connections/${SEG}$`), label: 'orboto_git_connection_update' },
  { method: 'PUT', path: new RegExp(`^/admin/agents/identities/${SEG}/query-rate-limit$`), label: 'orboto_agent_query_rate_limit' },
  { method: 'POST', path: /^\/knowledge\/import-local$/, label: 'orboto_knowledge_import_local' },
  { method: 'POST', path: new RegExp(`^/docs/${SEG}/merge-into$`), label: 'orboto_wiki_merge' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/test-management$`), label: 'orboto_test_management' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/tickets/${SEG}/test$`), label: 'orboto_test_case' },
  { method: 'PUT', path: new RegExp(`^/projects/${SEG}/tickets/${SEG}/test$`), label: 'orboto_test_case' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/tickets/${SEG}/coverage$`), label: 'orboto_test_coverage' },
  { method: 'POST', path: new RegExp(`^/projects/${SEG}/tickets/${SEG}/coverage$`), label: 'orboto_test_coverage' },
  { method: 'DELETE', path: new RegExp(`^/projects/${SEG}/tickets/${SEG}/coverage/${SEG}$`), label: 'orboto_test_coverage' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/test-cycles(/${SEG}(/(executions|folders))?)?$`), label: 'orboto_test_cycle' },
  { method: 'POST', path: new RegExp(`^/projects/${SEG}/test-cycles(/${SEG}/tests)?$`), label: 'orboto_test_cycle' },
  { method: 'PATCH', path: new RegExp(`^/projects/${SEG}/test-cycles/${SEG}(/executions)?$`), label: 'orboto_test_cycle' },
  { method: 'DELETE', path: new RegExp(`^/projects/${SEG}/test-cycles/${SEG}(/executions)?$`), label: 'orboto_test_cycle' },
  { method: 'PUT', path: new RegExp(`^/projects/${SEG}/test-cycles/${SEG}/folders$`), label: 'orboto_test_cycle' },
  { method: 'GET', path: new RegExp(`^/projects/${SEG}/test-(statuses|environments|folders)$`), label: 'orboto_test_settings' },
  { method: 'PUT', path: new RegExp(`^/projects/${SEG}/test-(statuses|environments|folders)$`), label: 'orboto_test_settings' },
  { method: 'GET', path: /^\/users\/me\/(notification-channels|notification-channel-subscriptions|push\/subscriptions|push\/config)$/, label: 'orboto_notification_channels' },
  { method: 'POST', path: new RegExp(`^/users/me/(notification-channels/${SEG}/verify|push/test)$`), label: 'orboto_notification_channel_test' },
];

/** The metrics label of one tool call: the stand-in tool name for a labelled api_call, else the tool name itself. */
export function metricsToolName(toolName: string, args: unknown): string {
  if (toolName !== 'orboto_api_call' || !args || typeof args !== 'object') return toolName;
  const { method, path } = args as { method?: unknown; path?: unknown };
  if (typeof method !== 'string' || typeof path !== 'string') return toolName;
  const bare = path.split('?')[0]!.replace(/\/+$/, '');
  const hit = TAIL_LABELS.find((l) => l.method === method.toUpperCase() && l.path.test(bare));
  return hit ? hit.label : toolName;
}

/** The inner HTTP status of an api_call envelope, so a labelled call that the API refused counts as a failure. */
export function envelopeStatus(structured: unknown): number | undefined {
  const status = (structured as { status?: unknown } | undefined)?.status;
  return typeof status === 'number' ? status : undefined;
}
