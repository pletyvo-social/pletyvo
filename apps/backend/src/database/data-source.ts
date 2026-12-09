import { DataSource } from 'typeorm';
import { dataSourceOptions } from './data-source-options.js';
import { databaseConfig } from './database.config.js';

// Used only by the TypeORM CLI (`pnpm typeorm ...`), which loads the compiled
// dist/database/data-source.js (.env through `node --env-file`). Entities are
// listed for `migration:generate`, which compares them with the database.
export default new DataSource({
  ...dataSourceOptions(databaseConfig()),
  entities: [`${import.meta.dirname}/../**/*.entity.js`],
});
