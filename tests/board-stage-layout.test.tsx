// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { getSnapshot } from '../src/web/api'
import { BoardView } from '../src/web/views/BoardView'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const dragHarness = vi.hoisted(() => ({
  onDragEnd: null as DndContextProps['onDragEnd'] | null,
}))

vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>()
  return {
    ...actual,
    DndContext: (props: DndContextProps) => {
      dragHarness.onDragEnd = props.onDragEnd ?? null
      return <actual.DndContext {...props} />
    },
  }
})

function task(overrides: Partial<Task>): Task {
  return makeTask({
    outcome: '可验证结果',
    nextAction: '执行下一行动',
    criteria: [{ id: 'required', text: '必需验收条件', required: true, satisfied: false }],
    ...overrides,
  })
}

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
  progressEntries: ProgressEntry[] = [],
): WorkspaceSnapshot {
  return { revision: 7, tasks, dependencies, progressEntries }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function evidence(id: string, taskId: string, observedAt: string, conflict = false): ProgressEntry {
  return {
    id,
    taskId,
    kind: 'external-evidence',
    summary: `${id} 的外部验证`,
    observedStageId: 'acceptance',
    externalRef: { kind: 'ci', label: `CI ${id}` },
    observedAt,
    createdAt: observedAt,
    conflict,
    revision: 0,
  }
}

function successfulSubmit() {
  return vi.fn().mockResolvedValue(true)
}

function developmentColumn(label: string): HTMLElement {
  return screen.getByRole('region', { name: `开发流程：${label}` })
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  getSnapshotMock.mockReset()
  dragHarness.onDragEnd = null
  window.history.replaceState(null, '', '/')
})

