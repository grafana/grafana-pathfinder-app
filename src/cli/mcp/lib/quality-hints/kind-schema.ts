import { z } from 'zod';

const KIND_VALUES = ['reference', 'teach', 'walkthrough'] as const;

/** Stateless validate and finalize take an optional `kind`; a session carries the one declared at creation. */
export const KindSchema = z
  .enum(KIND_VALUES)
  .optional()
  .describe(
    'OPTIONAL. The kind of guide this is (`guideShape.kinds`). Declared once at pathfinder_create_package; here it applies only to stateless mode.'
  );

/** `pathfinder_create_package` requires it: the MCP server registers the tool with this schema, the CLI `create` never sees it. */
export const RequiredKindSchema = z
  .enum(KIND_VALUES)
  .describe(
    'REQUIRED. The kind of guide this is (`guideShape.kinds`), decided before creating the package. Declared once; it cannot change later.'
  );
