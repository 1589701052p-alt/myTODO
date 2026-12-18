// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { getSnapshot } from '../src/web/api'
import { WORKSPACE_SCROLL_STORAGE_KEY } from '../src/web/workspace/scroll-memory'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

function savedGanttTop(): number | undefined {
  const raw = window.sessionStorage.getItem(WORKSPACE_SCROLL_STORAGE_KEY)
  return raw ? JSON.parse(raw).views?.gantt?.window?.top : undefined
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/?view=gantt')
  window.scrollTo = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('scroll memory across a reload', () => {
  it('keeps the saved scene when the browser clamps the scroll before the first snapshot', async () => {
    window.sessionStorage.setItem(WORKSPACE_SCROLL_STORAGE_KEY, JSON.stringify({
      version: 1,
      views: { gantt: { window: { top: 446, left: 0 }, scrollers: {} } },
    }))
    const snapshot = deferred<WorkspaceSnapshot>()
    getSnapshotMock.mockReturnValue(snapshot.promise)
    render(<App />)

    // On reload the browser restores the scroll position while the page is still
    // short and clamps it. That scroll event must not replace the saved scene.
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 15 })
    window.dispatchEvent(new Event('scroll'))

    expect(savedGanttTop()).toBe(446)

    snapshot.resolve({
      revision: 0,
      tasks: [makeTask({ id: 'task-1', title: '任务' })],
      dependencies: [],
      progressEntries: [],
    })
    await screen.findByText('当前快照版本：0，共 1 项任务')

    await waitFor(() => expect(window.scrollTo).toHaveBeenCalledWith({ top: 446, left: 0, behavior: 'auto' }))
    expect(savedGanttTop()).toBe(446)
  })
})