describe('stage-correct board leaves and compact parent rollups', () => {
  it('places an acceptance child only in acceptance while its implement parent is a separate rollup', () => {
    const parent = task({
      id: 'goal', title: '交付目标', templateId: 'development', stageId: 'implement',
    })
    const child = task({
      id: 'child', parentId: parent.id, title: '验收子任务', templateId: 'development', stageId: 'acceptance',
      nextAction: '由所有者完成验收',
    })
    const onEditTask = vi.fn()
    render(<BoardView
      snapshot={snapshot([parent, child], [], [evidence('latest', child.id, '2026-11-19T08:00:00.000Z')])}
      submitCommand={successfulSubmit()}
      onEditTask={onEditTask}
    />)

    const childCards = screen.getAllByRole('article', { name: '任务卡片：验收子任务' })
    expect(childCards).toHaveLength(1)
    expect(developmentColumn('待验收')).toContainElement(childCards[0])
    expect(developmentColumn('实现')).not.toContainElement(childCards[0])
    expect(screen.queryByRole('article', { name: '任务卡片：交付目标' })).not.toBeInTheDocument()
    expect(document.querySelectorAll('.board-card[data-task-id="goal"]')).toHaveLength(0)

    const rollup = screen.getByRole('region', { name: '目标汇总：交付目标' })
    expect(rollup).toHaveClass('parent-rollup')
    expect(rollup.closest('.board-column')).toBeNull()
    expect(rollup).toHaveTextContent('待验收：1')
    expect(rollup).not.toHaveTextContent('实现：1')
    expect(rollup).toHaveTextContent('总计 1 项')
    expect(rollup).toHaveTextContent('完成 0 项')
    expect(rollup).toHaveTextContent('可推进 1')
    expect(rollup).toHaveTextContent('等待中 0')
    expect(rollup).toHaveTextContent('已阻塞 0')
    expect(rollup).toHaveTextContent('必需完成条件：0/1 项已满足')
    expect(rollup).toHaveTextContent('CI latest')
    expect(rollup).toHaveTextContent('下一行动：由所有者完成验收')
    expect(rollup).not.toHaveTextContent('%')
    expect(within(rollup).queryByLabelText(/调整阶段/)).not.toBeInTheDocument()
    expect(within(rollup).queryByRole('button', { name: /拖动任务/ })).not.toBeInTheDocument()
    expect(developmentColumn('待验收')).toHaveAttribute('data-leaf-count', '1')
    expect(developmentColumn('待验收')).toHaveAttribute('data-wip-count', '1')
    expect(developmentColumn('实现')).toHaveAttribute('data-leaf-count', '0')
    expect(developmentColumn('实现')).toHaveAttribute('data-wip-count', '0')
  })

  it('compacts the goal rollup to a progress line with details collapsed', () => {
    const parent = task({ id: 'goal', title: '紧凑目标', templateId: 'development', stageId: 'implement' })
    const child = task({ id: 'child', parentId: parent.id, title: '子任务', templateId: 'development', stageId: 'acceptance' })
    render(<BoardView snapshot={snapshot([parent, child])} submitCommand={successfulSubmit()} />)
    const rollup = screen.getByRole('region', { name: '目标汇总：紧凑目标' })
    expect(rollup.querySelector('.parent-rollup-progress')).not.toBeNull()
    const details = rollup.querySelector('details.parent-rollup-more')
    expect(details).not.toBeNull()
    expect(details!.textContent).toContain('总计 1 项')
  })

  it('uses full descendants for lifecycle, availability, evidence, criteria, and a genuine next action', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-19T12:00:00.000Z'))
    const parent = task({ id: 'goal', title: '综合目标', templateId: 'development', stageId: 'implement' })
    const done = task({
      id: 'done', parentId: parent.id, title: '已完成工作', templateId: 'development', stageId: 'acceptance', lifecycle: 'done',
      criteria: [{ id: 'done-criterion', text: '已完成条件', required: true, satisfied: true }],
    })
    const archived = task({
      id: 'archived', parentId: parent.id, title: '已归档工作', templateId: 'development', stageId: 'acceptance', lifecycle: 'archived',
    })
    const discarded = task({
      id: 'discarded', parentId: parent.id, title: '已废弃工作', templateId: 'development', stageId: 'acceptance', lifecycle: 'discarded',
    })
    const waiting = task({
      id: 'waiting', parentId: parent.id, title: '等待检视', templateId: 'development', stageId: 'review',
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '' },
    })
    const blocked = task({
      id: 'blocked', parentId: parent.id, title: '受阻工作', templateId: 'development', stageId: 'build',
    })
    const ready = task({
      id: 'ready', parentId: parent.id, title: '可推进工作', templateId: 'development', stageId: 'implement',
      nextAction: '提交真实 MR', order: 9,
    })
    const onEditTask = vi.fn()
    render(<BoardView
      snapshot={snapshot(
        [parent, done, archived, discarded, waiting, blocked, ready],
        [dependency('blocker', waiting.id, blocked.id)],
        [
          evidence('older', ready.id, '2026-11-17T08:00:00.000Z'),
          evidence('newest', blocked.id, '2026-11-19T08:00:00.000Z', true),
        ],
      )}
      submitCommand={successfulSubmit()}
      onEditTask={onEditTask}
    />)

    const rollup = screen.getByRole('region', { name: '目标汇总：综合目标' })
    expect(rollup).toHaveTextContent('总计 6 项')
    expect(rollup).toHaveTextContent('完成 1 项')
    expect(rollup).toHaveTextContent('已废弃 1 项')
    expect(rollup).toHaveTextContent('已归档 1 项')
    expect(rollup).toHaveTextContent('可推进 1')
    expect(rollup).toHaveTextContent('等待中 1')
    expect(rollup).toHaveTextContent('已阻塞 1')
    expect(rollup).toHaveTextContent('必需完成条件：1/6 项已满足')
    expect(rollup).toHaveTextContent('CI newest')
    expect(rollup).toHaveTextContent('证据存在冲突')
    expect(rollup).toHaveTextContent('下一行动：提交真实 MR')
    expect(rollup).toHaveTextContent('可推进工作')

    fireEvent.click(within(rollup).getByRole('button', { name: '打开下一行动：可推进工作' }))
    expect(onEditTask).toHaveBeenLastCalledWith('ready')
    fireEvent.click(within(rollup).getByRole('button', { name: '查看目标：综合目标' }))
    expect(onEditTask).toHaveBeenLastCalledWith('goal')
    expect(screen.getAllByRole('article')).toHaveLength(6)
    expect(developmentColumn('待验收')).toHaveAttribute('data-leaf-count', '3')
    expect(developmentColumn('待验收')).toHaveAttribute('data-wip-count', '0')
  })

  it('keeps 120 siblings as bounded direct leaf cards and exposes a long title without duplicate details', async () => {
    const parent = task({ id: 'goal', title: '大目标', templateId: 'development', stageId: 'implement' })
    const longTitle = '这是一个用于验证看板长标题不会撑破列宽并且可以主动展开阅读完整内容的超长中文任务标题 MR !12345'
    const siblings = Array.from({ length: 120 }, (_, index) => task({
      id: `sibling-${index + 1}`,
      parentId: parent.id,
      title: index === 0 ? longTitle : `并行接口 ${String(index + 1).padStart(3, '0')}`,
      templateId: 'development',
      stageId: 'acceptance',
      order: index,
    }))
    const { container } = render(<BoardView snapshot={snapshot([parent, ...siblings])} submitCommand={successfulSubmit()} />)

    expect(container.querySelectorAll('.board-card')).toHaveLength(120)
    expect(container.querySelectorAll('.board-card[data-task-id="goal"]')).toHaveLength(0)
    expect(container.querySelectorAll('.parent-rollup')).toHaveLength(1)
    expect(developmentColumn('待验收')).toHaveAttribute('data-leaf-count', '120')
    expect(developmentColumn('待验收')).toHaveAttribute('data-wip-count', '120')
    expect(developmentColumn('实现')).toHaveAttribute('data-leaf-count', '0')
    for (const sibling of siblings) {
      expect(container.querySelectorAll(`.board-card[data-task-id="${sibling.id}"]`)).toHaveLength(1)
    }

    const longCard = container.querySelector<HTMLElement>('.board-card[data-task-id="sibling-1"]')!
    const heading = within(longCard).getByRole('heading', { name: longTitle })
    expect(heading).toHaveAttribute('title', longTitle)
    expect(within(longCard).queryByText('完整信息')).not.toBeInTheDocument()
    expect(heading).toHaveAttribute('title', longTitle)
  })

  it('hides and restores only empty stages while preserving leaf and WIP counts', async () => {
    const active = task({ id: 'active', title: '活动任务', templateId: 'development', stageId: 'implement' })
    const done = task({ id: 'done', title: '完成任务', templateId: 'development', stageId: 'acceptance', lifecycle: 'done' })
    const archived = task({ id: 'archived', title: '归档任务', templateId: 'development', stageId: 'acceptance', lifecycle: 'archived' })
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([active, done, archived])} submitCommand={successfulSubmit()} />)

    expect(developmentColumn('明确目标与拆分')).toHaveAttribute('data-leaf-count', '0')
    expect(developmentColumn('实现')).toHaveAttribute('data-leaf-count', '1')
    expect(developmentColumn('实现')).toHaveAttribute('data-wip-count', '1')
    expect(developmentColumn('待验收')).toHaveAttribute('data-leaf-count', '2')
    expect(developmentColumn('待验收')).toHaveAttribute('data-wip-count', '0')

    const hideEmpty = screen.getByRole('checkbox', { name: '隐藏空阶段' })
    await user.click(hideEmpty)
    expect(screen.queryByRole('region', { name: '开发流程：明确目标与拆分' })).not.toBeInTheDocument()
    expect(developmentColumn('实现')).toHaveAttribute('data-leaf-count', '1')
    expect(developmentColumn('待验收')).toHaveAttribute('data-leaf-count', '2')
    expect(screen.getAllByRole('article')).toHaveLength(3)

    await user.click(hideEmpty)
    expect(developmentColumn('明确目标与拆分')).toHaveAttribute('data-leaf-count', '0')
    expect(screen.getAllByRole('article')).toHaveLength(3)
  })

  it('defaults to focused stages when defaultHideEmpty is set', async () => {
    const active = task({ id: 'active', title: '活动任务', templateId: 'development', stageId: 'implement' })
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([active])} submitCommand={successfulSubmit()} defaultHideEmpty />)
    expect(screen.queryByRole('region', { name: '开发流程：明确目标与拆分' })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '隐藏空阶段' })).toBeChecked()
    expect(developmentColumn('实现')).toHaveAttribute('data-leaf-count', '1')
    await user.click(screen.getByRole('checkbox', { name: '隐藏空阶段' }))
    expect(developmentColumn('明确目标与拆分')).toHaveAttribute('data-leaf-count', '0')
  })

  it('opens a child by its own ID and makes shared selection visible on that card', async () => {
    const parent = task({ id: 'goal', title: '目标', templateId: 'development', stageId: 'implement' })
    const child = task({ id: 'child', parentId: parent.id, title: '子任务', templateId: 'development', stageId: 'acceptance' })
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    const view = render(<BoardView
      snapshot={snapshot([parent, child])}
      submitCommand={successfulSubmit()}
      onEditTask={onEditTask}
    />)

    await user.click(screen.getByRole('button', { name: '打开任务：子任务' }))
    expect(onEditTask).toHaveBeenCalledWith('child')
    view.rerender(<BoardView
      snapshot={snapshot([parent, child])}
      submitCommand={successfulSubmit()}
      onEditTask={onEditTask}
      selectedTaskId="child"
    />)

    const card = screen.getByRole('article', { name: '任务卡片：子任务' })
    expect(card).toHaveClass('is-selected')
    expect(card).toHaveAttribute('data-selected', 'true')
    expect(card).toHaveAttribute('aria-current', 'true')
  })

  it('uses full-domain goal, dependency, evidence, and availability context for an eligible child only', () => {
    const parent = task({ id: 'goal', title: '被筛掉的目标', templateId: 'development', stageId: 'implement' })
    const predecessor = task({ id: 'predecessor', title: '被筛掉的前置', templateId: 'development', stageId: 'review' })
    const child = task({
      id: 'child', parentId: parent.id, title: '唯一可见子任务', templateId: 'development', stageId: 'acceptance',
    })
    const { container } = render(<BoardView
      snapshot={snapshot(
        [parent, predecessor, child],
        [dependency('filtered-blocker', predecessor.id, child.id)],
        [evidence('full-domain-evidence', child.id, '2026-11-19T08:00:00.000Z')],
      )}
      visibleTaskIds={new Set([child.id])}
      submitCommand={successfulSubmit()}
    />)

    expect(container.querySelectorAll('.board-card')).toHaveLength(1)
    const card = screen.getByRole('article', { name: '任务卡片：唯一可见子任务' })
    expect(developmentColumn('待验收')).toContainElement(card)
    expect(card).toHaveTextContent('目标：被筛掉的目标')
    expect(card).toHaveTextContent('已阻塞')
    expect(card).toHaveTextContent('该任务依赖于：被筛掉的前置')
    expect(card).toHaveTextContent('CI full-domain-evidence')
    expect(screen.queryByRole('region', { name: '目标汇总：被筛掉的目标' })).not.toBeInTheDocument()
    expect(screen.queryByRole('article', { name: /被筛掉/ })).not.toBeInTheDocument()
  })

  it('keeps the App global filter as an eligibility projection over the full snapshot', async () => {
    const parent = task({ id: 'goal', title: '完全过滤目标', templateId: 'development', stageId: 'implement' })
    const predecessor = task({ id: 'predecessor', title: '隐藏前置', templateId: 'development', stageId: 'review' })
    const child = task({ id: 'child', parentId: parent.id, title: '独特子任务可见', templateId: 'development', stageId: 'acceptance' })
    getSnapshotMock.mockResolvedValue(snapshot(
      [parent, predecessor, child],
      [dependency('app-blocker', predecessor.id, child.id)],
    ))
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：7，共 3 项任务')
    await user.type(screen.getByLabelText('搜索任务'), '独特子任务')

    const row = await screen.findByRole('article', { name: '简洁项：独特子任务可见' })
    expect(document.querySelectorAll('.concise-row')).toHaveLength(1)
    await user.click(row)
    const inspector = screen.getByRole('complementary', { name: '任务检查器：独特子任务可见' })
    expect(within(inspector).getByRole('button', { name: '上级任务：完全过滤目标' })).toBeInTheDocument()
    expect(within(inspector).getByRole('button', { name: '该任务依赖于：隐藏前置' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: /完全过滤目标/ })).not.toBeInTheDocument()
  })
})

