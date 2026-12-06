/**
 * Mirrors WikiIngestRunDetail of @orboto/shared-schema without its `run` (the answer of GET /spaces/:id/llm-wiki/ingest-runs/:runId);
 * the MCP package ships without it, apps/api/src/services/wiki-run-detail-mcp-drift.test.ts pins the copy in both directions.
 * `planHidden` is optional here only because a server before ORB-3501 omits it; such an answer reads as hidden.
 */
export type WikiRunPlanOp = {
  action: 'create' | 'update' | 'supersede';
  title: string;
  summary: string;
  target: { docId: string; key: string | null; title: string; missing: boolean } | null;
  removed: string | null;
  added: string;
};

export type WikiRunDetailPlan = {
  logLine: string | null;
  ops: WikiRunPlanOp[] | null;
  planHidden?: boolean;
  sources: Array<{ docId: string; key: string | null; title: string }>;
};
