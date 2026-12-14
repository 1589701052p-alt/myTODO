import { mkdtemp } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { createApp } from '../src/server/app'
import { CommandService } from '../src/server/command-service'
import { createLiveness } from '../src/server/liveness'
import { SQLiteStore } from '../src/server/sqlite-store'
import { startServer, type RunningServer } from '../src/server/start'

/** Deterministic timers: nothing fires until the test says so. */
function fakeTimers() {
  const timers = new Map<number, () => void>()
  let next = 1
  return {
    setTimer: (callback: () => void) => {
      const id = next++
      timers.set(id, callback)
      return id
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number)
    },
    fire: () => {
      const pending = [...timers.values()]
      timers.clear()
      for (const callback of pending) callback()
    },
    get pending() {
      return timers.size
    },
  }
}

async function waitFor(probe: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (probe()) return
    await new Promise((done) => setTimeout(done, 25))
  }
  throw new Error('condition not met within the timeout')
}

const runningServers: RunningServer[] = []
const runningApps: FastifyInstance[] = []
const temporaryDirectories: string[] = []
const WINDOW_A = 'window-aaaa'
const WINDOW_B = 'window-bbbb'

async function start(env: Record<string, string>, liveness?: ReturnType<typeof createLiveness>) {
  const cwd = await mkdtemp(join(tmpdir(), 'workbench-liveness-'))
  temporaryDirectories.push(cwd)
  const running = await startServer({
    cwd,
    env: { WORKBENCH_DB_PATH: join(cwd, 'data', 'workbench.db'), WORKBENCH_PORT: '0', ...env },
    liveness,
  })
  runningServers.push(running)
  return running
}

afterEach(async () => {
  for (const running of runningServers.splice(0)) await running.stop()
  for (const app of runningApps.splice(0)) await app.close().catch(() => undefined)
  temporaryDirectories.length = 0
})