describe('board goal ancestry integrity', () => {
  it('labels an orphan as detached without adding a redundant independent-goal label', () => {
    const independent = task({ id: 'independent', title: '独立工作', templateId: 'development', stageId: 'implement' })
    const orphan = task({ id: 'orphan', parentId: 'missing-parent', title: '脱离工作', templateId: 'development', stageId: 'acceptance' })
    render(<BoardView snapshot={snapshot([independent, orphan])} submitCommand={successfulSubmit()} />)

    const independentGoal = screen.getByRole('article', { name: '任务卡片：独立工作' }).querySelector('.board-card-goal')
    const orphanGoal = screen.getByRole('article', { name: '任务卡片：脱离工作' }).querySelector('.board-card-goal')
    expect(independentGoal).toBeNull()
    expect(orphanGoal).toHaveTextContent('目标：父任务缺失（已脱离目标）')
    expect(orphanGoal).not.toHaveTextContent('脱离工作')
  })

  it.each([2, 3])('labels a %i-node ancestor cycle without naming the leaf or an arbitrary ancestor', (cycleSize) => {
    const leaf = task({ id: 'leaf', parentId: 'ancestor-1', title: '循环子任务', stageId: 'acceptance' })
    const ancestors = Array.from({ length: cycleSize }, (_, index) => task({
      id: `ancestor-${index + 1}`,
      parentId: index === cycleSize - 1 ? 'ancestor-1' : `ancestor-${index + 2}`,
      title: `循环祖先 ${index + 1}`,
      stageId: 'implement',
    }))
    render(<BoardView snapshot={snapshot([leaf, ...ancestors])} submitCommand={successfulSubmit()} />)

    const goal = screen.getByRole('article', { name: '任务卡片：循环子任务' }).querySelector('.board-card-goal')
    expect(goal).toHaveTextContent('目标：祖先关系循环（无法确定目标）')
    expect(goal).not.toHaveTextContent('循环子任务')
    for (const ancestor of ancestors) expect(goal).not.toHaveTextContent(ancestor.title)
  })
})

