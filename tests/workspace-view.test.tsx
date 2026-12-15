// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { useCallback, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { useWorkspace, WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { WORKSPACE_PREFERENCES_STORAGE_KEY } from '../src/web/workspace/preferences'
import type { LogicalTaskNavigation } from '../src/web/workspace/task-navigation'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const originalGetContext = HTMLCanvasElement.prototype.getContext

function dependency(id: string, predecessorId: string, successorId: string, kind: Dependency['kind'] = 'finish-to-start'): Dependency {
  return { id, predecessorId, successorId, kind, source: 'human-report', revision: 0 }
}

function chainSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [
      makeTask({ id: 'goal', title: '目标甲' }),
      makeTask({ id: 'a', parentId: 'goal', title: '确认日期', nextAction: '确认日期' }),
      makeTask({ id: 'b', parentId: 'goal', title: '准备装备', nextAction: '准备装备' }),
      makeTask({ id: 'c', parentId: 'goal', title: '采购食物', nextAction: '采购食物' }),
      makeTask({ id: 'd', parentId: 'goal', title: '装车出发', nextAction: '装车出发' }),
      makeTask({ id: 'related', parentId: 'goal', title: '露营清单', nextAction: '整理露营清单' }),
      makeTask({ id: 'outside', parentId: 'goal', title: '无关任务', nextAction: '保持独立' }),
    ],
    dependencies: [
      dependency('a-b', 'a', 'b'),
      dependency('b-c', 'b', 'c'),
      dependency('c-d', 'c', 'd'),
      dependency('b-related', 'b', 'related', 'related'),
    ],
    progressEntries: [],
  }
}

function goalSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [
      makeTask({ id: 'goal', title: '目标甲' }),
      makeTask({ id: 'leaf-a', parentId: 'goal', title: '目标子项甲', nextAction: '完成子项甲' }),
      makeTask({ id: 'leaf-b', parentId: 'goal', title: '目标子项乙', nextAction: '完成子项乙' }),
      makeTask({ id: 'other', title: '无关任务', nextAction: '保持独立' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function completedSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [
      makeTask({ id: 'active', title: '开放任务', nextAction: '继续推进' }),
      makeTask({ id: 'closed', title: '已完成任务', nextAction: '收尾', lifecycle: 'done' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.concise-row[data-task-id]'))
    .map((row) => row.dataset.taskId ?? '')
}

function graphNode(taskId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-graph-target="${taskId}"]`)
}

interface ConnectedWorkspaceViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds: ReadonlySet<string>
  onEditTask: (taskId: string) => void
  onSelectTask: (taskId: string) => void
}

function ConnectedWorkspaceView({
  snapshot,
  visibleTaskIds,
  onEditTask,
  onSelectTask,
}: ConnectedWorkspaceViewProps) {
  const { state, selectTask } = useWorkspace()
  const navigation = useRef<LogicalTaskNavigation | null>(null)
  const registerNavigation = useCallback((next: LogicalTaskNavigation | null) => {
    navigation.current = next
  }, [])
  const getNavigationSequence = useCallback(() => 0, [])

  return (
    <WorkspaceView
      snapshot={snapshot}
      visibleTaskIds={visibleTaskIds}
      selectedTaskId={state.selectedTask}
      onSelectTask={(taskId) => {
        onSelectTask(taskId)
        selectTask(taskId, { inspector: true, action: null })
      }}
      onEditTask={(taskId) => {
        onEditTask(taskId)
        selectTask(taskId, { inspector: true, action: null })
      }}
      onClearFilters={() => {}}
      onRegisterTaskNavigation={registerNavigation}
      getNavigationSequence={getNavigationSequence}
    />
  )
}

interface RenderWorkspaceViewOptions {
  snapshot?: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  url?: string
  onEditTask?: (taskId: string) => void
  onSelectTask?: (taskId: string) => void
}

function renderWorkspaceView({
  snapshot = chainSnapshot(),
  visibleTaskIds = new Set(snapshot.tasks.map((task) => task.id)),
  url = '/',
  onEditTask = vi.fn<(taskId: string) => void>(),
  onSelectTask = vi.fn<(taskId: string) => void>(),
}: RenderWorkspaceViewOptions = {}) {
  window.history.replaceState(null, '', url)
  const view = render(
    <WorkspaceProvider>
      <ConnectedWorkspaceView
        snapshot={snapshot}
        visibleTaskIds={visibleTaskIds}
        onEditTask={onEditTask}
        onSelectTask={onSelectTask}
      />
    </WorkspaceProvider>,
  )
  return { ...view, onEditTask, onSelectTask }
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getSnapshotMock.mockResolvedValue(chainSnapshot())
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

describe('WorkspaceView graph-list linkage', () => {
  it('renders the common scope and links a leaf graph node to a highlighted scrolled list row', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    const { container, onSelectTask } = renderWorkspaceView()
    // MIGRATED COUNT PIN: six leaf node rects + one parent title band.
    expect(document.querySelectorAll('[data-graph-node]')).toHaveLength(6)
    expect(document.querySelectorAll('[data-graph-band]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-graph-target]')).toHaveLength(7)
    expect(rowIds(container)).toHaveLength(7)
    // The parent goal stays in the list and its children are nested beneath it.
    expect(container.querySelector('.concise-row[data-task-id="goal"]')).not.toHaveClass('is-nested')
    expect(container.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-nested')

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /图节点：准备装备/ }))

    expect(onSelectTask).toHaveBeenCalledWith('b')
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('b')
    expect(graphNode('b')).toHaveClass('is-selected')
    await waitFor(() => expect(container.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-selected'))
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' }))
  })

  it('highlights and traces the selected graph node after a concise row click', async () => {
    const { container } = renderWorkspaceView()
    const user = userEvent.setup()
    await user.click(container.querySelector<HTMLElement>('.concise-row[data-task-id="c"]')!)

    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('c')
    await waitFor(() => expect(graphNode('c')).toHaveClass('is-selected'))
    expect(graphNode('b')).toHaveClass('is-upstream')
    expect(graphNode('d')).toHaveClass('is-downstream')
    expect(container.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-upstream')
    expect(container.querySelector('.concise-row[data-task-id="d"]')).toHaveClass('is-downstream')
  })

  it('opens a parent goal and filters/highlights only its descendant leaves without a dead click', async () => {
    const onEditTask = vi.fn<(taskId: string) => void>()
    const onSelectTask = vi.fn<(taskId: string) => void>()
    const { container } = renderWorkspaceView({ snapshot: goalSnapshot(), onEditTask, onSelectTask })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /图节点：目标甲/ }))

    expect(onEditTask).toHaveBeenCalledWith('goal')
    expect(onSelectTask).toHaveBeenCalledWith('goal')
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('goal')
    expect(graphNode('goal')).toHaveClass('is-selected')
    expect(rowIds(container).sort()).toEqual(['goal', 'leaf-a', 'leaf-b'])
    expect(container.querySelector('.concise-row[data-task-id="leaf-a"]')).toHaveClass('is-goal-highlight')
    expect(container.querySelector('.concise-row[data-task-id="leaf-b"]')).toHaveClass('is-goal-highlight')
    expect(container.querySelector('.workspace-list')).toHaveAttribute('data-goal-task-id', 'goal')
  })

  it('reconciles goal focus when selection is cleared externally', async () => {
    const { container } = renderWorkspaceView({ snapshot: goalSnapshot() })
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /图节点：目标甲/ }))

    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('goal')
    expect(rowIds(container).sort()).toEqual(['goal', 'leaf-a', 'leaf-b'])
    expect(container.querySelector('.workspace-list')).toHaveClass('is-goal-focused')
    expect(container.querySelector('.workspace-list')).toHaveAttribute('data-goal-task-id', 'goal')

    await act(async () => {
      window.history.pushState(null, '', '/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    await waitFor(() => expect(rowIds(container).sort()).toEqual(['goal', 'leaf-a', 'leaf-b', 'other']))
    expect(container.querySelector('.workspace-list')).not.toHaveClass('is-goal-focused')
    expect(container.querySelector('.workspace-list')).not.toHaveAttribute('data-goal-task-id')
    expect(graphNode('goal')).not.toHaveClass('is-selected')
  })

  it('filters the concise list to the selected neighborhood and follows the graph trace scope', async () => {
    const { container } = renderWorkspaceView({ url: '/?selected=b' })
    const user = userEvent.setup()
    const toggle = screen.getByRole('checkbox', { name: '只看所选上下游' })
    expect(toggle).toBeEnabled()

    await user.click(toggle)
    expect(rowIds(container).sort()).toEqual(['a', 'b', 'c', 'd', 'related'])
    expect(container.querySelector('.concise-row[data-task-id="outside"]')).toBeNull()

    await user.selectOptions(screen.getByLabelText('追溯范围'), 'direct')
    expect(rowIds(container).sort()).toEqual(['a', 'b', 'c', 'related'])
    expect(container.querySelector('.concise-row[data-task-id="d"]')).toBeNull()
  })

  it('disables the neighborhood toggle with no selection and does not filter when selection is cleared', async () => {
    const { container } = renderWorkspaceView()
    expect(within(container).getByRole('checkbox', { name: '只看所选上下游' })).toBeDisabled()
    expect(rowIds(container).sort()).toEqual(['a', 'b', 'c', 'd', 'goal', 'outside', 'related'])

    const selectedView = renderWorkspaceView({ url: '/?selected=b' })
    const user = userEvent.setup()
    await user.click(within(selectedView.container).getByRole('checkbox', { name: '只看所选上下游' }))
    expect(rowIds(selectedView.container)).toHaveLength(5)

    await act(async () => {
      window.history.pushState(null, '', '/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(rowIds(selectedView.container).sort()).toEqual(['a', 'b', 'c', 'd', 'goal', 'outside', 'related']))
    expect(within(selectedView.container).getByRole('checkbox', { name: '只看所选上下游' })).toBeDisabled()
  })

  // I2 migrated: focus is a count + highlight, while manual order keeps the
  // goal group contiguous instead of pulling it to the top by attention.
  it('keeps a focused step contiguous under its goal in manual root order', () => {
    window.localStorage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1, focusTaskIds: ['focus-step'], savedFilters: [],
    }))
    const goal = makeTask({ id: 'focus-goal', title: '聚焦目标', order: 0, nextAction: '' })
    const focusStep = makeTask({ id: 'focus-step', parentId: goal.id, title: '聚焦步骤', order: 0, nextAction: '推进' })
    const intervention = makeTask({ id: 'intervention', title: '受阻任务', order: 1, blockedPeople: ['阻塞者'] })
    const ready = makeTask({ id: 'ready', title: '可推进任务', order: 2, nextAction: '推进' })
    const snapshot: WorkspaceSnapshot = { revision: 0, tasks: [goal, focusStep, intervention, ready], dependencies: [], progressEntries: [] }
    const { container } = renderWorkspaceView({ snapshot })
    expect(rowIds(container)).toEqual(['focus-goal', 'focus-step', 'intervention', 'ready'])
    expect(container.querySelector('.concise-row[data-task-id="focus-step"]')).toHaveClass('is-nested')
    expect(container.querySelector('.concise-row[data-task-id="focus-step"]')).toHaveClass('is-focused')
    expect(container.querySelector('.concise-row[data-task-id="focus-goal"]'))
      .toHaveAttribute('data-attention-band', 'focus')
    expect(container.querySelector('.concise-focus-count')).toHaveTextContent('当前聚焦 1 项')
  })

  // I3 migrated: 包含已完成 keeps closed members visible inside their group;
  // manual task.order decides root placement.
  it('keeps manual root order and group contiguity with a done child', () => {
    const goal = makeTask({ id: 'done-child-goal', title: '含完成步骤的目标', order: 0, nextAction: '' })
    const readyStep = makeTask({ id: 'done-child-ready', parentId: goal.id, title: '可推进步骤', order: 0, nextAction: '推进' })
    const doneStep = makeTask({ id: 'done-child-done', parentId: goal.id, title: '已完成步骤', order: 1, lifecycle: 'done' })
    const future = makeTask({ id: 'done-child-future', title: '未来任务', order: 1, plannedStart: '2999-01-01' })
    const closed = makeTask({ id: 'done-child-closed', title: '已结束任务', order: 2, lifecycle: 'done' })
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [goal, readyStep, doneStep, future, closed],
      dependencies: [],
      progressEntries: [],
    }
    const { container } = renderWorkspaceView({ snapshot })
    const ids = rowIds(container)
    expect(ids.indexOf('done-child-goal')).toBeLessThan(ids.indexOf('done-child-future'))
    expect(ids.indexOf('done-child-goal')).toBeLessThan(ids.indexOf('done-child-closed'))
    expect(container.querySelector('.concise-row[data-task-id="done-child-done"]')).toHaveClass('is-nested')
  })
})

describe('App workspace navigation and scope', () => {
  it('uses workspace as the default, exposes exactly five views, and renders the graph and list', async () => {
    getSnapshotMock.mockResolvedValue(completedSnapshot())
    const user = userEvent.setup()
    render(<App />)

    expect(await screen.findByRole('heading', { name: '任务工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '任务工作台' })).toHaveAttribute('aria-current', 'page')
    const navigation = screen.getByRole('navigation', { name: '主导航' })
    for (const label of ['任务工作台', '甘特图', '每日完成情况', '修改历史', '归档']) {
      expect(within(navigation).getByRole('button', { name: label })).toBeVisible()
    }
    expect(within(navigation).getAllByRole('button')).toHaveLength(5)
    expect(screen.getByRole('region', { name: '工作台依赖图' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '工作台清单' })).toBeInTheDocument()

    await user.click(within(navigation).getByRole('button', { name: '甘特图' }))
    expect(await screen.findByRole('heading', { name: '甘特图' })).toBeInTheDocument()
    await user.click(within(navigation).getByRole('button', { name: '任务工作台' }))
    expect(await screen.findByRole('heading', { name: '任务工作台' })).toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).view).toBe('workspace')
  })

  // MIGRATED (Task 3): closed tasks are visible by DEFAULT; the inverse
  // 「隐藏…」 checkbox now produces the old hidden state. Both directions are
  // pinned here, so the migration is stronger than the original one-way check.
  it('shows closed tasks in both panes by default and hides them through 隐藏已完成', async () => {
    window.history.replaceState(null, '', '/?view=workspace')
    getSnapshotMock.mockResolvedValue(completedSnapshot())
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('region', { name: '工作台清单' })
    expect(graphNode('closed')).toBeInTheDocument()
    const closedRow = document.querySelector('.concise-row[data-task-id="closed"]')
    expect(closedRow).toHaveTextContent('状态：已结束')
    expect(closedRow?.querySelector('.concise-lifecycle-pill')).toHaveTextContent('已完成')
    expect(parseWorkspaceUrl(window.location.href).filter.includeCompleted).toBe(true)

    await user.click(screen.getByText('更多筛选'))
    const hide = screen.getByRole('checkbox', { name: '隐藏已完成' })
    expect(hide).not.toBeChecked()
    await user.click(hide)
    await waitFor(() => expect(graphNode('closed')).toBeNull())
    expect(document.querySelector('.concise-row[data-task-id="closed"]')).toBeNull()
    expect(parseWorkspaceUrl(window.location.href).filter.includeCompleted).toBe(false)
    expect(new URL(window.location.href).searchParams.get('completed')).toBe('0')

    await user.click(hide)
    await waitFor(() => expect(graphNode('closed')).toBeInTheDocument())
    expect(parseWorkspaceUrl(window.location.href).filter.includeCompleted).toBe(true)
  })

  it('shows no comparison tray, even for a legacy comparison URL', async () => {
    window.history.replaceState(null, '', '/?view=workspace&compare=active&compare=closed')
    getSnapshotMock.mockResolvedValue(completedSnapshot())
    render(<App />)

    await screen.findByRole('region', { name: '工作台清单' })
    expect(screen.queryByRole('complementary', { name: '比较选择' })).not.toBeInTheDocument()
  })
})

describe('App graph selection and floating card lifecycle', () => {
  it('opens the floating card on a cold leaf graph node click', async () => {
    getSnapshotMock.mockResolvedValue(chainSnapshot())
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })
    expect(document.querySelector('.task-card')).toBeNull()

    await user.click(screen.getByRole('button', { name: /图节点：准备装备/ }))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'b', inspector: true })
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    expect(document.querySelector('.task-card-hero')).toHaveTextContent('准备装备')
    expect(graphNode('b')).toHaveClass('is-selected')
  })

  it('deselects and clears the graph highlight when the same graph node is clicked twice', async () => {
    getSnapshotMock.mockResolvedValue(chainSnapshot())
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })

    await user.click(screen.getByRole('button', { name: /图节点：准备装备/ }))
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('b')
    expect(graphNode('b')).toHaveClass('is-selected')
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    expect(document.querySelector('.task-card-hero')).toHaveTextContent('准备装备')

    await user.click(screen.getByRole('button', { name: /图节点：准备装备/ }))
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    expect(graphNode('b')).not.toHaveClass('is-selected')
    expect(document.querySelector('.task-card')).toBeNull()
  })

  it('switches the card content when a different graph node is selected', async () => {
    getSnapshotMock.mockResolvedValue(chainSnapshot())
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('region', { name: '工作台清单' })

    await user.click(screen.getByRole('button', { name: /图节点：采购食物/ }))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'c', inspector: true })
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    expect(document.querySelector('.task-card-hero')).toHaveTextContent('采购食物')

    await user.click(screen.getByRole('button', { name: /图节点：准备装备/ }))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'b', inspector: true })
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    expect(document.querySelector('.task-card-hero')).toHaveTextContent('准备装备')
    expect(document.querySelector('.task-card-hero')).not.toHaveTextContent('采购食物')
  })

  it('gives the workspace full width while the floating card is open', async () => {
    getSnapshotMock.mockResolvedValue(chainSnapshot())
    const user = userEvent.setup()
    render(<App />)
    const rowC = await screen.findByRole('article', { name: '简洁项：采购食物' })
    await user.click(rowC)

    const layout = document.querySelector<HTMLElement>('.workspace-layout')!
    const primary = document.querySelector<HTMLElement>('.workspace-primary')!
    expect(layout).not.toHaveClass('has-inspector')
    expect(primary.parentElement).toBe(layout)
    expect(layout.querySelectorAll(':scope > *')).toHaveLength(1)
    expect(document.querySelector('.task-inspector-desktop-dock')).toBeNull()
  })
})

describe('WorkspaceView layout and accessibility', () => {
  it('names both regions, keeps graph/list keyboard targets, and passes axe-core', async () => {
    const { container } = renderWorkspaceView({ snapshot: goalSnapshot() })
    expect(screen.getByRole('region', { name: '工作台依赖图' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '工作台清单' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /图节点：目标子项甲/ })).toHaveAttribute('tabindex', '0')
    expect(container.querySelector('.concise-row[data-task-id="leaf-a"]')).toHaveAttribute('tabindex', '0')
    expect(container.querySelector('div[aria-label]:not([role])')).toBeNull()
    expect(container.querySelector('span[aria-label]:not([role])')).toBeNull()

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    })
    expect(results.violations.map((violation) => violation.id)).toEqual([])
  })

  it('uses 7/3 token surfaces, upstream/downstream colors, and a stacked narrow layout', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/web/styles.css'), 'utf8')
    expect(css).toMatch(/\.workspace-view-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*7fr\)\s+minmax\(0,\s*3fr\)/)
    expect(css).toMatch(/@media \(max-width: 800px\)\s*\{\s*\.workspace-view-layout\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(css).toContain('border-radius: var(--radius)')
    expect(css).toContain('.dependency-graph-node.is-upstream > rect')
    expect(css).toContain('.concise-row.is-downstream')
  })
})
