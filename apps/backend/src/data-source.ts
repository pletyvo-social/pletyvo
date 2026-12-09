import { DataSource } from 'typeorm';

// Used only by the TypeORM CLI (`pnpm typeorm ...`), which loads the compiled
// dist/data-source.js. The app itself is configured in app.module.ts.
export default new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  entities: [`${import.meta.dirname}/**/*.entity.js`],
  migrations: [`${import.meta.dirname}/migrations/*.js`],
});
