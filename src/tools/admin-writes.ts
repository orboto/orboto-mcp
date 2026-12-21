/**
 * ORB-244 Phase C Group 4 - admin-only tools.
 */
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoApiError, type OrbotoClient } from '../orboto-client.js';
import { rethrowFullExportInProgress, runningFullExportId } from './backup.js';

interface UserRow {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  isExternal: boolean;
  isBot: boolean;
  createdAt: string;
  lastSeenAt?: string | null;
  provisionedByPlatform?: boolean;
  purpose?: string | null;
  systemAccount?: string;
  reservedAddress?: boolean;
  /** ORB-3283 - mirror of AdminUserSchema.holdsSeat in @orboto/shared-schema (identity.ts); admin-writes.test.ts pins the two. */
  holdsSeat?: boolean;
}

interface AuditEntry {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  details: Record<string, unknown>;
  isAgentWork?: boolean;
  createdAt: string;
}

interface BackupJob {
  id: string;
  name: string;
  scope: string;
  schedule: string | null;
  isActive: boolean;
}

interface BackupRun {
  id: string;
  jobId: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: string;
  storagePath: string | null;
  error: string | null;
}

function rewrite403(action: string): (err: unknown) => never {
  return (err) => {
    if (err instanceof OrbotoApiError && err.status === 403) {
      throw new Error(`${action} requires super-admin permissions on this workspace.`);
    }
    throw err as Error;
  };
}

/** ORB-3257 - mirror of ADMIN_USERS_SORT_KEYS in @orboto/shared-schema (admin-users-sort.ts), which this standalone package cannot import; admin-writes.test.ts pins the two. */
export const ADMIN_USERS_SORT_KEYS = ['name', 'email', 'status', 'lastActive', 'joined'] as const;

