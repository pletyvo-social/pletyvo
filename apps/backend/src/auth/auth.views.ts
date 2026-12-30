import { z } from 'zod';
import { LOCALES } from '../i18n/locales.js';

export const accessTokenSchema = z
  .object({
    accessToken: z
      .string()
      .describe(
        'JWT for `Authorization: Bearer`. Keep it in memory, not in storage.',
      ),
    expiresIn: z.number().int().describe('Seconds until it expires.'),
  })
  .describe(
    'The refresh token comes separately, in the HttpOnly refresh cookie.',
  )
  .meta({ id: 'AccessToken' });
export type AccessToken = z.infer<typeof accessTokenSchema>;

/** The phone app's tokens: it has no cookie for the refresh token. */
export const appTokensSchema = accessTokenSchema
  .extend({
    refreshToken: z
      .string()
      .describe(
        "Works once: `POST /api/v1/auth/app/refresh` trades it for the next one. Keep it in the system's secure storage.",
      ),
  })
  .meta({ id: 'AppTokens' });
export type AppTokens = z.infer<typeof appTokensSchema>;

/** A sign-up waiting for the code emailed to its address. */
export const pendingSignupSchema = z
  .object({
    signupId: z
      .string()
      .describe('For `register/verify` and `register/resend`.'),
    email: z.string().describe('Where the code went.'),
    codeExpiresAt: z
      .date()
      .describe('When the code stops working (10 minutes after it was sent).'),
    resendAvailableAt: z
      .date()
      .describe('From when `register/resend` sends another code.'),
    resendInSeconds: z
      .number()
      .int()
      .min(0)
      .describe(
        "Seconds from this answer until `register/resend` sends another code. Count them on the device: its clock may differ from the server's.",
      ),
  })
  .meta({ id: 'PendingSignup' });
export type PendingSignupView = z.infer<typeof pendingSignupSchema>;

/** The signed-in user's own account. The email is shown to them only. */
export const meSchema = z
  .object({
    id: z.uuid(),
    actorId: z.uuid(),
    username: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
    locale: z.enum(LOCALES),
    createdAt: z.date(),
  })
  .meta({ id: 'Me' });
export type Me = z.infer<typeof meSchema>;

/** A sign-in (refresh token family) on one device. */
export const sessionSchema = z
  .object({
    id: z.string(),
    createdAt: z.date(),
    lastUsedAt: z.date().describe('When its refresh token last rotated.'),
    expiresAt: z
      .date()
      .describe(
        'When it ends: in the web app, however often it refreshes; in the phone app, unless it refreshes before.',
      ),
    current: z
      .boolean()
      .describe(
        "Whether it's the sign-in of this request's refresh cookie. Never true for the phone app, which sends none.",
      ),
  })
  .meta({ id: 'Session' });
export type Session = z.infer<typeof sessionSchema>;

export const sessionListSchema = z
  .array(sessionSchema)
  .meta({ id: 'SessionList' });
