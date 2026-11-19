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
    command: 'npm run build && npm start',
    url: `${workbenchBaseUrl}/api/health`,
    env: { WORKBENCH_DB_PATH: e2eDatabasePath },
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
