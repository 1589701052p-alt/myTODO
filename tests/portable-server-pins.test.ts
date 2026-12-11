import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from '../src/server/start'

const runningServers: RunningServer[] = []
const blockers: Server[] = []
const childProcesses: ChildProcess[] = []
const temporaryDirectories: string[] = []

async function makeDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'workbench-portable-'))
  temporaryDirectories.push(directory)
  return directory
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })
}

async function freePort(): Promise<number> {
  const server = createServer()
  await listen(server, 0)
  const address = server.address()
  const port = address !== null && typeof address === 'object' ? address.port : 0
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

async function occupy(port: number): Promise<void> {
  const server = createServer()
  await listen(server, port)
  blockers.push(server)
}

async function startOptions(env: NodeJS.ProcessEnv): Promise<{ env: NodeJS.ProcessEnv; cwd: string }> {
  const cwd = await makeDirectory()
  return { cwd, env: { WORKBENCH_DB_PATH: join(cwd, 'data', 'workbench.db'), ...env } }
}

interface Harness {
  running: RunningServer
  cwd: string
  logs: string[]
  openUrl: ReturnType<typeof vi.fn>
}

async function exitedChildPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
  childProcesses.push(child)
  const pid = child.pid
  if (pid === undefined) throw new Error('Could not spawn a child process')
  await new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve())
    child.once('error', reject)
  })
  return pid
}

async function start(env: NodeJS.ProcessEnv): Promise<Harness> {
  const options = await startOptions(env)
  const logs: string[] = []
  const openUrl = vi.fn()
  const running = await startServer({
    ...options,
    log: (line) => { logs.push(line) },
    openUrl,
  })
  runningServers.push(running)
  return { running, cwd: options.cwd, logs, openUrl }
}

