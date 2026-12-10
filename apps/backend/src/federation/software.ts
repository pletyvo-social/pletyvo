import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const packageSchema = z.object({ version: z.string().min(1) });

/**
 * What this server runs, as NodeInfo and the User-Agent of its requests
 * name it. The version is package.json's, beside src/ and dist/ alike.
 */
export const SOFTWARE = {
  name: 'pletyvo',
  version: packageSchema.parse(
    JSON.parse(
      readFileSync(join(import.meta.dirname, '../../package.json'), 'utf8'),
    ),
  ).version,
  repository: 'https://github.com/pletyvo-social/pletyvo',
} as const;
