/**
 * ORB-3399 - the ticket type enum the MCP tools put on the wire mirrors TicketTypeEnum of @orboto/shared-schema (decision included), and `requiredTypes` mirrors WorkTicketTypeEnum
 * (decision never a spec type). The package cannot import shared-schema, so the test reads its source.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ProjectSpecSettingsSchema, TicketTypeSchema, WorkTicketTypeSchema } from './spec-schemas.js';
import { createTicketToolConfig, updateTicketToolConfig } from './ticket-writes.js';
import { bulkCreateTicketsToolConfig } from './bulk-create.js';
import { bulkPatchTicketsToolConfig } from './bulk-writes.js';

const normalize = readFileSync(new URL('../../../../packages/shared-schema/src/normalize.ts', import.meta.url), 'utf8');

function sharedTypes(): string[] {
  const match = /export const TicketTypeEnum = z\.enum\(\[([^\]]*)\]\)/.exec(normalize);
  if (!match) throw new Error('TicketTypeEnum not found in normalize.ts');
  return match[1].split(',').map((part) => part.trim().replace(/^'|'$/g, '')).filter(Boolean);
}

const sorted = (values: readonly string[]) => [...values].sort();

type Unwrappable = { unwrap: () => z.ZodType };
const peel = (node: z.ZodType): z.ZodType => {
  let inner = node;
  while (!(inner instanceof z.ZodObject) && !(inner instanceof z.ZodArray) && !(inner instanceof z.ZodEnum)) inner = (inner as unknown as Unwrappable).unwrap();
  return inner instanceof z.ZodArray ? peel(inner.element as z.ZodType) : inner;
};

/** The options of the enum at `path` in a tool's input shape (optional, array and object layers peeled). */
function typeOptions(shape: Record<string, z.ZodType>, path: string[]): string[] {
  let node: z.ZodType = z.object(shape);
  for (const key of path) node = (peel(node) as z.ZodObject).shape[key] as z.ZodType;
  return [...(peel(node) as z.ZodEnum).options] as string[];
}

describe('ORB-3399 - ticket type mirrors', () => {
  it('TicketTypeSchema carries exactly the shared TicketTypeEnum values, decision included', () => {
    expect(sorted(TicketTypeSchema.options)).toEqual(sorted(sharedTypes()));
    expect(TicketTypeSchema.options).toContain('decision');
  });

  it('WorkTicketTypeSchema is the shared enum without decision and test, and requiredTypes refuses both (ORB-3556)', () => {
    expect(normalize).toContain("export const WorkTicketTypeEnum = TicketTypeEnum.exclude(['decision', 'test']);");
    expect(sorted(WorkTicketTypeSchema.options)).toEqual(sorted(sharedTypes().filter((type) => type !== 'decision' && type !== 'test')));
    expect(ProjectSpecSettingsSchema.safeParse({ requiredTypes: ['decision'] }).success).toBe(false);
    expect(ProjectSpecSettingsSchema.safeParse({ requiredTypes: ['test'] }).success).toBe(false);
    expect(TicketTypeSchema.options).toContain('test');
  });

  it('the four tools that write a type accept decision', () => {
    const shared = sorted(sharedTypes());
    expect(sorted(typeOptions(createTicketToolConfig.inputSchema, ['type']))).toEqual(shared);
    expect(sorted(typeOptions(updateTicketToolConfig.inputSchema, ['patch', 'type']))).toEqual(shared);
    expect(sorted(typeOptions(bulkPatchTicketsToolConfig.inputSchema, ['patch', 'type']))).toEqual(shared);
    expect(sorted(typeOptions(bulkCreateTicketsToolConfig.inputSchema, ['tickets', 'type']))).toEqual(shared);
  });
});
