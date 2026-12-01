import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['e2e/golden/**/*.spec.ts'],
    retry: 0,
    allowOnly: false,
    fileParallelism: false,
    maxConcurrency: 1,
    testTimeout: 90_000,
    hookTimeout: 60_000,
    passWithNoTests: false,
  },
})
