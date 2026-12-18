import { z } from 'zod';

export const TicketSpecStateSchema = z.enum(['none', 'needs_spec', 'in_spec', 'ready']);
export type TicketSpecState = z.infer<typeof TicketSpecStateSchema>;
/** ORB-2546 - mirror of TicketListSortSchema in @orboto/shared-schema (the MCP package does not depend on it; drift test in phase-b-tools.test.ts). */
export const TicketListSortSchema = z.enum(['updated', 'created']);
export type TicketListSort = z.infer<typeof TicketListSortSchema>;
/** ORB-3399, ORB-3556 - mirror of TicketTypeEnum in @orboto/shared-schema (drift test in ticket-type-drift.test.ts); a decision is a question to a person, a test a test case (only while the project's test management is on). */
export const TicketTypeSchema = z.enum(['task', 'bug', 'story', 'epic', 'decision', 'test']);
export type TicketType = z.infer<typeof TicketTypeSchema>;
/** Mirror of WorkTicketTypeEnum: the types `requiredTypes` takes, never `decision` or `test`. */
export const WorkTicketTypeSchema = z.enum(['epic', 'story', 'task', 'bug']);
export const ProjectSpecSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  requiredTypes: z.array(WorkTicketTypeSchema).max(20).optional(),
  releaseBy: z.enum(['agent', 'author']).optional(),
}).strict();
export type ProjectSpecSettings = z.infer<typeof ProjectSpecSettingsSchema>;

export function specGateFailure(body: string) {
  let failure: { errorKey?: string; errorParams?: Record<string, unknown> };
  try { failure = JSON.parse(body); } catch { return undefined; }
  if (failure?.errorKey === 'errors.tickets.decision_not_claimable') {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: 'This ticket is a decision: a question to a person, which no agent identity works on or holds as R or A. Leave it to the person who decides; the tickets that wait on it wake when it closes. Time spent on it is booked with a timer (orboto_timer_start), not a work session.' }],
      structuredContent: { ...failure, decision: true },
    };
  }
  if (!failure || !['errors.tickets.spec_not_ready', 'errors.tickets.epic_not_claimable'].includes(failure.errorKey ?? '')) return undefined;
  return {
    isError: true,
    content: [{ type: 'text' as const, text: failure.errorKey === 'errors.tickets.spec_not_ready'
      ? `Specification is ${failure.errorParams?.state ?? 'not ready'}. Complete and release the specification, or explicitly set override=true with a reason.`
      : 'Epics are task groups. Use the spec role to prepare child stories.' }],
    structuredContent: { ...failure, specGate: true },
  };
}

export function isAlreadyAssigned(body: string): boolean {
  try {
    const error = JSON.parse(body) as { errorKey?: string; error?: string };
    return error?.errorKey === 'errors.tickets.already_assigned' || (!error?.errorKey && error?.error?.trim().toLowerCase() === 'already assigned');
  } catch { return false; }
}
