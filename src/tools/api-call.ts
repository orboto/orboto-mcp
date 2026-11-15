/**
 * ORB-1519 - `orboto_api_call`: the execute half of the Code-Mode
 * escape hatch (epic ORB-1517).
 *
 * Wraps `POST /system/api-proxy`, which dispatches the described
 * request through the API's full auth + permission + validation chain
 * with the caller's own bearer. The inner status/body come back as data
 * (the envelope), so a 403 tells the model it lacks a permission
 * instead of surfacing as an opaque tool failure.
 */
import { z } from 'zod';
import { boundedRecord } from '../zod-bounds.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { OrbotoClient } from '../orboto-client.js';
import { mcpInstanceToken } from './shared.js';
import { printableJson } from './printable-text.js';

interface ProxyEnvelope {
  status: number;
  contentType: string | null;
  body: unknown;
  encoding: 'json' | 'utf8' | 'base64';
  truncated: boolean;
  matchedRoute: string;
}

/** ORB-3068 - mirror of VAULT_PLAINTEXT_ROUTES in apps/api/src/services/vault-passthrough.ts (drift test in api-call.test.ts); refused here too, so an older server never answers one. */
export const VAULT_PLAINTEXT_ROUTES = [
  'POST /credentials/:id/reveal',
  'POST /credentials/:id/totp',
  'POST /credentials/:id/file',
  'POST /credentials/browser-login',
  'POST /credentials/:id/browser-login/recovery-code',
  'POST /credentials/browser-login/passkey',
  'POST /credentials/:id/passkey-assertion',
] as const;

const VAULT_PLAINTEXT_PATHS = VAULT_PLAINTEXT_ROUTES.map((route) => new RegExp(`^${route.split(' ')[1].replace(/:[^/]+/g, '[^/]+')}$`, 'i'));

export const VAULT_PASSTHROUGH_REFUSAL = 'HTTP 403 errors.credential.passthrough_refused - a vault secret never leaves through orboto_api_call, '
  + 'where it would land in a model transcript. Use the credential without seeing it: `orboto ssh --credential KEY` or '
  + '`orboto credential ssh-agent KEY` for an SSH key, `orboto browser login --credential KEY` for a site login, '
  + '`orboto credential exec KEY --env NAME -- <command>` for an API key or token (the value goes to the command only, its output is redacted). '
  + 'A person who needs the value reveals it on the credential page.';

function normalisedPath(path: string): string {
  const kept: string[] = [];
  for (const part of path.split('/')) {
    const segment = part.replace(/;.*$/, '');
    if (segment === '' || segment === '.') continue;
    if (segment === '..') kept.pop();
    else kept.push(segment);
  }
  return `/${kept.join('/')}`;
}

/** Every spelling a server could resolve: the path as a URL parser resolves it (query and fragment dropped, `..` and `%2e%2e` resolved) and as written, each raw and percent-decoded, with empty, `.`, `..` and `;` parts resolved. */
function pathCandidates(path: string): string[] {
  const sent = [path.split(/[?#]/)[0] ?? path];
  try { sent.push(new URL(`http://orboto.invalid${path}`).pathname); } catch { /* a path the URL parser refuses is never sent */ }
  return sent.flatMap((candidate) => {
    let decoded = candidate;
    try { decoded = decodeURIComponent(candidate); } catch { /* keep the raw spelling */ }
    return [normalisedPath(candidate), normalisedPath(decoded)];
  });
}

export function isVaultPlaintextPath(path: string): boolean {
  return pathCandidates(path).some((candidate) => VAULT_PLAINTEXT_PATHS.some((pattern) => pattern.test(candidate)));
}

/** ORB-3147 - mirror of ACCOUNT_LINK_ROUTES in apps/api/src/services/account-access-email.ts (drift test in api-call.test.ts): their set-password link never reaches the transcript, also from an older server. */
export const ACCOUNT_LINK_ROUTES = [
  'POST /admin/users/:userId/access-email',
  'POST /admin/users/access-email',
  'POST /admin/users/:userId/password-reset-link',
  'PATCH /admin/users/:userId',
] as const;

const ACCOUNT_LINK_MATCHERS = ACCOUNT_LINK_ROUTES.map((route) => {
  const [method, path] = route.split(' ');
  return { method, pattern: new RegExp(`^${path.replace(/:[^/]+/g, '[^/]+')}$`, 'i') };
});

export function isAccountLinkCall(method: string, path: string): boolean {
  return pathCandidates(path).some((candidate) => ACCOUNT_LINK_MATCHERS.some((m) => m.method === method && m.pattern.test(candidate)));
}

function withoutResetUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutResetUrls);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'resetUrl').map(([key, v]) => [key, withoutResetUrls(v)]));
  return value;
}

