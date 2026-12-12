import { defineConfig } from 'vitest/config'

// Dates render in the machine's time zone: pin it before the workers start.
process.env.TZ = 'UTC'

// Unit tests beside the code (`*.test.ts`), in jsdom, without the app's Vite plugins.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
  },
})
