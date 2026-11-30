import { defineConfig } from 'vitest/config'

/** End-to-end tests: launch the built app (`npm run test:e2e` builds it first). */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['e2e/**/*.e2e.test.ts'],
    testTimeout: 60_000,
    fileParallelism: false
  }
})