describe('portable liveness: the server lives exactly as long as a window shows the app', () => {
  it('never quits before a window has proved it is showing the app', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    // A stream that never beats (a page still loading, an old page the browser
    // left behind) is not a window: it is forgotten, and nothing is counted down.
    liveness.open(WINDOW_A, 'stream-1')
    expect(liveness.clients).toBe(0)
    timers.fire()
    expect(liveness.clients).toBe(0)
    expect(onIdle).not.toHaveBeenCalled()
    liveness.close('stream-1')
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('keeps running while another window is still open', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, true)
    liveness.open(WINDOW_B, 'stream-b')
    liveness.beat(WINDOW_B, true)
    expect(liveness.clients).toBe(2)
    liveness.close('stream-a')
    expect(liveness.clients).toBe(1)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('quits once, after the grace period, when the last window closes', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, true)
    liveness.close('stream-a')
    expect(liveness.clients).toBe(0)
    expect(timers.pending).toBe(1)
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
    // Late duplicates (a socket closing twice) must not schedule a second quit.
    liveness.close('stream-a')
    liveness.beat(WINDOW_A, true)
    liveness.close('stream-a')
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('a reload (the page reclaims its window within the grace period) cancels the quit', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, true)
    liveness.close('stream-a')
    expect(timers.pending).toBe(1)
    // The reloaded page has a new id: a new stream and a first beat.
    liveness.open(WINDOW_B, 'stream-b')
    liveness.beat(WINDOW_B, true)
    expect(liveness.clients).toBe(1)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('a window that stops beating (the browser left its connection behind, the page is frozen) is gone after the silence time', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, silenceMs: 12_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, true)
    expect(liveness.clients).toBe(1)
    // The silence timer fires: nobody is beating any more.
    timers.fire()
    expect(liveness.clients).toBe(0)
    expect(timers.pending).toBe(1)
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
    // Its stream ends later; that changes nothing.
    liveness.close('stream-a')
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('a hidden page (another tab, a minimized window) is a window for a minute, then it is gone', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, silenceMs: 12_000, hiddenMs: 60_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, false)
    expect(liveness.clients).toBe(1)
    // Hidden beats keep the page alive only until its minute is over.
    liveness.beat(WINDOW_A, false)
    timers.fire()
    expect(liveness.clients).toBe(0)
    expect(timers.pending).toBe(1)
    // After that its hidden beats prove nothing and cannot cancel the quit.
    liveness.beat(WINDOW_A, false)
    expect(liveness.clients).toBe(0)
    expect(timers.pending).toBe(1)
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('a hidden page that shows the app again before its minute is over stays a window', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, silenceMs: 12_000, hiddenMs: 60_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, false)
    // Silence timer plus the hidden deadline.
    expect(timers.pending).toBe(2)
    liveness.beat(WINDOW_A, true)
    expect(liveness.clients).toBe(1)
    // Only the silence timer is left: the hidden deadline was cancelled, so the
    // minute a hidden page gets can no longer run out.
    expect(timers.pending).toBe(1)
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('a hidden page dismissed for good comes back only when it is visible', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, silenceMs: 12_000, hiddenMs: 60_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, false)
    timers.fire()
    expect(liveness.clients).toBe(0)
    expect(timers.pending).toBe(1)
    liveness.beat(WINDOW_A, true)
    expect(liveness.clients).toBe(1)
    expect(timers.pending).toBe(1)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('a stream that never beats cannot keep the server alive', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, true)
    // A connection the browser left behind in the background keeps reconnecting.
    liveness.open('phantom-1', 'stream-p1')
    liveness.close('stream-a')
    expect(liveness.clients).toBe(0)
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
    liveness.open('phantom-2', 'stream-p2')
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('a beat from a window whose stream dropped reclaims it only while it is visible', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open(WINDOW_A, 'stream-a')
    liveness.beat(WINDOW_A, true)
    liveness.close('stream-a')
    expect(timers.pending).toBe(1)
    // The page is alive and reconnecting: its next beat says so.
    liveness.beat(WINDOW_A, true)
    expect(liveness.clients).toBe(1)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()

    // A hidden page without a stream proves nothing.
    liveness.close('stream-a')
    liveness.beat(WINDOW_A, false)
    expect(liveness.clients).toBe(0)
  })

  it('serves one stream per window and counts only windows that beat, on /api/health', async () => {
    const liveness = createLiveness({ graceMs: 8_000, onIdle: () => undefined })
    const running = await start({}, liveness)

    // A page from an older package has no window id: its stream ends for good.
    const legacy = await fetch(`${running.url}/api/liveness`)
    expect(legacy.status).toBe(204)
    expect(liveness.clients).toBe(0)

    const first = new AbortController()
    const firstResponse = await fetch(`${running.url}/api/liveness?window=${WINDOW_A}`, { signal: first.signal })
    expect(firstResponse.status).toBe(200)
    expect(firstResponse.headers.get('content-type')).toContain('text/event-stream')
    const reader = firstResponse.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('retry:')
    // Opened, but not yet a window: a beat proves the page is showing the app.
    expect(liveness.clients).toBe(0)
    expect((await fetch(`${running.url}/api/liveness/beat?window=${WINDOW_A}&visible=1`, { method: 'POST' })).status).toBe(204)
    await waitFor(() => liveness.clients === 1)
    expect(await (await fetch(`${running.url}/api/health`)).json()).toEqual({ status: 'ok', clients: 1 })

    const second = new AbortController()
    const secondResponse = await fetch(`${running.url}/api/liveness?window=${WINDOW_B}`, { signal: second.signal })
    expect(secondResponse.status).toBe(200)
    await fetch(`${running.url}/api/liveness/beat?window=${WINDOW_B}&visible=1`, { method: 'POST' })
    await waitFor(() => liveness.clients === 2)

    // Closing one of two windows leaves the server alone.
    second.abort()
    await waitFor(() => liveness.clients === 1)
    expect((await fetch(`${running.url}/api/health`)).status).toBe(200)

    // Closing the last window ends the stream; the controller decides when to quit.
    first.abort()
    await waitFor(() => liveness.clients === 0)
  })

  it('refuses a beat without a valid window id and is not served outside the portable package', async () => {
    const liveness = createLiveness({ graceMs: 8_000, onIdle: () => undefined })
    const portable = await start({}, liveness)
    expect((await fetch(`${portable.url}/api/liveness/beat`, { method: 'POST' })).status).toBe(400)
    expect((await fetch(`${portable.url}/api/liveness/beat?window=short`, { method: 'POST' })).status).toBe(400)
    expect(liveness.clients).toBe(0)

    const running = await start({})
    expect((await fetch(`${running.url}/api/liveness?window=${WINDOW_A}`)).status).toBe(204)
    expect((await fetch(`${running.url}/api/liveness/beat?window=${WINDOW_A}&visible=1`, { method: 'POST' })).status).toBe(204)
    expect(await (await fetch(`${running.url}/api/health`)).json()).toEqual({ status: 'ok' })
  })

  it('a window that goes away before its stream opens leaves no phantom client', async () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    const cwd = await mkdtemp(join(tmpdir(), 'workbench-liveness-'))
    temporaryDirectories.push(cwd)
    const store = new SQLiteStore(join(cwd, 'data', 'workbench.db'))
    const app = createApp({ store, service: new CommandService(store), liveness })
    runningApps.push(app)
    // Hold the request between "parsed" and the route handler, then drop its
    // socket: the handler runs for a window that is already gone.
    let release = (): void => undefined
    const gate = new Promise<void>((done) => { release = done })
    let reached = (): void => undefined
    const held = new Promise<void>((done) => { reached = done })
    app.addHook('onRequest', async (request) => {
      if (request.url !== `/api/liveness?window=${WINDOW_A}`) return
      reached()
      await gate
    })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0

    const socket = connect(port, '127.0.0.1')
    socket.on('error', () => undefined)
    await new Promise<void>((done) => socket.once('connect', () => done()))
    socket.write(`GET /api/liveness?window=${WINDOW_A} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`)
    await held
    socket.destroy()
    await new Promise((done) => setTimeout(done, 150))
    release()
    await new Promise((done) => setTimeout(done, 250))

    // Nothing is counted, so nothing keeps the server alive.
    expect(liveness.clients).toBe(0)
    expect(timers.pending).toBe(0)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
    expect((await fetch(`http://127.0.0.1:${port}/api/health`)).status).toBe(200)
  })
})
