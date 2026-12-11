import { existsSync, readFileSync, rmSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from '../src/server/start'

const runningServers: RunningServer[] = []
const blockers: Server[] = []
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
    const { running } = await start({ WORKBENCH_PORT: String(port), WORKBENCH_PORTABLE: '1' })

    expect(running.requestedPort).toBe(port)
    expect(running.port).not.toBe(port)
    expect(running.port).toBeGreaterThan(0)
    const response = await fetch(`${running.url}/api/health`)
    expect(response.status).toBe(200)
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
})
