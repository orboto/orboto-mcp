/**
 * ORB-3454 - `orboto_work_next` answers a WIP limit refusal of POST /work-sessions/next as a tool error that tells the agent not to poll, and
 * passes every other API error through.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrbotoApiError, OrbotoClient } from '../orboto-client.js';
import { makeWorkNextHandler } from './work-next.js';

afterEach(() => { vi.restoreAllMocks(); });

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });

function refuse(status: number, body: unknown) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ({
    ok: false, status, statusText: 'Conflict', headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body),
  }) as unknown as Response);
}

describe('ORB-3454 - orboto_work_next at the WIP limit', () => {
  it('returns a tool error with the refusal text and no reservation', async () => {
    refuse(409, { error: 'ACME is at its WIP limit: 15 tickets are In Progress (limit 15).', errorKey: 'errors.projects.wip_limit_reached', errorParams: { count: 15, limit: 15 } });
    const res = await makeWorkNextHandler(client)({ projectKey: 'ACME', agentSessionToken: 'wip-agent' });
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toBe('Nothing reserved: ACME is at its WIP limit: 15 tickets are In Progress (limit 15). Do not poll; pull again once a ticket of the project left In Progress.');
  });

  it('passes another 409 through as the API error', async () => {
    refuse(409, { error: 'Conflict', errorKey: 'errors.work_sessions.other' });
    await expect(makeWorkNextHandler(client)({ projectKey: 'ACME', agentSessionToken: 'wip-agent' })).rejects.toBeInstanceOf(OrbotoApiError);
  });
});
