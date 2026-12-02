/**
 * ORB-3433 - `orboto_messages translate`: each shown subject and excerpt, or subject and payload prose value, through `POST /ai/translate`, the same texts in the same order as `orboto messages --translate`.
 * The MCP package cannot import the api, so the keys, bounds and patterns below are copies pinned by apps/api/src/test/agent-messages-translate-drift.test.ts.
 */
import type { OrbotoClient } from '../orboto-client.js';

export const TRANSLATED_PAYLOAD_KEYS = ['message', 'body', 'summary', 'text', 'note', 'outcome'] as const;
export const COMMENT_PREFIX = /^comment:\S+ [^:]*: ?/;
export const TRANSLATE_MIN_CHARS = 3;
export const TRANSLATE_MAX_CHARS = 20_000;
export const TRANSLATE_LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,4})?$/;

interface TranslatableMessage { subject: string; excerpt?: string; excerptChars?: number; payload: Record<string, unknown> | null }

/** A copy of every message with its subject and its shown text (the compact excerpt or the full payload) in `locale`; a text under 3 or over 20,000 characters stays as written. A translated excerpt keeps the original's length in `excerptChars`, so the count of characters left out stays right. */
export async function translateMessages<T extends TranslatableMessage>(client: OrbotoClient, messages: T[], locale: string, shown: 'excerpt' | 'payload'): Promise<T[]> {
  const done = new Map<string, string>();
  const translate = async (text: string): Promise<string> => {
    if (text.trim().length < TRANSLATE_MIN_CHARS || text.length > TRANSLATE_MAX_CHARS) return text;
    const known = done.get(text);
    if (known !== undefined) return known;
    const res = await client.post<{ translated: string }>('/ai/translate', { text, targetLocale: locale });
    done.set(text, res.translated);
    return res.translated;
  };
  const out: T[] = [];
  for (const m of messages) {
    const prefix = COMMENT_PREFIX.exec(m.subject)?.[0] ?? '';
    const subject = prefix + await translate(m.subject.slice(prefix.length));
    const translatedExcerpt = shown === 'excerpt' && m.excerpt ? { excerpt: await translate(m.excerpt), excerptChars: Array.from(m.excerpt).length } : {};
    let payload = m.payload;
    if (shown === 'payload' && payload) {
      payload = { ...payload };
      for (const key of TRANSLATED_PAYLOAD_KEYS) {
        const value = payload[key];
        if (typeof value === 'string') payload[key] = await translate(value);
      }
    }
    out.push({ ...m, subject, payload, ...translatedExcerpt });
  }
  return out;
}
