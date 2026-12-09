import type { z } from 'zod';
import { type Env, envSchema } from './env.schema.js';

/**
 * `ConfigModule.forRoot({ validate })`: parses the environment and returns the
 * typed values `ConfigService<Env, true>` serves. Throws one error listing
 * every problem, so the app stops at boot instead of failing on the first request.
 */
export function validateEnv(config: Record<string, unknown>): Env {
  return parseEnv(envSchema, config);
}

/**
 * Parses environment variables with one of the env.schema.ts schemas, for
 * entry points outside the app (TypeORM CLI, test setup): `dbEnvSchema`.
 */
export function parseEnv<T extends z.ZodType>(
  schema: T,
  config: Record<string, unknown>,
): z.output<T> {
  const result = schema.safeParse(config);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const key = issue.path.join('.');
    const missing =
      issue.code === 'invalid_type' &&
      (config[key] === undefined || config[key] === '');
    return `  ${key}: ${missing ? 'is required' : issue.message}`;
  });
  throw new Error(
    `Invalid environment configuration (see .env.example):\n${lines.join('\n')}`,
  );
}