afterEach(async () => {
  for (const running of runningServers.splice(0)) {
    await running.stop().catch(() => undefined)
  }
  await Promise.all(blockers.splice(0).map((server) =>
    new Promise<void>((resolve) => server.close(() => resolve())),
  ))
  for (const child of childProcesses.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('portable server mode', () => {
  it('listens on WORKBENCH_PORT and serves health without portable side effects', async () => {
    const port = await freePort()
    const { running, cwd, logs } = await start({ WORKBENCH_PORT: String(port) })

    expect(running.requestedPort).toBe(port)
    expect(running.port).toBe(port)
    const response = await fetch(`${running.url}/api/health`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(existsSync(join(cwd, 'runtime.pid'))).toBe(false)
    expect(existsSync(join(cwd, 'runtime.url'))).toBe(false)
    expect(logs.filter((line) => line.includes('WORKBENCH_READY'))).toEqual([])
  })

  it('rejects with EADDRINUSE when the requested port is busy and portable mode is off', async () => {
    const port = await freePort()
    await occupy(port)
    const options = await startOptions({ WORKBENCH_PORT: String(port) })

    await expect(startServer(options)).rejects.toHaveProperty('code', 'EADDRINUSE')
  })

  it('falls back to an OS-assigned free port when the requested port is busy in portable mode', async () => {
    const port = await freePort()
    await occupy(port)
    const { running, cwd, logs } = await start({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })

    expect(running.requestedPort).toBe(port)
    expect(running.port).not.toBe(port)
    expect(running.port).toBeGreaterThan(0)
    expect(running.url).not.toBe(`http://127.0.0.1:${port}`)
    const response = await fetch(`${running.url}/api/health`)
    expect(response.status).toBe(200)
    expect(logs).toHaveLength(1)
    expect(logs[0].startsWith('WORKBENCH_READY ')).toBe(true)
    const ready = JSON.parse(logs[0].slice('WORKBENCH_READY '.length)) as { url: string; pid: number }
    expect(ready.url).toBe(running.url)
    expect(new URL(ready.url).port).toBe(String(running.port))
    expect(new URL(ready.url).port).not.toBe(String(port))
    expect(ready.pid).toBe(process.pid)
    expect(readFileSync(join(cwd, 'runtime.pid'), 'utf8')).toBe(String(process.pid))
    expect(readFileSync(join(cwd, 'runtime.url'), 'utf8')).toBe(running.url)
  })

  it('prints exactly one WORKBENCH_READY line and writes runtime files in portable mode', async () => {
    const port = await freePort()
    const { running, cwd, logs } = await start({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })

    expect(logs).toHaveLength(1)
    expect(logs[0].startsWith('WORKBENCH_READY ')).toBe(true)
    const ready = JSON.parse(logs[0].slice('WORKBENCH_READY '.length)) as { url: string; pid: number }
    expect(ready.url).toBe(running.url)
    expect(ready.pid).toBe(process.pid)
    expect(readFileSync(join(cwd, 'runtime.pid'), 'utf8')).toBe(String(process.pid))
    expect(readFileSync(join(cwd, 'runtime.url'), 'utf8')).toBe(running.url)
  })

  it('stop closes the server and removes the runtime files', async () => {
    const port = await freePort()
    const { running, cwd } = await start({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })

    await running.stop()
    runningServers.splice(runningServers.indexOf(running), 1)

    await expect(fetch(`${running.url}/api/health`)).rejects.toThrow()
    expect(existsSync(join(cwd, 'runtime.pid'))).toBe(false)
    expect(existsSync(join(cwd, 'runtime.url'))).toBe(false)
  })

  it('accepts loopback origins on the actual listening port and rejects others', async () => {
    const requested = await freePort()
    await occupy(requested)
    const { running } = await start({ WORKBENCH_PORT: String(requested), WORKBENCH_PORTABLE: '1' })
    const port = running.port
    expect([3210, 5173]).not.toContain(port)

    const post = (headers: Record<string, string>) => running.app.inject({
      method: 'POST',
      url: '/api/commands',
      headers,
      payload: {},
    })

    for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`]) {
      const response = await post({ host: `127.0.0.1:${port}`, origin })
      expect(response.statusCode).not.toBe(403)
    }
    for (const origin of ['http://127.0.0.1:9', 'http://example.com']) {
      const response = await post({ host: `127.0.0.1:${port}`, origin })
      expect(response.statusCode).toBe(403)
    }
    const hostileHost = await post({ host: 'example.com', origin: `http://127.0.0.1:${port}` })
    expect(hostileHost.statusCode).toBe(403)
  })

  it('serves the web root from WORKBENCH_WEB_ROOT', async () => {
    const webRoot = await makeDirectory()
    await writeFile(join(webRoot, 'index.html'), '<h1>portable</h1>')
    const withRoot = await start({
      WORKBENCH_PORT: String(await freePort()),
      WORKBENCH_WEB_ROOT: webRoot,
    })

    const index = await fetch(withRoot.running.url)
    expect(index.status).toBe(200)
    expect(await index.text()).toContain('portable')

    const withoutRoot = await start({ WORKBENCH_PORT: String(await freePort()) })
    const missing = await fetch(withoutRoot.running.url)
    expect(missing.status).toBe(404)
  })

  it('opens the browser through the injected opener only when WORKBENCH_OPEN_BROWSER=1', async () => {
    const opened = await start({
      WORKBENCH_PORT: String(await freePort()),
      WORKBENCH_OPEN_BROWSER: '1',
    })
    expect(opened.openUrl).toHaveBeenCalledTimes(1)
    expect(opened.openUrl).toHaveBeenCalledWith(opened.running.url)

    const quiet = await start({ WORKBENCH_PORT: String(await freePort()) })
    expect(quiet.openUrl).not.toHaveBeenCalled()
  })

  it('refuses a second portable start while runtime.pid holds a live foreign process', async () => {
    const port = await freePort()
    const options = await startOptions({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    childProcesses.push(child)
    const foreignPid = child.pid
    if (foreignPid === undefined) throw new Error('Could not spawn a live foreign process')
    const pidFile = join(options.cwd, 'runtime.pid')
    const urlFile = join(options.cwd, 'runtime.url')
    const pidBefore = String(foreignPid)
    const urlBefore = 'http://127.0.0.1:1/sentinel'
    await writeFile(pidFile, pidBefore)
    await writeFile(urlFile, urlBefore)
    const logs: string[] = []

    let running: RunningServer | undefined
    let failure: unknown
    try {
      running = await startServer({ ...options, log: (line) => { logs.push(line) } })
    } catch (error) {
      failure = error
    }
    await running?.stop()

    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe(
      `检测到已有实例在运行（进程 ${foreignPid}）。若它不是本程序，请删除 runtime.pid 后重试。`,
    )
    expect(readFileSync(pidFile, 'utf8')).toBe(pidBefore)
    expect(readFileSync(urlFile, 'utf8')).toBe(urlBefore)
    expect(logs.filter((line) => line.includes('WORKBENCH_READY'))).toEqual([])
    expect(existsSync(join(options.cwd, 'data', 'workbench.db'))).toBe(false)
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow()
  })

  it('starts normally and overwrites stale runtime files when runtime.pid holds a dead pid', async () => {
    const port = await freePort()
    const options = await startOptions({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    const deadPid = await exitedChildPid()
    expect(() => process.kill(deadPid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
    const pidFile = join(options.cwd, 'runtime.pid')
    const urlFile = join(options.cwd, 'runtime.url')
    await writeFile(pidFile, String(deadPid))
    await writeFile(urlFile, 'stale-sentinel-url')

    const running = await startServer(options)
    runningServers.push(running)

    expect(running.port).toBe(port)
    expect(readFileSync(pidFile, 'utf8')).toBe(String(process.pid))
    expect(readFileSync(urlFile, 'utf8')).toBe(running.url)
    expect(readFileSync(urlFile, 'utf8')).not.toBe('stale-sentinel-url')
    const response = await fetch(`${running.url}/api/health`)
    expect(response.status).toBe(200)
  })

  it('does not treat its own pid in runtime.pid as a foreign instance', async () => {
    const port = await freePort()
    const options = await startOptions({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    const urlFile = join(options.cwd, 'runtime.url')
    await writeFile(join(options.cwd, 'runtime.pid'), String(process.pid))
    await writeFile(urlFile, 'stale-sentinel-url')

    const running = await startServer(options)
    runningServers.push(running)

    expect(running.port).toBe(port)
    expect(readFileSync(urlFile, 'utf8')).toBe(running.url)
  })

  it('claims the directory atomically when two portable cold starts race', async () => {
    const port = await freePort()
    const options = await startOptions({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    const pidFile = join(options.cwd, 'runtime.pid')
    const urlFile = join(options.cwd, 'runtime.url')
    const logs: string[] = []
    const log = (line: string) => { logs.push(line) }
    let filesAtRefusal: { pid?: string; url?: string } | undefined
    const observe = () => startServer({ ...options, log }).catch((error: unknown) => {
      filesAtRefusal = {
        pid: existsSync(pidFile) ? readFileSync(pidFile, 'utf8') : undefined,
        url: existsSync(urlFile) ? readFileSync(urlFile, 'utf8') : undefined,
      }
      throw error
    })
    const results = await Promise.allSettled([observe(), observe()])
    // A failed pin must not leak either server into the rest of the suite.
    for (const result of results) {
      if (result.status === 'fulfilled') runningServers.push(result.value)
    }

    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    const refusal = (rejected[0] as PromiseRejectedResult).reason
    expect(refusal).toBeInstanceOf(Error)
    expect((refusal as Error).message).toBe(
      `检测到已有实例在运行（进程 ${process.pid}）。若它不是本程序，请删除 runtime.pid 后重试。`,
    )
    const winner = (fulfilled[0] as PromiseFulfilledResult<RunningServer>).value
    expect(winner.port).toBe(port)
    expect(logs.filter((line) => line.includes('WORKBENCH_READY'))).toHaveLength(1)
    expect((await fetch(`${winner.url}/api/health`)).status).toBe(200)
    expect(readFileSync(pidFile, 'utf8')).toBe(String(process.pid))
    expect(readFileSync(urlFile, 'utf8')).toBe(winner.url)
    // The refusal itself must not delete or overwrite the winner's claim.
    expect(filesAtRefusal?.pid).toBe(String(process.pid))
    expect(filesAtRefusal?.url === undefined || filesAtRefusal.url === winner.url).toBe(true)
  })

  it('releases the directory claim on stop so a later start in the same cwd succeeds', async () => {
    const port = await freePort()
    const options = await startOptions({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    const pidFile = join(options.cwd, 'runtime.pid')
    const urlFile = join(options.cwd, 'runtime.url')

    const first = await startServer(options)
    await first.stop()
    runningServers.splice(runningServers.indexOf(first), 1)
    expect(existsSync(pidFile)).toBe(false)
    expect(existsSync(urlFile)).toBe(false)

    const second = await startServer(options)
    runningServers.push(second)
    expect(second.port).toBe(port)
    expect(readFileSync(pidFile, 'utf8')).toBe(String(process.pid))
    expect(readFileSync(urlFile, 'utf8')).toBe(second.url)
    expect((await fetch(`${second.url}/api/health`)).status).toBe(200)
  })

  it('stop removes only the runtime files that still name this server', async () => {
    const port = await freePort()
    const options = await startOptions({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    const running = await startServer(options)
    runningServers.push(running)
    const pidFile = join(options.cwd, 'runtime.pid')
    const urlFile = join(options.cwd, 'runtime.url')
    const foreign = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    childProcesses.push(foreign)
    const foreignPid = foreign.pid
    if (foreignPid === undefined) throw new Error('Could not spawn a live foreign process')
    const pidAfterTakeover = String(foreignPid)
    const urlAfterTakeover = 'http://127.0.0.1:1/sentinel'
    await writeFile(pidFile, pidAfterTakeover)
    await writeFile(urlFile, urlAfterTakeover)

    await running.stop()
    runningServers.splice(runningServers.indexOf(running), 1)

    expect(readFileSync(pidFile, 'utf8')).toBe(pidAfterTakeover)
    expect(readFileSync(urlFile, 'utf8')).toBe(urlAfterTakeover)
    await expect(fetch(`${running.url}/api/health`)).rejects.toThrow()
  })

  it('rejects a WORKBENCH_PORT that is not an integer in 0..65535', async () => {
    for (const value of ['abc', '', '-1', '65536', '3.5', ' 3210 ']) {
      const options = await startOptions({ WORKBENCH_PORT: value, WORKBENCH_PORTABLE: '1' })
      await expect(startServer(options)).rejects.toThrow(/WORKBENCH_PORT/)
      expect(existsSync(join(options.cwd, 'runtime.pid'))).toBe(false)
      expect(existsSync(join(options.cwd, 'runtime.url'))).toBe(false)
      expect(existsSync(join(options.cwd, 'data', 'workbench.db'))).toBe(false)
    }
    const port = await freePort()
    const valid = await start({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })
    expect(valid.running.requestedPort).toBe(port)
  })
})
