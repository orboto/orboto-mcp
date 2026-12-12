/**
 * ORB-3546 - `orboto_ai_usage` leads with the spend guard and, with `byAccount`, names who used the AI key.
 */
import { describe, expect, it } from 'vitest';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import { makeAiUsageHandler } from './ai-usage.js';
import type { AiSpendGuardMirror, AiUsageReportMirror } from './ai-spend-guard-result.js';

const USAGE = {
  totals: { calls: 1300, tokensIn: 11_000_000, tokensOut: 1_100_000, errors: 40 },
  perUser: [],
  perOperation: [{ operation: 'wiki.ingest', calls: 900 }],
  daily: [],
  chatConversations: 2,
  topChatUsers: [],
};

const meter = { usedTokens: 10_000_000, budgetTokens: 10_000_000, pct: 100, startsAt: '2026-12-01T00:00:00.000Z', resetsAt: '2027-01-01T00:00:00.000Z' };
const GUARD: AiSpendGuardMirror = {
  budgets: { instanceDailyTokens: 2_000_000, instanceMonthlyTokens: 10_000_000, accountDailyTokens: 500_000, accountMonthlyTokens: 5_000_000 },
  defaults: { instanceDailyTokens: 2_000_000, instanceMonthlyTokens: 10_000_000, accountDailyTokens: 500_000, accountMonthlyTokens: 5_000_000 },
  timezone: 'Europe/Berlin',
  instance: { day: { ...meter, usedTokens: 0, budgetTokens: 2_000_000, pct: 0 }, month: meter },
  thresholds: { month: '2026-12-01T00:00:00.000Z', notified: [50, 80, 100] },
  providerQuota: { exhausted: true, since: '2026-12-09T10:00:00.000Z', lastSeenAt: '2026-12-09T10:05:00.000Z', provider: 'ollama', model: 'glm-5.2', operation: 'wiki.ingest', providerText: 'you have reached your monthly usage limit', alertedAt: '2026-12-09T10:00:00.000Z' },
  bulkPause: { paused: true, reason: 'provider_quota', resumeAt: '2026-12-09T11:05:00.000Z' },
};

const REPORT: AiUsageReportMirror = {
  start: '2026-12-01', end: '2026-12-09', from: '2026-11-30T23:00:00.000Z', to: '2026-12-09T23:00:00.000Z', timezone: 'Europe/Berlin',
  totals: { calls: 1300, failed: 40, tokensIn: 11_000_000, tokensOut: 1_100_000, totalTokens: 12_100_000 },
  accounts: [
    { userId: '00000000-0000-4000-8000-000000000001', fullName: 'Wiki ingest', email: 'ingest@agents.example', isBot: true, calls: 1201, failed: 30, tokensIn: 9_000_000, tokensOut: 900_000, totalTokens: 9_900_000, operations: [{ operation: 'wiki.ingest', calls: 900, failed: 20, tokensIn: 7_000_000, tokensOut: 700_000, totalTokens: 7_700_000 }] },
    { userId: null, fullName: null, email: null, isBot: false, calls: 99, failed: 10, tokensIn: 2_000_000, tokensOut: 200_000, totalTokens: 2_200_000, operations: [{ operation: 'wiki.lint', calls: 99, failed: 10, tokensIn: 2_000_000, tokensOut: 200_000, totalTokens: 2_200_000 }] },
  ],
};

function fakeClient(routes: Record<string, unknown>, calls: string[]): OrbotoClient {
  return {
    get: async (url: string) => {
      calls.push(url);
      const path = url.split('?')[0]!;
      const answer = routes[path];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as OrbotoClient;
}

describe('ORB-3546 - orboto_ai_usage', () => {
  it('leads with the provider quota, the bulk pause, the meters and the budgets', async () => {
    const calls: string[] = [];
    const out = await makeAiUsageHandler(fakeClient({ '/admin/ai/usage': USAGE, '/admin/ai/spend-guard': GUARD }, calls))({});
    const text = (out.content[0] as { text: string }).text;
    expect(text.split('\n')[0]).toContain('PROVIDER QUOTA EXHAUSTED since 2026-12-09T10:00:00.000Z (ollama glm-5.2, on wiki.ingest): "you have reached your monthly usage limit"');
    expect(text).toContain('Background AI work (wiki ingest, lint) is paused (provider_quota)');
    expect(text).toContain('this month 10000000 of 10000000 tokens (100%)');
    expect(text).toContain('per account 500000/day, 5000000/month');
    expect(text).toContain('Admin notices sent this month at 50%, 80%, 100%');
    expect(calls).not.toContain('/admin/ai/usage-report');
  });

  it('byAccount lists the accounts heaviest first with their operations', async () => {
    const calls: string[] = [];
    const out = await makeAiUsageHandler(fakeClient({ '/admin/ai/usage': USAGE, '/admin/ai/spend-guard': GUARD, '/admin/ai/usage-report': REPORT }, calls))({ byAccount: true, start: '2026-12-01', end: '2026-12-09' });
    const text = (out.content[0] as { text: string }).text;
    expect(calls).toContain('/admin/ai/usage-report?start=2026-12-01&end=2026-12-09');
    expect(text).toContain('- Wiki ingest <ingest@agents.example> [bot]: 9900000 tokens (82%), 1201 calls, 30 failed; wiki.ingest 7700000');
    expect(text).toContain('- background jobs (no account): 2200000 tokens (18%)');
  });

  it('an older server without the spend guard route still answers the usage', async () => {
    const calls: string[] = [];
    const out = await makeAiUsageHandler(fakeClient({ '/admin/ai/usage': USAGE, '/admin/ai/spend-guard': new OrbotoApiError(404, 'Not Found', '/admin/ai/spend-guard') }, calls))({});
    const text = (out.content[0] as { text: string }).text;
    expect(text.startsWith('AI usage')).toBe(true);
  });
});
