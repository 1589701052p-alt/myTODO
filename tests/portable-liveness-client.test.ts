// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTABLE_BEAT_INTERVAL_MS, startPortableLiveness } from '../src/web/liveness-client'

class FakeEventSource {
  static instances: FakeEventSource[] = []
  readonly url: string
  closed = false
  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }
  close(): void {
    this.closed = true
  }
}

function setVisibility(value: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value })
}

/** Lets the fetch promise callbacks run. */
async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

let fetchMock: ReturnType<typeof vi.fn>
let reload: ReturnType<typeof vi.fn>
const started: Array<{ stop(): void }> = []

function fakeWindow(): Window {
  return {
    setInterval: window.setInterval.bind(window),
    clearInterval: window.clearInterval.bind(window),
    addEventListener: window.addEventListener.bind(window),
    removeEventListener: window.removeEventListener.bind(window),
    location: { reload },
  } as unknown as Window
}

/** Every test's page is stopped afterwards, so its listeners do not leak into the next. */
function start(): { stop(): void } {
  const liveness = startPortableLiveness(document, fakeWindow())
  started.push(liveness)
  return liveness
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeEventSource.instances = []
  fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  reload = vi.fn()
  vi.stubGlobal('EventSource', FakeEventSource)
  vi.stubGlobal('fetch', fetchMock)
  setVisibility('visible')
  document.body.innerHTML = ''
})

afterEach(() => {
  for (const liveness of started.splice(0)) liveness.stop()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('portable liveness client', () => {
  it('opens one stream with a window id and beats at once', () => {
    start()
    expect(FakeEventSource.instances).toHaveLength(1)
    const windowId = new URL(FakeEventSource.instances[0].url, 'http://127.0.0.1').searchParams.get('window')
    expect(windowId).toMatch(/^[A-Za-z0-9-]{8,64}$/)
    expect(FakeEventSource.instances[0].url).toBe(`/api/liveness?window=${windowId}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(`/api/liveness/beat?window=${windowId}&visible=1`, { method: 'POST' })
  })

  it('beats every few seconds', () => {
    start()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS * 3)
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('says so when the page is hidden, and proves it at once when it is visible again', () => {
    setVisibility('hidden')
    start()
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('&visible=0'), { method: 'POST' })

    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('&visible=0'), { method: 'POST' })

    setVisibility('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining('&visible=1'), { method: 'POST' })
  })

  it('a page on its way out reports nothing: becoming hidden is not a beat', () => {
    start()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // A closing page fires visibilitychange (hidden) just before it dies; a
    // beat there would keep a connection the browser leaves behind alive.
    setVisibility('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a page that is closing or navigating away ends its stream and beats no more', () => {
    start()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    window.dispatchEvent(new Event('pagehide'))
    expect(FakeEventSource.instances[0].closed).toBe(true)
    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS * 4)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a page restored from the back/forward cache starts over', () => {
    start()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }))
    expect(reload).not.toHaveBeenCalled()
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('one failed beat is a hiccup; two in a row show that the workbench has quit', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    start()
    await settle()
    expect(document.querySelector('.portable-gone-banner')).toBeNull()

    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS)
    await settle()
    const banner = document.querySelector('.portable-gone-banner')
    expect(banner).not.toBeNull()
    expect(banner).toHaveAttribute('role', 'alert')
    expect(banner?.textContent).toContain('工作台已退出')
    expect(reload).not.toHaveBeenCalled()

    // The workbench is started again: the page reloads itself to show fresh data.
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS)
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('stop() ends the stream, the beats and the banner', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const liveness = start()
    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS)
    await settle()
    expect(document.querySelector('.portable-gone-banner')).not.toBeNull()

    liveness.stop()
    expect(FakeEventSource.instances[0].closed).toBe(true)
    expect(document.querySelector('.portable-gone-banner')).toBeNull()
    fetchMock.mockClear()
    vi.advanceTimersByTime(PORTABLE_BEAT_INTERVAL_MS * 4)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
