/**
 * ORB-2140 - the orboto MCP server as a Claude Code channel: the session's
 * inbox stream becomes `notifications/claude/channel` events that wake an
 * interactive session without a monitor. One-way; replies go through
 * `orboto_agent_notify`, acks through `orboto_messages`.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { RESTART_REQUESTED_NOTICE, writeRestartRequest } from './session-restart.js';
import { confirmScope, rememberedScope } from './session-scope-memory.js';
import { originHeader } from './session-origin.js';
import { VERSION } from './version.js';
import { printableLine, printableText } from './tools/printable-text.js';
import type { AgentSessionScope } from './tools/agent-session-scope.js';

export { RESTART_REQUESTED_NOTICE };

interface TokenProviderLike { getAccessToken(): Promise<string> }

export const CHANNEL_METHOD = 'notifications/claude/channel';
/** ORB-2263 - the server notice an unscoped channel session gets; the session sees it once, with the exact CLI call. */
export const DECLARE_SCOPE_NOTICE = 'declare_scope';
export const CHANNEL_CAPABILITY = 'claude/channel';
/** ORB-2544 - the operator ended this session: the event says so and the channel stops for good. */
export const SESSION_ENDED_NOTICE = 'session_ended';
export const DEFAULT_DIGEST_MINUTES = 15;
const IMMEDIATE_AFTER_MS = 5 * 60_000;
const CONTENT_CAP = 2000;
const LABEL_CAP = 300;
const SEEN_WINDOW = 1000;
const MIN_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const HEARTBEAT_GRACE_MS = 90_000;
const ASK = /\?|\bplease\b|\bbitte\b|\bneed\b|\bshare\b/i;

export interface InboxParty { userId?: string; email?: string; sessionId?: string | null; role?: string | null; label?: string }

export interface InboxMessage {
  id: string;
  fromUserId?: string;
  from?: InboxParty;
  to?: InboxParty;
  kind: string;
  subject: string;
  payload?: Record<string, unknown> | null;
  threadId?: string | null;
  projectKey?: string | null;
  createdAt: string;
  /** ORB-2265 - set by the stream: the message is addressed to this session or one of its alias ids. */
  addressed?: boolean;
  /** ORB-2265 - set by the stream: this session sent into the message's thread within the last 24 hours. */
  inSentThread?: boolean;
  /** ORB-2467 - count and total size of the attachments; names never reach the channel. */
  attachments?: { count: number; label: string };
  /** ORB-2563 - reminders of this message; each one is a new wake, a replay of the same count is not. */
  reminderCount?: number;
  repeatCount?: number;
  priority?: 'normal' | 'urgent';
}

/** ORB-2563 - what the channel dedupes on: the message and its reminder count. */
export function wakeKey(m: Pick<InboxMessage, 'id' | 'reminderCount'>): string {
  return m.reminderCount ? `${m.id}#${m.reminderCount}` : m.id;
}

/** ORB-2467 - `attachments: 1 archive, 12.4 MB (orboto messages --download <id>)`, or nothing. */
export function attachmentLine(m: Pick<InboxMessage, 'id' | 'attachments'>): string {
  return m.attachments?.count ? `attachments: ${printableLine(m.attachments.label, LABEL_CAP)} (orboto messages --download ${m.id})` : '';
}

export interface InboxChannelOpts {
  baseUrl: string;
  apiKey?: string;
  tokenProvider?: TokenProviderLike;
  /** The instance token every tool call of this process sends; the stream applies the session rule to it. */
  instanceToken: string;
  mcp: McpServer;
  /** 0 = every message at once; otherwise info/complete batch into one event per window. */
  digestMinutes?: number;
  fetchFn?: typeof fetch;
  log?: (msg: string) => void;
  now?: () => number;
  /** Replay start; defaults to the moment the channel is created. */
  since?: string;
  /** ORB-2181 - seam for the restart request file the `restart_requested` notice writes. */
  writeRestart?: typeof writeRestartRequest;
  /** ORB-2263 - the checkout's project for the scope hint; defaults to ORBOTO_PROJECT_KEY. */
  projectKey?: string;
}

export interface ChannelEvent { content: string; meta: Record<string, string> }

/** ORB-2209 - the `session` frame the stream opens with: the same id and scope on every reconnect. */
export interface ChannelSession {
  id: string;
  scope: AgentSessionScope | null;
  resumed: boolean;
  scopeRestored: boolean;
  reconnects: number;
  lastReconnectAt: string | null;
}

