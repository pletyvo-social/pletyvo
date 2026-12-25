import { z } from 'zod';

/** What the web app needs to know about the instance before anyone signs in. */
export const instanceSchema = z
  .object({
    name: z.string().describe('INSTANCE_NAME.'),
    domain: z
      .string()
      .describe(
        'INSTANCE_DOMAIN: the part after the second `@` in handles (`@name@domain`).',
      ),
    registrationOpen: z
      .boolean()
      .describe(
        'Whether new accounts can sign up (ALLOW_NEW_USERS). When false, show that instead of the sign-up form.',
      ),
    captcha: z
      .object({
        provider: z.literal('hcaptcha'),
        siteKey: z.string().describe('For the hCaptcha widget.'),
      })
      .nullable()
      .describe(
        'Set when sign-up and sign-in need a `captchaToken` from this widget; null when they need none.',
      ),
    video: z
      .object({
        maxBytes: z.int().describe('VIDEO_MAX_MB, in bytes.'),
        maxSeconds: z.number().describe('VIDEO_MAX_DURATION, in seconds.'),
      })
      .describe('The largest and the longest video a post takes.'),
    push: z
      .object({
        publicKey: z
          .string()
          .describe(
            "The server's VAPID public key (base64url): `applicationServerKey` for `pushManager.subscribe()`.",
          ),
      })
      .nullable()
      .describe(
        'Set when the server can push notifications to closed browsers; null when push is off.',
      ),
  })
  .meta({ id: 'Instance' });
export type Instance = z.infer<typeof instanceSchema>;
