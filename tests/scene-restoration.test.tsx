// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { getChangeSets, getSnapshot } from '../src/web/api'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { restoreViewScroll } from '../src/web/workspace/scroll-memory'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const getChangeSetsMock = vi.mocked(getChangeSets)
const SCROLL_STORAGE_KEY = 'local-workbench.workspace-scroll.v1'

function fixture(): WorkspaceSnapshot {
  return {
    revision: 12,
    tasks: Array.from({ length: 6 }, (_, index) => makeTask({
      id: `scene-${index + 1}`,
      order: index,
      title: `现场任务 ${index + 1}`,
      nextAction: `现场行动 ${index + 1}`,
      templateId: 'development',
      stageId: index % 2 === 0 ? 'implement' : 'review',
      plannedStart: '2026-11-20',
      plannedEnd: '2026-11-22',
    })),
    dependencies: [],
    progressEntries: [],
  }
}

let windowScroll = 0
let scrollTo: ReturnType<typeof vi.spyOn>

async function renderScene() {
  const snapshot = fixture()
  getSnapshotMock.mockResolvedValue(snapshot)
  const utils = render(<App />)
  await screen.findByText('当前快照版本：12，共 6 项任务')
  return utils
}

function scrollWindowTo(top: number) {
  windowScroll = top
  fireEvent.scroll(window)
}

