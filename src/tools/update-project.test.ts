/**
 * ORB-885 - unit tests for `orboto_update_project`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { OrbotoApiError, OrbotoClient } from '../orboto-client.js';
import {
  makeUpdateProjectHandler,
  updateProjectToolConfig,
  makeCreateProjectHandler,
  makeArchiveProjectHandler,
} from './update-project.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

function stub(responses: Array<{ ok?: boolean; status?: number; json?: unknown }>) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push({
      url: url.toString(),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(init.body as string) : undefined,
    });
    const r = responses.shift();
    if (!r) throw new Error('unexpected extra fetch');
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
const PROJ = { id: 'p1', key: 'ACME', name: 'Acme', description: null, status: 'active' };

describe('orboto_update_project', () => {
  it('ORB-2569 records and clears the no-lane decision, string or null', async () => {
    const calls = stub([{ json: PROJ }, { json: { ...PROJ, noLaneReason: 'Bots work interactively' } }, { json: PROJ }, { json: { ...PROJ, noLaneReason: null } }]);
    const handler = makeUpdateProjectHandler(client);
    const set = await handler({ projectKey: 'ACME', patch: { noLaneReason: 'Bots work interactively' } });
    expect(calls[1]).toMatchObject({ method: 'PATCH', body: { noLaneReason: 'Bots work interactively' } });
    expect(set.structuredContent).toMatchObject({ noLaneReason: 'Bots work interactively' });
    const cleared = await handler({ projectKey: 'ACME', patch: { noLaneReason: null } });
    expect(calls[3]).toMatchObject({ body: { noLaneReason: null } });
    expect(cleared.structuredContent).toMatchObject({ noLaneReason: null });
  });

  it('ORB-2889 replaces the browser allowed hosts and returns them', async () => {
    const calls = stub([{ json: PROJ }, { json: { ...PROJ, browserAllowedHosts: ['studio.youtube.com'] } }]);
    const res = await makeUpdateProjectHandler(client)({ projectKey: 'ACME', patch: { browserAllowedHosts: ['studio.youtube.com'] } });
    expect(calls[1]).toMatchObject({ method: 'PATCH', body: { browserAllowedHosts: ['studio.youtube.com'] } });
    expect(res.structuredContent).toMatchObject({ browserAllowedHosts: ['studio.youtube.com'] });
  });

  it('ORB-3456 sets and clears the project duplicate-block threshold and returns it', async () => {
    const calls = stub([{ json: PROJ }, { json: { ...PROJ, duplicateBlockThreshold: 0.9 } }, { json: PROJ }, { json: { ...PROJ, duplicateBlockThreshold: null } }]);
    const handler = makeUpdateProjectHandler(client);
    const set = await handler({ projectKey: 'ACME', patch: { duplicateBlockThreshold: 0.9 } });
    expect(calls[1]).toMatchObject({ method: 'PATCH', body: { duplicateBlockThreshold: 0.9 } });
    expect(set.structuredContent).toMatchObject({ duplicateBlockThreshold: 0.9 });
    const cleared = await handler({ projectKey: 'ACME', patch: { duplicateBlockThreshold: null } });
    expect(calls[3]).toMatchObject({ body: { duplicateBlockThreshold: null } });
    expect(cleared.structuredContent).toMatchObject({ duplicateBlockThreshold: null });
  });

  it('ORB-3454 sets and clears the WIP limit and the auto-return days and refuses values outside their bounds', async () => {
    const calls = stub([{ json: PROJ }, { json: { ...PROJ, wipLimit: 15, wipAutoReturnDays: 3 } }]);
    const res = await makeUpdateProjectHandler(client)({ projectKey: 'ACME', patch: { wipLimit: 15, wipAutoReturnDays: 3 } });
    expect(calls[1]).toMatchObject({ method: 'PATCH', body: { wipLimit: 15, wipAutoReturnDays: 3 } });
    expect(res.structuredContent).toMatchObject({ wipLimit: 15, wipAutoReturnDays: 3 });
    const patch = updateProjectToolConfig.inputSchema.patch;
    expect(patch.safeParse({ wipLimit: null, wipAutoReturnDays: null }).success).toBe(true);
    for (const bad of [{ wipLimit: 0 }, { wipLimit: 1001 }, { wipLimit: 1.5 }, { wipAutoReturnDays: 0 }, { wipAutoReturnDays: 366 }]) expect([bad, patch.safeParse(bad).success]).toEqual([bad, false]);
  });

  it('ORB-3454 keeps the bounds of the WIP fields and the customer id check in the handler while the wire carries none of them', () => {
    const patch = updateProjectToolConfig.inputSchema.patch;
    expect([patch.safeParse({ customerId: 'not-a-uuid' }).success, patch.safeParse({ customerId: '11111111-2222-3333-4444-555555555555' }).success, patch.safeParse({ customerId: null }).success]).toEqual([false, true, true]);
    const wire = JSON.stringify(z.toJSONSchema(patch, { target: 'draft-7', io: 'input' }));
    expect([wire.includes('"maximum":1000'), wire.includes('"maximum":365'), wire.includes('"pattern":"^[0-9a-f]{8}')]).toEqual([false, false, false]);
  });

  it('PATCHes only the supplied fields', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...PROJ, description: 'A new description.' } },
    ]);
    const res = await makeUpdateProjectHandler(client)({
      projectKey: 'ACME', patch: { description: 'A new description.' },
    });
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      url: 'https://orboto.example.com/projects/p1',
      body: { description: 'A new description.' },
    });
    expect(res.structuredContent).toMatchObject({
      key: 'ACME', description: 'A new description.',
    });
  });

  const PLAN = {
    ticketsUpdated: 7, docsUpdated: 1, milestonesUpdated: 0, spacesUpdated: 1, docBodiesUpdated: 1, ticketBodiesUpdated: 2, commentBodiesUpdated: 0,
    smartLinkTokens: 4, gitActivities: 3, aliasesWritten: 7,
  };
  const NO_REWRITE = { ...PLAN, ticketsUpdated: 0, docsUpdated: 0, spacesUpdated: 0, docBodiesUpdated: 0, ticketBodiesUpdated: 0, smartLinkTokens: 0, aliasesWritten: 0 };

  it('ORB-3175 - a new key is a dry run by default that counts what a rewrite of the existing keys would touch and what false leaves', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...PLAN, project: PROJ, dryRun: true, oldKey: 'ACME', newKey: 'ACMX', rewriteExistingTickets: true } },
    ]);
    const res = await makeUpdateProjectHandler(client)({ projectKey: 'ACME', patch: { key: 'ACMX' } });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ method: 'POST', url: 'https://orboto.example.com/projects/p1/change-key' });
    expect(calls[1].body).toEqual({ key: 'ACMX', rewriteExistingTickets: true, dryRun: true });
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Dry run: ACME -> ACMX. Nothing changed.');
    expect(text).toContain('With rewriteExistingTickets true the change rewrites 7 ticket, 1 doc, 0 milestone and 1 space keys and 4 smart-link tokens, keeping 7 old ticket keys as aliases');
    expect(text).toContain('with false only the project key changes and every existing ticket, doc, milestone and space key stays');
    expect(res.structuredContent).toMatchObject({ key: 'ACME', keyChange: { dryRun: true, ticketsUpdated: 7 } });
  });

  it('ORB-3175 - a dry run with rewriteExistingTickets false says why every rewrite count is 0', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...NO_REWRITE, project: PROJ, dryRun: true, oldKey: 'ACME', newKey: 'ACMX', rewriteExistingTickets: false } },
    ]);
    const res = await makeUpdateProjectHandler(client)({ projectKey: 'ACME', rewriteExistingTickets: false, patch: { key: 'ACMX' } });
    expect(calls[1].body).toEqual({ key: 'ACMX', rewriteExistingTickets: false, dryRun: true });
    expect((res.content[0] as { text: string }).text).toContain('rewriteExistingTickets is false, so only the project key changes and every existing ticket, doc, milestone and space key stays and no rewrite is counted; 3 commits, branches and PRs name the old prefix.');
  });

  it('ORB-3175 - the real key change sends the key the caller typed and the rewrite the caller chose', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...PLAN, project: { ...PROJ, key: 'ACMX' }, dryRun: false, oldKey: 'ACME', newKey: 'ACMX', rewriteExistingTickets: true } },
    ]);
    const res = await makeUpdateProjectHandler(client)({ projectKey: 'ACME', confirmProjectKey: 'ACME', rewriteExistingTickets: true, patch: { key: 'ACMX' } });
    expect(calls[1].body).toEqual({ key: 'ACMX', rewriteExistingTickets: true, dryRun: false, confirmProjectKey: 'ACME' });
    expect(res.structuredContent).toMatchObject({ key: 'ACMX', keyChange: { dryRun: false } });
  });

  it('ORB-3175 - a typed key that is not the current one reaches the API, which refuses it', async () => {
    const calls = stub([
      { json: PROJ },
      { ok: false, status: 409, json: { error: 'mismatch', errorKey: 'errors.projects.change_key_confirmation_mismatch' } },
    ]);
    await expect(makeUpdateProjectHandler(client)({ projectKey: 'ACME', confirmProjectKey: 'ACMY', rewriteExistingTickets: false, patch: { key: 'ACMX' } })).rejects.toBeInstanceOf(OrbotoApiError);
    expect(calls[1].body).toMatchObject({ confirmProjectKey: 'ACMY' });
  });

  it('ORB-3175 - a confirmation without an explicit rewriteExistingTickets is refused before any call', async () => {
    const calls = stub([]);
    await expect(makeUpdateProjectHandler(client)({ projectKey: 'ACME', confirmProjectKey: 'ACME', patch: { key: 'ACMX' } })).rejects.toThrow(/rewriteExistingTickets/);
    expect(calls).toHaveLength(0);
  });

  it('ORB-3175 - a key change with other fields is refused before any call, so nothing is half applied', async () => {
    const calls = stub([]);
    await expect(makeUpdateProjectHandler(client)({ projectKey: 'ACME', confirmProjectKey: 'ACME', rewriteExistingTickets: true, patch: { key: 'ACMX', name: 'Acme X' } })).rejects.toThrow(/alone/);
    await expect(makeUpdateProjectHandler(client)({ projectKey: 'ACME', confirmProjectKey: 'ACME', patch: { name: 'Acme X' } })).rejects.toThrow(/key change/);
    expect(calls).toHaveLength(0);
  });

  it('ORB-3175 - the tool is marked destructive', () => {
    expect(updateProjectToolConfig.annotations.destructiveHint).toBe(true);
  });

  it('passes null for description to clear it', async () => {
    const calls = stub([
      { json: { ...PROJ, description: 'old' } },
      { json: { ...PROJ, description: null } },
    ]);
    await makeUpdateProjectHandler(client)({
      projectKey: 'ACME', patch: { description: null },
    });
    expect(calls[1].body).toEqual({ description: null });
  });

  it('passes status + name together when both are in the patch', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...PROJ, name: 'Acme Renamed', status: 'archived' } },
    ]);
    const res = await makeUpdateProjectHandler(client)({
      projectKey: 'ACME', patch: { name: 'Acme Renamed', status: 'archived' },
    });
    expect(calls[1].body).toEqual({ name: 'Acme Renamed', status: 'archived' });
    expect(res.structuredContent).toMatchObject({ name: 'Acme Renamed', status: 'archived' });
  });

  it('surfaces a 403 on PATCH as OrbotoApiError', async () => {
    stub([
      { json: PROJ },
      { ok: false, status: 403, json: { error: 'forbidden' } },
    ]);
    await expect(
      makeUpdateProjectHandler(client)({
        projectKey: 'ACME', patch: { description: 'whatever' },
      }),
    ).rejects.toBeInstanceOf(OrbotoApiError);
  });

  it('throws a clear error when the project key is unknown', async () => {
    stub([
      { ok: false, status: 404, json: { error: 'not found' } },
    ]);
    await expect(
      makeUpdateProjectHandler(client)({
        projectKey: 'GHOST', patch: { description: 'x' },
      }),
    ).rejects.toThrow(/Project "GHOST" not found/);
  });
});

const readiness = { projectId: '11111111-2222-4333-8444-555555555555', projectKey: 'ACME', language: 'en', ready: false, ticketScope: 'visible', items: [] };

describe('orboto_create_project', () => {
  it.each([undefined, null, {}])('retains successful creation when readiness is absent or unsupported: %s', async unsupported => {
    const calls = stub([{ json: { readiness: unsupported, id: 'older', key: 'OLD', name: 'Older API', status: 'active' } }]);
    const result = await makeCreateProjectHandler(client)({ name: 'Older API' });
    expect(result.structuredContent).toMatchObject({ id: 'older', key: 'OLD' });
    expect(result.structuredContent?.readiness).toBeUndefined();
    expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('Created project OLD') });
    expect(calls).toHaveLength(1);
  });
  it('POSTs name + key when both supplied', async () => {
    const calls = stub([
      { json: { readiness, id: 'new1', key: 'ACME', name: 'Acme', description: null, status: 'active' } },
    ]);
    const res = await makeCreateProjectHandler(client)({ name: 'Acme', key: 'ACME' });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://orboto.example.com/projects',
      body: { name: 'Acme', key: 'ACME' },
    });
    expect(res.structuredContent).toMatchObject({ key: 'ACME', name: 'Acme', status: 'active', readiness });
  });

  it('omits optional fields when not supplied so the API auto-derives the key', async () => {
    const calls = stub([
      { json: { readiness, id: 'new2', key: 'NN', name: 'No Name', description: null, status: 'active' } },
    ]);
    await makeCreateProjectHandler(client)({ name: 'No Name' });
    expect(calls[0].body).toEqual({ name: 'No Name' });
  });

  it('passes description + customerId through verbatim', async () => {
    const calls = stub([
      { json: { readiness, id: 'new3', key: 'CUS', name: 'Custom', description: 'hello', status: 'active' } },
    ]);
    await makeCreateProjectHandler(client)({
      name: 'Custom', description: 'hello', customerId: '11111111-2222-3333-4444-555555555555',
    });
    expect(calls[0].body).toEqual({
      name: 'Custom',
      description: 'hello',
      customerId: '11111111-2222-3333-4444-555555555555',
    });
  });

  it('ORB-2503 - resolves customer by case-insensitive exact name before the POST', async () => {
    const calls = stub([
      { json: [{ id: 'c-2', name: 'Acme Labs' }, { id: 'c-1', name: 'ACME' }] },
      { json: { readiness, id: 'new4', key: 'AC', name: 'Acme app', description: null, status: 'active', customerId: 'c-1', internal: false } },
    ]);
    const res = await makeCreateProjectHandler(client)({ name: 'Acme app', customer: 'acme' });
    expect(calls[0].url).toBe('https://orboto.example.com/customers?includeInactive=true&search=acme');
    expect(calls[1].body).toEqual({ name: 'Acme app', customerId: 'c-1' });
    expect(res.structuredContent).toMatchObject({ customerId: 'c-1', internal: false });
  });

  it('ORB-2503 - refuses an ambiguous customer name with the candidates and never POSTs', async () => {
    const calls = stub([{ json: [{ id: 'c-1', name: 'Acme' }, { id: 'c-2', name: 'acme' }] }]);
    await expect(makeCreateProjectHandler(client)({ name: 'X', customer: 'ACME' }))
      .rejects.toThrow(/ambiguous: Acme \(c-1\), acme \(c-2\)/);
    expect(calls).toHaveLength(1);
  });

  it('ORB-2503 - refuses an unknown customer name and lists near matches', async () => {
    stub([{ json: [{ id: 'c-1', name: 'Acme Labs' }] }]);
    await expect(makeCreateProjectHandler(client)({ name: 'X', customer: 'Acme' }))
      .rejects.toThrow(/candidates: Acme Labs/);
  });

  it('ORB-2503 - sends internal with its reason', async () => {
    const calls = stub([{ json: { readiness, id: 'new5', key: 'OPS', name: 'Ops', description: null, status: 'active', customerId: null, internal: true } }]);
    await makeCreateProjectHandler(client)({ name: 'Ops', internal: 'Our own infrastructure' });
    expect(calls[0].body).toEqual({ name: 'Ops', internal: true, internalReason: 'Our own infrastructure' });
  });

  it('surfaces a 409 (duplicate key) as OrbotoApiError', async () => {
    stub([
      { ok: false, status: 409, json: { error: 'project key already exists' } },
    ]);
    await expect(
      makeCreateProjectHandler(client)({ name: 'Dup', key: 'ACME' }),
    ).rejects.toBeInstanceOf(OrbotoApiError);
  });

  it('surfaces a 403 as OrbotoApiError', async () => {
    stub([
      { ok: false, status: 403, json: { error: 'forbidden' } },
    ]);
    await expect(
      makeCreateProjectHandler(client)({ name: 'NoPerms' }),
    ).rejects.toBeInstanceOf(OrbotoApiError);
  });
});

describe('orboto_archive_project', () => {
  it('resolves the project, then PATCHes status=archived', async () => {
    const calls = stub([
      { json: PROJ },
      { json: { ...PROJ, status: 'archived' } },
    ]);
    const res = await makeArchiveProjectHandler(client)({ projectKey: 'ACME' });
    expect(calls[0].url).toContain('/projects/by-key/ACME');
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      url: 'https://orboto.example.com/projects/p1',
      body: { status: 'archived' },
    });
    expect(res.structuredContent).toMatchObject({ status: 'archived', alreadyArchived: false });
  });

  it('is idempotent - short-circuits with no PATCH when already archived', async () => {
    const calls = stub([
      { json: { ...PROJ, status: 'archived' } },
    ]);
    const res = await makeArchiveProjectHandler(client)({ projectKey: 'ACME' });
    expect(calls).toHaveLength(1);
    expect((res.content[0] as { text: string }).text).toMatch(/already archived/);
    expect(res.structuredContent).toMatchObject({ alreadyArchived: true });
  });

  it('throws a clear error when the project is unknown', async () => {
    stub([
      { ok: false, status: 404, json: { error: 'not found' } },
    ]);
    await expect(
      makeArchiveProjectHandler(client)({ projectKey: 'GHOST' }),
    ).rejects.toThrow(/Project "GHOST" not found/);
  });

  it('surfaces a 403 on PATCH as OrbotoApiError', async () => {
    stub([
      { json: PROJ },
      { ok: false, status: 403, json: { error: 'forbidden' } },
    ]);
    await expect(
      makeArchiveProjectHandler(client)({ projectKey: 'ACME' }),
    ).rejects.toBeInstanceOf(OrbotoApiError);
  });
});
