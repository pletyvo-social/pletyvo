import { defineConfig } from 'vitest/config'

// Unit tests beside the code (`*.test.ts`).
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
})