export const listUsersToolConfig = {
  title: 'List users (admin)',
  description:
    'All workspace users. Super-admin only. Useful for AI agents that need to look up an email beyond their visible project members (e.g. to assign someone who isn\'t on the current project yet). `search` matches a substring of fullName or email (default limit 50). Imported placeholder users (`*@imported.ghost`) are hidden by default unless they hold a seat; set `showGhosts=true` to include them. Each user says whether it holds a billable seat (`holdsSeat`, the same count as Seat usage on the License page); `seat=true` lists only seat holders, `seat=false` only accounts that hold none. `sort` (name, email, status, lastActive, joined) with `order` (asc, the default, or desc) orders the list; without `sort` it is newest first. A never-active account comes last in both directions of lastActive.',
  inputSchema: z.object({
    search: z.string().optional(),
    limit: z.number().int().optional(),
    showGhosts: z.boolean().optional(),
    seat: z.boolean().optional(),
    sort: z.enum(ADMIN_USERS_SORT_KEYS).optional(),
    order: z.enum(['asc', 'desc']).optional(),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

export function makeListUsersHandler(client: OrbotoClient) {
  return async ({ search, limit, showGhosts, seat, sort, order }: {
    search?: string; limit?: number; showGhosts?: boolean; seat?: boolean; sort?: (typeof ADMIN_USERS_SORT_KEYS)[number]; order?: 'asc' | 'desc';
  }): Promise<CallToolResult> => {
    const qs = new URLSearchParams();
    qs.set('limit', String(limit ?? 50));
    if (search) qs.set('search', search);
    if (showGhosts) qs.set('hideGhosts', 'false');
    if (seat !== undefined) qs.set('holdsSeat', String(seat));
    if (sort) qs.set('sort', sort);
    if (sort && order) qs.set('order', order);
    const page = await client.get<{ items: UserRow[]; nextCursor: string | null }>(
      `/admin/users?${qs}`,
    ).catch(rewrite403('list_users'));

    const text = page.items.length === 0
      ? 'No users matched.'
      : page.items.map((u) => {
        const tags: string[] = [];
        if (u.isBot) tags.push('bot');
        if (u.isExternal) tags.push('external');
        if (!u.isActive) tags.push('disabled');
        if (u.holdsSeat) tags.push('seat');
        if (u.provisionedByPlatform) tags.push('provisioned by the platform');
        if (u.systemAccount) tags.push(`orboto system account: ${u.systemAccount}`);
        if (u.reservedAddress) tags.push('holds an address reserved for orboto system accounts: give it another');
        const purpose = u.provisionedByPlatform && u.purpose ? ` - ${u.purpose}` : '';
        return `- ${u.fullName} <${u.email}>${tags.length ? ` [${tags.join(', ')}]` : ''}${purpose}`;
      }).join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        count: page.items.length,
        hasMore: !!page.nextCursor,
        users: page.items.map((u) => ({
          email: u.email,
          fullName: u.fullName,
          isActive: u.isActive,
          isExternal: u.isExternal,
          isBot: u.isBot,
          lastSeenAt: u.lastSeenAt ?? null,
          provisionedByPlatform: u.provisionedByPlatform ?? false,
          purpose: u.purpose ?? null,
          systemAccount: u.systemAccount ?? null,
          reservedAddress: u.reservedAddress ?? false,
          holdsSeat: u.holdsSeat ?? null,
        })),
      },
    };
  };
}

export const getAuditLogToolConfig = {
  title: 'Read the audit log (admin)',
  description:
    'Recent audit events: admin actions, role changes, ticket deletions, federation handshakes. Super-admin only. Filter by actor or entity to narrow the window.',
  inputSchema: z.object({
    actorEmail: z.string().email().optional(),
    entityType: z.string().optional().describe('e.g. "user", "project", "ticket", "federation_link".'),
    limit: z.number().int().min(1).max(100).default(50),
  }).shape,
  annotations: { readOnlyHint: true, idempotentHint: true },
};

export function makeGetAuditLogHandler(client: OrbotoClient) {
  return async ({ actorEmail, entityType, limit }: {
    actorEmail?: string; entityType?: string; limit?: number;
  }): Promise<CallToolResult> => {
    const qs = new URLSearchParams();
    qs.set('limit', String(limit ?? 50));
    if (entityType) qs.set('entityType', entityType);
    if (actorEmail) {
      const userPage = await client.get<{ items: UserRow[] }>(
        `/admin/users?search=${encodeURIComponent(actorEmail)}&limit=10`,
      ).catch(rewrite403('audit log lookup'));
      const actor = userPage.items.find((u) => u.email.toLowerCase() === actorEmail.toLowerCase());
      if (!actor) throw new Error(`No workspace user with email "${actorEmail}".`);
      qs.set('actorId', actor.id);
    }

    const page = await client.get<{ items: AuditEntry[]; nextCursor: string | null }>(
      `/admin/audit-log?${qs}`,
    ).catch(rewrite403('audit log'));

    const text = page.items.length === 0
      ? 'No matching audit entries.'
      : page.items.map((e) => {
        const who = e.actorName ?? e.actorEmail ?? '(system)';
        const agentMark = e.isAgentWork ? ' [agent]' : '';
        const what = e.entityType
          ? ` ${e.entityType}${e.entityId ? `:${e.entityId.slice(0, 8)}` : ''}`
          : '';
        return `- ${e.createdAt} · ${who}${agentMark} → ${e.action}${what}`;
      }).join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        count: page.items.length,
        hasMore: !!page.nextCursor,
        entries: page.items.map((e) => ({
          actorEmail: e.actorEmail,
          action: e.action,
          entityType: e.entityType,
          entityId: e.entityId,
          createdAt: e.createdAt,
        })),
      },
    };
  };
}

export const triggerBackupToolConfig = {
  title: 'Run a backup now',
  description:
    'Manually trigger a backup job by name. Resolves to the job\'s UUID via /admin/backup/jobs and POSTs to the run endpoint. Super-admin only.',
  inputSchema: z.object({
    jobName: z.string().min(1).describe('Backup job name (configured at /admin/backup).'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
};

export function makeTriggerBackupHandler(client: OrbotoClient) {
  return async ({ jobName }: { jobName: string }): Promise<CallToolResult> => {
    const jobs = await client.get<BackupJob[]>('/admin/backup/jobs')
      .catch(rewrite403('list_backup_jobs'));
    const job = jobs.find((j) => j.name === jobName);
    if (!job) {
      throw new Error(
        `No backup job named "${jobName}". Existing jobs: ${
          jobs.map((j) => `"${j.name}"`).join(', ') || '(none)'
        }`,
      );
    }
    if (!job.isActive) {
      throw new Error(`Backup job "${jobName}" is currently disabled - enable it in /admin/backup first.`);
    }

    const run = await client.post<BackupRun>(`/admin/backup/jobs/${job.id}/run`, {})
      .catch((err: unknown) => (runningFullExportId(err) ? rethrowFullExportInProgress(err) : rewrite403('trigger_backup')(err)));

    return {
      content: [{
        type: 'text',
        text: `Started backup job "${jobName}" (run id ${run.id.slice(0, 8)}, status: ${run.status}).`,
      }],
      structuredContent: {
        jobName,
        runId: run.id,
        status: run.status,
        startedAt: run.startedAt,
      },
    };
  };
}
