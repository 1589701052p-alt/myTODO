import { defineConfig } from '@playwright/test'
import { e2eDatabasePath, workbenchBaseUrl } from './e2e/fixtures'

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: workbenchBaseUrl,
    channel: 'chrome',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build && tsx e2e/start-server.ts',
    url: `${workbenchBaseUrl}/api/health`,
    env: { WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath, WORKBENCH_PORT: new URL(workbenchBaseUrl).port },
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
