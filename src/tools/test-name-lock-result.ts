import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { OrbotoApiError } from '../orboto-client.js';

/** ORB-3455 - the test-name lock: an open ticket already names the failing test this create names. */
export function testNameLockResult(err: unknown): CallToolResult | null {
  if (!(err instanceof OrbotoApiError) || err.status !== 409) return null;
  let parsed: { errorKey?: string; testName?: string; lockedBy?: { id: string; ticketKey: string | null; title: string; statusName: string | null; webUrl: string } } = {};
  try { parsed = JSON.parse(err.body) as typeof parsed; } catch { /* non-JSON body */ }
  if (parsed.errorKey !== 'errors.tickets.test_name_locked' || !parsed.lockedBy) return null;
  const held = parsed.lockedBy;
  const ref = held.ticketKey ?? held.id;
  const text =
    `⛔ Ticket create BLOCKED - the open ticket [${ref}] "${held.title}" (${held.statusName ?? 'open'}) already names the failing test ${parsed.testName}.\n` +
    `Comment on [${ref}] or work it instead (orboto_comment). Only for separate work on the same test, retry orboto_create_ticket with allowDuplicate: true AND a duplicateJustification (audited).`;
  return {
    content: [{ type: 'text', text }],
    structuredContent: { testNameLocked: true, testName: parsed.testName ?? null, lockedBy: { ticketKey: held.ticketKey, title: held.title, statusName: held.statusName, webUrl: held.webUrl } },
    isError: true,
  };
}
