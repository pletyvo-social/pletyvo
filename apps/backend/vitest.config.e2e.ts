import { defineConfig } from 'vitest/config';

// Tests that need PostgreSQL (`pnpm db:up`): HTTP e2e tests in test/ and
// database tests beside the code (*.db-spec.ts). Each file gets a fresh,
// migrated database: see test/support/.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts', 'src/**/*.db-spec.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    setupFiles: ['test/support/setup-database.ts'],
    // An app starting (its queue workers, the backfill read at startup)
    // or closing in a hook, while other files run beside it.
    hookTimeout: 30_000,
  },
});
