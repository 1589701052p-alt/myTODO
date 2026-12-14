import { spawn } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { createApp } from './app'
import { CommandService } from './command-service'
import type { Liveness } from './liveness'
import { SQLiteStore } from './sqlite-store'

export interface StartOptions {
  env: NodeJS.ProcessEnv
  cwd: string
  log?: (line: string) => void
  openUrl?: (url: string) => void
  /** Portable package only: the server quits when the last window closes. */
  liveness?: Liveness
}

export interface RunningServer {
  app: FastifyInstance
  url: string
  port: number
  requestedPort: number
  stop: () => Promise<void>
}

interface PortableClaim {
  key: string
  pidFile: string
  urlFile: string
  url?: string
}

/** Canonical directories with a live server claimed by THIS process. */
const livePortableDirectories = new Set<string>()

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null
    && 'code' in error && error.code === code
}

function isAddressInUse(error: unknown): boolean {
  return hasCode(error, 'EADDRINUSE')
}

function isAlivePid(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but we may not signal it.
    return hasCode(error, 'EPERM')
  }
}

function canonicalDirectory(cwd: string): string {
  const absolute = resolve(cwd)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

function readTrimmed(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8').trim()
  } catch {
    return undefined
  }
}

function recordedPid(text: string | undefined): number | undefined {
  if (text === undefined || !/^[1-9][0-9]*$/.test(text)) return undefined
  const pid = Number(text)
  return Number.isSafeInteger(pid) ? pid : undefined
}

function refuseInstance(pid: number): never {
  throw new Error(`检测到已有实例在运行（进程 ${pid}）。若它不是本程序，请删除 runtime.pid 后重试。`)
}

/** Only the claim owner may give the directory back. */
function releaseClaim(claim: PortableClaim): void {
  livePortableDirectories.delete(claim.key)
  if (readTrimmed(claim.pidFile) !== String(process.pid)) return
  rmSync(claim.pidFile, { force: true })
  if (claim.url !== undefined && readTrimmed(claim.urlFile) === claim.url) {
    rmSync(claim.urlFile, { force: true })
  }
}

/**
 * Atomically claim the portable directory BEFORE the store, the app and the
 * listener exist: `runtime.pid` created with 'wx' is the single-writer lock.
 * A live recorded pid (or a live in-process claim) refuses without touching
 * any file; dead / unparsable / own-pid-without-a-live-claim records are stale.
 * Retries are bounded: only a CHANGING stale record keeps the loop going.
 */
function claimPortableDirectory(cwd: string): PortableClaim {
  const key = canonicalDirectory(cwd)
  const pidFile = join(cwd, 'runtime.pid')
  const urlFile = join(cwd, 'runtime.url')
  const claim: PortableClaim = { key, pidFile, urlFile }
  if (livePortableDirectories.has(key)) {
    refuseInstance(recordedPid(readTrimmed(pidFile)) ?? process.pid)
  }
  let previousStaleRecord: string | undefined
  for (;;) {
    try {
      writeFileSync(pidFile, String(process.pid), { flag: 'wx' })
      livePortableDirectories.add(key)
      return claim
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error
    }
    const recorded = readTrimmed(pidFile) ?? ''
    const pid = recordedPid(recorded)
    // Two starts from this same process are distinguishable only by the registry.
    if (livePortableDirectories.has(key)) refuseInstance(pid ?? process.pid)
    if (pid !== undefined && pid !== process.pid && isAlivePid(pid)) refuseInstance(pid)
    if (previousStaleRecord !== undefined && previousStaleRecord === recorded) {
      throw new Error(`无法取得便携目录的启动权：runtime.pid 持续指向陈旧记录 ${JSON.stringify(recorded)}。`)
    }
    previousStaleRecord = recorded
    // A concurrent claim may have replaced the stale file; never delete it.
    if (readTrimmed(pidFile) !== recorded) continue
    rmSync(pidFile, { force: true })
    rmSync(urlFile, { force: true })
  }
}

function requestedPort(env: NodeJS.ProcessEnv): number {
  const raw = env.WORKBENCH_PORT
  if (raw === undefined) return 3210
  if (!/^[0-9]+$/.test(raw) || Number(raw) > 65535) {
    throw new Error(`WORKBENCH_PORT 必须是 0..65535 的整数，收到 ${JSON.stringify(raw)}。`)
  }
  return Number(raw)
}

function openInDefaultBrowser(url: string): void {
  if (process.platform !== 'win32') return
  const child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' })
  // An async spawn failure must not become an unhandled 'error' event.
  child.on('error', () => undefined)
  child.unref()
}

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const { env, cwd, liveness } = options
  const requested = requestedPort(env)
  const portable = env.WORKBENCH_PORTABLE === '1'
  const claim = portable ? claimPortableDirectory(cwd) : undefined
  try {
    const store = new SQLiteStore(env.WORKBENCH_DB_PATH)
    const service = new CommandService(store)
    const app = createApp({
      store,
      service,
      webRoot: resolve(cwd, env.WORKBENCH_WEB_ROOT || 'dist/web'),
      liveness,
    })

    try {
      try {
        await app.listen({ host: '127.0.0.1', port: requested })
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
    const port = address !== null && typeof address === 'object' ? address.port : requested
    const url = `http://127.0.0.1:${port}`

    if (claim) {
      options.log?.(`WORKBENCH_READY ${JSON.stringify({ url, pid: process.pid })}`)
      claim.url = url
      writeFileSync(claim.urlFile, url)
    }
    if (env.WORKBENCH_OPEN_BROWSER === '1') {
      (options.openUrl ?? openInDefaultBrowser)(url)
    }

    return {
      app,
      url,
      port,
      requestedPort: requested,
      stop: async () => {
        try {
          await app.close()
        } finally {
          store.close()
          if (claim) releaseClaim(claim)
        }
      },
    }
  } catch (error) {
    // A failed start must not leave our claim (or the winner's files) behind.
    if (claim) releaseClaim(claim)
    throw error
  }
}
