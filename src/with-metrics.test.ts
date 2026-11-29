/**
 * ORB-311 Phase F - withMetrics wrapper unit tests.
 *
 * The wrapper's contract:
 *   - Always calls the underlying handler exactly once.
 *   - On success: posts {toolName, durationMs, success: true, ...}.
 *   - On thrown error: posts success: false + errorMessage, re-throws.
 *   - On `result.isError === true`: treats as success: false.
 * - The instrument POST is fire-and-forget - never delays the caller.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient, OrbotoApiError } from './orboto-client.js';
import { withMetrics } from './with-metrics.js';
import { createNudgeState, SESSION_START_NUDGE, SESSION_START_GATE_MESSAGE } from './session-nudge.js';

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });

/** Capture every POST body the client makes and let the test inspect them. */
function captureFetch() {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    calls.push({ url: url.toString(), body });
    return {
      ok: true, status: 201, statusText: 'OK',
      json: async () => ({ id: '00000000-0000-0000-0000-000000000001' }),
      text: async () => '',
    } as unknown as Response;
  });
  return calls;
}

describe('withMetrics', () => {
  it('logs success: true with measured duration on a normal handler', async () => {
    const calls = captureFetch();
    const wrapped = withMetrics(client, 'orboto_test', undefined, async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
    }));
    const result = await wrapped({});
    expect(result.content[0]).toEqual({ type: 'text', text: 'ok' });

    await new Promise((r) => setImmediate(r));

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/admin/mcp/instrument');
    const body = calls[0].body as { toolName: string; success: boolean; durationMs: number };
    expect(body.toolName).toBe('orboto_test');
    expect(body.success).toBe(true);
    expect(body.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('logs success: false + errorMessage when the handler throws, then re-throws', async () => {
    const calls = captureFetch();
    const wrapped = withMetrics(client, 'orboto_explode', undefined, async () => {
      throw new Error('kaboom');
    });

    await expect(wrapped({})).rejects.toThrow('kaboom');
    await new Promise((r) => setImmediate(r));

    const body = calls[0].body as { success: boolean; errorMessage: string };
    expect(body.success).toBe(false);
    expect(body.errorMessage).toBe('kaboom');
  });

  it('maps OrbotoApiError to a distinct, actionable isError result per status', async () => {
    captureFetch();
    const run = async (status: number, body: string) => {
      const wrapped = withMetrics(client, 'orboto_x', undefined, async () => {
        throw new OrbotoApiError(status, body, 'https://orboto.example/x');
      });
      const res = await wrapped({});
      expect(res.isError).toBe(true);
      return (res.content[0] as { text: string }).text;
    };

    const unauth = await run(401, '{"error":"Invalid API key"}');
    expect(unauth).toContain('401');
    expect(unauth).toMatch(/re-?authenticate/i);
    expect(unauth).toContain('Invalid API key');

    const notFound = await run(404, '{"error":"Ticket not found"}');
    expect(notFound).toContain('404');
    expect(notFound).toMatch(/not found/i);

    const server = await run(503, 'upstream down');
    expect(server).toContain('503');
    expect(server).toMatch(/retry/i);

    expect(unauth).not.toBe(notFound);
    expect(notFound).not.toBe(server);
  });

  it('ORB-3339 - a close refused by open blockers names each blocker and the tool and the command that drop one', async () => {
    captureFetch();
    const hidden = '9b1c3e4a-1111-4222-8333-444455556666';
    const body = JSON.stringify({
      error: 'Cannot close - 2 blocker(s) still open: ORB-41 "Fix", an external dependency',
      errorKey: 'errors.tickets.cannot_close_blockers',
      errorParams: { count: 2, names: 'ORB-41 "Fix", an external dependency', blockers: [{ id: 't41', ticketKey: 'ORB-41' }, { id: hidden, ticketKey: null }] },
    });
    const wrapped = withMetrics(client, 'orboto_close_ticket', undefined, async () => {
      throw new OrbotoApiError(409, body, 'https://orboto.example/x');
    });
    const text = ((await wrapped({})).content[0] as { text: string }).text;
    expect(text).toContain(`Open blockers: ORB-41, ${hidden} (not visible to you).`);
    expect(text).toContain('orboto_remove_ticket_dependency');
    expect(text).toContain('`orboto deps <key> --remove <key|id>`');

    const other = withMetrics(client, 'orboto_close_ticket', undefined, async () => {
      throw new OrbotoApiError(409, '{"error":"needs time","errorKey":"errors.tickets.done_needs_time"}', 'https://orboto.example/x');
    });
    expect(((await other({})).content[0] as { text: string }).text).not.toContain('Open blockers');
  });

  it('ORB-3339 - the blockers hint names at most five blockers and counts the rest', async () => {
    captureFetch();
    const blockers = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, ticketKey: `ORB-${i}` }));
    const body = JSON.stringify({ error: 'Cannot close', errorKey: 'errors.tickets.cannot_close_blockers', errorParams: { count: 7, names: 'x', blockers } });
    const wrapped = withMetrics(client, 'orboto_close_ticket', undefined, async () => {
      throw new OrbotoApiError(409, body, 'https://orboto.example/x');
    });
    const text = ((await wrapped({})).content[0] as { text: string }).text;
    expect(text).toContain('Open blockers: ORB-0, ORB-1, ORB-2, ORB-3, ORB-4, and 2 more (orboto_list_ticket_dependencies lists them).');
    expect(text).not.toContain('ORB-5');
  });

  it('treats result.isError=true as success: false (soft failure)', async () => {
    const calls = captureFetch();
    const wrapped = withMetrics(client, 'orboto_softfail', undefined, async () => ({
      content: [{ type: 'text' as const, text: 'permission denied' }],
      isError: true,
    }));
    const result = await wrapped({});
    expect(result.isError).toBe(true);

    await new Promise((r) => setImmediate(r));

    const body = calls[0].body as { success: boolean; errorMessage: string };
    expect(body.success).toBe(false);
    expect(body.errorMessage).toBe('permission denied');
  });

  it('threads clientHint into the log entry', async () => {
    const calls = captureFetch();
    const wrapped = withMetrics(client, 'orboto_test', 'cursor', async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
    }));
    await wrapped({});
    await new Promise((r) => setImmediate(r));

    const body = calls[0].body as { clientHint?: string };
    expect(body.clientHint).toBe('cursor');
  });

  it('does not block when the instrument POST fails - handler still resolves', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
      ok: false, status: 500, statusText: 'Server Error',
      json: async () => ({ error: 'kaboom' }),
      text: async () => '',
    } as unknown as Response));

    const wrapped = withMetrics(client, 'orboto_test', undefined, async () => ({
      content: [{ type: 'text' as const, text: 'survives' }],
    }));
    const result = await wrapped({});
    expect(result.content[0]).toEqual({ type: 'text', text: 'survives' });
  });

  it('logs the structured statusCode on an OrbotoApiError', async () => {
    const calls = captureFetch();
    const wrapped = withMetrics(client, 'orboto_x', undefined, async () => {
      throw new OrbotoApiError(403, '{"error":"Forbidden"}', 'https://orboto.example/x');
    });
    await wrapped({});
    await new Promise((r) => setImmediate(r));
    const body = calls[0].body as { success: boolean; statusCode: number; errorMessage: string };
    expect(body.success).toBe(false);
    expect(body.statusCode).toBe(403);
    expect(body.errorMessage).toContain('403');
  });

  it('prepends the session-start nudge on the first non-session_start dispatch, once', async () => {
    captureFetch();
    const nudge = createNudgeState();
    const handler = async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: { a: 1 },
    });
    const list = withMetrics(client, 'orboto_list_projects', undefined, handler, nudge);

    const first = await list({});
    expect((first.content[0] as { text: string }).text).toBe(SESSION_START_NUDGE);
    expect((first.content[1] as { text: string }).text).toBe('ok');
    expect(first.structuredContent).toEqual({ a: 1 });

    const second = await list({});
    expect((second.content[0] as { text: string }).text).toBe('ok');
  });

  it('does not nudge when the first dispatch IS orboto_session_start', async () => {
    captureFetch();
    const nudge = createNudgeState();
    const handler = async () => ({ content: [{ type: 'text' as const, text: 'rules' }] });
    const start = withMetrics(client, 'orboto_session_start', undefined, handler, nudge);
    const list = withMetrics(client, 'orboto_list_projects', undefined, handler, nudge);

    const first = await start({});
    expect((first.content[0] as { text: string }).text).toBe('rules');

    const second = await list({});
    expect((second.content[0] as { text: string }).text).toBe('rules');
  });

  it('surfaces the nudge alongside an OrbotoApiError on a first-call failure', async () => {
    captureFetch();
    const nudge = createNudgeState();
    const wrapped = withMetrics(client, 'orboto_list_projects', undefined, async () => {
      throw new OrbotoApiError(403, '{"error":"Forbidden"}', 'https://orboto.example/x');
    }, nudge);
    const res = await wrapped({});
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toBe(SESSION_START_NUDGE);
    expect((res.content[1] as { text: string }).text).toContain('403');
  });

  it('gates a non-session-start tool until session_start runs, without invoking the handler', async () => {
    const calls = captureFetch();
    const nudge = createNudgeState(true);
    const listHandler = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'projects' }] }));
    const startHandler = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'rules' }] }));
    const list = withMetrics(client, 'orboto_list_projects', undefined, listHandler, nudge);
    const start = withMetrics(client, 'orboto_session_start', undefined, startHandler, nudge);

    const refused = await list({});
    expect(refused.isError).toBe(true);
    expect((refused.content[0] as { text: string }).text).toBe(SESSION_START_GATE_MESSAGE);
    expect(listHandler).not.toHaveBeenCalled();
    await new Promise((r) => setImmediate(r));
    const gateLog = calls.find((c) => (c.body as { errorMessage?: string })?.errorMessage?.includes('session-start gate'));
    expect(gateLog).toBeDefined();

    const rules = await start({});
    expect((rules.content[0] as { text: string }).text).toBe('rules');
    expect(startHandler).toHaveBeenCalledTimes(1);

    const ok = await list({});
    expect((ok.content[0] as { text: string }).text).toBe('projects');
    expect(listHandler).toHaveBeenCalledTimes(1);
  });

  it('does not gate anything when the gate is disabled (default)', async () => {
    captureFetch();
    const nudge = createNudgeState();
    const handler = vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }));
    const list = withMetrics(client, 'orboto_list_projects', undefined, handler, nudge);
    const res = await list({});
    expect((res.content[1] as { text: string }).text).toBe('ok');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('redacts secret-shaped text from the logged errorMessage', async () => {
    const calls = captureFetch();
    const wrapped = withMetrics(client, 'orboto_x', undefined, async () => {
      throw new Error('failed with token orb_abcdef1234567890 and Bearer eyJabcdefghij.k.l');
    });
    await expect(wrapped({})).rejects.toThrow();
    await new Promise((r) => setImmediate(r));
    const body = calls[0].body as { errorMessage: string };
    expect(body.errorMessage).not.toContain('orb_abcdef1234567890');
    expect(body.errorMessage).toContain('orb_[redacted]');
    expect(body.errorMessage).not.toContain('eyJabcdefghij.k.l');
  });
});
