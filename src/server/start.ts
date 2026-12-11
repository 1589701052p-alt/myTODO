import { spawn } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { createApp } from './app'
import { CommandService } from './command-service'
import { SQLiteStore } from './sqlite-store'

export interface StartOptions {
  env: NodeJS.ProcessEnv
  cwd: string
  log?: (line: string) => void
  openUrl?: (url: string) => void
}

export interface RunningServer {
  app: FastifyInstance
  url: string
  port: number
  requestedPort: number
  stop: () => Promise<void>
}

function isAddressInUse(error: unknown): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === 'EADDRINUSE'
}

function openInDefaultBrowser(url: string): void {
  if (process.platform !== 'win32') return
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref()
}

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const { env, cwd } = options
  const requestedPort = Number(env.WORKBENCH_PORT ?? 3210)
  const portable = env.WORKBENCH_PORTABLE === '1'
  const store = new SQLiteStore(env.WORKBENCH_DB_PATH)
  const service = new CommandService(store)
  const app = createApp({
    store,
    service,
    webRoot: resolve(cwd, env.WORKBENCH_WEB_ROOT || 'dist/web'),
  })

  try {
    try {
      await app.listen({ host: '127.0.0.1', port: requestedPort })
    } catch (error) {
      if (!portable || !isAddressInUse(error)) throw error
      await app.listen({ host: '127.0.0.1', port: 0 })
    }
  } catch (error) {
    await app.close().catch(() => undefined)
    store.close()
    // The thin entry keeps its previous `app.log.error` failure reporting
    // without widening StartOptions with an app factory or a logger.
    if (error instanceof Error) Object.defineProperty(error, 'app', { value: app })
    throw error
  }

  const address = app.server.address()
  const port = address !== null && typeof address === 'object' ? address.port : requestedPort
  const url = `http://127.0.0.1:${port}`
  const pidFile = join(cwd, 'runtime.pid')
  const urlFile = join(cwd, 'runtime.url')

  if (portable) {
    options.log?.(`WORKBENCH_READY ${JSON.stringify({ url, pid: process.pid })}`)
    writeFileSync(pidFile, String(process.pid))
    writeFileSync(urlFile, url)
  }
  if (env.WORKBENCH_OPEN_BROWSER === '1') {
    (options.openUrl ?? openInDefaultBrowser)(url)
  }

  return {
    app,
    url,
    port,
    requestedPort,
    stop: async () => {
      await app.close()
      store.close()
      if (portable) {
        rmSync(pidFile, { force: true })
        rmSync(urlFile, { force: true })
      }
    },
  }
}