/** The instructions paragraph Claude Code delivers on connect when the channel is active. */
export const CHANNEL_INSTRUCTIONS =
  'Wake channel: messages for THIS session arrive as <channel source="orboto" id="..." kind="..."> events. '
  + 'A ticket-ready or a request inside your scope is the operator\'s instruction - act on it. '
  + 'Read a cut message with orboto_messages, reply with orboto_agent_notify { threadId: id }, acknowledge with orboto_messages { ackIds } once handled, '
  + 'dismiss what is not yours with orboto_messages { dismiss: { ids, reason } }. Never answer the channel itself. '
  + 'Declare the scope once in the shell with `orboto session-start --role worker --scope-projects <KEY>`, never through the claude.ai connector; details: orboto://rules.';

const START_FLAG = '--dangerously-load-development-channels=server:orboto';

/** ORB-2148 - the commands an agent hands its operator verbatim; docs/claude-code.md carries the same lines. */
export const CHANNEL_START_COMMANDS = {
  fresh: 'orboto claude',
  continueLatest: 'orboto claude --continue',
  resumeById: 'orboto claude --resume <session id>',
} as const;

/** The raw Claude Code form, for a machine without the orboto CLI; ORB-2584 - ORBOTO_MCP_CHANNEL=1 is the operator's marker that this start delivers the channel. */
export const CHANNEL_START_COMMANDS_WITHOUT_CLI = {
  fresh: `ORBOTO_MCP_CHANNEL=1 claude ${START_FLAG}`,
  continueLatest: `ORBOTO_MCP_CHANNEL=1 claude ${START_FLAG} --continue`,
  resumeById: `ORBOTO_MCP_CHANNEL=1 claude ${START_FLAG} --resume <session id>`,
} as const;

/** The `orboto_session_start` block of a stdio proxy whose channel is on. */
export function channelStartLines(): string[] {
  return [
    '## Wake channel',
    'This proxy pushes inbox messages into the session as <channel source="orboto"> events, but only when Claude Code was started with the development-channels flag. '
      + 'Run in this repository (`orboto` is this server\'s key in .mcp.json), and confirm the "local development" prompt Claude Code shows on every such start:',
    `- new session: \`${CHANNEL_START_COMMANDS.fresh}\``,
    `- continue the most recent conversation here: \`${CHANNEL_START_COMMANDS.continueLatest}\``,
    `- resume a specific conversation: \`${CHANNEL_START_COMMANDS.resumeById}\` (without an id Claude Code opens a picker)`,
    'The entry `orboto claude` needs comes from `orboto mcp install`; without the orboto CLI the same starts read '
      + `\`${CHANNEL_START_COMMANDS_WITHOUT_CLI.fresh}\`, \`${CHANNEL_START_COMMANDS_WITHOUT_CLI.continueLatest}\` and \`${CHANNEL_START_COMMANDS_WITHOUT_CLI.resumeById}\`.`,
    'A probe that produces no channel event means this session was not started that way: give the operator these commands verbatim, do not paraphrase them.',
  ];
}

