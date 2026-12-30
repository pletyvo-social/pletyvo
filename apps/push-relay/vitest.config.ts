import { defineConfig } from 'vitest/config';

// Tests beside the code (`*.test.ts`); src/test holds what stands in for a
// phone and for Apple.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
