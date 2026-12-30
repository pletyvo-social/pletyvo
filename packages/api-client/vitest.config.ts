import { defineConfig } from 'vitest/config'

// Unit tests beside the code (`*.test.ts`), without a browser: src/test/device.ts stands in for the device.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
  },
})
