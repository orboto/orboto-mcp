/**
 * ORB-3455 - the test-name lock on the MCP surface: the single create names the
 * open ticket, the bulk create reports the locked draft and creates the rest,
 * and orboto_update_project sets and clears the project pattern.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import { makeCreateTicketHandler } from './ticket-writes.js';
import { makeBulkCreateTicketsHandler } from './bulk-create.js';
import { makeUpdateProjectHandler } from './update-project.js';

afterEach(() => { vi.restoreAllMocks(); });

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });
const PROJ = { id: 'p1', key: 'SIFU', name: 'Sifu', description: null, status: 'active' };
const LOCK = JSON.stringify({
  error: 'The open ticket SIFU-7 ("kv writer red") already names the failing test persist.kv_writer.',
  errorKey: 'errors.tickets.test_name_locked',
  errorParams: { testName: 'persist.kv_writer', ticketKey: 'SIFU-7', title: 'kv writer red' },
  testName: 'persist.kv_writer',
  lockedBy: { id: 't7', ticketKey: 'SIFU-7', title: 'kv writer red', statusName: 'In Progress', statusCategory: 'in_progress', webUrl: 'https://orboto.example.com/projects/sifu?ticket=sifu-7' },
  hint: { override: 'allowDuplicate', justification: 'duplicateJustification' },
});
const created = (key: string) => ({ id: `id-${key}`, ticketKey: key, title: key, projectId: 'p1', status: 'TODO', priority: 'normal', type: 'bug', similarWarnings: [] });
const ok = (json: unknown) => ({ ok: true, status: 200, statusText: 'OK', json: async () => json, text: async () => JSON.stringify(json) }) as unknown as Response;
const locked = () => ({ ok: false, status: 409, statusText: 'Conflict', json: async () => JSON.parse(LOCK), text: async () => LOCK }) as unknown as Response;

describe('ORB-3455 - test-name lock over MCP', () => {
  it('turns the 409 into a testNameLocked result that names the open ticket', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => ((init?.method ?? 'GET') === 'GET' ? ok(PROJ) : locked()));
    const res = await makeCreateTicketHandler(client)({ projectKey: 'SIFU', title: 'ctest persist.kv_writer red again' });
    expect(res.isError).toBe(true);
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('[SIFU-7] "kv writer red" (In Progress) already names the failing test persist.kv_writer');
    expect(text).toContain('allowDuplicate: true AND a duplicateJustification');
    expect(res.structuredContent).toMatchObject({ testNameLocked: true, testName: 'persist.kv_writer', lockedBy: { ticketKey: 'SIFU-7' } });
  });

  it('reports the locked draft of a bulk create in failed and creates the others', async () => {
    let posts = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if ((init?.method ?? 'GET') === 'GET') return ok(PROJ);
      posts += 1;
      return posts === 2 ? locked() : ok(created(`SIFU-${10 + posts}`));
    });
    const res = await makeBulkCreateTicketsHandler(client)({
      projectKey: 'SIFU',
      tickets: [{ title: 'ctest net.sock red' }, { title: 'ctest persist.kv_writer red' }, { title: 'ctest ui.menu red' }],
    });
    const sc = res.structuredContent as { created: string[]; failed: Array<{ index: number; error: string }> };
    expect(sc.created).toEqual(['SIFU-11', 'SIFU-13']);
    expect(sc.failed).toHaveLength(1);
    expect(sc.failed[0]!.index).toBe(1);
    expect(sc.failed[0]!.error).toContain('409');
    expect(sc.failed[0]!.error).toContain('SIFU-7');
  });

  it('sets and clears the failing-test pattern through orboto_update_project', async () => {
    const bodies: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      if ((init?.method ?? 'GET') === 'GET') return ok(PROJ);
      const body = JSON.parse(init!.body as string) as { failingTestPattern: string | null };
      bodies.push(body);
      return ok({ ...PROJ, failingTestPattern: body.failingTestPattern });
    });
    const handler = makeUpdateProjectHandler(client);
    const set = await handler({ projectKey: 'SIFU', patch: { failingTestPattern: 'ctest ([a-z_]+\\.[a-z_]+)' } });
    expect(set.structuredContent).toMatchObject({ failingTestPattern: 'ctest ([a-z_]+\\.[a-z_]+)' });
    const cleared = await handler({ projectKey: 'SIFU', patch: { failingTestPattern: null } });
    expect(cleared.structuredContent).toMatchObject({ failingTestPattern: null });
    expect(bodies).toEqual([{ failingTestPattern: 'ctest ([a-z_]+\\.[a-z_]+)' }, { failingTestPattern: null }]);
  });
});
