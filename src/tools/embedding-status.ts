/**
 * ORB-1309 - `orboto_embedding_status`.
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OrbotoClient } from '../orboto-client.js';
import type { EmbeddingFailuresMirror } from './embedding-failures-result.js';

interface EmbeddingStatusResponse {
  configured: boolean;
  provider: string | null;
  model: string | null;
  dimensions: number;
  coverage: {
    ticket: { embedded: number; total: number; embeddable: number };
    comment: { embedded: number; total: number; embeddable: number };
    doc: { embedded: number; total: number; embeddable: number; chunks?: { chunkedPages: number; waitingPages: number; stored: number } };
    overall: { embedded: number; total: number; embeddable: number; pending: number; noContent: number };
  };
  breaker: { tripped: boolean; trippedUntil: string | null; consecutiveFailures: number; lastTrippedReason: string | null; interactive?: { tripped: boolean; trippedUntil: string | null; consecutiveFailures: number; lastTrippedReason: string | null } };
  billingGate: { gated: boolean; blockedAt: string | null; reason: string | null; source: 'signal' | 'fallback'; updatedAt: string } | null;
  spend: {
    month: string | null;
    allowanceGrantMicrocents: number | null;
    allowanceConsumedMicrocents: number | null;
    allowanceRemainingMicrocents: number | null;
    overageMode: string | null;
    overageCapEurCents: number | null;
    overageConsumedMicrocents: number | null;
    walletBalanceMicrocents: number | null;
    walletFunded: boolean | null;
    updatedAt: string;
  } | null;
  failures?: EmbeddingFailuresMirror;
  lastEmbeddedAt: string | null;
  stalled: boolean;
  stalledMinutes: number | null;
  providerQuota?: { exhausted: boolean; since: string | null; provider: string | null; model: string | null; operation: string | null; providerText: string | null };
}

export const embeddingStatusToolConfig = {
  title: 'Embedding status',
  description:
    'Operator diagnostic for AI search / embeddings. Returns the configured provider/model + vector dimensions, coverage (embedded vs total, and how many are PENDING - never-embedded / stale - per tickets / comments / docs and overall; a doc counts as embedded once its whole body is embedded in chunks, with the chunk progress as detail), the circuit-breaker state (tripped + reason + consecutive failures), the entities whose last embed attempt FAILED (the provider refused the input, or the retries ran out) with the reason, the input size and the provider answer, and when the last embedding was written. Use this to diagnose why semantic search / duplicate detection / ask-docs are stale or empty - e.g. a tripped breaker, a stuck queue, or a provider that stopped responding. Deeper than orboto_ai_status (which only says whether embeddings are configured). Requires admin:ai:read - returns 403 for non-admin callers.',
  inputSchema: z.object({}).shape,
  outputSchema: z.object({
    configured: z.boolean(),
    provider: z.string().nullable(),
    model: z.string().nullable(),
    dimensions: z.number(),
    embedded: z.number(),
    total: z.number(),
    embeddable: z.number(),
    pending: z.number(),
    noContent: z.number(),
    docChunkedPages: z.number().nullable(),
    docPagesWaitingForChunks: z.number().nullable(),
    docChunksStored: z.number().nullable(),
    breakerTripped: z.boolean(),
    breakerReason: z.string().nullable(),
    failed: z.number(),
    billingGated: z.boolean(),
    billingGateReason: z.string().nullable(),
    allowanceRemainingMicrocents: z.number().nullable(),
    allowanceGrantMicrocents: z.number().nullable(),
    overageMode: z.string().nullable(),
    lastEmbeddedAt: z.string().nullable(),
    stalled: z.boolean(),
    stalledMinutes: z.number().nullable(),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

export function makeEmbeddingStatusHandler(client: OrbotoClient) {
  return async (): Promise<CallToolResult> => {
    const s = await client.get<EmbeddingStatusResponse>('/admin/ai/embedding-status');
    const o = s.coverage.overall;
    const lines: string[] = [];
    const quota = s.providerQuota;
    if (quota?.exhausted) {
      lines.push(`PROVIDER QUOTA EXHAUSTED since ${quota.since ?? 'unknown'} (${quota.provider ?? 'provider'} ${quota.model ?? ''}, last seen on ${quota.operation ?? 'an AI call'}): "${quota.providerText ?? ''}". Every AI call fails until the provider resets the limit or the plan is raised; background AI work is paused. orboto_ai_usage shows the spend guard and, with byAccount, who used the key.`);
      lines.push('');
    }
    if (!s.configured) {
      lines.push('Embeddings: NOT configured - no embedding provider set in Admin → AI Settings.');
    } else {
      lines.push(`Embeddings: ${s.provider} / ${s.model} · ${s.dimensions} dims`);
      lines.push(`Coverage: ${o.embedded} / ${o.embeddable} embeddable embedded · ${o.pending} pending${o.noContent > 0 ? ` · ${o.noContent} with no embeddable content (excluded)` : ''}`);
      lines.push(
        `  tickets ${s.coverage.ticket.embedded}/${s.coverage.ticket.embeddable} · comments ${s.coverage.comment.embedded}/${s.coverage.comment.embeddable} · docs ${s.coverage.doc.embedded}/${s.coverage.doc.embeddable} (embeddable)`,
      );
      const dc = s.coverage.doc.chunks;
      if (dc) lines.push(`  doc chunks: ${dc.stored} stored across ${dc.chunkedPages} pages · ${dc.waitingPages} pages waiting for their chunk set`);
      lines.push(
        `Circuit breaker: ${s.breaker.tripped ? `TRIPPED - ${s.breaker.lastTrippedReason ?? 'unknown reason'} (${s.breaker.consecutiveFailures} consecutive failures)` : 'ok'}`,
      );
      if (s.breaker.interactive?.tripped) {
        lines.push(`Query breaker: TRIPPED until ${s.breaker.interactive.trippedUntil ?? 'unknown'} - ${s.breaker.interactive.lastTrippedReason ?? 'unknown reason'}; search, ask-docs and duplicate checks serve full-text results until it closes.`);
      }
      if (s.billingGate?.gated) {
        lines.push(
          `BILLING GATE: managed AI is paused for billing${s.billingGate.reason ? ` (${s.billingGate.reason})` : ''} since ${s.billingGate.blockedAt ?? 'unknown'}. The workspace admin resolves this in their orboto account; queued items embed automatically after the unblock.`,
        );
      }
      if (s.spend?.allowanceGrantMicrocents != null && s.spend.allowanceConsumedMicrocents != null) {
        const eur = (mc: number) => (mc / 1_000_000).toFixed(2);
        lines.push(
          `Included AI this month: ${eur(s.spend.allowanceConsumedMicrocents)} of ${eur(s.spend.allowanceGrantMicrocents)} EUR used${s.spend.allowanceRemainingMicrocents != null ? ` · ${eur(s.spend.allowanceRemainingMicrocents)} EUR left` : ''} · overage ${s.spend.overageMode ?? 'unknown'}`,
        );
      }
      const failed = s.failures;
      if (failed && failed.total > 0) {
        lines.push(`Failed: ${failed.total} entities (${failed.inputRejected} input refused by the provider and not sent again until the text, the model or the AI settings change, or a backfill runs · ${failed.retriesExhausted} retries exhausted)`);
        for (const f of failed.recent.slice(0, 5)) {
          lines.push(`  ${f.entityType} ${f.entityId} - ${f.reason} · ${f.inputChars} chars (~${f.inputTokensEstimate} tokens) in ${f.inputs} inputs · ${f.detail.slice(0, 160)}`);
        }
      }
      lines.push(`Last embedded: ${s.lastEmbeddedAt ?? 'never'}`);
      if (s.stalled) {
        lines.push('');
        lines.push(
          `STALLED - ${o.pending} pending, breaker healthy, but nothing has embedded for ${s.stalledMinutes} min. The provider is likely failing transiently (e.g. Ollama down / model unloaded); those errors don't trip the breaker. Check the embedding provider, then re-run the backfill.`,
        );
      } else if (o.pending - (s.failures?.pendingParked ?? 0) > 0 && !s.breaker.tripped) {
        lines.push('');
        lines.push(
          `${o.pending} pending with a healthy breaker - trigger a backfill from Admin → AI Settings, or check the embedding worker / provider throughput if the count isn't draining.`,
        );
      }
    }
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      structuredContent: {
        configured: s.configured,
        provider: s.provider,
        model: s.model,
        dimensions: s.dimensions,
        embedded: o.embedded,
        total: o.total,
        embeddable: o.embeddable,
        pending: o.pending,
        noContent: o.noContent,
        docChunkedPages: s.coverage.doc.chunks?.chunkedPages ?? null,
        docPagesWaitingForChunks: s.coverage.doc.chunks?.waitingPages ?? null,
        docChunksStored: s.coverage.doc.chunks?.stored ?? null,
        breakerTripped: s.breaker.tripped,
        breakerReason: s.breaker.lastTrippedReason,
        failed: s.failures?.total ?? 0,
        billingGated: s.billingGate?.gated ?? false,
        billingGateReason: s.billingGate?.reason ?? null,
        allowanceRemainingMicrocents: s.spend?.allowanceRemainingMicrocents ?? null,
        allowanceGrantMicrocents: s.spend?.allowanceGrantMicrocents ?? null,
        overageMode: s.spend?.overageMode ?? null,
        lastEmbeddedAt: s.lastEmbeddedAt,
        stalled: s.stalled,
        stalledMinutes: s.stalledMinutes,
      },
    };
  };
}
