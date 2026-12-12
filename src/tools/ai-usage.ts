/**
 * ORB-1321 - `orboto_ai_usage`; ORB-3546 - it leads with the spend guard (budgets, spend, provider quota, bulk pause) and `byAccount`
 * adds who used the key, per account and operation.
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import type { AiSpendGuardMirror, AiSpendMeterMirror, AiUsageReportMirror } from './ai-spend-guard-result.js';

export type { AiSpendGuardMirror, AiUsageReportMirror };

interface AiUsageResponse {
  totals: { calls: number; tokensIn: number; tokensOut: number; errors: number };
  perUser: Array<{ userId: string | null; userName: string | null; calls: number; tokensIn: number; tokensOut: number }>;
  perOperation: Array<{ operation: string; calls: number }>;
  daily: Array<{ date: string; calls: number }>;
  chatConversations: number;
  topChatUsers: Array<{ userId: string | null; userName: string | null; calls: number; tokensIn: number; tokensOut: number }>;
}

function meterLine(label: string, m: AiSpendMeterMirror): string {
  return m.budgetTokens > 0 ? `${label} ${m.usedTokens} of ${m.budgetTokens} tokens (${m.pct ?? 0}%), resets ${m.resetsAt}` : `${label} ${m.usedTokens} tokens, no budget`;
}

/** The spend guard as text lines; exported for the api drift test. */
export function spendGuardLines(g: AiSpendGuardMirror): string[] {
  const b = g.budgets;
  const fmt = (n: number) => (n > 0 ? String(n) : 'unlimited');
  const lines: string[] = [];
  const q = g.providerQuota;
  if (q.exhausted) lines.push(`PROVIDER QUOTA EXHAUSTED since ${q.since ?? 'unknown'} (${q.provider ?? 'provider'} ${q.model ?? ''}, on ${q.operation ?? 'an AI call'}): "${q.providerText ?? ''}". Every AI call fails until the provider resets the limit or the plan is raised.`);
  if (g.bulkPause.paused) lines.push(`Background AI work (wiki ingest, lint) is paused (${g.bulkPause.reason}) until ${g.bulkPause.resumeAt ?? 'unknown'}.`);
  lines.push(`Spend guard: ${meterLine('today', g.instance.day)}; ${meterLine('this month', g.instance.month)}`);
  lines.push(`Budgets (${g.timezone}): instance ${fmt(b.instanceDailyTokens)}/day, ${fmt(b.instanceMonthlyTokens)}/month; per account ${fmt(b.accountDailyTokens)}/day, ${fmt(b.accountMonthlyTokens)}/month. Change: orboto_api_call PUT /admin/ai/spend-guard {instanceDailyTokens, instanceMonthlyTokens, accountDailyTokens, accountMonthlyTokens} (0 = unlimited, admin:ai:write).`);
  if (g.thresholds.notified.length > 0) lines.push(`Admin notices sent this month at ${g.thresholds.notified.map((p) => `${p}%`).join(', ')} of the monthly budget.`);
  return lines;
}