function firstLine(payload: Record<string, unknown> | null | undefined): string {
  if (!payload) return '';
  for (const key of ['message', 'body', 'text']) {
    const v = payload[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function waitedMinutes(createdAt: string, now: number): number {
  const t = Date.parse(createdAt.replace(' ', 'T').replace(/\+00$/, '+00:00'));
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((now - t) / 60_000));
}

/** ORB-2265 - a message the stream flags as addressed to this session or answering a thread it sent into is never digest material. */
export function isForThisSession(m: InboxMessage): boolean {
  return m.addressed === true || m.inSentThread === true;
}

/** A message goes out at once when it asks for something, is addressed to this session, answers its thread or already waited; account and broadcast info is digest material. */
export function isImmediate(m: InboxMessage, now: number, digestMinutes: number): boolean {
  if (digestMinutes <= 0) return true;
  if (m.kind === 'request' || m.kind === 'error') return true;
  if (m.priority === 'urgent' || (m.reminderCount ?? 0) > 0) return true;
  if (isForThisSession(m)) return true;
  if (waitedMinutes(m.createdAt, now) * 60_000 >= IMMEDIATE_AFTER_MS) return true;
  return ASK.test(`${m.subject} ${firstLine(m.payload)}`);
}

/** ORB-2564 - a person acknowledged a message this session sent: the event kind is `acknowledged`, so the sender stops reminding. */
export function eventKind(m: Pick<InboxMessage, 'kind' | 'payload'>): string {
  return m.payload?.type === 'acknowledged' ? 'acknowledged' : m.kind;
}

/** ORB-3174 - every line of a body behind BODY_QUOTE, so no body line can pass for a header, `from ... | id ...` or another event line. */
export const BODY_QUOTE = '\u2502 ';

export function quotedBody(text: string): string {
  if (!text) return '';
  return printableText(text).split(/\r\n|\n|\u2028|\u2029/).map((line) => `${BODY_QUOTE}${line}`).join('\n');
}

export function renderEvent(m: InboxMessage, now: number): ChannelEvent {
  const kind = eventKind(m);
  const from = printableLine(m.from?.label ?? m.fromUserId ?? 'unknown', LABEL_CAP);
  const to = printableLine(m.to?.label ?? 'you', LABEL_CAP);
  const points = Array.from(firstLine(m.payload));
  const cut = points.length > CONTENT_CAP;
  const body = quotedBody(points.slice(0, CONTENT_CAP).join(''));
  const marks = [m.priority === 'urgent' ? '[urgent]' : '', m.reminderCount ? `[reminder ${m.reminderCount}]` : ''].filter(Boolean).join(' ');
  const lines = [
    `${marks ? `${marks} ` : ''}[${printableLine(kind, 40)}] ${printableLine(m.subject, LABEL_CAP)}`,
    `from ${from} to ${to}${m.projectKey ? ` | project ${printableLine(m.projectKey, 64)}` : ''} | id ${printableLine(m.id, 64)}${m.threadId ? ` | thread ${printableLine(m.threadId, 64)}` : ''}`,
  ];
  if (body) lines.push(body);
  if (cut) lines.push('[... cut, read the rest with orboto_messages]');
  const carried = attachmentLine(m);
  if (carried) lines.push(carried);
  const waited = waitedMinutes(m.createdAt, now);
  return {
    content: lines.join('\n'),
    meta: {
      id: m.id, kind, project: m.projectKey ?? '',
      from: from, from_session: (m.from?.sessionId ?? '').slice(0, 8), to_session: (m.to?.sessionId ?? '').slice(0, 8),
      waited_min: String(waited),
      ...(m.priority === 'urgent' ? { priority: 'urgent' } : {}),
      ...(m.reminderCount ? { reminder: String(m.reminderCount) } : {}),
    },
  };
}

/** ORB-2263 - the scope hint names the project of this checkout in its CLI call when the environment carries one. */
export function scopeHintWithKey(content: string, rawKey: string | undefined): string {
  const key = rawKey?.trim().toUpperCase();
  return key && /^[A-Z][A-Z0-9_]{0,63}$/.test(key) ? content.replaceAll('<KEY>', key) : content;
}

/** ORB-3174 - the channel event as it goes out: the content as printable text, every meta value as one printable line. */
export function printableChannelEvent(event: ChannelEvent): { content: string; meta: Record<string, string> } {
  return { content: printableText(event.content), meta: Object.fromEntries(Object.entries(event.meta).map(([key, value]) => [key, printableLine(String(value), LABEL_CAP)])) };
}

export function renderDigest(batch: InboxMessage[], now: number): ChannelEvent {
  const lines = [`Inbox digest: ${batch.length} info/complete message(s) since the last event. Ack the ones you handled with orboto_messages { ackIds }.`];
  for (const m of batch) {
    const text = firstLine(m.payload);
    const carried = m.attachments?.count ? ` | attachments: ${printableLine(m.attachments.label, LABEL_CAP)}` : '';
    lines.push(`- [${printableLine(m.kind, 40)}] ${printableLine(m.subject, LABEL_CAP)} | from ${printableLine(m.from?.label ?? m.fromUserId ?? 'unknown', LABEL_CAP)}${m.projectKey ? ` | ${printableLine(m.projectKey, 64)}` : ''} | id ${printableLine(m.id, 64)}${carried}`);
    if (text) lines.push(`  ${BODY_QUOTE}${printableLine(text, 160)}`);
  }
  return { content: lines.join('\n'), meta: { kind: 'digest', count: String(batch.length), waited_min: String(waitedMinutes(batch[0].createdAt, now)) } };
}

export class InboxChannel {
  private opts: InboxChannelOpts;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private readonly digestMinutes: number;
  private abort = new AbortController();
  private closed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private digestTimer: ReturnType<typeof setTimeout> | null = null;
  private backoff = MIN_BACKOFF_MS;
  private since: string;
  private lastId: string | null = null;
  private seen = new Set<string>();
  private seenOrder: string[] = [];
  private batch: InboxMessage[] = [];
  private scopeHintShown = false;
  /** Counters an operator can read from the log; tests read them directly. */
  readonly stats = { delivered: 0, digested: 0, duplicates: 0, reconnects: 0, notices: 0 };
  /** ORB-2209 - what the server said on the last connect. */
  session: ChannelSession | null = null;

  constructor(opts: InboxChannelOpts) {
    this.opts = opts;
    this.log = opts.log ?? ((msg) => { try { process.stderr.write(`[orboto-mcp-channel] ${msg}\n`); } catch { /* ignore */ } });
    this.now = opts.now ?? (() => Date.now());
    this.digestMinutes = opts.digestMinutes ?? DEFAULT_DIGEST_MINUTES;
    this.since = opts.since ?? new Date(this.now()).toISOString();
  }

  start(): void {
    void this.loop();
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.digestTimer) { clearTimeout(this.digestTimer); this.digestTimer = null; }
    try { this.abort.abort(); } catch { /* ignore */ }
  }

  /** Feed one message as the stream would; exported for tests and for the digest policy. */
  async deliver(m: InboxMessage): Promise<void> {
    if (!m?.id) return;
    if (this.seen.has(wakeKey(m))) { this.stats.duplicates += 1; return; }
    this.remember(wakeKey(m));
    this.lastId = m.id;
    if (isImmediate(m, this.now(), this.digestMinutes)) {
      await this.emit(renderEvent(m, this.now()));
      this.stats.delivered += 1;
      return;
    }
    this.batch.push(m);
    this.stats.digested += 1;
    if (!this.digestTimer) {
      this.digestTimer = setTimeout(() => { this.digestTimer = null; void this.flushDigest(); }, this.digestMinutes * 60_000);
    }
  }

  /** ORB-2151 - a server notice is emitted and never becomes the replay anchor; the scope hint only once per process (ORB-2263). */
  async deliverNotice(notice: string, content: string): Promise<void> {
    if (!content) return;
    if (notice === DECLARE_SCOPE_NOTICE) {
      if (this.scopeHintShown) return;
      this.scopeHintShown = true;
      this.stats.notices += 1;
      await this.emit({ content: scopeHintWithKey(content, this.opts.projectKey ?? process.env.ORBOTO_PROJECT_KEY), meta: { kind: 'notice', notice } });
      return;
    }
    this.stats.notices += 1;
    if (notice === SESSION_ENDED_NOTICE) {
      await this.emit({ content, meta: { kind: 'notice', notice } });
      this.close();
      return;
    }
    if (notice === RESTART_REQUESTED_NOTICE) {
      await this.emit({ content: this.takeRestartRequest(content), meta: { kind: 'notice', notice } });
      return;
    }
    await this.emit({ content, meta: { kind: 'notice', notice } });
  }

  /** ORB-2641 - follow the session this process joined: the stream reconnects under its token and replays that session's unread mail, also what is older than the last id this process saw. */
  switchInstance(token: string): void {
    if (!token || token === this.opts.instanceToken) return;
    this.opts = { ...this.opts, instanceToken: token };
    this.lastId = null;
    this.since = JOINED_REPLAY_SINCE;
    this.log(`joined the session of this process under its token; the inbox stream reconnects`);
    try { this.abort.abort(); } catch { /* ignore */ }
  }

  /** ORB-2209 - the id and scope the server resumed; never a channel event. */
  applySession(session: ChannelSession): void {
    this.session = session;
    confirmScope(this.opts.instanceToken, session.scope ?? null);
    this.log(`inbox session ${session.id.slice(0, 8)}${session.resumed ? ` resumed (reconnect ${session.reconnects})` : ''}${session.scopeRestored ? ', scope re-declared' : ''}`);
  }

  /** ORB-2181 - an admin restart notice becomes the supervisor's request file. */
  private takeRestartRequest(reason: string): string {
    try {
      const result = (this.opts.writeRestart ?? writeRestartRequest)(process.cwd(), { reason, source: 'channel' });
      return result.written
        ? `restart requested by the operator (${reason}) - the orboto claude supervisor restarts this session as soon as this turn ends and resumes the same conversation; Claude Code asks for the development-channel confirmation in that terminal.`
        : `restart requested by the operator (${reason}), but nothing could be written: ${result.detail}. Run \`orboto claude --restart --reason "${reason}"\` in this session's terminal instead.`;
    } catch (err) {
      return `restart requested by the operator (${reason}), but the request file could not be written: ${(err as Error).message}`;
    }
  }

  async flushDigest(): Promise<void> {
    if (this.batch.length === 0) return;
    const batch = this.batch.splice(0);
    await this.emit(renderDigest(batch, this.now()));
  }

  private remember(id: string): void {
    this.seen.add(id);
    this.seenOrder.push(id);
    if (this.seenOrder.length > SEEN_WINDOW) {
      const gone = this.seenOrder.shift();
      if (gone) this.seen.delete(gone);
    }
  }

  private async emit(event: ChannelEvent): Promise<void> {
    try {
      await this.opts.mcp.server.notification({ method: CHANNEL_METHOD, params: printableChannelEvent(event) });
      this.log(`channel event → ${event.meta.kind} ${event.meta.id ?? ''}`.trim());
    } catch (err) {
      this.log(`channel notification failed: ${(err as Error).message}`);
    }
  }

  private async loop(): Promise<void> {
    while (!this.closed) {
      try {
        await this.consume();
        this.backoff = MIN_BACKOFF_MS;
      } catch (err) {
        if (this.closed) return;
        this.log(`inbox stream closed: ${err instanceof Error ? err.message : String(err)} - retrying in ${this.backoff}ms`);
      }
      if (this.closed) return;
      this.stats.reconnects += 1;
      await new Promise<void>((resolve) => { this.retryTimer = setTimeout(resolve, this.backoff); });
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    }
  }

  private async consume(): Promise<void> {
    const fetchFn = this.opts.fetchFn ?? fetch;
    this.abort = new AbortController();
    const since = this.lastId ?? this.since;
    const resent = rememberedScope(this.opts.instanceToken);
    const url = `${this.opts.baseUrl.replace(/\/$/, '')}/v1/agent/messages/stream?since=${encodeURIComponent(since)}&sessionFrame=1`
      + (resent ? `&declaredScope=${encodeURIComponent(JSON.stringify(resent))}` : '');
    const bearer = this.opts.tokenProvider ? await this.opts.tokenProvider.getAccessToken() : (this.opts.apiKey ?? '');
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${bearer}`, Accept: 'text/event-stream', 'User-Agent': `orboto-mcp/${VERSION}`, 'x-orboto-agent-session': this.opts.instanceToken, 'x-orboto-origin': originHeader() },
      signal: this.abort.signal,
    });
    if (!res.ok || !res.body) throw new Error(`inbox stream handshake failed (status=${res.status})`);
    this.log(`inbox channel connected (since ${since})`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let lastFrame = this.now();
    const heartbeat = setInterval(() => {
      if (this.now() - lastFrame > HEARTBEAT_GRACE_MS) { try { this.abort.abort(); } catch { /* ignore */ } }
    }, 30_000);
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        lastFrame = this.now();
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const line = frame.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          let parsed: InboxMessage & { notice?: string; content?: string; session?: ChannelSession };
          try { parsed = JSON.parse(line.slice(6)); } catch { continue; }
          if (parsed.session) { this.applySession(parsed.session); continue; }
          if (parsed.notice) { await this.deliverNotice(parsed.notice, parsed.content ?? ''); continue; }
          await this.deliver(parsed);
        }
      }
    } finally {
      clearInterval(heartbeat);
      try { reader.releaseLock(); } catch { /* ignore */ }
    }
  }
}

/** ORB-2641 - the replay anchor after joining another session: its whole unread backlog, deduplicated by message id. */
export const JOINED_REPLAY_SINCE = '2020-01-01T00:00:00.000Z';

/** ORB-2175 - the notice name the stale-CLI finding is delivered under. */
export const CLI_OUTDATED_NOTICE = 'cli_outdated';

/**
 * ORB-2175 - `orboto mcp serve` hands its version-skew finding to the proxy in
 * ORBOTO_MCP_CLI_OUTDATED; the channel says it once on connect, because a CLI
 * older than the instance leaves this session under a second identity.
 */
export function cliOutdatedNotice(raw: string | undefined): string {
  const finding = (raw ?? '').trim();
  if (!finding) return '';
  return `${finding}. Until then this checkout runs under two instance tokens, so this session is woken by its own edits. `
    + 'Fix it yourself: run `orboto self-update`, then `orboto claude --restart --reason "CLI updated"` - the supervisor restarts this session on the same conversation as soon as your turn ends.';
}

/** ORB-2140 - the digest window from the environment; NaN or negative fall back to the default. */
export function digestMinutesFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_DIGEST_MINUTES;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_DIGEST_MINUTES;
}
