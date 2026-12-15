// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import {
  retryScrollRestore,
  viewScrollReachable,
  type WorkspaceScrollMemory,
} from '../src/web/workspace/scroll-memory'

function memoryWith(windowTop: number, scrollers: Record<string, { top: number; left: number }> = {}): WorkspaceScrollMemory {
  return { version: 1, views: { gantt: { window: { top: windowTop, left: 0 }, scrollers } } }
}

function frameQueue() {
  const frames = new Map<number, () => void>()
  let next = 1
  return {
    requestFrame: (callback: () => void): number => {
      const handle = next
      next += 1
      frames.set(handle, callback)
      return handle
    },
    cancelFrame: (handle: number): void => { frames.delete(handle) },
    runNext: (): boolean => {
      const entry = frames.entries().next()
      if (entry.done) return false
      frames.delete(entry.value[0])
      entry.value[1]()
      return true
    },
    pending: (): number => frames.size,
  }
}

function define(target: object, property: string, value: number): void {
  Object.defineProperty(target, property, { configurable: true, value })
}

describe('scroll restore retries', () => {
  it('keeps re-applying until the saved offsets are reachable', () => {
    const frames = frameQueue()
    const apply = vi.fn()
    const onSettled = vi.fn()
    const answers = [false, false, false, true]
    const cancel = retryScrollRestore({
      apply,
      reachable: () => answers.shift() ?? true,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      onSettled,
    })

    while (frames.runNext()) { /* drain */ }

    expect(apply).toHaveBeenCalledTimes(4)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(frames.pending()).toBe(0)
    cancel()
  })

  it('stops after the time budget when the content never grows', () => {
    const frames = frameQueue()
    let clock = 0
    let applies = 0
    const onSettled = vi.fn()
    retryScrollRestore({
      apply: () => { applies += 1; clock += 100 },
      reachable: () => false,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      now: () => clock,
      onSettled,
    })

    while (frames.runNext()) { /* drain */ }

    expect(applies).toBe(20)
    expect(onSettled).toHaveBeenCalledTimes(1)
    expect(frames.pending()).toBe(0)
  })

  it('stops after the frame cap when the clock does not move', () => {
    const frames = frameQueue()
    const apply = vi.fn()
    retryScrollRestore({
      apply,
      reachable: () => false,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      now: () => 0,
    })

    while (frames.runNext()) { /* drain */ }

    expect(apply).toHaveBeenCalledTimes(60)
  })

  it('cancel stops the retries without settling', () => {
    const frames = frameQueue()
    const apply = vi.fn()
    const onSettled = vi.fn()
    const cancel = retryScrollRestore({
      apply,
      reachable: () => false,
      requestFrame: frames.requestFrame,
      cancelFrame: frames.cancelFrame,
      onSettled,
    })

    expect(frames.runNext()).toBe(true)
    expect(apply).toHaveBeenCalledTimes(1)
    cancel()

    expect(frames.runNext()).toBe(false)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(onSettled).not.toHaveBeenCalled()
  })
})

describe('viewScrollReachable', () => {
  it('is false while the document is too short for the saved window offset', () => {
    define(window, 'innerHeight', 420)
    define(document.documentElement, 'scrollHeight', 435)

    expect(viewScrollReachable(memoryWith(446), 'gantt')).toBe(false)
    define(document.documentElement, 'scrollHeight', 900)
    expect(viewScrollReachable(memoryWith(446), 'gantt')).toBe(true)
  })

  it('is false while an internal scroller is too short for its saved offset', () => {
    define(window, 'innerHeight', 420)
    define(document.documentElement, 'scrollHeight', 900)
    const scroller = document.createElement('div')
    scroller.dataset.workspaceScroller = 'gantt-planning'
    define(scroller, 'scrollHeight', 100)
    define(scroller, 'clientHeight', 50)
    define(scroller, 'scrollWidth', 100)
    define(scroller, 'clientWidth', 50)
    const root = document.createElement('div')
    root.append(scroller)
    const memory = memoryWith(0, { 'gantt-planning': { top: 300, left: 0 } })

    expect(viewScrollReachable(memory, 'gantt', root)).toBe(false)
    define(scroller, 'scrollHeight', 1000)
    expect(viewScrollReachable(memory, 'gantt', root)).toBe(true)
  })

  it('treats an unmeasurable document as reachable and a view without a scene as reachable', () => {
    define(document.documentElement, 'scrollHeight', 0)

    expect(viewScrollReachable(memoryWith(446), 'gantt')).toBe(true)
    expect(viewScrollReachable({ version: 1, views: {} }, 'gantt')).toBe(true)
  })
})
