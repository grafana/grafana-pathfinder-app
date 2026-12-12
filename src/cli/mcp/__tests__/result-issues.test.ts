import { z } from 'zod';

import { outcomeFromZodError } from '../../contracts/outcome';
import type { CommandSpec } from '../../contracts/spec';
import { sanitizeOutcomeForMcp } from '../tools/result';

const spec = {
  name: 'add-block',
  schema: z.object({ a: z.string().min(1), b: z.string().min(1) }),
} as unknown as CommandSpec;
const zodOutcome = (input: Record<string, unknown>) => {
  const parsed = spec.schema.safeParse(input);
  if (parsed.success) {
    throw new Error('expected a parse failure');
  }
  return outcomeFromZodError(spec, parsed.error, input);
};

describe('sanitizeOutcomeForMcp on Zod-sourced validation errors', () => {
  it('keeps a single issue as it is and groups it with its dotted path', () => {
    const result = sanitizeOutcomeForMcp(zodOutcome({ a: '', b: 'x' })) as Record<string, any>;
    expect(result.code).toBe('SCHEMA_VALIDATION');
    expect(result.data.issues).toEqual([expect.objectContaining({ locations: [{ path: 'a' }] })]);
  });

  it('cuts a one-line multi-issue message to its header and groups equal issues', () => {
    const outcome = zodOutcome({ a: '', b: '' });
    expect(outcome.message).toContain('2 problems');
    const result = sanitizeOutcomeForMcp(outcome) as Record<string, any>;
    expect(result.message).toBe('add-block: 2 problems');
    expect(result.data.issues).toHaveLength(1);
    expect(result.data.issues[0].locations).toEqual([{ path: 'a' }, { path: 'b' }]);
  });

  it('groups the Zod-sourced failures inside batch errors', () => {
    const failure = zodOutcome({ a: '', b: '' });
    const result = sanitizeOutcomeForMcp({
      ...failure,
      data: { index: 0, operation: 'add-block', errors: [{ index: 0, operation: 'add-block', ...failure }] },
    }) as Record<string, any>;
    expect(result.message).toBe('add-block: 2 problems');
    expect(result.data.errors[0].message).toBe('add-block: 2 problems');
    expect(result.data.errors[0].data.issues[0].locations).toHaveLength(2);
  });
});
