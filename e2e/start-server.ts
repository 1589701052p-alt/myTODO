import { resetE2EDatabase } from './reset-database'

// This entry is used only by Playwright. Reset completes before the real
// server module opens SQLite or starts listening for browser requests.
resetE2EDatabase()
await import('../src/server/index')
