import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { startServer, type RunningServer } from './start'

const env = process.env
const cwd = process.cwd()
const pidFile = join(cwd, 'runtime.pid')
const urlFile = join(cwd, 'runtime.url')

if (env.WORKBENCH_PORTABLE === '1') {
  process.on('exit', () => {
    // A failed second start must not erase the live instance's runtime files.
    try {
      if (readFileSync(pidFile, 'utf8').trim() !== String(process.pid)) return
    } catch {
      return
    }
    rmSync(pidFile, { force: true })
    rmSync(urlFile, { force: true })
  })
}

let running: RunningServer | undefined
try {
  running = await startServer({
    env,
    cwd,
    log: (line) => process.stdout.write(`${line}\n`),
  })
} catch (error) {
  const app = (error as Error & { app?: FastifyInstance } | null)?.app
  if (app) app.log.error(error)
  else console.error(error)
  process.exitCode = 1
}

const shutdown = (): void => {
  void (running?.stop() ?? Promise.resolve()).then(
    () => process.exit(0),
    (error: unknown) => {
      if (running) running.app.log.error(error)
      else console.error(error)
      process.exit(1)
    },
  )
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
