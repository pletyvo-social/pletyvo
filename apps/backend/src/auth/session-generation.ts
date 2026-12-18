import { z } from 'zod';

/**
 * A token's `gen` claim: the account's `sessionGeneration` it was issued
 * under. Tokens from before there was one carry none, which counts as 0.
 */
const generationClaimSchema = z.object({
  gen: z.number().int().nonnegative().default(0),
});

/** The claims a token is issued with: its account's session generation. */
export function generationClaims(user: { sessionGeneration: number }): {
  gen: number;
} {
  return { gen: user.sessionGeneration };
}

/**
 * Whether claims were issued under the account's current generation: a
 * block or a ban raises it, and ends every token issued before.
 */
export function isCurrentGeneration(
  claims: unknown,
  user: { sessionGeneration: number },
): boolean {
  const parsed = generationClaimSchema.safeParse(claims ?? {});
  return parsed.success && parsed.data.gen === user.sessionGeneration;
}
