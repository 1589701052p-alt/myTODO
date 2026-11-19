import { createApp } from './app'
import { CommandService } from './command-service'
import { SQLiteStore } from './sqlite-store'

const store = new SQLiteStore(process.env.WORKBENCH_DB_PATH)
const service = new CommandService(store)
const app = createApp({ store, service })

try {
  await app.listen({ host: '127.0.0.1', port: 3210 })
} catch (error) {
  app.log.error(error)
  process.exitCode = 1
}

const shutdown = (): void => {
  void app.close().then(
    () => process.exit(0),
    (error: unknown) => {
      app.log.error(error)
      process.exit(1)
    },
  )
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
