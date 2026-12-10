import { defineConfig } from 'vitest/config'

// Unit tests beside the code (`*.test.ts`), in jsdom, without the app's Vite plugins.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
  },
})
