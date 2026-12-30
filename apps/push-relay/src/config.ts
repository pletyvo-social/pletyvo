import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';

/** An address with no path and no trailing slash: `https://example.org`. */
const origin = z
  .string()
  .refine(
    (value) =>
      /^https?:/.test(value) &&
      URL.canParse(value) &&
      new URL(value).origin === value,
    'expected an origin such as https://push.example.org (no path or trailing slash)',
  );

const appleId = z
  .string()
  .regex(/^[A-Z0-9]{10}$/, 'expected 10 capital letters and digits');

/** The text of Apple's .p8 file, as a key. */
const appleKey = z.string().transform((text, ctx) => {
  try {
    // On one line, as an .env file has it, with `\n` for its line breaks.
    const key = createPrivateKey(text.replaceAll('\\n', '\n'));
    if (key.asymmetricKeyDetails?.namedCurve === 'prime256v1') return key;
  } catch {
    // Not a key: the message below says so, without the text.
  }
  ctx.addIssue({
    code: 'custom',
    message: 'expected the text of the .p8 file from Apple',
  });
  return z.NEVER;
});

const configSchema = z.object({
  // Where phones and servers reach the relay. Servers sign their pushes for
  // this address, so it has to be the one they use, not the proxy's inside.
  PUBLIC_URL: origin,
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  // Seals the addresses the relay gives: `openssl rand -base64 32`. With
  // another one, every address given before stops working.
  RELAY_KEY: z
    .string()
    .regex(
      /^[A-Za-z0-9+/]{43}=$/,
      'expected 32 bytes in base64 (openssl rand -base64 32)',
    )
    .transform((value) => Buffer.from(value, 'base64')),

  // A key for Apple's push service from the app's developer account
  // (Certificates, Identifiers & Profiles, Keys), its id and the team's.
  APNS_KEY: appleKey,
  APNS_KEY_ID: appleId,
  APNS_TEAM_ID: appleId,
  // The app's identifier.
  APNS_TOPIC: z.string().default('social.pletyvo.app'),
  // For tests only: stands in for both of Apple's hosts.
  APNS_URL: origin.optional(),
});
export type Config = z.infer<typeof configSchema>;

/**
 * The settings in `env`. Throws one error that names every setting the relay
 * can't start with, and prints none of their values: two are secrets.
 */
export function configFrom(env: NodeJS.ProcessEnv): Config {
  // Set to nothing (`PORT=`) counts as not set.
  const given = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== ''),
  );
  const result = configSchema.safeParse(given);
  if (result.success) return result.data;
  const lines = result.error.issues.map(({ path, message }) => {
    const name = String(path[0]);
    return `  ${name}: ${given[name] === undefined ? 'is required' : message}`;
  });
  throw new Error(`Invalid settings (see .env.example):\n${lines.join('\n')}`);
}
