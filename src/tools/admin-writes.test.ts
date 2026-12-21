/**
 * ORB-244 Phase C Group 4 - admin-only tool tests.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import {
  ADMIN_USERS_SORT_KEYS, listUsersToolConfig, makeListUsersHandler, makeGetAuditLogHandler, makeTriggerBackupHandler,
} from './admin-writes.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{ ok?: boolean; status?: number; json?: unknown }>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = url.toString();
    const m = init?.method ?? 'GET';
    const b = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url: u, method: m, body: b });
    const r = responses.shift();
    if (!r) throw new Error(`unexpected extra fetch ${m} ${u}`);
    return {
      ok: r.ok ?? true,
      status: r.status ?? 200,
      statusText: 'OK',
      json: async () => ('json' in r ? r.json : {}),
      text: async () => '',
    } as unknown as Response;
  });
  return calls;
}

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });

describe('orboto_list_users', () => {
  it('passes search + limit, surfaces user tags in text output', async () => {
    const calls = stub([{
      json: {
        items: [
          { id: 'u1', email: 'ada@acme', fullName: 'Ada', isActive: true, isExternal: false, isBot: false, createdAt: 'now' },
          { id: 'u2', email: 'bot@acme', fullName: 'CI Bot', isActive: true, isExternal: false, isBot: true, createdAt: 'now' },
          { id: 'u3', email: 'inactive@acme', fullName: 'Old', isActive: false, isExternal: false, isBot: false, createdAt: 'now' },
        ],
        nextCursor: null,
      },
    }]);
    const res = await makeListUsersHandler(client)({ search: 'acme', limit: 10 });
    expect(calls[0].url).toContain('search=acme');
    expect(calls[0].url).toContain('limit=10');
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('[bot]');
    expect(text).toContain('[disabled]');
  });

  it('ORB-3283: seat filters by holdsSeat, and each user says whether it holds a seat', async () => {
    const calls = stub([
      { json: { items: [{ id: 'u1', email: 'ada@acme', fullName: 'Ada', isActive: true, isExternal: false, isBot: false, createdAt: 'now', holdsSeat: true }], nextCursor: null } },
      { json: { items: [{ id: 'u2', email: 'p@imported.ghost', fullName: 'Placeholder', isActive: true, isExternal: false, isBot: false, createdAt: 'now', holdsSeat: false }], nextCursor: null } },
    ]);
    const holds = await makeListUsersHandler(client)({ seat: true });
    const free = await makeListUsersHandler(client)({ seat: false });
    expect(new URL(calls[0].url).searchParams.get('holdsSeat')).toBe('true');
    expect(new URL(calls[1].url).searchParams.get('holdsSeat')).toBe('false');
    expect((holds.content[0] as { text: string }).text).toContain('[seat]');
    expect((free.content[0] as { text: string }).text).not.toContain('seat');
    expect((holds.structuredContent as { users: Array<{ holdsSeat: boolean | null }> }).users[0].holdsSeat).toBe(true);
  });

  it('ORB-3283: holdsSeat mirrors AdminUserSchema.holdsSeat of shared-schema', () => {
    const shared = readFileSync(resolve(process.cwd(), '../../packages/shared-schema/src/identity.ts'), 'utf8');
    expect(shared).toMatch(/AdminUserSchema = UserSchema\.extend\(\{[\s\S]*?holdsSeat: z\.boolean\(\)\.optional\(\)/);
  });

  it('rewrites a 403 into a "super-admin required" message', async () => {
    stub([{ ok: false, status: 403, json: { error: 'Forbidden' } }]);
    await expect(
      makeListUsersHandler(client)({})
    ).rejects.toThrow(/super-admin permissions/);
  });

  it('ORB-3257: passes sort and order to GET /admin/users, and sends no order without a sort', async () => {
    const calls = stub([{ json: { items: [], nextCursor: null } }, { json: { items: [], nextCursor: null } }]);
    await makeListUsersHandler(client)({ sort: 'lastActive', order: 'desc' });
    const sorted = new URL(calls[0].url).searchParams;
    expect(sorted.get('sort')).toBe('lastActive');
    expect(sorted.get('order')).toBe('desc');
    await makeListUsersHandler(client)({ order: 'desc' });
    const plain = new URL(calls[1].url).searchParams;
    expect(plain.has('sort')).toBe(false);
    expect(plain.has('order')).toBe(false);
  });

  it('ORB-3257: the sort keys and orders the tool accepts are the ones the API validates (shared-schema admin-users-sort.ts)', () => {
    const shared = readFileSync(resolve(process.cwd(), '../../packages/shared-schema/src/admin-users-sort.ts'), 'utf8');
    expect(shared).toContain(`ADMIN_USERS_SORT_KEYS = [${ADMIN_USERS_SORT_KEYS.map((k) => `'${k}'`).join(', ')}] as const;`);
    expect(shared).toContain("AdminUsersSortOrderSchema = z.enum(['asc', 'desc']);");
    const shape = listUsersToolConfig.inputSchema;
    expect(shape.sort.unwrap().options).toEqual([...ADMIN_USERS_SORT_KEYS]);
    expect(shape.order.unwrap().options).toEqual(['asc', 'desc']);
  });

  it('tells the accounts orboto created for itself from an owner-less agent (ORB-3093)', async () => {
    stub([{
      json: {
        items: [
          { id: 'u1', email: 'wiki-ingest@orboto.local', fullName: 'Wiki Ingest', isActive: true, isExternal: false, isBot: true, createdAt: 'now', systemAccount: 'wiki_ingest' },
          { id: 'u2', email: 'agent@acme', fullName: 'Agent', isActive: true, isExternal: false, isBot: true, createdAt: 'now' },
        ],
        nextCursor: null,
      },
    }]);
    const res = await makeListUsersHandler(client)({});
    const text = (res.content[0] as { text: string }).text.split('\n');
    expect(text[0]).toContain('[bot, orboto system account: wiki_ingest]');
    expect(text[1]).not.toContain('system account');
    const users = (res.structuredContent as { users: Array<{ email: string; systemAccount: string | null }> }).users;
    expect(users.map((u) => u.systemAccount)).toEqual(['wiki_ingest', null]);
  });

  it('tags an account that holds an address reserved for the system accounts (ORB-3095)', async () => {
    stub([{
      json: {
        items: [
          { id: 'u1', email: 'sync-bot@orboto.local', fullName: 'Sam Person', isActive: true, isExternal: false, isBot: false, createdAt: 'now', reservedAddress: true },
          { id: 'u2', email: 'sync-bot-1a2b@orboto.local', fullName: 'Sync Bot', isActive: true, isExternal: false, isBot: true, createdAt: 'now', systemAccount: 'git_sync' },
        ],
        nextCursor: null,
      },
    }]);
    const res = await makeListUsersHandler(client)({});
    const text = (res.content[0] as { text: string }).text.split('\n');
    expect(text[0]).toContain('[holds an address reserved for orboto system accounts: give it another]');
    expect(text[1]).not.toContain('reserved');
    const users = (res.structuredContent as { users: Array<{ reservedAddress: boolean }> }).users;
    expect(users.map((u) => u.reservedAddress)).toEqual([true, false]);
  });
});

describe('orboto_get_audit_log', () => {
  it('plain entityType filter just queries with entityType', async () => {
    const calls = stub([{ json: { items: [], nextCursor: null } }]);
    await makeGetAuditLogHandler(client)({ entityType: 'user', limit: 25 });
    expect(calls[0].url).toContain('/admin/audit-log?');
    expect(calls[0].url).toContain('entityType=user');
    expect(calls[0].url).toContain('limit=25');
  });

  it('actorEmail resolves through admin-users to actorId', async () => {
    const calls = stub([
      { json: { items: [{ id: 'u1', email: 'ada@acme', fullName: 'Ada', isActive: true, isExternal: false, isBot: false, createdAt: 'now' }], nextCursor: null } },
      { json: { items: [], nextCursor: null } },
    ]);
    await makeGetAuditLogHandler(client)({ actorEmail: 'ada@acme' });
    expect(calls[0].url).toContain('/admin/users');
    expect(calls[1].url).toContain('actorId=u1');
  });

  it('throws when actorEmail does not match a workspace user', async () => {
    stub([
      { json: { items: [], nextCursor: null } },
    ]);
    await expect(
      makeGetAuditLogHandler(client)({ actorEmail: 'ghost@acme' })
    ).rejects.toThrow(/No workspace user with email/);
  });

  it('renders entries with actor + action + entity hint in text', async () => {
    stub([{
      json: {
        items: [
          { id: 'a1', actorId: 'u1', actorEmail: 'ada@acme', actorName: 'Ada', action: 'user.deactivated', entityType: 'user', entityId: 'u9-aaaaaaaa-...', details: {}, createdAt: '2026-04-25T07:00:00Z' },
        ],
        nextCursor: null,
      },
    }]);
    const res = await makeGetAuditLogHandler(client)({});
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Ada → user.deactivated user:u9-aaaaa');
  });
});

describe('orboto_trigger_backup', () => {
  it('resolves jobName → jobId, then POSTs the run', async () => {
    const calls = stub([
      { json: [{ id: 'j1', name: 'nightly', scope: 'full', schedule: '0 3 * * *', isActive: true }] },
      { json: { id: 'r1', jobId: 'j1', startedAt: 'now', finishedAt: null, status: 'running', storagePath: null, error: null } },
    ]);
    await makeTriggerBackupHandler(client)({ jobName: 'nightly' });
    expect(calls[1].method).toBe('POST');
    expect(calls[1].url).toContain('/admin/backup/jobs/j1/run');
  });

  it('throws when jobName does not match', async () => {
    stub([
      { json: [{ id: 'j1', name: 'nightly', scope: 'full', schedule: null, isActive: true }] },
    ]);
    await expect(
      makeTriggerBackupHandler(client)({ jobName: 'weekly' })
    ).rejects.toThrow(/"weekly"/);
  });

  it('throws on a disabled job (don\'t silently no-op)', async () => {
    stub([
      { json: [{ id: 'j1', name: 'paused', scope: 'full', schedule: null, isActive: false }] },
    ]);
    await expect(
      makeTriggerBackupHandler(client)({ jobName: 'paused' })
    ).rejects.toThrow(/currently disabled/);
  });

  it('rewrites a 403 from the API into a permission-clarifying error', async () => {
    stub([
      { ok: false, status: 403, json: { error: 'Forbidden' } },
    ]);
    await expect(
      makeTriggerBackupHandler(client)({ jobName: 'nightly' })
    ).rejects.toThrow(/super-admin/);
  });

  it('names the running run when a full export is already in progress (ORB-2562)', async () => {
    const refusal = { error: 'busy', errorKey: 'errors.backups.full_export_in_progress', errorParams: { runId: '6f0c1a52-3d4e-4b8a-9c71-2e5f8a9b0c1d' } };
    const responses = [
      { ok: true, status: 200, body: [{ id: 'j1', name: 'nightly', scope: 'full', schedule: null, isActive: true }] },
      { ok: false, status: 409, body: refusal },
    ];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const r = responses.shift()!;
      return { ok: r.ok, status: r.status, statusText: 'x', json: async () => r.body, text: async () => JSON.stringify(r.body) } as unknown as Response;
    });
    await expect(makeTriggerBackupHandler(client)({ jobName: 'nightly' }))
      .rejects.toThrow('A full export is already running (run 6f0c1a52-3d4e-4b8a-9c71-2e5f8a9b0c1d); nothing was started.');
  });
});
