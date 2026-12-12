/** Mirrors AiSpendGuard and AiUsageReport of @orboto/shared-schema (ORB-3546); the MCP package ships without it, apps/api/src/test/ai-spend-guard-mcp-drift.test.ts pins the copies in both directions. */
export interface AiSpendMeterMirror { usedTokens: number; budgetTokens: number; pct: number | null; startsAt: string; resetsAt: string }

export interface AiSpendBudgetsMirror { instanceDailyTokens: number; instanceMonthlyTokens: number; accountDailyTokens: number; accountMonthlyTokens: number }

export interface AiSpendGuardMirror {
  budgets: AiSpendBudgetsMirror;
  defaults: AiSpendBudgetsMirror;
  timezone: string;
  instance: { day: AiSpendMeterMirror; month: AiSpendMeterMirror };
  thresholds: { month: string; notified: number[] };
  providerQuota: { exhausted: boolean; since: string | null; lastSeenAt: string | null; provider: string | null; model: string | null; operation: string | null; providerText: string | null; alertedAt: string | null };
  bulkPause: { paused: boolean; reason: 'instance_daily_budget' | 'instance_monthly_budget' | 'provider_quota' | null; resumeAt: string | null };
}

export interface AiUsageReportMirror {
  start: string;
  end: string;
  from: string;
  to: string;
  timezone: string;
  totals: { calls: number; failed: number; tokensIn: number; tokensOut: number; totalTokens: number };
  accounts: Array<{
    userId: string | null;
    fullName: string | null;
    email: string | null;
    isBot: boolean;
    calls: number;
    failed: number;
    tokensIn: number;
    tokensOut: number;
    totalTokens: number;
    operations: Array<{ operation: string; calls: number; failed: number; tokensIn: number; tokensOut: number; totalTokens: number }>;
  }>;
}
