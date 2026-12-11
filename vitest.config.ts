import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
    setupFiles: ['./tests/setup.ts'],
    // 86 files run as isolated workers; under that load a few full-App jsdom
    // tests exceed the default 5 s per-test budget (the test itself times out,
    // not its assertions). Patience only — no assertion changes.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
})
