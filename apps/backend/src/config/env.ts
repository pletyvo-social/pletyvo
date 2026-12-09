import { z } from 'zod';
import { LOCALES } from '../i18n/locales.js';

const duration = z
  .string()
  .regex(/^\d+(ms|s|m|h|d)$/, 'expected a duration such as 15m, 7d or 30d');

/** An absolute URL with no path, query or trailing slash: `https://example.org`. */
const origin = z
  .url({ protocol: /^https?$/ })
  .refine((value) => new URL(value).origin === value, {
    message:
      'expected an origin such as https://example.org (no path or trailing slash)',
  });

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),

    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),

    INSTANCE_DOMAIN: z
      .string()
      .regex(
        /^[a-z0-9.-]+(:\d{1,5})?$/,
        'expected a lowercase host, optionally with a port: example.org',
      ),
    INSTANCE_URL: origin,
    INSTANCE_NAME: z.string().trim().min(1).max(100),

    JWT_ACCESS_KEY: z
      .string()
      .refine((value) => Buffer.byteLength(value, 'utf8') >= 32, {
        message:
          'must be at least 32 bytes: generate one with `openssl rand -base64 32`',
      }),
    ACCESS_TOKEN_TTL: duration.default('15m'),
    REFRESH_TOKEN_TTL: duration.default('7d'),
    REFRESH_FAMILY_TTL: duration.default('30d'),

    FRONTEND_ORIGIN: origin,
    MEDIA_DIR: z.string().min(1).default('./var/media'),
    DEFAULT_LOCALE: z.enum(LOCALES).default('uk'),
  })
  .superRefine((env, ctx) => {
    const url = new URL(env.INSTANCE_URL);
    if (url.host !== env.INSTANCE_DOMAIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['INSTANCE_URL'],
        message: `host "${url.host}" must match INSTANCE_DOMAIN "${env.INSTANCE_DOMAIN}"`,
      });
    }
    if (env.NODE_ENV === 'production' && url.protocol !== 'https:') {
      ctx.addIssue({
        code: 'custom',
        path: ['INSTANCE_URL'],
        message: 'must use https in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

/**
 * `ConfigModule.forRoot({ validate })`: parses the environment and returns the
 * typed values `ConfigService` serves. Throws one error listing every problem,
 * so the app stops at startup instead of failing on the first request.
 */
export function validateEnv(config: Record<string, unknown>): Env {
  // An empty value in .env (`JWT_ACCESS_KEY=`) counts as missing, so defaults apply.
  const input = Object.fromEntries(
    Object.entries(config).filter(([, value]) => value !== ''),
  );
  const result = envSchema.safeParse(input);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const key = issue.path.join('.');
    const missing = issue.code === 'invalid_type' && input[key] === undefined;
    return `  ${key}: ${missing ? 'is required' : issue.message}`;
  });
  throw new Error(
    `Invalid environment configuration (see .env.example):\n${lines.join('\n')}`,
  );
}
