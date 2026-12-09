import { QueryFailedError } from 'typeorm';
import { z } from 'zod';

const uniqueViolation = z.object({
  code: z.literal('23505'),
  constraint: z.string().optional(),
});

/** PostgreSQL's unique_violation, optionally on one of the named constraints or indexes. */
export function isUniqueViolation(
  error: unknown,
  ...constraints: string[]
): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const parsed = uniqueViolation.safeParse(error.driverError);
  if (!parsed.success) return false;
  return (
    constraints.length === 0 ||
    (parsed.data.constraint !== undefined &&
      constraints.includes(parsed.data.constraint))
  );
}