describe('board command and inactive-control contracts', () => {
  it('uses the child ID and same task.stage.change command for menu and drag without optimistic moves', async () => {
    const parent = task({ id: 'goal', title: '目标', templateId: 'development', stageId: 'implement' })
    const child = task({ id: 'child', parentId: parent.id, title: '验收子任务', templateId: 'development', stageId: 'acceptance' })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([parent, child])} submitCommand={submitCommand} />)

    const card = screen.getByRole('article', { name: '任务卡片：验收子任务' })
    expect(within(card).getByRole('button', { name: '拖动任务：验收子任务' })).toBeEnabled()
    await user.selectOptions(screen.getByLabelText('调整阶段：验收子任务'), 'verify')
    expect(submitCommand).toHaveBeenNthCalledWith(1, [{
      type: 'task.stage.change', taskId: 'child', stageId: 'verify', source: 'human-report', summary: '看板移动至合入后验证',
    }], '看板调整任务阶段')
    expect(developmentColumn('待验收')).toContainElement(card)
    expect(developmentColumn('合入后验证')).not.toContainElement(card)

    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: 'child', data: { current: { taskId: 'child', templateId: 'development' } } },
        over: { id: 'development:review', data: { current: { templateId: 'development', stageId: 'review' } } },
      } as unknown as DragEndEvent)
    })
    expect(submitCommand).toHaveBeenNthCalledWith(2, [{
      type: 'task.stage.change', taskId: 'child', stageId: 'review', source: 'human-report', summary: '看板移动至他人检视',
    }], '看板调整任务阶段')
    expect(developmentColumn('待验收')).toContainElement(card)
    expect(developmentColumn('他人检视')).not.toContainElement(card)
  })

  it.each(['done', 'archived', 'discarded'] as const)('disables %s leaf stage and drag controls and ignores synthetic drops', async (lifecycle) => {
    const current = task({ id: lifecycle, title: `${lifecycle}任务`, lifecycle, stageId: 'acceptance' })
    const submitCommand = successfulSubmit()
    render(<BoardView snapshot={snapshot([current])} submitCommand={submitCommand} />)

    expect(screen.getByLabelText(`调整阶段：${lifecycle}任务`)).toBeDisabled()
    expect(screen.getByRole('button', { name: `拖动任务：${lifecycle}任务` })).toBeDisabled()
    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: lifecycle, data: { current: { taskId: lifecycle, templateId: 'simple' } } },
        over: { id: 'simple:work', data: { current: { templateId: 'simple', stageId: 'work' } } },
      } as unknown as DragEndEvent)
    })
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('disables active leaf controls and command submission while the shared command is pending', async () => {
    const current = task({ id: 'pending', title: '提交中任务' })
    const submitCommand = successfulSubmit()
    render(<BoardView snapshot={snapshot([current])} submitCommand={submitCommand} submitting />)

    expect(screen.getByLabelText('调整阶段：提交中任务')).toBeDisabled()
    expect(screen.getByRole('button', { name: '拖动任务：提交中任务' })).toBeDisabled()
    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: 'pending', data: { current: { taskId: 'pending', templateId: 'simple' } } },
        over: { id: 'simple:acceptance', data: { current: { templateId: 'simple', stageId: 'acceptance' } } },
      } as unknown as DragEndEvent)
    })
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('rejects a cross-workflow drop without creating an alternate write path', async () => {
    const current = task({ id: 'development', title: '开发任务', templateId: 'development', stageId: 'implement' })
    const submitCommand = successfulSubmit()
    render(<BoardView snapshot={snapshot([current])} submitCommand={submitCommand} />)

    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: 'development', data: { current: { taskId: 'development', templateId: 'development' } } },
        over: { id: 'simple:work', data: { current: { templateId: 'simple', stageId: 'work' } } },
      } as unknown as DragEndEvent)
    })
    expect(submitCommand).not.toHaveBeenCalled()
    expect(developmentColumn('实现')).toContainElement(screen.getByRole('article', { name: '任务卡片：开发任务' }))
  })
})
