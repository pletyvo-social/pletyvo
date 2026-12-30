import { z } from 'zod';

/** The phone app's refresh token, as `AppTokens` gives it. */
export const appRefreshTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/)
  .describe('The refresh token the last answer gave.');

export const appRefreshSchema = z.object({
  refreshToken: appRefreshTokenSchema,
  attempt: z
    .string()
    .regex(/^[A-Za-z0-9_-]{22,43}$/)
    .describe(
      'A random number the app makes up for this refresh: 16 to 32 bytes, in base64url. When no answer comes, it asks again with the same one.',
    ),
});
export type AppRefreshInput = z.infer<typeof appRefreshSchema>;

export const appLogoutSchema = z.object({
  refreshToken: appRefreshTokenSchema,
});
export type AppLogoutInput = z.infer<typeof appLogoutSchema>;
