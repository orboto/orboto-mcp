/**
 * ORB-3433 - orboto_messages translate: each shown subject and text goes through POST /ai/translate once, in the CLI's order, and the answer says so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrbotoClient } from '../orboto-client.js';
import { makeAgentMessagesHandler } from './agent-messages.js';

afterEach(() => { vi.restoreAllMocks(); });

const client = new OrbotoClient({ baseUrl: 'https://orboto.example.com', apiKey: 'orb_x' });
const party = (label: string) => ({ userId: 'u', email: 'e', sessionId: null, role: null, label });
const base = {
  fromUserId: 'u1', toUserId: 'u2', fromSessionId: null, toSessionId: null, from: party('Ada'), to: party('Bot'),
  threadId: null, projectKey: 'ORB', createdAt: '2026-10-01T10:00:00Z', deliveredAt: null, readAt: null, dismissed: null,
};
const messages = [
  { ...base, id: 'm1', kind: 'request', subject: 'Please review', payload: { message: 'Run `npm ci` on ORB-42', step: 2, outcome: 'ok' }, excerpt: 'message: Run `npm ci` on ORB-42', payloadChars: 30 },
  { ...base, id: 'm2', kind: 'info', subject: 'comment:ORB-7 Ada: Please review', payload: { message: 'Run `npm ci` on ORB-42', type: 'ticket_comment' }, excerpt: 'message: Run `npm ci` on ORB-42', payloadChars: 30 },
];

function stub(posts: Array<{ url: string; body: { text: string; targetLocale: string } }>) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).includes('/ai/translate')) {
      const body = JSON.parse(String(init?.body)) as { text: string; targetLocale: string };
      posts.push({ url: String(url), body });
      return { ok: true, status: 200, statusText: 'OK', text: async () => '', json: async () => ({ translated: `[de] ${body.text}`, cached: false }) } as unknown as Response;
    }
    return { ok: true, status: 200, statusText: 'OK', text: async () => '', json: async () => ({ messages, sessionId: 'cbb52195-0000-4000-8000-000000000000', counts: { unread: 2, olderThan7Days: 0 } }) } as unknown as Response;
  });
}

describe('ORB-3433 - orboto_messages translate', () => {
  it('translates subject and excerpt of the compact list once per distinct text, keeping the comment prefix', async () => {
    const posts: Array<{ url: string; body: { text: string; targetLocale: string } }> = [];
    stub(posts);
    const result = await makeAgentMessagesHandler(client)({ translate: 'de' }, { sessionId: 'abc' });
    expect(posts.map((p) => p.body)).toEqual([
      { text: 'Please review', targetLocale: 'de' },
      { text: 'message: Run `npm ci` on ORB-42', targetLocale: 'de' },
    ]);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('[de] Please review');
    expect(text).toContain('comment:ORB-7 Ada: [de] Please review');
    expect(text).toContain('  [de] message: Run `npm ci` on ORB-42');
    expect(text).toContain('Subjects and texts translated to de through /ai/translate; call without translate for the original.');
    const structured = result.structuredContent as { messages: Array<{ subject: string }> };
    expect(structured.messages.map((m) => m.subject)).toEqual(['[de] Please review', 'comment:ORB-7 Ada: [de] Please review']);
  });

  it('translates the payload prose keys of the full list and leaves other keys and texts under 3 characters alone', async () => {
    const posts: Array<{ url: string; body: { text: string; targetLocale: string } }> = [];
    stub(posts);
    const result = await makeAgentMessagesHandler(client)({ translate: 'de', all: true }, { sessionId: 'abc' });
    expect(posts.map((p) => p.body.text)).toEqual(['Please review', 'Run `npm ci` on ORB-42']);
    const structured = result.structuredContent as { messages: Array<{ payload: Record<string, unknown> }> };
    expect(structured.messages[0].payload).toEqual({ message: '[de] Run `npm ci` on ORB-42', step: 2, outcome: 'ok' });
    expect(structured.messages[1].payload).toEqual({ message: '[de] Run `npm ci` on ORB-42', type: 'ticket_comment' });
  });

  it('counts the characters left out from the original excerpt, not the translated one', async () => {
    const posts: Array<{ url: string; body: { text: string; targetLocale: string } }> = [];
    stub(posts);
    const text = (await makeAgentMessagesHandler(client)({ translate: 'de' }, { sessionId: 'abc' }) ).content[0] as { text: string };
    expect(text.text).not.toContain('more characters');
    messages[0].payloadChars = 40;
    try {
      const longer = (await makeAgentMessagesHandler(client)({ translate: 'de' }, { sessionId: 'abc' })).content[0] as { text: string };
      expect(longer.text).toContain(`  ... ${40 - Array.from(messages[0].excerpt).length} more characters (all:true prints everything)`);
    } finally {
      messages[0].payloadChars = 30;
    }
  });

  it('refuses a translate value that is no language tag, and translate beside messageWork, before any request', async () => {
    const posts: Array<{ url: string; body: { text: string; targetLocale: string } }> = [];
    stub(posts);
    const fetchSpy = vi.mocked(globalThis.fetch);
    await expect(makeAgentMessagesHandler(client)({ translate: '  ' }, { sessionId: 'abc' })).rejects.toThrow('language tag');
    await expect(makeAgentMessagesHandler(client)({ translate: 'de"x' }, { sessionId: 'abc' })).rejects.toThrow('language tag');
    await expect(makeAgentMessagesHandler(client)({ translate: 'de', messageWork: { messageId: 'm1' } as never }, { sessionId: 'abc' })).rejects.toThrow('without messageWork');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends nothing to /ai/translate without translate', async () => {
    const posts: Array<{ url: string; body: { text: string; targetLocale: string } }> = [];
    stub(posts);
    const result = await makeAgentMessagesHandler(client)({}, { sessionId: 'abc' });
    expect(posts).toHaveLength(0);
    expect((result.content[0] as { text: string }).text).not.toContain('translated to');
  });
});