/** Drops every `resetUrl` from the answer of an account-link route; a text body loses the value of the field. */
function withheldLinks(envelope: ProxyEnvelope, method: string, path: string): ProxyEnvelope {
  if (!isAccountLinkCall(method, path)) return envelope;
  if (envelope.encoding === 'json') return { ...envelope, body: withoutResetUrls(envelope.body) };
  if (envelope.encoding === 'utf8') return { ...envelope, body: String(envelope.body ?? '').replace(/"resetUrl"\s*:\s*"[^"]*"/g, '"resetUrl":"[withheld]"') };
  return envelope;
}

export const apiCallToolConfig = {
  title: 'Call a REST endpoint',
  description:
    'Run one REST API request: the escape hatch for any endpoint without a named tool. '
    + 'Find the endpoint + its schema with `orboto_api_search` first. Runs with YOUR permissions '
    + 'only (the API enforces them server-side); the response is an envelope carrying the inner '
    + 'HTTP status + body verbatim, so react to a 403/404/422 as data. Auth/OAuth/setup/webhook '
    + 'paths are blocked at the proxy. Over an OAuth connection, API keys, OAuth clients, sign-in factors and passwords '
    + 'need the web login (403 errors.auth.oauth_credential_route_refused). '
    + 'A vault route that answers with a plaintext or a second factor (reveal, totp, file, browser-login) is refused '
    + '(403 errors.credential.passthrough_refused); credential metadata stays readable. '
    + 'The set-password link of an access email or reset link (`resetUrl`) is withheld; a person hands one over from Admin -> Users. '
    + 'Prefer named tools when one exists - they are more ergonomic.',
  inputSchema: z.object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().min(1).max(500)
      .describe('E.g. "/projects/<uuid>/milestones", no query string.'),
    query: boundedRecord(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string()).max(200)]), 100).optional(),
    body: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown()), z.string(), z.number(), z.boolean()]).optional()
      .describe('A real object/array, not a string.'),
  }).shape,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
};

export function makeApiCallHandler(client: OrbotoClient) {
  return async (input: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    path: string;
    query?: Record<string, string | number | boolean | string[]>;
    body?: unknown;
  }, extra?: unknown): Promise<CallToolResult> => {
    if (isVaultPlaintextPath(input.path)) {
      return { isError: true, content: [{ type: 'text', text: VAULT_PASSTHROUGH_REFUSAL }] };
    }
    let body = input.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { /* pass through */ }
    }
    const answered = await client.post<ProxyEnvelope>('/system/api-proxy', {
      method: input.method,
      path: input.path,
      ...(input.query ? { query: input.query } : {}),
      ...(body !== undefined ? { body } : {}),
    }, { instanceToken: mcpInstanceToken(undefined, extra as { sessionId?: string } | undefined) });
    const envelope = withheldLinks(answered, input.method, input.path);

    const bodyText = envelope.encoding === 'json'
      ? printableJson(envelope.body, 1)
      : String(envelope.body ?? '');
    const truncNote = envelope.truncated ? ' (body truncated by the proxy cap)' : '';
    const okNote = envelope.status >= 400
      ? ' - the API rejected the inner request; read the body for why (403 = missing permission).'
      : '';
    return {
      content: [{
        type: 'text',
        text: `HTTP ${envelope.status} ${envelope.matchedRoute}${truncNote}${okNote}\n${bodyText}`,
      }],
      structuredContent: envelope as unknown as Record<string, unknown>,
    };
  };
}
