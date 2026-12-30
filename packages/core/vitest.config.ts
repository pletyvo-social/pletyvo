import { defineConfig } from 'vitest/config'

// Dates render in the machine's time zone: pin it before the workers start.
process.env.TZ = 'UTC'

// Unit tests beside the code (`*.test.ts`). jsdom only renders the hooks:
// the device is a test's own (src/test/setup.ts).
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
  },
})
