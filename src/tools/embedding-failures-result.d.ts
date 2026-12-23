/** Mirrors EmbeddingFailures of @orboto/shared-schema (ORB-3626); the MCP package ships without it, apps/api/src/test/embedding-failures/embedding-failures-mcp-drift.test.ts pins the copy in both directions. */
export interface EmbeddingFailuresMirror {
  total: number;
  inputRejected: number;
  retriesExhausted: number;
  pendingParked: number;
  recent: Array<{
    entityType: 'ticket' | 'comment' | 'doc' | 'responsibility';
    entityId: string;
    reason: 'input_rejected' | 'retries_exhausted';
    detail: string;
    model: string;
    attempts: number;
    inputs: number;
    inputChars: number;
    inputTokensEstimate: number;
    failedAt: string;
  }>;
}
