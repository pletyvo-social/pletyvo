import { defineConfig } from 'vitest/config';

// Unit tests beside the code (`*.test.ts`), in Node: WebCrypto and streams
// are the same globals a browser has.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
