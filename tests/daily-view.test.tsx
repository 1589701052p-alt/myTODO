// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChangeSet, EntityChange } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const getChangeSetsMock = vi.mocked(getChangeSets)
const executeCommandMock = vi.mocked(executeCommand)
const originalGetContext = HTMLCanvasElement.prototype.getContext

const now = new Date()
const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())

function at(daysAgo: number, hour: number): string {
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, hour).toISOString()
}

function monthDay(daysAgo: number): string {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function dailySnapshot(): WorkspaceSnapshot {
  return {
    revision: 4,
    tasks: [
      makeTask({ id: 'root', title: '年度计划', order: 0, nextAction: '推进' }),
      makeTask({ id: 'step-a', parentId: 'root', title: '步骤 A', order: 0, lifecycle: 'done' }),
      makeTask({ id: 'sub-a', parentId: 'step-a', title: '子步骤 A1', order: 0, lifecycle: 'done' }),
      makeTask({ id: 'step-b', parentId: 'root', title: '步骤 B', order: 1, nextAction: '继续' }),
      makeTask({ id: 'solo', title: '独立任务', order: 2, lifecycle: 'done' }),
      makeTask({ id: 'old', parentId: 'root', title: '三天前的步骤', order: 3, lifecycle: 'done' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function openSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [makeTask({ id: 'root', title: '年度计划', order: 0, nextAction: '推进' })],
    dependencies: [],
    progressEntries: [],
  }
}

let revision = 0

function completed(taskId: string, createdAt: string, source: WorkspaceSnapshot = dailySnapshot()): ChangeSet {
  revision += 1
  const task = source.tasks.find((candidate) => candidate.id === taskId)!
  const change: EntityChange = {
    entityType: 'task',
    entityId: taskId,
    before: { ...task, lifecycle: 'active' },
    after: task,
  }
  return {
    id: `cs-${revision}`,
    workspaceRevision: revision,
    actor: { type: 'human', id: 'owner' },
    reason: '完成',
    operations: [],
    changes: [change],
    createdAt,
  }
}

const MANY_DAYS = 35

function manyDaysSnapshot(): WorkspaceSnapshot {
  return {
    revision: 7,
    tasks: Array.from({ length: MANY_DAYS }, (_, index) => makeTask({
      id: `d-${index}`,
      title: `第 ${index + 1} 天任务`,
      order: index,
      lifecycle: 'done',
    })),
    dependencies: [],
    progressEntries: [],
  }
}

function dailyChangeSets(): ChangeSet[] {
  revision = 0
  return [
    completed('old', at(3, 9)),
    completed('step-a', at(0, 10)),
    completed('sub-a', at(0, 11)),
    completed('solo', at(0, 12)),
  ]
}

function day(label: string, total: number): HTMLElement {
  return screen.getByRole('region', { name: `${label}，完成 ${total} 个任务` })
}

function taskRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.daily-task'))
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  getChangeSetsMock.mockReset()
  executeCommandMock.mockReset()
  getSnapshotMock.mockResolvedValue(dailySnapshot())
  getChangeSetsMock.mockResolvedValue(dailyChangeSets())
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  HTMLCanvasElement.prototype.getContext = originalGetContext
})

describe('daily completions view', () => {
  it('shows 每日完成情况 as the third nav item and opens it with ?view=daily', async () => {
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })

    const navigation = screen.getByRole('navigation', { name: '主导航' })
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['任务工作台', '甘特图', '每日完成情况', '修改历史', '归档'])

    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    expect(await screen.findByRole('region', { name: '每日完成情况内容' })).toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).view).toBe('daily')
  })

  it('lists each day with its count, level split and tasks', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    await user.click(within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name: '每日完成情况' }))
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })

    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))
    const todayCard = day(monthDay(0), 3)
    const oldCard = day(monthDay(3), 1)
    expect(todayCard.querySelector('.daily-day-count strong')).toHaveTextContent('3')
    expect(within(todayCard).getByRole('img', { name: '一级 1 个，二级 1 个，三级 1 个' })).toBeInTheDocument()
    expect(Array.from(todayCard.querySelectorAll('.daily-levels li')).map((item) => item.textContent?.replace(/\s+/g, ' ').trim()))
      .toEqual(['一级 1', '二级 1', '三级 1'])
    expect(taskRows(todayCard).map((row) => row.querySelector('.daily-task-title')?.textContent))
      .toEqual(['步骤 A', '子步骤 A1', '独立任务'])
    expect(taskRows(todayCard).map((row) => row.querySelector('.daily-task-path')?.textContent))
      .toEqual(['年度计划', '年度计划 › 步骤 A', ''])
    expect(taskRows(todayCard).map((row) => row.querySelector('.daily-task-level')?.textContent?.trim()))
      .toEqual(['二级', '三级', '一级'])

    // The older day has one level-2 task only: no 一级 chip, no empty segment.
    expect(Array.from(oldCard.querySelectorAll('.daily-levels li')).map((item) => item.textContent?.replace(/\s+/g, ' ').trim()))
      .toEqual(['二级 1'])
    expect(oldCard.querySelectorAll('.daily-split i')).toHaveLength(1)
  })

  it('indents each level and keeps children under their parent', async () => {
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))

    const rows = taskRows(day(monthDay(0), 3))
    expect(rows.map((row) => row.style.getPropertyValue('--depth'))).toEqual(['1', '2', '0'])
  })

  it('shows the 14-day summary with total, level totals and trend', async () => {
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))

    const summary = within(panel).getByRole('region', { name: '近 14 天完成情况' })
    expect(summary.querySelector('.daily-hero strong')).toHaveTextContent('4')
    expect(Array.from(summary.querySelectorAll('.daily-levels li')).map((item) => item.textContent?.replace(/\s+/g, ' ').trim()))
      .toEqual(['一级 1', '二级 2', '三级 1'])
    const columns = summary.querySelectorAll('.daily-trend-col')
    expect(columns).toHaveLength(14)
    expect(columns[13]).toHaveClass('is-today')
    expect(columns[10].getAttribute('aria-label')).toBe(`${monthDay(3)}：1 个`)
  })

  it('opens a task from a row', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))

    await user.click(within(panel).getByText('步骤 A'))

    await waitFor(() => expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      view: 'workspace', selectedTask: 'step-a', inspector: true,
    }))
    expect(await screen.findByRole('complementary', { name: '任务检查器：步骤 A' })).toBeInTheDocument()
  })

  it('shows an empty state when nothing is completed', async () => {
    getSnapshotMock.mockResolvedValue(openSnapshot())
    getChangeSetsMock.mockResolvedValue([])
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })

    expect(await within(panel).findByText('还没有完成的任务。')).toBeInTheDocument()
    expect(panel.querySelectorAll('.daily-day')).toHaveLength(0)
  })

  it('stays listed while a search matches nothing', async () => {
    window.history.replaceState(null, '', '/?view=daily&q=zzz')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })

    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))
  })

  it('retries when the history fails to load', async () => {
    const user = userEvent.setup()
    getChangeSetsMock.mockRejectedValueOnce(new Error('boom'))
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    const retry = await within(panel).findByRole('button', { name: '重试' })

    await user.click(retry)

    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))
  })

  it('refetches the history when the revision changes', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))
    expect(getChangeSetsMock).toHaveBeenCalledTimes(1)

    // A newer snapshot arrives, and the history now dates 独立任务 five days ago.
    getSnapshotMock.mockResolvedValue({ ...dailySnapshot(), revision: 9 })
    getChangeSetsMock.mockResolvedValue([
      ...dailyChangeSets().slice(0, 3),
      completed('solo', at(5, 12)),
    ])
    await user.click(screen.getByRole('button', { name: '更多操作' }))
    await user.click(screen.getByRole('button', { name: '立即同步' }))

    await waitFor(() => expect(getChangeSetsMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(3))
    expect(day(monthDay(0), 2)).toBeInTheDocument()
    expect(day(monthDay(5), 1)).toBeInTheDocument()
  })

  it('shows 30 days by default and expands on demand', async () => {
    const user = userEvent.setup()
    const source = manyDaysSnapshot()
    getSnapshotMock.mockResolvedValue(source)
    getChangeSetsMock.mockResolvedValue(source.tasks.map((task, index) => completed(task.id, at(index, 10), source)))
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(30))

    await user.click(within(panel).getByRole('button', { name: '显示更早的记录' }))

    expect(panel.querySelectorAll('.daily-day')).toHaveLength(MANY_DAYS)
    expect(within(panel).queryByRole('button', { name: '显示更早的记录' })).toBeNull()
  })

  it('closing a card opened from the daily view keeps the workspace scroll', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?view=daily')
    render(<App />)
    const panel = await screen.findByRole('region', { name: '每日完成情况内容' })
    await waitFor(() => expect(panel.querySelectorAll('.daily-day')).toHaveLength(2))

    // The daily list is scrolled down when the row is clicked.
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 300 })
    await user.click(within(panel).getByText('步骤 A'))
    await screen.findByRole('complementary', { name: '任务检查器：步骤 A' })
    vi.mocked(window.scrollTo).mockClear()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    // Closing must not scroll the workspace back to the daily list's offset.
    expect(window.scrollTo).not.toHaveBeenCalledWith({ top: 300, behavior: 'auto' })
  })
})
