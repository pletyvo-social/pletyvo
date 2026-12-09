import { registerAs } from '@nestjs/config';
import { dbEnvSchema } from '../config/env.schema.js';
import { parseEnv } from '../config/validate-env.js';

/**
 * The `database` config namespace (`DB_*`, validated). In the app:
 * `ConfigModule.forFeature(databaseConfig)` and
 * `@Inject(databaseConfig.KEY) db: ConfigType<typeof databaseConfig>`.
 * Outside it (TypeORM CLI, test setup): `databaseConfig()`.
 */
export const databaseConfig = registerAs('database', () =>
  parseEnv(dbEnvSchema, process.env),
);
