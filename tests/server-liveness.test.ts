import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveness } from '../src/server/liveness'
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
const temporaryDirectories: string[] = []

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
  temporaryDirectories.length = 0
})

describe('portable liveness: the server lives exactly as long as a window shows the app', () => {
  it('never quits before a window has connected', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.close()
    expect(timers.pending).toBe(0)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('keeps running while another window is still open', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open()
    liveness.open()
    liveness.close()
    expect(liveness.clients).toBe(1)
    expect(timers.pending).toBe(0)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
  })

  it('quits once, after the grace period, when the last window closes', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open()
    liveness.close()
    expect(timers.pending).toBe(1)
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
    // Late duplicates (a socket closing twice) must not schedule a second quit.
    liveness.close()
    liveness.open()
    liveness.close()
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('a reload (the stream reconnects within the grace period) cancels the quit', () => {
    const timers = fakeTimers()
    const onIdle = vi.fn()
    const liveness = createLiveness({ graceMs: 8_000, onIdle, ...timers })
    liveness.open()
    liveness.close()
    expect(timers.pending).toBe(1)
    liveness.open()
    expect(timers.pending).toBe(0)
    timers.fire()
    expect(onIdle).not.toHaveBeenCalled()
    liveness.close()
    timers.fire()
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('holds one stream per window and reports the count on /api/health', async () => {
    const liveness = createLiveness({ graceMs: 8_000, onIdle: () => undefined })
    const running = await start({}, liveness)

    const first = new AbortController()
    const firstResponse = await fetch(`${running.url}/api/liveness`, { signal: first.signal })
    expect(firstResponse.status).toBe(200)
    expect(firstResponse.headers.get('content-type')).toContain('text/event-stream')
    const reader = firstResponse.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('retry:')
    await waitFor(() => liveness.clients === 1)
    expect(await (await fetch(`${running.url}/api/health`)).json()).toEqual({ status: 'ok', clients: 1 })

    const second = new AbortController()
    const secondResponse = await fetch(`${running.url}/api/liveness`, { signal: second.signal })
    expect(secondResponse.status).toBe(200)
    await waitFor(() => liveness.clients === 2)

    // Closing one of two windows leaves the server alone.
    second.abort()
    await waitFor(() => liveness.clients === 1)
    expect((await fetch(`${running.url}/api/health`)).status).toBe(200)

    // Closing the last window ends the stream; the controller decides when to quit.
    first.abort()
    await waitFor(() => liveness.clients === 0)
  })

  it('is not served outside the portable package', async () => {
    const running = await start({})
    const response = await fetch(`${running.url}/api/liveness`)
    expect(response.status).toBe(204)
    expect(await (await fetch(`${running.url}/api/health`)).json()).toEqual({ status: 'ok' })
  })
})
