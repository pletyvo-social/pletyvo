import { z } from 'zod';

/** What one check found: `status` and whatever else the check reports. */
const indicatorsSchema = z.record(
  z.string(),
  z.looseObject({ status: z.literal('up') }),
);

/** Terminus's result when every check passed. */
export const healthSchema = z
  .object({
    status: z.literal('ok'),
    info: indicatorsSchema,
    error: indicatorsSchema.describe('Empty: nothing failed.'),
    details: indicatorsSchema,
  })
  .meta({ id: 'Health' });
export type Health = z.infer<typeof healthSchema>;
