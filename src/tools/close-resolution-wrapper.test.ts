/** ORB-3340, ORB-3456 - the skill wrapper's ticket close and bulk-close take --resolution done|wont_fix|duplicate and, with duplicate, --of <key>; --duplicate-of implies duplicate, and both send the original's id so the close records the relation. */
import { expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { childWindow, ciWindow } from '../test/ci-window.js';
import { hermeticHome, hermeticSpawnEnv } from '../test/hermetic-cli-env.js';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const TICKET = '22222222-2222-4222-8222-222222222222';
const OTHER = '55555555-5555-4555-8555-555555555555';
const DONE = '33333333-3333-4333-8333-333333333333';
const WONT = '66666666-6666-4666-8666-666666666666';
const DUP = '77777777-7777-4777-8777-777777777777';
const ALL = [
  { id: DONE, name: 'Done', category: 'done' },
  { id: WONT, name: "Won't Fix", category: 'wont_fix' },
  { id: DUP, name: 'Duplicate', category: 'wont_fix' },
];

it('closes as wont_fix and duplicate, posts "Duplicate of KEY" after the gate, falls back, refuses a project without wont_fix and --of without duplicate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orboto-3340-wrapper-'));
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  let statuses: unknown[] = ALL;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = req.url ?? '';
    calls.push({ method: req.method ?? '', url, body: body ? JSON.parse(body) : undefined });
    res.setHeader('Content-Type', 'application/json');
    if (url === '/projects') res.end(JSON.stringify([{ id: PROJECT, key: 'ORB' }]));
    else if (url === `/projects/${PROJECT}/tickets/by-key/ORB-7`) res.end(JSON.stringify({ id: TICKET, ticketKey: 'ORB-7' }));
    else if (url === `/projects/${PROJECT}/tickets/by-key/ORB-8`) res.end(JSON.stringify({ id: OTHER, ticketKey: 'ORB-8' }));
    else if (req.method === 'GET' && url === `/projects/${PROJECT}/tickets/${TICKET}`) res.end(JSON.stringify({ id: TICKET, ticketKey: 'ORB-7', duplicatesCount: 2 }));
    else if (req.method === 'DELETE' && url === `/projects/${PROJECT}/tickets/${TICKET}`) { res.statusCode = 204; res.end(); }
    else if (url === `/projects/${PROJECT}/ticket-statuses`) res.end(JSON.stringify(statuses));
    else if (req.method === 'POST' && url === `/tickets/${TICKET}/comments`) { res.statusCode = 201; res.end(JSON.stringify({ id: '44444444-4444-4444-8444-444444444444' })); }
    else if (req.method === 'PATCH' && url === `/projects/${PROJECT}/tickets/${TICKET}`) res.end(JSON.stringify({ id: TICKET, ticketKey: 'ORB-7', statusName: 'Closed', timerStopped: false, timerMinutes: 0, workSessionsFinished: 0 }));
    else if (req.method === 'POST' && url === `/tickets/${OTHER}/comments`) { res.statusCode = 201; res.end(JSON.stringify({ id: '88888888-8888-4888-8888-888888888888' })); }
    else if (req.method === 'PATCH' && url === `/projects/${PROJECT}/tickets/${OTHER}`) res.end(JSON.stringify({ id: OTHER, ticketKey: 'ORB-8', statusName: 'Duplicate', timerStopped: false, timerMinutes: 0, workSessionsFinished: 0 }));
    else if (url.startsWith('/time/timer?')) res.end('null');
    else { res.statusCode = 404; res.end(JSON.stringify({ error: `unexpected ${req.method} ${url}` })); }
  });
  try {
    await mkdir(join(dir, 'skills/orboto'), { recursive: true });
    await cp(new URL('../../../../skills/orboto/scripts', import.meta.url), join(dir, 'skills/orboto/scripts'), { recursive: true });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture address missing');
    const origin = `http://127.0.0.1:${address.port}`;
    const guard = join(dir, 'network.mjs');
    await writeFile(guard, `const original = globalThis.fetch; globalThis.fetch = (input, init) => { if (new URL(input).origin !== ${JSON.stringify(origin)}) throw new Error('Fixture refused nonlocal request'); return original(input, init); };`);
    const run = (args: string[]) => new Promise<{ code: number | null; out: string; err: string }>((ok, no) => {
      const child = spawn(process.execPath, ['--import', guard, join(dir, 'skills/orboto/scripts/orboto.mjs'), ...args], {
        cwd: dir, env: hermeticSpawnEnv({ home: hermeticHome('mcp-wrapper'), baseUrl: origin, token: 'orb_fixture', env: { ORBOTO_DAEMON: '', ORBOTO_AGENT_SESSION: 'fixture' } }),
        timeout: childWindow(),
      });
      let out = '', err = '';
      child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
      child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString(); });
      child.on('error', no);
      child.on('close', (code) => ok({ code, out, err }));
      child.stdin.end('');
    });
    const writes = () => calls.filter((c) => c.method === 'PATCH' || c.method === 'POST').map((c) => ({ method: c.method, body: c.body }));

    const wont = await run(['ticket', 'close', 'ORB-7', '--resolution', 'wont_fix']);
    expect(wont.code).toBe(0);
    expect(JSON.parse(wont.out)).toMatchObject({ ticketKey: 'ORB-7', resolution: 'wont_fix' });
    expect(writes()).toEqual([{ method: 'PATCH', body: { statusId: WONT } }]);

    calls.length = 0;
    const dup = await run(['ticket', 'close', 'ORB-7', '--resolution', 'duplicate', '--of', 'orb-8', '--comment', 'same crash']);
    expect(dup.code).toBe(0);
    expect(JSON.parse(dup.out)).toMatchObject({ resolution: 'duplicate', duplicateOf: 'ORB-8', commented: true });
    expect(writes()).toEqual([
      { method: 'PATCH', body: { statusId: DUP, duplicateOf: OTHER, doneGateOnly: true } },
      { method: 'POST', body: { content: 'Duplicate of ORB-8\n\nsame crash' } },
      { method: 'PATCH', body: { statusId: DUP, duplicateOf: OTHER } },
    ]);

    calls.length = 0;
    const implied = await run(['ticket', 'close', 'ORB-7', '--duplicate-of', 'orb-8']);
    expect(implied.code).toBe(0);
    expect(JSON.parse(implied.out)).toMatchObject({ resolution: 'duplicate', duplicateOf: 'ORB-8', commented: true });
    expect(writes()).toEqual([
      { method: 'PATCH', body: { duplicateOf: OTHER, doneGateOnly: true } },
      { method: 'POST', body: { content: 'Duplicate of ORB-8' } },
      { method: 'PATCH', body: { duplicateOf: OTHER } },
    ]);

    calls.length = 0;
    for (const args of [['ticket', 'close', 'ORB-7', '--duplicate-of', 'ORB-8', '--resolution', 'done'], ['ticket', 'close', 'ORB-7', '--duplicate-of', 'ORB-8', '--of', 'ORB-9'], ['ticket', 'bulk-close', 'ORB-7', '--duplicate-of', 'ORB-8', '--resolution', 'wont_fix']]) {
      const refused = await run(args);
      expect(refused.code).toBe(2);
      expect(refused.err).toMatch(/it needs --resolution duplicate|--of ORB-9 and --duplicate-of ORB-8 name different tickets/);
    }
    expect(calls).toEqual([]);

    calls.length = 0;
    statuses = ALL.slice(0, 2);
    expect((await run(['ticket', 'close', 'ORB-7', '--resolution', 'duplicate', '--of', 'ORB-8'])).code).toBe(0);
    expect(writes().at(-1)).toEqual({ method: 'PATCH', body: { statusId: WONT, duplicateOf: OTHER } });

    calls.length = 0;
    statuses = ALL.slice(0, 1);
    const none = await run(['ticket', 'close', 'ORB-7', '--resolution', 'wont_fix', '--comment', 'gone']);
    expect(none.code).toBe(1);
    expect(none.err).toContain('no status with category wont_fix in the project, so --resolution wont_fix has no target - it has "Done" (done)');
    expect(writes()).toEqual([]);

    calls.length = 0;
    statuses = [ALL[0], ALL[2], ALL[1]];
    expect((await run(['ticket', 'close', 'ORB-7', '--resolution', 'wont_fix'])).code).toBe(0);
    expect(writes()).toEqual([{ method: 'PATCH', body: { statusId: WONT } }]);

    calls.length = 0;
    statuses = [ALL[0], ALL[2]];
    const onlyDuplicate = await run(['ticket', 'close', 'ORB-7', '--resolution', 'wont_fix']);
    expect(onlyDuplicate.code).toBe(1);
    expect(onlyDuplicate.err).toContain('the only wont_fix status of the project is "Duplicate", which closes a ticket as a duplicate and needs the ticket it repeats');
    expect(writes()).toEqual([]);

    calls.length = 0;
    const unconfirmed = await run(['delete-ticket', 'ORB-7']);
    expect(unconfirmed.code).toBe(2);
    expect(unconfirmed.err).toContain('2 tickets are closed as duplicates of ORB-7; they keep their status and lose the link.');
    expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
    const deleted = await run(['delete-ticket', 'ORB-7', '--force']);
    expect(deleted.code).toBe(0);
    expect(JSON.parse(deleted.out)).toMatchObject({ deleted: true, duplicatesUnlinked: 2 });
    statuses = ALL;

    calls.length = 0;
    for (const args of [['ticket', 'close', 'ORB-7', '--of', 'ORB-8'], ['ticket', 'close', 'ORB-7', '--resolution', 'wont_fix', '--of', 'ORB-8'], ['ticket', 'close', 'ORB-7', '--resolution', 'closed'], ['ticket', 'bulk-close', 'ORB-7', '--of', 'ORB-8'], ['ticket', 'close', 'ORB-7', '--resolution', 'duplicate'], ['ticket', 'bulk-close', 'ORB-7,ORB-9', '--resolution', 'duplicate']]) {
      const refused = await run(args);
      expect(refused.code).toBe(2);
      expect(refused.err).toMatch(/--of names the ticket a duplicate repeats|--resolution must be one of done, wont_fix, duplicate|--resolution duplicate needs the ticket this one repeats: --duplicate-of <key>/);
    }
    expect(calls).toEqual([]);

    statuses = ALL;
    expect((await run(['ticket', 'bulk-close', 'ORB-7', '--duplicate-of', 'ORB-8'])).code).toBe(0);
    expect(writes()).toEqual([
      { method: 'PATCH', body: { duplicateOf: OTHER, doneGateOnly: true } },
      { method: 'POST', body: { content: 'Duplicate of ORB-8' } },
      { method: 'PATCH', body: { duplicateOf: OTHER } },
    ]);

    calls.length = 0;
    const self = await run(['ticket', 'close', 'ORB-7', '--resolution', 'duplicate', '--of', 'orb-7']);
    expect(self.code).toBe(2);
    expect(self.err).toContain('--of ORB-7 names the ticket being closed; a ticket is no duplicate of itself');
    expect(calls).toEqual([]);

    const selfById = await run(['ticket', 'close', 'ORB-7', '--resolution', 'duplicate', '--of', TICKET.toUpperCase()]);
    expect(selfById.code).toBe(2);
    expect(selfById.err).toContain(`--of ${TICKET} names the ticket being closed`);
    expect(writes()).toEqual([]);

    calls.length = 0;
    const bulkSelf = await run(['ticket', 'bulk-close', 'ORB-7,ORB-8', '--resolution', 'duplicate', '--of', 'ORB-7']);
    expect(bulkSelf.code).toBe(0);
    expect(bulkSelf.err).toContain('ORB-7 → skipped: the --of ticket itself, not closed as a duplicate of itself');
    expect(bulkSelf.err).toContain('1 succeeded, 0 failed, 1 skipped (ORB-7)');
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.url)).toEqual([`/projects/${PROJECT}/tickets/${OTHER}`, `/projects/${PROJECT}/tickets/${OTHER}`]);
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((ok, no) => server.close((err) => err ? no(err) : ok()));
    await rm(dir, { recursive: true, force: true });
  }
}, ciWindow(60_000));
