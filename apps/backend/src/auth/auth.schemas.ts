import { z } from 'zod';
import { captchaTokenSchema } from '../captcha/captcha.guard.js';
import { LOCALES } from '../i18n/locales.js';
import { localNameSchema } from '../instance/local-name.js';

/**
 * Only documented here: with hCaptcha on, `CaptchaGuard` has already checked
 * the raw body; with it off, any value (empty, null, ...) is ignored, as the
 * description says, rather than refused.
 */
const captchaTokenField = captchaTokenSchema
  .optional()
  .catch(undefined)
  .describe(
    "hCaptcha's response token. Required when `GET /api/v1/instance` gives `captcha`; ignored otherwise.",
  );

/** Stored and compared in lower case (users_email_check). */
const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const registerSchema = z.object({
  email: emailSchema,
  // Up to 1024: PasswordHasher refuses anything over 4 KiB anyway.
  password: z.string().min(8).max(1024),
  username: localNameSchema.describe(
    '3 to 30 of a-z, 0-9 and _ (stored lowercase); some names are reserved.',
  ),
  locale: z
    .enum(LOCALES)
    .optional()
    .describe('The account language; the request language when left out.'),
  captchaToken: captchaTokenField,
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  // Not checked as an address: a malformed one is just not found.
  email: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(1024),
  captchaToken: captchaTokenField,
});
export type LoginInput = z.infer<typeof loginSchema>;

/** A refresh token family id, as TokenService makes them (base64url). */
export const familyIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/)
  .describe('A sign-in id from `GET /api/v1/auth/sessions`.');

/** A pending sign-up's id, as `POST /auth/register` gives it (base64url). */
const signupIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22}$/)
  .describe('The `signupId` of `POST /api/v1/auth/register`.');

export const verifySignupSchema = z.object({
  signupId: signupIdSchema,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/)
    .describe('The 6 digits the email gave.'),
});
export type VerifySignupInput = z.infer<typeof verifySignupSchema>;

export const resendSignupSchema = z.object({
  signupId: signupIdSchema,
  captchaToken: captchaTokenField,
});
export type ResendSignupInput = z.infer<typeof resendSignupSchema>;
