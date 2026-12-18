// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { getSnapshot, executeCommand } from '../src/web/api'
import { FilterBar } from '../src/web/components/FilterBar'
import { applyTaskFilter } from '../src/web/workspace/filter-tasks'
import { DEFAULT_FILTER_STATE, DEFAULT_WORKSPACE_VIEW_STATE, normalizeFilterState } from '../src/web/workspace/types'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { parseWorkspaceUrl, serializeWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const originalGetContext = HTMLCanvasElement.prototype.getContext

function defaultShowCompletedSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [
      makeTask({ id: 'goal', title: '混合目标', order: 0, nextAction: '' }),
      makeTask({ id: 'child-active', parentId: 'goal', title: '活动步骤', order: 0, nextAction: '推进' }),
      makeTask({ id: 'child-done', parentId: 'goal', title: '完成步骤', order: 1, lifecycle: 'done' }),
      makeTask({ id: 'child-archived', parentId: 'goal', title: '归档步骤', order: 2, lifecycle: 'archived' }),
      makeTask({ id: 'child-discarded', parentId: 'goal', title: '废弃步骤', order: 3, lifecycle: 'discarded' }),
      makeTask({ id: 'active', title: '活动任务', order: 1, nextAction: '继续推进' }),
      makeTask({ id: 'closed', title: '已完成任务', order: 2, lifecycle: 'done', nextAction: '收尾' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function conciseRow(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.concise-row[data-task-id="${id}"]`)
}
function graphNode(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-graph-target="${id}"]`)
}
function rowIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.concise-row[data-task-id]'))
    .map((row) => row.dataset.taskId ?? '')
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getSnapshotMock.mockResolvedValue(defaultShowCompletedSnapshot())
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
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  HTMLCanvasElement.prototype.getContext = originalGetContext
})

describe('Task 3 RED: one boolean flips its default to include closed tasks', () => {
  it('defaults to include closed lifecycles in filter state, normalizer and the URL', () => {
    expect(DEFAULT_FILTER_STATE.includeCompleted).toBe(true)
    expect(normalizeFilterState({}).includeCompleted).toBe(true)
    expect(parseWorkspaceUrl('/').filter.includeCompleted).toBe(true)
    expect(parseWorkspaceUrl('/?completed=1').filter.includeCompleted).toBe(true)
    expect(parseWorkspaceUrl('/?completed=0').filter.includeCompleted).toBe(false)
    expect(parseWorkspaceUrl('/?completed=bogus').filter.includeCompleted).toBe(true)
  })

  it('round-trips both include and hide without losing the rest of the scene', () => {
    const include = {
      ...DEFAULT_WORKSPACE_VIEW_STATE,
      view: 'gantt' as const,
      selectedTask: 'active',
      filter: { ...DEFAULT_FILTER_STATE },
    }
    const hide = { ...include, filter: { ...DEFAULT_FILTER_STATE, includeCompleted: false } }
    expect(parseWorkspaceUrl(serializeWorkspaceUrl(include))).toEqual(include)
    expect(parseWorkspaceUrl(serializeWorkspaceUrl(hide))).toEqual(hide)
    expect(serializeWorkspaceUrl(hide)).toContain('completed=0')
    expect(serializeWorkspaceUrl(include)).not.toContain('completed=')
    expect(serializeWorkspaceUrl(include)).toContain('view=gantt')
    expect(parseWorkspaceUrl('/?completed=1&selected=closed')).toMatchObject({
      selectedTask: 'closed', filter: { includeCompleted: true },
    })
  })

  it('keeps done tasks in the default filter, never returns archived or discarded, and hides done only when asked', () => {
    const input = defaultShowCompletedSnapshot()
    // MIGRATED (归档移出工作台): done stays by default; archived and discarded
    // never come back, whatever the filter says.
    expect(applyTaskFilter(input, { search: '', filter: DEFAULT_FILTER_STATE }, new Date()).map((task) => task.id))
      .toEqual(['goal', 'child-active', 'child-done', 'active', 'closed'])
    expect(applyTaskFilter(input, {
      search: '', filter: { ...DEFAULT_FILTER_STATE, includeCompleted: false },
    }, new Date()).map((task) => task.id)).toEqual(['goal', 'child-active', 'active'])
    expect(applyTaskFilter(input, {
      search: '', filter: parseWorkspaceUrl('/?completed=0').filter,
    }, new Date()).map((task) => task.id)).toEqual(['goal', 'child-active', 'active'])
    for (const id of ['child-archived', 'child-discarded']) {
      expect(applyTaskFilter(input, { search: '步骤', filter: DEFAULT_FILTER_STATE }, new Date()).map((task) => task.id))
        .not.toContain(id)
    }
  })

  it('labels the checkbox 「隐藏已完成」 bound to the inverse', async () => {
    const user = userEvent.setup()
    render(<WorkspaceProvider><FilterBar tasks={[]} /></WorkspaceProvider>)
    await user.click(screen.getByText('更多筛选'))
    const checkbox = screen.getByRole('checkbox', { name: '隐藏已完成' })
    expect(checkbox).not.toBeChecked()
    await user.click(checkbox)
    expect(checkbox).toBeChecked()
    expect(parseWorkspaceUrl(window.location.href).filter.includeCompleted).toBe(false)
    expect(new URL(window.location.href).searchParams.get('completed')).toBe('0')
    await user.click(checkbox)
    expect(checkbox).not.toBeChecked()
    expect(parseWorkspaceUrl(window.location.href).filter.includeCompleted).toBe(true)
    expect(new URL(window.location.href).searchParams.has('completed')).toBe(false)
  })
})

describe('Task 3 RED: closed rows and graph nodes are visible by default', () => {
  it('shows the done row with a truthful 已完成 pill and the done graph node without a status word', async () => {
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    const row = conciseRow('closed')
    expect(row).toBeInTheDocument()
    expect(row).toHaveClass('is-closed')
    expect(row?.querySelector('.concise-lifecycle-pill')).toHaveTextContent('已完成')
    expect(graphNode('closed')).toBeInTheDocument()
    expect(graphNode('closed')?.getAttribute('aria-label')).toMatch(/^图节点：/)
    expect(graphNode('closed')?.getAttribute('aria-label')).not.toMatch(/已结束/)
    // Closed children stay nested under their displayed parent in manual order.
    expect(conciseRow('child-done')).toHaveClass('is-nested')
    expect(conciseRow('child-done')?.querySelector('.concise-lifecycle-pill')).toHaveTextContent('已完成')
    // MIGRATED (归档移出工作台): archived and discarded tasks live only in the 归档 view.
    expect(conciseRow('child-archived')).toBeNull()
    expect(conciseRow('child-discarded')).toBeNull()
    expect(graphNode('child-archived')).toBeNull()
    expect(graphNode('child-discarded')).toBeNull()
    const ids = rowIds()
    expect(ids).toEqual(['goal', 'child-active', 'child-done', 'active', 'closed'])
    expect(ids.indexOf('closed')).toBeGreaterThan(ids.indexOf('active'))
  })

  it('hides done rows and nodes through the checkbox and through ?completed=0', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    await user.click(screen.getByText('更多筛选'))
    await user.click(screen.getByRole('checkbox', { name: '隐藏已完成' }))
    await waitFor(() => expect(graphNode('closed')).toBeNull())
    expect(conciseRow('closed')).toBeNull()
    expect(conciseRow('child-done')).toBeNull()
    expect(conciseRow('child-archived')).toBeNull()
    expect(conciseRow('child-discarded')).toBeNull()
    expect(conciseRow('active')).toBeInTheDocument()
    expect(graphNode('active')).toBeInTheDocument()
  })

  it('loads the default included, ?completed=0 hidden and ?completed=1 included (legacy URL compatibility)', async () => {
    const defaultView = render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    expect(conciseRow('closed')).toBeInTheDocument()
    expect(graphNode('closed')).toBeInTheDocument()
    expect(conciseRow('child-archived')).toBeNull()
    expect(graphNode('child-discarded')).toBeNull()
    defaultView.unmount()

    window.history.replaceState(null, '', '/?completed=0')
    const hidden = render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    expect(conciseRow('closed')).toBeNull()
    expect(graphNode('closed')).toBeNull()
    expect(conciseRow('child-archived')).toBeNull()
    expect(graphNode('child-discarded')).toBeNull()
    hidden.unmount()

    window.history.replaceState(null, '', '/?completed=1')
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    expect(conciseRow('closed')).toBeInTheDocument()
    expect(graphNode('closed')).toBeInTheDocument()
    expect(conciseRow('child-archived')).toBeNull()
    expect(graphNode('child-discarded')).toBeNull()
  })
})