function storedMemory(): unknown {
  const raw = window.sessionStorage.getItem(SCROLL_STORAGE_KEY)
  return raw ? JSON.parse(raw) : null
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  getChangeSetsMock.mockResolvedValue([])
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  windowScroll = 0
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => windowScroll)
  scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation((options?: ScrollToOptions | number) => {
    if (typeof options === 'object' && options?.top !== undefined) windowScroll = options.top
    if (typeof options === 'number') windowScroll = options
  })
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('versioned scene and internal scroll restoration', () => {
  it('restores independent window, Board, and Gantt offsets after every view switch', async () => {
    const user = userEvent.setup()
    await renderScene()
    scrollWindowTo(140)
    await user.click(screen.getByRole('button', { name: '看板' }))

    scrollWindowTo(220)
    const boardScroller = document.querySelector<HTMLElement>('.board-stages')!
    boardScroller.scrollLeft = 96
    fireEvent.scroll(boardScroller)
    await user.click(screen.getByRole('button', { name: '甘特图' }))

    scrollWindowTo(310)
    const ganttScroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')!
    ganttScroller.scrollLeft = 180
    ganttScroller.scrollTop = 64
    fireEvent.scroll(ganttScroller)
    await user.click(screen.getByRole('button', { name: '任务地图' }))
    scrollWindowTo(30)

    await user.click(screen.getByRole('button', { name: '看板' }))
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 220, left: 0, behavior: 'auto' }))
    await waitFor(() => expect(document.querySelector<HTMLElement>('.board-stages')!.scrollLeft).toBe(96))
    await user.click(screen.getByRole('button', { name: '甘特图' }))
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 310, left: 0, behavior: 'auto' }))
    await waitFor(() => {
      const restored = document.querySelector<HTMLElement>('.gantt-planning-scroll')!
      expect(restored.scrollLeft).toBe(180)
      expect(restored.scrollTop).toBe(64)
    })
    await user.click(screen.getByRole('button', { name: '任务地图' }))
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 30, left: 0, behavior: 'auto' }))
  })

  it('restores URL scene and offsets after same-tab remount without reopening a closed Inspector or storing tasks', async () => {
    window.history.replaceState(null, '', '/?view=gantt&q=现场&compare=scene-1&compare=scene-2&selected=scene-2')
    const first = await renderScene()
    scrollWindowTo(275)
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')!
    scroller.scrollLeft = 125
    fireEvent.scroll(scroller)
    expect(parseWorkspaceUrl(window.location.href).inspector).toBe(false)

    first.unmount()
    windowScroll = 0
    await renderScene()

    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 275, left: 0, behavior: 'auto' }))
    await waitFor(() => expect(document.querySelector<HTMLElement>('.gantt-planning-scroll')!.scrollLeft).toBe(125))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      view: 'gantt', search: '现场', compareSet: ['scene-1', 'scene-2'], selectedTask: 'scene-2', inspector: false,
    })
    expect(screen.queryByRole('complementary', { name: /任务检查器/ })).not.toBeInTheDocument()
    expect(JSON.stringify(storedMemory())).not.toContain('现场任务')
    expect(storedMemory()).toMatchObject({ version: 1 })
  })

  it('restores the previous URL and per-view scene on popstate without resetting Gantt zoom', async () => {
    const user = userEvent.setup()
    await renderScene()
    scrollWindowTo(110)
    await user.click(screen.getByRole('button', { name: '看板' }))
    scrollWindowTo(210)
    const boardUrl = window.location.href
    await user.click(screen.getByRole('button', { name: '甘特图' }))
    await user.click(screen.getByRole('button', { name: '按周显示' }))
    scrollWindowTo(320)

    window.history.replaceState(null, '', boardUrl)
    window.dispatchEvent(new PopStateEvent('popstate'))
    await screen.findByRole('heading', { name: '看板' })
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 210, left: 0, behavior: 'auto' }))
    expect(parseWorkspaceUrl(window.location.href).view).toBe('board')

    window.history.pushState(null, '', '/?view=gantt')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await screen.findByRole('heading', { name: '甘特图' })
    expect(screen.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('restores a saved horizontal zero over a nonzero current window offset with both axes', () => {
    vi.spyOn(window, 'scrollX', 'get').mockReturnValue(180)
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(140)
    const root = document.createElement('div')

    expect(restoreViewScroll({
      version: 1,
      views: { execution: { window: { top: 0, left: 0 }, scrollers: {} } },
    }, 'execution', root)).toBe(true)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' })
  })

  it('ignores malformed and wrong-version session memory while keeping the workspace usable', async () => {
    window.sessionStorage.setItem(SCROLL_STORAGE_KEY, '{broken-json')
    await renderScene()
    expect(screen.getByRole('heading', { name: '执行清单' })).toBeInTheDocument()
    expect(scrollTo).not.toHaveBeenCalledWith({ top: 9999, left: 0, behavior: 'auto' })

    cleanup()
    window.sessionStorage.setItem(SCROLL_STORAGE_KEY, JSON.stringify({
      version: 999,
      views: { execution: { window: { top: 9999, left: 0 }, scrollers: {} } },
    }))
    await renderScene()
    expect(screen.getByRole('heading', { name: '执行清单' })).toBeInTheDocument()
    expect(scrollTo).not.toHaveBeenCalledWith({ top: 9999, left: 0, behavior: 'auto' })
  })

  it('does not emit redundant scroll restoration when the saved offset already matches', async () => {
    const user = userEvent.setup()
    await renderScene()
    await user.click(screen.getByRole('button', { name: '看板' }))
    await user.click(screen.getByRole('button', { name: '执行清单' }))

    expect(scrollTo).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: '执行清单' })).toBeInTheDocument()
  })

  it('continues with in-memory offsets when sessionStorage is unavailable and never claims persistent restoration', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
      if (this === window.sessionStorage && key === SCROLL_STORAGE_KEY) throw new Error('session storage denied')
      return null
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string) {
      if (this === window.sessionStorage && key === SCROLL_STORAGE_KEY) throw new Error('session storage denied')
    })
    const user = userEvent.setup()
    await renderScene()
    scrollWindowTo(165)
    await user.click(screen.getByRole('button', { name: '看板' }))
    scrollWindowTo(215)
    await user.click(screen.getByRole('button', { name: '执行清单' }))

    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 165, left: 0, behavior: 'auto' }))
    expect(screen.getByRole('heading', { name: '执行清单' })).toBeInTheDocument()
    expect(screen.queryByText('滚动位置已保存')).not.toBeInTheDocument()
    expect(getItem).toHaveBeenCalled()
    expect(setItem).toHaveBeenCalled()
  })
})
