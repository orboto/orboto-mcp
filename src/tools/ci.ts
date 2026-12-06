/** ORB-3013, ORB-3505 - `orboto_ci_status`, `orboto_ci_log`, `orboto_ci_artifacts` read the CI of a project's repository through its git connection; `orboto_ci_control` cancels, reruns and deletes. */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OrbotoClient } from '../orboto-client.js';
import { resolveProjectByKey } from './shared.js';
import type { CiActionResponse, CiArtifactListResponse, CiJobDetailResponse, CiLogResponse, CiStatusResponse } from './ci-result.js';

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
/** The provider ids: numbers, a Bitbucket pipeline UUID, or `<parent>~<child>` (`CI_ID_PATTERN` of the contract), checked before an id enters a path. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/;
const id = z.string().max(128);

function checked(value: string | undefined, name: string): string | undefined {
  if (value !== undefined && !ID.test(value)) throw new Error(`${name} is not a CI id: letters, digits, . _ ~ - only.`);
  return value;
}
/** Lines a log answer carries when the caller names no `tail`; the MCP answer budget holds no whole build log. */
export const MCP_LOG_TAIL = 200;

/** The API bounds the selector, the ref and the log filters (`CiConnectionQuerySchema`, `CiLogQuerySchema`); the wire carries only their types. */
const connection = {
  projectKey: z.string().min(1).max(64),
  repository: z.string().optional(),
  connectionId: z.string().optional(),
};

type Selector = { repository?: string; connectionId?: string };

function query(values: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== undefined) params.set(k, String(v));
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const ciStatusToolConfig = {
  title: 'CI status of a commit',
  description: 'CI runs of a commit, branch, tag or pull request (neither: the default branch) with verdicts and the jobs that did not end green; jobId reads one job with its steps. The newest run of a workflow decides; older runs, a cancelled run whose branch moved on and a run whose job `superseded` ran read superseded. Needs ticket:edit. CLI: `orboto ci status`, `orboto ci job`, `orboto ci wait` blocks until final.',
  inputSchema: z.object({
    ...connection,
    ref: z.string().optional(),
    pr: z.number().int().optional(),
    jobId: id.optional(),
  }).shape,
  annotations: READ,
};

export function makeCiStatusHandler(client: OrbotoClient) {
  return async (args: Selector & { projectKey: string; ref?: string; pr?: number; jobId?: string }): Promise<CallToolResult> => {
    checked(args.jobId, 'jobId');
    const project = await resolveProjectByKey(client, args.projectKey);
    if (args.jobId) {
      const detail = await client.get<CiJobDetailResponse>(`/projects/${project.id}/ci/jobs/${args.jobId}${query({ repository: args.repository, connectionId: args.connectionId })}`);
      const head = `job ${detail.job.id} ${detail.job.name} of run ${detail.job.runId}: ${detail.job.state} (${detail.job.providerStatus})`;
      const steps = detail.steps?.map((step) => `- step ${step.number} ${step.name}: ${step.state}`) ?? ['steps: the provider lists none'];
      return { content: [{ type: 'text', text: [head, ...steps].join('\n') }], structuredContent: { ...detail } };
    }
    const res = await client.get<CiStatusResponse>(`/projects/${project.id}/ci/status${query({ ref: args.ref, pr: args.pr, repository: args.repository, connectionId: args.connectionId })}`);
    const lines = [`${res.connection.repository} ${res.sha.slice(0, 12)} (${res.ref}): ${res.verdict}`];
    for (const run of res.runs) {
      if (run.supersededReason === 'newer_run_on_commit') continue;
      const failing = run.jobs.map((j) => `${j.name} ${j.state} (job ${j.id})`).join(', ');
      lines.push(`- ${run.workflow} #${run.number ?? run.id} run ${run.id}: ${run.verdict} (${run.providerStatus})${failing ? `; not green: ${failing}` : ''}`);
    }
    for (const s of res.superseded) lines.push(`superseded: ${s}`);
    if (res.capabilities.reason) lines.push(`note: ${res.capabilities.reason}`);
    return { content: [{ type: 'text', text: lines.join('\n') }], structuredContent: { ...res } };
  };
}

export const ciLogToolConfig = {
  title: 'CI job log',
  description: `Log of a CI job (jobId) or of a run's jobs (runId; failed=true: red only), last ${MCP_LOG_TAIL} lines. tail sets the line count, contains keeps lines with that literal text, contentContains matches only the text after the timestamp, ignoreCase both; step reads one step of a job (Forgejo 17, GitHub.com), format=ndjson one {time,content} object per line. A provider without a job log API answers errors.ci.job_logs_unsupported with the reason. Needs ticket:edit.`,
  inputSchema: z.object({
    ...connection,
    jobId: id.optional(),
    runId: id.optional(),
    failed: z.boolean().optional(),
    tail: z.number().int().optional(),
    contains: z.string().optional(),
    contentContains: z.string().optional(),
    ignoreCase: z.boolean().optional(),
    step: z.number().int().optional(),
    format: z.enum(['text', 'ndjson']).optional(),
  }).shape,
  annotations: READ,
};

