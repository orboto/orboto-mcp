/** ORB-2168, ORB-3402 - the answer of a comment write as the MCP tools read it, and the lines they print from it. */

/** ORB-3402 - mirror of `DecisionAnswerSchema` in @orboto/shared-schema, pinned by the drift test in ticket-writes.test.ts. */
export interface DecisionAnswer {
  outcome: string;
  message?: string;
}

export interface CommentResponse {
  id: string;
  content: string;
  isInternal: boolean;
  createdAt: string;
  mentions?: Array<{ userId: string; fullName: string | null; email: string }>;
  unresolvedMentions?: Array<{ token: string; reference: string; reason: string }>;
  decisionAnswer?: DecisionAnswer;
}

/** ORB-2168 - the "who did this reach" line of a comment write. */
export function mentionLine(created: CommentResponse): string | null {
  const resolved = created.mentions ?? [];
  const unresolved = created.unresolvedMentions ?? [];
  if (resolved.length === 0 && unresolved.length === 0) return null;
  const parts: string[] = [];
  if (resolved.length > 0) parts.push(`notified ${resolved.map((m) => m.fullName ?? m.email).join(', ')}`);
  if (unresolved.length > 0) parts.push(`UNRESOLVED ${unresolved.map((m) => `${m.token} (${m.reason})`).join(', ')}`);
  return `Mentions: ${parts.join(' · ')}`;
}
