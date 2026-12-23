/**
 * ORB-1715 - `orboto_embedding_status` tool mapping test. Pins the consumed
 * response shape (incl. the OCP-D24 billing-gate block) so an api-side field
 * rename breaks the build here instead of silently dropping the diagnostic.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import { makeEmbeddingStatusHandler } from './embedding-status.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

const BASE_STATUS = {
  configured: true,
  provider: 'orboto',
  model: 'Qwen/Qwen3-Embedding-8B',
  dimensions: 1024,
  coverage: {
    ticket: { embedded: 10, total: 12, embeddable: 11 },
    comment: { embedded: 5, total: 5, embeddable: 5 },
    doc: { embedded: 2, total: 3, embeddable: 3 },
    overall: { embedded: 17, total: 20, embeddable: 19, pending: 2, noContent: 1 },
  },
  breaker: { tripped: false, trippedUntil: null, consecutiveFailures: 0, lastTrippedReason: null },
  billingGate: null,
  spend: null,
  lastEmbeddedAt: '2026-08-12T10:00:00.000Z',
  stalled: false,
  stalledMinutes: null,
};

function mockFetch(json: unknown) {
  return vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true, status: 200, statusText: 'OK',
    json: async () => json,
  } as unknown as Response);
}

describe('tools/embedding-status', () => {
  const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_test' });

  it('maps the healthy shape (no gate, no trip)', async () => {
    mockFetch(BASE_STATUS);
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({
      configured: true, pending: 2, breakerTripped: false,
      billingGated: false, billingGateReason: null,
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('Circuit breaker: ok');
    expect(text).not.toContain('BILLING GATE');
  });

  it('reports the doc chunk progress of ORB-2850 as detail', async () => {
    mockFetch({ ...BASE_STATUS, coverage: { ...BASE_STATUS.coverage, doc: { ...BASE_STATUS.coverage.doc, chunks: { chunkedPages: 2, waitingPages: 1, stored: 14 } } } });
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({ docChunkedPages: 2, docPagesWaitingForChunks: 1, docChunksStored: 14 });
    expect((result.content[0] as { text: string }).text).toContain('doc chunks: 14 stored across 2 pages · 1 pages waiting for their chunk set');
  });

  it('surfaces the billing gate with its reason instead of a provider fault', async () => {
    mockFetch({
      ...BASE_STATUS,
      billingGate: { gated: true, blockedAt: '2026-08-12T06:45:00.000Z', reason: 'allowance_exhausted', source: 'signal', updatedAt: '2026-08-12T06:50:00.000Z' },
    });
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({
      billingGated: true, billingGateReason: 'allowance_exhausted',
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('BILLING GATE');
    expect(text).toContain('allowance_exhausted');
    expect(text).not.toContain('Key is blocked');
  });

  it('surfaces the spend state so agents can warn before the gate (ORB-1719)', async () => {
    mockFetch({
      ...BASE_STATUS,
      spend: {
        month: '2026-08-01', allowanceGrantMicrocents: 4_000_000, allowanceConsumedMicrocents: 3_500_000,
        allowanceRemainingMicrocents: 500_000, overageMode: 'hard_gate', overageCapEurCents: null,
        overageConsumedMicrocents: null, walletBalanceMicrocents: null, walletFunded: true,
        updatedAt: '2026-08-13T09:00:00.000Z',
      },
    });
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({
      allowanceRemainingMicrocents: 500_000, allowanceGrantMicrocents: 4_000_000, overageMode: 'hard_gate',
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('3.50 of 4.00 EUR used');
  });

  it('lists the failed entities and keeps a refused input out of the pending hint (ORB-3626)', async () => {
    mockFetch({
      ...BASE_STATUS,
      failures: {
        total: 2, inputRejected: 1, retriesExhausted: 1, pendingParked: 2,
        recent: [
          { entityType: 'comment', entityId: 'c1', reason: 'input_rejected', detail: "This model's maximum context length is 32768 tokens.", model: 'm', attempts: 1, inputs: 1, inputChars: 41_000, inputTokensEstimate: 11_389, failedAt: '2026-12-23T07:00:00.000Z' },
          { entityType: 'ticket', entityId: 't1', reason: 'retries_exhausted', detail: 'embeddings 400: upstream', model: 'm', attempts: 6, inputs: 2, inputChars: 9_000, inputTokensEstimate: 2_500, failedAt: '2026-12-23T06:00:00.000Z' },
        ],
      },
    });
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({ failed: 2 });
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('Failed: 2 entities (1 input refused by the provider');
    expect(text).toContain('comment c1 - input_rejected · 41000 chars (~11389 tokens) in 1 inputs');
    expect(text).not.toContain('pending with a healthy breaker');
  });

  it('a failure row of an entity that is not pending work does not hide the pending hint', async () => {
    mockFetch({
      ...BASE_STATUS,
      failures: {
        total: 2, inputRejected: 1, retriesExhausted: 1, pendingParked: 0,
        recent: [{ entityType: 'comment', entityId: 'c1', reason: 'input_rejected', detail: 'x', model: 'm', attempts: 1, inputs: 1, inputChars: 10, inputTokensEstimate: 3, failedAt: '2026-12-23T07:00:00.000Z' }],
      },
    });
    const result = await makeEmbeddingStatusHandler(client)();
    expect((result.content[0] as { text: string }).text).toContain('2 pending with a healthy breaker');
  });

  it('an older api without failures reports none', async () => {
    mockFetch(BASE_STATUS);
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({ failed: 0 });
    expect((result.content[0] as { text: string }).text).not.toContain('Failed:');
  });

  it('tolerates an older api without the billingGate field', async () => {
    const { billingGate: _omitted, ...legacy } = BASE_STATUS;
    mockFetch(legacy);
    const result = await makeEmbeddingStatusHandler(client)();
    expect(result.structuredContent).toMatchObject({ billingGated: false, billingGateReason: null });
  });
});