export const aiUsageToolConfig = {
  title: 'AI usage',
  description:
    'Operator diagnostic: AI calls, tokens and errors over a date range. Leads with the spend guard of the instance AI key (ORB-3546): a provider quota episode (the provider answered a quota or usage-limit 429, with its text), whether background AI work is paused, today\'s and this month\'s instance spend against the four token budgets (instance per day and month, default per account and day and month; 0 = unlimited). Change budgets with orboto_api_call PUT /admin/ai/spend-guard (admin:ai:write), one account\'s own with PATCH /admin/ai/user-budgets/{userId} {tokens, dailyTokens}. Then totals (calls, tokens in / out, error count) plus per-user, per-operation and per-day breakdowns and the AI-Chat slice (conversation count + top chat users). `byAccount: true` adds who used the AI key: calls, failed calls and tokens per account and operation for workspace days start to end, heaviest first, background jobs as the account-less row (GET /admin/ai/usage-report, at most 366 days). Aggregates only - not the per-row error messages. Pair with orboto_embedding_status (pipeline health) and orboto_ai_status (is AI configured). Requires admin:ai:read - 403 for non-admin callers.',
  inputSchema: z.object({
    start: z.string().optional().describe('YYYY-MM-DD (end too); default 30 days ago, end today.'),
    end: z.string().optional(),
    byAccount: z.boolean().optional(),
  }).shape,
  outputSchema: z.object({
    calls: z.number(),
    tokensIn: z.number(),
    tokensOut: z.number(),
    errors: z.number(),
    chatConversations: z.number(),
    topOperations: z.array(z.object({ operation: z.string(), calls: z.number() })),
    topUsers: z.array(z.object({ userName: z.string().nullable(), calls: z.number(), tokensIn: z.number(), tokensOut: z.number() })),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

export function makeAiUsageHandler(client: OrbotoClient) {
  return async (args: { start?: string; end?: string; byAccount?: boolean }): Promise<CallToolResult> => {
    const qs = new URLSearchParams();
    if (args.start) qs.set('start', args.start);
    if (args.end) qs.set('end', args.end);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const [u, report, guard] = await Promise.all([
      client.get<AiUsageResponse>(`/admin/ai/usage${suffix}`),
      args.byAccount ? client.get<AiUsageReportMirror>(`/admin/ai/usage-report${suffix}`) : Promise.resolve(null),
      client.get<AiSpendGuardMirror>('/admin/ai/spend-guard').catch((err: unknown) => {
        if (err instanceof OrbotoApiError && err.status === 404) return null;
        throw err as Error;
      }),
    ]);

    const topOps = u.perOperation.slice(0, 8);
    const topUsers = u.perUser.slice(0, 8);
    const lines: string[] = guard ? [...spendGuardLines(guard), ''] : [];
    lines.push(`AI usage${args.start || args.end ? ` (${args.start ?? 'start'} → ${args.end ?? 'today'})` : ' (last 30 days)'}`);
    lines.push(`Totals: ${u.totals.calls} calls · ${u.totals.tokensIn} tokens in · ${u.totals.tokensOut} out · ${u.totals.errors} errors`);
    if (u.totals.errors > 0) {
      lines.push(`  ⚠ ${u.totals.errors} call(s) errored - check Admin → AI → Usage (or the ai_usage_log) for the messages; aggregates don't carry them.`);
    }
    if (topOps.length) lines.push(`Top operations: ${topOps.map((o) => `${o.operation} (${o.calls})`).join(', ')}`);
    if (topUsers.length) lines.push(`Top users: ${topUsers.map((x) => `${x.userName ?? 'unknown'} (${x.calls})`).join(', ')}`);
    lines.push(`AI Chat: ${u.chatConversations} conversation(s)`);
    if (report) {
      lines.push('');
      lines.push(`By account, ${report.start} to ${report.end} (${report.timezone}): ${report.totals.totalTokens} tokens in ${report.totals.calls} calls`);
      for (const a of report.accounts.slice(0, 20)) {
        const who = a.userId ? `${a.fullName ?? a.email ?? a.userId}${a.email ? ` <${a.email}>` : ''}${a.isBot ? ' [bot]' : ''}` : 'background jobs (no account)';
        const share = report.totals.totalTokens > 0 ? Math.round((a.totalTokens / report.totals.totalTokens) * 100) : 0;
        lines.push(`- ${who}: ${a.totalTokens} tokens (${share}%), ${a.calls} calls, ${a.failed} failed; ${a.operations.slice(0, 5).map((o) => `${o.operation} ${o.totalTokens}`).join(', ')}`);
      }
      if (report.accounts.length > 20) lines.push(`... ${report.accounts.length - 20} more account(s): orboto_api_call GET /admin/ai/usage-report`);
    }

    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        calls: u.totals.calls,
        tokensIn: u.totals.tokensIn,
        tokensOut: u.totals.tokensOut,
        errors: u.totals.errors,
        chatConversations: u.chatConversations,
        topOperations: topOps,
        topUsers: topUsers.map((x) => ({ userName: x.userName, calls: x.calls, tokensIn: x.tokensIn, tokensOut: x.tokensOut })),
      },
    };
  };
}
