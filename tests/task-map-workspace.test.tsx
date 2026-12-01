// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { TaskMapView } from '../src/web/views/TaskMapView'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

function task(overrides: Partial<Task>): Task {
  return makeTask({
    outcome: '可验证结果',
    nextAction: '推进任务',
    criteria: [{ id: `${overrides.id ?? 'task'}-required`, text: '必需验收', required: true, satisfied: false }],
    ...overrides,
  })
}

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
  progressEntries: ProgressEntry[] = [],
): WorkspaceSnapshot {
  return { revision: 8, tasks, dependencies, progressEntries }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  source: Dependency['source'] = 'human-report',
): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0 }
}

function evidence(overrides: Partial<ProgressEntry>): ProgressEntry {
  return {
    id: 'evidence',
    taskId: 'task',
    kind: 'external-evidence',
    summary: '外部验证',
    observedStageId: 'implement',
    externalRef: { kind: 'ci', label: 'CI' },
    observedAt: '2026-11-10T08:00:00.000Z',
    createdAt: '2026-11-10T08:00:00.000Z',
    conflict: false,
    revision: 0,
    ...overrides,
  }
}

function nestedFixture() {
  const first = task({ id: 'first', title: '第一目标', order: 0 })
  const branch = task({ id: 'branch', parentId: 'first', title: '接口组', order: 0 })
  const deep = task({ id: 'deep', parentId: 'branch', title: '深层 MR', order: 0 })
  const second = task({ id: 'second', title: '第二目标', order: 1 })
  const secondChild = task({ id: 'second-child', parentId: 'second', title: '第二子任务', order: 0 })
  const independent = task({ id: 'independent', title: '独立任务', order: 2 })
  const input = snapshot([first, branch, deep, second, secondChild, independent])
  return { input, first, branch, deep, second, secondChild, independent }
}

function searchFixture() {
  const goal = task({ id: 'search-goal', title: '支付交付目标', order: 0 })
  const branch = task({ id: 'search-branch', parentId: goal.id, title: '支付接口组', order: 0 })
  const mergeRequest = task({
    id: 'search-mr', parentId: branch.id, title: '支付接口', order: 0,
    externalRefs: [{ kind: 'merge-request', label: '支付 MR !581', externalId: 'MR-581' }],
  })
  const external = task({
    id: 'search-external', parentId: branch.id, title: '订单接口', order: 1,
    externalRefs: [{ kind: 'repository', label: '订单仓库外部参考', externalId: 'REPO-ORDER-77' }],
  })
  const unrelated = task({ id: 'search-unrelated', title: '无关目标', order: 1 })
  return {
    input: snapshot([goal, branch, mergeRequest, external, unrelated]),
    goal,
    branch,
    mergeRequest,
    external,
    unrelated,
  }
}

