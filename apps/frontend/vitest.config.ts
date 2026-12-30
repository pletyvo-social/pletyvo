import { defineConfig } from 'vitest/config'
import { emojiData } from './emoji-data.ts'

// Dates render in the machine's time zone: pin it before the workers start.
process.env.TZ = 'UTC'

// Unit tests beside the code (`*.test.ts`), in jsdom, without the app's Vite
// plugins but the emoji lists' (emoji-data.ts).
export default defineConfig({
  plugins: [emojiData()],
  test: {
    environment: 'jsdom',
    // The browser, as main.tsx hands it in first.
    setupFiles: ['src/platform.ts'],
    include: ['src/**/*.test.ts'],
  },
})
