import { z } from 'zod';

const UNITS = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
} as const;
const PATTERN = /^(\d+)(ms|s|m|h|d)$/;

/** `15m`, `7d`, `250ms`: what the TTL variables take. */
export const durationSchema = z
  .string()
  .regex(PATTERN, 'expected a duration such as 15m, 7d or 30d');

const durationMsSchema = durationSchema.transform((value) => {
  const [, amount, unit] = PATTERN.exec(value) ?? [];
  return Number(amount) * UNITS[unit as keyof typeof UNITS];
});

/** `'15m'` → 900000. Throws a ZodError for anything `durationSchema` refuses. */
export function durationMs(value: string): number {
  return durationMsSchema.parse(value);
}