function toggle(title: string, expanded: boolean) {
  return screen.getByRole('button', { name: `${expanded ? '折叠' : '展开'}目标：${title}` })
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('collapsible goal map', () => {
  it('expands only the documented first-root fallback when no task is selected or focused', () => {
    const { input } = nestedFixture()
    render(
      <TaskMapView
        snapshot={input}
        visibleTaskIds={new Set(input.tasks.map((item) => item.id))}
        filterActive={false}
      />,
    )

    expect(toggle('第一目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('第二目标', false)).toHaveAttribute('aria-expanded', 'false')
    expect(toggle('接口组', false)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('listitem', { name: '任务：接口组' })).toBeVisible()
    expect(screen.queryByRole('region', { name: '目标汇总：第一目标' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '目标汇总：接口组' })).toBeVisible()
    expect(screen.queryByRole('listitem', { name: '任务：深层 MR' })).not.toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: '任务：第二子任务' })).not.toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: '任务：独立任务' })).toBeVisible()
    for (const title of ['第一目标', '第二目标', '接口组']) {
      const control = title === '接口组' ? toggle(title, false) : toggle(title, title === '第一目标')
      const controlledId = control.getAttribute('aria-controls')
      expect(controlledId).toBeTruthy()
      expect(document.getElementById(controlledId!)).not.toBeNull()
    }
  })

  it('expands the selected task ancestor path without opening unrelated roots', () => {
    const { input } = nestedFixture()
    render(<TaskMapView snapshot={input} selectedTaskId="deep" onEditTask={vi.fn()} />)

    expect(toggle('第一目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('接口组', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('第二目标', false)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('listitem', { name: '任务：深层 MR' })).toBeVisible()
    expect(screen.getByRole('button', { name: '查看任务：深层 MR' })).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByRole('listitem', { name: '任务：第二子任务' })).not.toBeInTheDocument()
  })

  it('uses a focused task goal as the current goal when there is no selection', () => {
    const { input } = nestedFixture()
    render(<TaskMapView snapshot={input} focusedTaskIds={['second-child']} />)

    expect(toggle('第二目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('第一目标', false)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('listitem', { name: '任务：第二子任务' })).toBeVisible()
    expect(screen.queryByRole('listitem', { name: '任务：接口组' })).not.toBeInTheDocument()
  })

  it('keeps a selected current goal collapsed across remount and reveals a later selected path', () => {
    const { input } = nestedFixture()
    const first = render(<TaskMapView snapshot={input} selectedTaskId="deep" />)

    fireEvent.click(toggle('接口组', true))
    fireEvent.click(toggle('第一目标', true))
    expect(screen.getByRole('button', { name: /目标：第一目标/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listitem', { name: '任务：深层 MR' })).not.toBeInTheDocument()
    first.unmount()

    const remounted = render(<TaskMapView snapshot={input} selectedTaskId="deep" />)
    expect(screen.getByRole('button', { name: /目标：第一目标/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listitem', { name: '任务：深层 MR' })).not.toBeInTheDocument()

    remounted.rerender(<TaskMapView snapshot={input} selectedTaskId="second-child" />)
    expect(toggle('第二目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listitem', { name: '任务：第二子任务' })).toBeVisible()
    expect(screen.getByRole('button', { name: /目标：第一目标/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('keeps the default current goal collapsed across remount when there is no selection', () => {
    const { input } = nestedFixture()
    const first = render(<TaskMapView snapshot={input} />)
    fireEvent.click(toggle('第一目标', true))
    expect(screen.getByRole('button', { name: /目标：第一目标/ })).toHaveAttribute('aria-expanded', 'false')
    first.unmount()

    render(<TaskMapView snapshot={input} />)
    expect(screen.getByRole('button', { name: /目标：第一目标/ })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listitem', { name: '任务：接口组' })).not.toBeInTheDocument()
  })

  it('persists keyboard-driven expansion across remounts without changing the URL', async () => {
    const { input } = nestedFixture()
    const user = userEvent.setup()
    const first = render(<TaskMapView snapshot={input} />)
    const originalUrl = window.location.href

    toggle('第二目标', false).focus()
    await user.keyboard('{Enter}')
    expect(toggle('第二目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listitem', { name: '任务：第二子任务' })).toBeVisible()
    expect(window.location.href).toBe(originalUrl)
    first.unmount()

    render(<TaskMapView snapshot={input} />)
    expect(toggle('第二目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listitem', { name: '任务：第二子任务' })).toBeVisible()
    toggle('第二目标', true).focus()
    await user.keyboard(' ')
    expect(toggle('第二目标', false)).toHaveAttribute('aria-expanded', 'false')
    expect(window.location.href).toBe(originalUrl)
  })

  it('shows truthful mixed-descendant summaries and opens the genuine next actionable task', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-19T12:00:00.000Z'))
    const predecessor = task({ id: 'outside-predecessor', title: '鉴权前置', order: 0 })
    const goal = task({ id: 'mixed-goal', title: '混合目标', order: 1, stageId: 'clarify' })
    const ready = task({
      id: 'ready-mr', parentId: goal.id, title: '支付 MR', order: 0,
      templateId: 'development', stageId: 'implement', nextAction: '提交支付接口检视',
      criteria: [{ id: 'ready-criterion', text: '支付验收', required: true, satisfied: true }],
    })
    const waiting = task({
      id: 'waiting-mr', parentId: goal.id, title: '订单 MR', order: 1,
      templateId: 'development', stageId: 'review',
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '' },
    })
    const blocked = task({
      id: 'blocked-mr', parentId: goal.id, title: '库存 MR', order: 2,
      templateId: 'development', stageId: 'verify',
    })
    const done = task({
      id: 'done-mr', parentId: goal.id, title: '历史 MR', order: 3,
      templateId: 'development', stageId: 'acceptance', lifecycle: 'done',
      criteria: [{ id: 'done-criterion', text: '历史验收', required: true, satisfied: true }],
    })
    const input = snapshot(
      [predecessor, goal, ready, waiting, blocked, done],
      [dependency('mixed-blocker', predecessor.id, blocked.id)],
      [
        evidence({ id: 'older-evidence', taskId: ready.id, observedAt: '2026-11-09T08:00:00.000Z', createdAt: '2026-11-09T08:00:00.000Z' }),
        evidence({
          id: 'latest-conflict', taskId: blocked.id, conflict: true,
          externalRef: { kind: 'ci', label: 'CI 库存 #90' },
        }),
      ],
    )
    const onEditTask = vi.fn()
    render(<TaskMapView snapshot={input} onEditTask={onEditTask} />)

    const summary = screen.getByRole('region', { name: '目标汇总：混合目标' })
    expect(summary).toHaveTextContent('总计 4 项 · 完成 1 项')
    expect(summary).toHaveTextContent('实现：1')
    expect(summary).toHaveTextContent('他人检视：1')
    expect(summary).toHaveTextContent('合入后验证：1')
    expect(summary).toHaveTextContent('待验收：1')
    expect(summary).toHaveTextContent('可推进 1')
    expect(summary).toHaveTextContent('等待中 1')
    expect(summary).toHaveTextContent('已阻塞 1')
    expect(summary).toHaveTextContent('必需完成条件：2/4 项已满足')
    expect(summary).toHaveTextContent('最近外部证据：CI 库存 #90 · 9 天前')
    expect(summary).toHaveTextContent('证据存在冲突，需人工核对')
    expect(summary).toHaveTextContent('下一行动：提交支付接口检视')
    expect(summary).toHaveTextContent('支付 MR')
    expect(summary).not.toHaveTextContent('%')

    fireEvent.click(screen.getByRole('button', { name: '打开下一行动：支付 MR' }))
    expect(onEditTask).toHaveBeenCalledWith('ready-mr')
  })

  it('omits the no-evidence placeholder from map leaf nodes', () => {
    const leaf = task({ id: 'plain-mr', title: '普通 MR', templateId: 'development', stageId: 'implement' })
    render(<TaskMapView snapshot={snapshot([leaf])} onEditTask={vi.fn()} />)
    expect(screen.queryByText(/暂无外部证据/)).not.toBeInTheDocument()
    expect(screen.getByText(/默认展开当前目标/)).toHaveClass('visually-hidden')
  })

  it('keeps real evidence and conflict visible on map leaf nodes', () => {
    const leaf = task({ id: 'ev-mr', title: '证据 MR', templateId: 'development', stageId: 'implement' })
    const entry = evidence({ id: 'ev', taskId: leaf.id, conflict: true, externalRef: { kind: 'ci', label: 'CI 叶 #7' } })
    render(<TaskMapView snapshot={snapshot([leaf], [], [entry])} onEditTask={vi.fn()} />)
    expect(screen.getByText(/最近外部证据：CI 叶 #7/)).toBeInTheDocument()
    expect(screen.getByText('证据存在冲突，需人工核对')).toBeInTheDocument()
  })

  it('reveals only matching visible paths during filtering and keeps full-domain parent context', () => {
    const { input } = searchFixture()
    const visibleTaskIds = new Set(['search-mr'])
    const view = render(
      <TaskMapView snapshot={input} visibleTaskIds={visibleTaskIds} filterActive />,
    )

    expect(toggle('支付交付目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('支付接口组', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listitem', { name: '任务：支付接口' })).toBeVisible()
    expect(screen.queryByRole('listitem', { name: '任务：订单接口' })).not.toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: '任务：无关目标' })).not.toBeInTheDocument()
    expect(screen.getByRole('listitem', { name: '任务：支付交付目标' })).toHaveAttribute('data-filtered-context', 'true')
    expect(screen.getByRole('note', { name: '筛选上下文：支付交付目标' })).toBeVisible()
    expect(screen.getByRole('note', { name: '筛选上下文：支付接口组' })).toBeVisible()
    expect(screen.queryByRole('region', { name: '目标汇总：支付交付目标' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '目标汇总：支付接口组' })).not.toBeInTheDocument()

    fireEvent.click(toggle('支付接口组', true))
    expect(toggle('支付接口组', false)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('region', { name: '目标汇总：支付接口组' })).toHaveTextContent('总计 2 项')
    expect(screen.queryByRole('listitem', { name: '任务：支付接口' })).not.toBeInTheDocument()
    view.unmount()

    const remounted = render(
      <TaskMapView snapshot={input} visibleTaskIds={visibleTaskIds} filterActive />,
    )
    expect(toggle('支付接口组', false)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listitem', { name: '任务：支付接口' })).not.toBeInTheDocument()
    fireEvent.click(toggle('支付接口组', false))
    expect(toggle('支付接口组', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listitem', { name: '任务：支付接口' })).toBeVisible()

    remounted.rerender(
      <TaskMapView snapshot={input} visibleTaskIds={visibleTaskIds} filterActive={false} />,
    )
    expect(toggle('支付交付目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('支付接口组', false)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listitem', { name: '任务：支付接口' })).not.toBeInTheDocument()
  })

  it('keeps independent, orphan, and cycle tasks on unique labeled navigation paths', () => {
    const independent = task({ id: 'single', title: '独立任务', order: 0 })
    const orphan = task({ id: 'orphan', parentId: 'missing-parent', title: '缺失父级任务', order: 1 })
    const cycleA = task({ id: 'cycle-a', parentId: 'cycle-b', title: '循环目标甲', order: 2 })
    const cycleB = task({ id: 'cycle-b', parentId: 'cycle-a', title: '循环目标乙', order: 3 })
    const { container } = render(
      <TaskMapView snapshot={snapshot([independent, orphan, cycleA, cycleB])} selectedTaskId="cycle-b" />,
    )

    expect(screen.getByRole('listitem', { name: '任务：独立任务' })).toBeVisible()
    expect(screen.getByRole('listitem', { name: '任务：缺失父级任务' })).toHaveTextContent('原父级缺失，已作为独立目标显示')
    expect(screen.getByRole('listitem', { name: '任务：循环目标甲' })).toHaveTextContent('检测到循环父子关系')
    expect(screen.getByRole('listitem', { name: '任务：循环目标乙' })).toBeVisible()
    expect(screen.getByRole('listitem', { name: '任务：循环目标乙' })).toHaveTextContent('检测到循环父子关系')
    expect(container.querySelectorAll('[data-task-id]')).toHaveLength(4)
    expect(new Set([...container.querySelectorAll('[data-task-id]')].map((node) => node.getAttribute('data-task-id'))).size).toBe(4)
    expect(container).not.toHaveTextContent('missing-parent')
  })
})

describe('goal map workspace integration', () => {
  it('finds MR and external-reference matches beneath collapsed ancestors using the full snapshot', async () => {
    const { input } = searchFixture()
    getSnapshotMock.mockResolvedValue(input)
    window.history.replaceState(null, '', '/?view=map')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 5 项任务')

    await user.type(screen.getByLabelText('搜索任务'), 'MR-581')
    expect(await screen.findByRole('listitem', { name: '任务：支付接口' })).toBeVisible()
    expect(toggle('支付交付目标', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('支付接口组', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('listitem', { name: '任务：订单接口' })).not.toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: '任务：无关目标' })).not.toBeInTheDocument()
    expect(screen.getByRole('note', { name: '筛选上下文：支付交付目标' })).toBeVisible()
    expect(screen.queryByRole('region', { name: '目标汇总：支付交付目标' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '目标汇总：支付接口组' })).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText('搜索任务'))
    await user.type(screen.getByLabelText('搜索任务'), 'REPO-ORDER-77')
    expect(await screen.findByRole('listitem', { name: '任务：订单接口' })).toBeVisible()
    expect(screen.queryByRole('listitem', { name: '任务：支付接口' })).not.toBeInTheDocument()
    expect(toggle('支付接口组', true)).toHaveAttribute('aria-expanded', 'true')
  })

  it('hides discarded tasks by default and reveals them through the include-completed filter', async () => {
    const visible = task({ id: 'map-visible', title: '可见任务', order: 0 })
    const discarded = task({ id: 'map-discarded', title: '废弃任务', order: 1, lifecycle: 'discarded' })
    getSnapshotMock.mockResolvedValue(snapshot([visible, discarded]))
    window.history.replaceState(null, '', '/?view=map')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 2 项任务')

    expect(screen.getByRole('listitem', { name: '任务：可见任务' })).toBeVisible()
    expect(screen.queryByRole('listitem', { name: '任务：废弃任务' })).not.toBeInTheDocument()

    await user.click(screen.getByText('更多筛选'))
    await user.click(screen.getByRole('checkbox', { name: '包含已完成、已废弃和归档' }))
    expect(await screen.findByRole('listitem', { name: '任务：废弃任务' })).toBeVisible()
  })

  it('reveals shared collapsed ancestors after accepted selection changes between siblings', async () => {
    const goal = task({ id: 'shared-goal', title: '共享目标', order: 0 })
    const branch = task({ id: 'shared-branch', parentId: goal.id, title: '共享分支', order: 0 })
    const siblingA = task({ id: 'sibling-a', parentId: branch.id, title: '兄弟甲', order: 0 })
    const siblingB = task({ id: 'sibling-b', parentId: branch.id, title: '兄弟乙', order: 1 })
    const trigger = task({ id: 'sibling-trigger', title: '外部导航入口', order: 1 })
    const input = snapshot(
      [goal, branch, siblingA, siblingB, trigger],
      [dependency('sibling-navigation', siblingB.id, trigger.id)],
    )
    getSnapshotMock.mockResolvedValue(input)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/?view=map&selected=sibling-a')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('listitem', { name: '任务：兄弟甲' })

    await user.click(toggle('共享分支', true))
    await user.click(toggle('共享目标', true))
    expect(screen.getByRole('button', { name: /目标：共享目标/ })).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: '打开已确认依赖：兄弟乙' }))

    expect(await screen.findByRole('complementary', { name: '任务检查器：兄弟乙' })).toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'sibling-b' })
    expect(screen.getByRole('button', { name: /目标：共享目标/ })).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('共享分支', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('listitem', { name: '任务：兄弟乙' })).toBeVisible()
    expect(screen.getByRole('button', { name: '查看任务：兄弟乙' })).toHaveAttribute('aria-current', 'true')
  })

  it('jumps to titled dependencies, opens the real target path, and preserves expansion and selection across views', async () => {
    const goalA = task({ id: 'goal-a', title: '目标甲', order: 0 })
    const successor = task({ id: 'successor', parentId: goalA.id, title: '受阻接口 MR', order: 0 })
    const goalB = task({ id: 'goal-b', title: '目标乙', order: 1 })
    const branchB = task({ id: 'branch-b', parentId: goalB.id, title: '鉴权组', order: 0 })
    const predecessor = task({ id: 'predecessor', parentId: branchB.id, title: '鉴权前置 MR', order: 0 })
    const suggested = task({ id: 'suggested', title: '体验设计建议', order: 2 })
    const input = snapshot(
      [goalA, successor, goalB, branchB, predecessor, suggested],
      [
        dependency('confirmed-relation', predecessor.id, successor.id),
        dependency('suggested-relation', suggested.id, successor.id, 'ai-suggested'),
      ],
    )
    getSnapshotMock.mockResolvedValue(input)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/?view=map&selected=successor')
    const user = userEvent.setup()
    const { container } = render(<App />)
    await screen.findByRole('listitem', { name: '任务：受阻接口 MR' })
    await user.click(screen.getByRole('button', { name: '查看任务：受阻接口 MR' }))
    expect(await screen.findByRole('complementary', { name: '任务检查器：受阻接口 MR' })).toBeInTheDocument()

    const confirmed = screen.getByRole('button', { name: '打开已确认依赖：鉴权前置 MR' })
    expect(screen.getByRole('button', { name: '打开 AI 建议依赖：体验设计建议' })).toBeInTheDocument()
    expect(toggle('目标乙', false)).toHaveAttribute('aria-expanded', 'false')
    await user.click(confirmed)

    expect(await screen.findByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeInTheDocument()
    expect(toggle('目标乙', true)).toHaveAttribute('aria-expanded', 'true')
    expect(toggle('鉴权组', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: '查看任务：鉴权前置 MR' })).toHaveAttribute('aria-current', 'true')
    expect(container.querySelectorAll('[data-task-id="predecessor"]')).toHaveLength(1)
    expect(container).not.toHaveTextContent('confirmed-relation')

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '查看任务：受阻接口 MR' })).toHaveFocus())
    await user.click(toggle('目标甲', true))
    expect(toggle('目标甲', false)).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: '看板' }))
    await user.click(screen.getByRole('button', { name: '任务地图' }))

    expect(toggle('目标甲', false)).toHaveAttribute('aria-expanded', 'false')
    expect(toggle('目标乙', true)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: '查看任务：鉴权前置 MR' })).toHaveAttribute('aria-current', 'true')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ view: 'map', selectedTask: 'predecessor' })
  })

  it('uses the existing dirty-selection guard and restores focus to map entry controls', async () => {
    const first = task({ id: 'map-a', title: '地图任务甲', order: 0 })
    const second = task({ id: 'map-b', title: '地图任务乙', order: 1 })
    getSnapshotMock.mockResolvedValue(snapshot([first, second]))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/?view=map')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：8，共 2 项任务')

    await user.click(screen.getByRole('button', { name: '查看任务：地图任务甲' }))
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '尚未保存的地图任务甲')
    await user.click(screen.getByRole('button', { name: '查看任务：地图任务乙' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(title).toHaveValue('尚未保存的地图任务甲')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'map-a', activeAction: 'details' })

    confirm.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: '查看任务：地图任务乙' }))
    expect(await screen.findByLabelText('任务标题')).toHaveValue('地图任务乙')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '查看任务：地图任务甲' })).toHaveFocus())
  })
})
