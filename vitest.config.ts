import process from 'node:process'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // Many suites install and remove real workspaces. Bound parallel disk
  // traffic on shared runners while retaining the concurrency tests inside each suite.
  test: process.env.CI
    ? { maxWorkers: 2, testTimeout: 20000, hookTimeout: 30000 }
    : {},
})