export function makeCiLogHandler(client: OrbotoClient) {
  return async (args: Selector & { projectKey: string; jobId?: string; runId?: string; failed?: boolean; tail?: number; contains?: string; contentContains?: string; ignoreCase?: boolean; step?: number; format?: 'text' | 'ndjson' }): Promise<CallToolResult> => {
    if (Boolean(args.jobId) === Boolean(args.runId)) throw new Error('Pass exactly one of jobId or runId.');
    if (args.step !== undefined && !args.jobId) throw new Error('step reads one step of a job: pass jobId.');
    checked(args.jobId, 'jobId');
    checked(args.runId, 'runId');
    const project = await resolveProjectByKey(client, args.projectKey);
    const q = query({
      tail: args.tail ?? MCP_LOG_TAIL, contains: args.contains, contentContains: args.contentContains, ignoreCase: args.ignoreCase ? true : undefined,
      step: args.jobId ? args.step : undefined, format: args.format, failed: args.runId && args.failed ? true : undefined, repository: args.repository, connectionId: args.connectionId,
    });
    const path = args.jobId ? `/projects/${project.id}/ci/jobs/${args.jobId}/log${q}` : `/projects/${project.id}/ci/runs/${args.runId}/log${q}`;
    const res = await client.get<CiLogResponse>(path);
    const parts = res.jobs.map((j) => `=== job ${j.id}${j.name ? ` ${j.name}` : ''}${j.state ? ` (${j.state})` : ''}${j.step !== null && j.step !== undefined ? `, step ${j.step}` : ''}, ${j.lines} lines${j.truncated ? ', cut' : ''} ===\n${j.log}`);
    const omitted = res.jobsOmitted > 0 ? `\n\n${res.jobsOmitted} more jobs not read (50 per call, 45 s budget): ask for them by jobId.` : '';
    return { content: [{ type: 'text', text: `${parts.join('\n\n') || 'No job matched.'}${omitted}` }], structuredContent: { ...res, jobs: res.jobs.map(({ log: _log, ...job }) => job) } };
  };
}

export const ciArtifactsToolConfig = {
  title: 'CI artifacts of a run',
  description: 'The artifacts of a CI run (id, name, size, expiry). Download one with `orboto ci artifacts <run> --download <name|id>` or GET /projects/{projectId}/ci/artifacts/{artifactId}/download. Forgejo before 16 answers errors.ci.artifacts_unsupported. Needs ticket:edit.',
  inputSchema: z.object({ ...connection, runId: id }).shape,
  annotations: READ,
};

export function makeCiArtifactsHandler(client: OrbotoClient) {
  return async (args: Selector & { projectKey: string; runId: string }): Promise<CallToolResult> => {
    checked(args.runId, 'runId');
    const project = await resolveProjectByKey(client, args.projectKey);
    const res = await client.get<CiArtifactListResponse>(`/projects/${project.id}/ci/runs/${args.runId}/artifacts${query({ repository: args.repository, connectionId: args.connectionId })}`);
    const lines = res.artifacts.map((a) => `- ${a.name} (artifact ${a.id}, ${a.sizeBytes ?? '?'} bytes${a.expired ? ', expired' : ''})`);
    return { content: [{ type: 'text', text: lines.length ? `Artifacts of run ${res.runId}:\n${lines.join('\n')}` : `Run ${res.runId} has no artifacts.` }], structuredContent: { ...res } };
  };
}

const CONTROL = {
  cancel: { id: 'runId', path: (v: string) => `ci/runs/${v}/cancel`, method: 'post' },
  rerun: { id: 'runId', path: (v: string) => `ci/runs/${v}/rerun`, method: 'post' },
  rerun_job: { id: 'jobId', path: (v: string) => `ci/jobs/${v}/rerun`, method: 'post' },
  delete_run: { id: 'runId', path: (v: string) => `ci/runs/${v}`, method: 'delete' },
  delete_artifact: { id: 'artifactId', path: (v: string) => `ci/artifacts/${v}`, method: 'delete' },
} as const;
type ControlAction = keyof typeof CONTROL;
const ID_KEYS = ['runId', 'jobId', 'artifactId'] as const;

export const ciControlToolConfig = {
  title: 'Cancel, rerun or delete CI runs',
  description: 'Cancel a run, rerun a run or a job, delete a run or an artifact at the git host; pass exactly the one id the action needs (runId, jobId for rerun_job, artifactId). A provider or release without the API answers 422 with the release that added it; a finished run answers outcome already_finished to a cancel. Audited; needs project:edit and a writable connection. CLI: `orboto ci cancel|rerun|delete-run|delete-artifact`.',
  inputSchema: z.object({
    ...connection,
    action: z.enum(['cancel', 'rerun', 'rerun_job', 'delete_run', 'delete_artifact']),
    runId: id.optional(),
    jobId: id.optional(),
    artifactId: id.optional(),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

export function makeCiControlHandler(client: OrbotoClient) {
  return async (args: Selector & { projectKey: string; action: ControlAction; runId?: string; jobId?: string; artifactId?: string }): Promise<CallToolResult> => {
    const spec = CONTROL[args.action];
    const given = ID_KEYS.filter((key) => args[key] !== undefined);
    if (given.length !== 1 || given[0] !== spec.id) throw new Error(`${args.action} takes exactly ${spec.id}.`);
    const target = checked(args[spec.id], spec.id)!;
    const project = await resolveProjectByKey(client, args.projectKey);
    const selector = { repository: args.repository, connectionId: args.connectionId };
    const res = spec.method === 'post'
      ? await client.post<CiActionResponse>(`/projects/${project.id}/${spec.path(target)}`, selector)
      : await client.delete<CiActionResponse>(`/projects/${project.id}/${spec.path(target)}${query(selector)}`);
    const what = res.artifactId ? `artifact ${res.artifactId}` : res.jobId ? `job ${res.jobId}` : `run ${res.runId}`;
    const text = `${res.action} ${what} on ${res.connection.repository}: ${res.outcome}${res.stateBefore ? ` (was ${res.stateBefore})` : ''}${res.newId ? `; new job ${res.newId}` : ''}`;
    return { content: [{ type: 'text', text }], structuredContent: { ...res } };
  };
}
