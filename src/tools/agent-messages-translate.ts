/**
 * ORB-3433 - `orboto_messages translate`: each shown subject and excerpt, or subject and payload prose value, through `POST /ai/translate`, the same texts in the same order as `orboto messages --translate`.
 */
import type { OrbotoClient } from '../orboto-client.js';

export const TRANSLATED_PAYLOAD_KEYS = ['message', 'body', 'summary', 'text', 'note', 'outcome'] as const;
const COMMENT_PREFIX = /^comment:\S+ [^:]*: ?/;
const MIN_CHARS = 3;
const MAX_CHARS = 20_000;

interface TranslatableMessage { subject: string; excerpt?: string; payload: Record<string, unknown> | null }

/** A copy of every message with its subject and its shown text (the compact excerpt or the full payload) in `locale`; a text under 3 or over 20,000 characters stays as written. */
export async function translateMessages<T extends TranslatableMessage>(client: OrbotoClient, messages: T[], locale: string, shown: 'excerpt' | 'payload'): Promise<T[]> {
  const done = new Map<string, string>();
  const translate = async (text: string): Promise<string> => {
    if (text.trim().length < MIN_CHARS || text.length > MAX_CHARS) return text;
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
    const excerpt = shown === 'excerpt' && m.excerpt !== undefined ? await translate(m.excerpt) : m.excerpt;
    let payload = m.payload;
    if (shown === 'payload' && payload) {
      payload = { ...payload };
      for (const key of TRANSLATED_PAYLOAD_KEYS) {
        const value = payload[key];
        if (typeof value === 'string') payload[key] = await translate(value);
      }
    }
    out.push({ ...m, subject, payload, ...(excerpt === undefined ? {} : { excerpt }) });
  }
  return out;
}
