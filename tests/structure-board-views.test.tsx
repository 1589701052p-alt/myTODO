// @vitest-environment jsdom

import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DndContextProps, DragEndEvent } from '@dnd-kit/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { BoardView } from '../src/web/views/BoardView'
import { TaskMapView } from '../src/web/views/TaskMapView'
import { makeTask } from './factories'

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

const requiredCriterion = {
  id: 'required', text: '必需条件', required: true, satisfied: false,
}

function task(overrides: Partial<Task>): Task {
  return makeTask({
    outcome: '可验证结果',
    nextAction: '执行下一行动',
    criteria: [{ ...requiredCriterion }],
    ...overrides,
  })
}

function snapshot(
  tasks: Task[],
  dependencies: Dependency[] = [],
  progressEntries: ProgressEntry[] = [],
): WorkspaceSnapshot {
  return { revision: 3, tasks, dependencies, progressEntries }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  source: Dependency['source'],
): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0 }
}

function successfulSubmit() {
  return vi.fn().mockResolvedValue(true)
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  dragHarness.onDragEnd = null
})

describe('task map view', () => {
  it('shows the hierarchy, completeness badges, dependency provenance, waiting, and blocked people once', () => {
    const root = task({ id: 'root', title: '发布工作台', order: 0 })
    const predecessor = task({ id: 'predecessor', title: '准备接口', order: 1 })
    const suggested = task({ id: 'suggested', title: '设计目标', order: 2 })
    const child = makeTask({
      id: 'mr-42', parentId: 'root', title: 'MR 42', order: 0,
      waitingFor: {
        person: '检视人甲', since: '2026-11-08', nextFollowUp: null, note: '等待检视',
      }, blockedPeople: ['发布负责人', 'QA'],
    })
    const detached = makeTask({ id: 'detached', title: '脱离来源的任务', originTaskId: 'origin' })
    const input = snapshot([root, child, detached, predecessor, suggested], [
      dependency('confirmed', 'predecessor', 'mr-42', 'human-report'),
      dependency('suggested', 'suggested', 'mr-42', 'ai-suggested'),
    ])
    const { container } = render(<TaskMapView snapshot={input} selectedTaskId="mr-42" />)

    const rootItem = screen.getByRole('listitem', { name: '任务：发布工作台' })
    const childItem = within(rootItem).getByRole('listitem', { name: '任务：MR 42' })
    expect(within(childItem).queryByText('缺少期望结果')).not.toBeInTheDocument()
    expect(within(childItem).getByText('缺少下一行动')).toBeInTheDocument()
    expect(within(childItem).getByText('缺少必需完成条件')).toBeInTheDocument()
    expect(within(screen.getByRole('listitem', { name: '任务：脱离来源的任务' })).getByText('脱离来源层级')).toBeInTheDocument()
    expect(childItem).toHaveTextContent('已确认依赖：准备接口')
    expect(childItem).toHaveTextContent('AI 建议依赖：设计目标')
    expect(within(childItem).getByText('等待对象：检视人甲')).toBeInTheDocument()
    expect(within(childItem).getByText('阻塞人员：发布负责人、QA')).toBeInTheDocument()
    expect(within(childItem).getByText('阻塞依赖：准备接口')).toBeInTheDocument()
    expect(container.querySelectorAll('[data-task-id="predecessor"]')).toHaveLength(1)
    expect(container.querySelectorAll('[data-task-id="mr-42"]')).toHaveLength(1)
  })
})

describe('draggable board view', () => {
  it('uses distinct workflow stage columns, compact parent rollups, and folded checklist detail', () => {
    const root = task({
      id: 'root', title: '发布工作台', templateId: 'development', stageId: 'clarify',
    })
    const child = task({
      id: 'child', parentId: 'root', title: 'MR 42', templateId: 'development', stageId: 'implement',
      checklist: [{ id: 'check', text: '核对发布说明', done: false }],
    })
    const simple = task({ id: 'simple', title: '整理记录', templateId: 'simple', stageId: 'work' })
    render(<BoardView snapshot={snapshot([root, child, simple])} submitCommand={successfulSubmit()} />)

    const development = screen.getByRole('region', { name: '开发流程看板' })
    const simpleBoard = screen.getByRole('region', { name: '简单流程看板' })
    expect(within(development).getByRole('region', { name: '开发流程：明确目标与拆分' })).toBeInTheDocument()
    expect(within(development).getByRole('region', { name: '开发流程：实现' })).toBeInTheDocument()
    expect(within(simpleBoard).getByRole('region', { name: '简单流程：执行' })).toBeInTheDocument()
    expect(within(simpleBoard).getByRole('region', { name: '简单流程：待验收' })).toBeInTheDocument()

    const parentRollup = screen.getByRole('region', { name: '目标汇总：发布工作台' })
    expect(parentRollup).toHaveTextContent('总计 1 项')
    expect(parentRollup).toHaveTextContent('实现：1')
    expect(screen.queryByRole('article', { name: '任务卡片：发布工作台' })).not.toBeInTheDocument()
    const childCard = screen.getByRole('article', { name: '任务卡片：MR 42' })
    expect(screen.getByRole('region', { name: '开发流程：实现' })).toContainElement(childCard)
    expect(within(childCard).getByRole('heading', { name: 'MR 42' })).toBeInTheDocument()
    expect(within(childCard).getByLabelText('调整阶段：MR 42')).toHaveValue('implement')
    expect(screen.getAllByRole('article', { name: '任务卡片：MR 42' })).toHaveLength(1)
    const checklist = within(childCard).getByText('执行清单（0/1 项完成）').closest('details')
    expect(checklist).not.toHaveAttribute('open')
  })

  it('filters by root and workflow without losing the selected hierarchy', async () => {
    const first = task({ id: 'first', title: '第一目标', templateId: 'simple', stageId: 'work' })
    const firstChild = task({ id: 'first-child', parentId: 'first', title: '第一子任务' })
    const second = task({ id: 'second', title: '第二目标', templateId: 'development', stageId: 'clarify' })
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([first, firstChild, second])} submitCommand={successfulSubmit()} />)

    await user.selectOptions(screen.getByLabelText('按目标筛选'), 'first')
    expect(screen.getByRole('region', { name: '目标汇总：第一目标' })).toBeInTheDocument()
    expect(screen.getByRole('article', { name: '任务卡片：第一子任务' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: '任务卡片：第二目标' })).not.toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('按工作流筛选'), 'development')
    expect(screen.queryByRole('region', { name: '目标汇总：第一目标' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('按目标筛选'), 'all')
    expect(screen.getByRole('article', { name: '任务卡片：第二目标' })).toBeInTheDocument()
  })

  it('shows descendant blockers, elapsed waiting time, and evidence freshness without percentages', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-18T12:00:00.000Z'))
    const root = task({
      id: 'root', title: '发布工作台', templateId: 'development', stageId: 'clarify',
    })
    const predecessor = task({ id: 'predecessor', title: '前置任务' })
    const blocked = task({
      id: 'mr-42', parentId: 'root', title: 'MR 42', templateId: 'development', stageId: 'implement',
      waitingFor: { person: '检视人甲', since: '2026-11-08', nextFollowUp: null, note: '' },
      blockedPeople: ['发布负责人'],
    })
    const evidence: ProgressEntry = {
      id: 'evidence', taskId: 'mr-42', kind: 'external-evidence', summary: 'CI 结果',
      observedStageId: 'implement', externalRef: { kind: 'ci', label: 'CI' },
      observedAt: '2026-11-08T09:00:00.000Z', createdAt: '2026-11-08T09:00:00.000Z',
      conflict: true, revision: 1,
    }
    render(<BoardView snapshot={snapshot(
      [root, predecessor, blocked],
      [dependency('confirmed', 'predecessor', 'mr-42', 'human-report')],
      [evidence],
    )} submitCommand={successfulSubmit()} />)

    const card = screen.getByRole('article', { name: '任务卡片：MR 42' })
    expect(screen.getByRole('region', { name: '开发流程：实现' })).toContainElement(card)
    expect(within(card).getByText('该任务依赖于：前置任务')).toBeInTheDocument()
    expect(within(card).getByText('阻塞人员：发布负责人')).toBeInTheDocument()
    expect(within(card).getAllByText(/等待对象：检视人甲；等待时长：10 天（自 2026-11-08）/)[0]).toBeVisible()
    expect(within(card).getByText('最近证据：CI · 10 天前')).toBeInTheDocument()
    expect(within(card).getByText('证据存在冲突，需人工核对')).toBeInTheDocument()
    expect(card).not.toHaveTextContent('%')
  })

  it('uses the shared stage command from the accessible menu without locally moving the card', async () => {
    const current = task({ id: 'simple', title: '简单任务', stageId: 'work' })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([current])} submitCommand={submitCommand} />)

    const card = screen.getByRole('article', { name: '任务卡片：简单任务' })
    await user.selectOptions(screen.getByLabelText('调整阶段：简单任务'), 'acceptance')

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'simple', stageId: 'acceptance',
      source: 'human-report', summary: '看板移动至待验收',
    }], '看板调整任务阶段')
    expect(screen.getByRole('region', { name: '简单流程：执行' })).toContainElement(card)
    expect(screen.getByRole('region', { name: '简单流程：待验收' })).not.toContainElement(card)
    expect(screen.getByLabelText('调整阶段：简单任务')).toHaveValue('work')
  })

  it('uses the same stage command from the dnd-kit handler without locally moving the card', async () => {
    const current = task({
      id: 'development', title: '开发任务', templateId: 'development', stageId: 'clarify',
    })
    const submitCommand = successfulSubmit()
    render(<BoardView snapshot={snapshot([current])} submitCommand={submitCommand} />)
    expect(dragHarness.onDragEnd).toBeTypeOf('function')

    const card = screen.getByRole('article', { name: '任务卡片：开发任务' })
    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: 'development', data: { current: { taskId: 'development', templateId: 'development' } } },
        over: { id: 'development:build', data: { current: { templateId: 'development', stageId: 'build' } } },
      } as unknown as DragEndEvent)
    })

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'development', stageId: 'build',
      source: 'human-report', summary: '看板移动至编译或基础验证',
    }], '看板调整任务阶段')
    expect(screen.getByRole('region', { name: '开发流程：明确目标与拆分' })).toContainElement(card)
    expect(screen.getByRole('region', { name: '开发流程：编译或基础验证' })).not.toContainElement(card)
  })

  it('uses the shared stage command for a descendant menu without locally moving the child card', async () => {
    const root = task({
      id: 'root', title: '发布工作台', templateId: 'development', stageId: 'clarify',
    })
    const current = task({
      id: 'mr-42', parentId: 'root', title: 'MR 42', templateId: 'development', stageId: 'implement',
    })
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    render(<BoardView snapshot={snapshot([root, current])} submitCommand={submitCommand} />)

    const card = screen.getByRole('article', { name: '任务卡片：MR 42' })
    expect(screen.getByRole('region', { name: '目标汇总：发布工作台' })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('调整阶段：MR 42'), 'review')

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'mr-42', stageId: 'review',
      source: 'human-report', summary: '看板移动至他人检视',
    }], '看板调整任务阶段')
    expect(screen.getByRole('region', { name: '开发流程：实现' })).toContainElement(card)
    expect(screen.getByRole('region', { name: '开发流程：他人检视' })).not.toContainElement(card)
    expect(screen.getByLabelText('调整阶段：MR 42')).toHaveValue('implement')
  })

  it('uses the shared stage command for a descendant drag without locally moving the child card', async () => {
    const root = task({
      id: 'root', title: '发布工作台', templateId: 'development', stageId: 'clarify',
    })
    const current = task({
      id: 'mr-42', parentId: 'root', title: 'MR 42', templateId: 'development', stageId: 'implement',
    })
    const submitCommand = successfulSubmit()
    render(<BoardView snapshot={snapshot([root, current])} submitCommand={submitCommand} />)
    expect(dragHarness.onDragEnd).toBeTypeOf('function')

    const card = screen.getByRole('article', { name: '任务卡片：MR 42' })
    expect(screen.getByRole('region', { name: '目标汇总：发布工作台' })).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: '拖动任务：MR 42' })).toBeInTheDocument()
    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: 'mr-42', data: { current: { taskId: 'mr-42', templateId: 'development' } } },
        over: { id: 'development:build', data: { current: { templateId: 'development', stageId: 'build' } } },
      } as unknown as DragEndEvent)
    })

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'mr-42', stageId: 'build',
      source: 'human-report', summary: '看板移动至编译或基础验证',
    }], '看板调整任务阶段')
    expect(screen.getByRole('region', { name: '开发流程：实现' })).toContainElement(card)
    expect(screen.getByRole('region', { name: '开发流程：编译或基础验证' })).not.toContainElement(card)
    expect(screen.getByLabelText('调整阶段：MR 42')).toHaveValue('implement')
  })

  it.each(['done', 'archived', 'discarded'] as const)('disables stage controls and drops for %s tasks', async (lifecycle) => {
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
    expect(screen.getByLabelText(`调整阶段：${lifecycle}任务`)).toHaveValue('acceptance')
  })

  it('ignores a drop into another workflow stage', async () => {
    const current = task({
      id: 'development', title: '开发任务', templateId: 'development', stageId: 'clarify',
    })
    const submitCommand = successfulSubmit()
    render(<BoardView snapshot={snapshot([current])} submitCommand={submitCommand} />)

    await act(async () => {
      dragHarness.onDragEnd?.({
        active: { id: 'development', data: { current: { taskId: 'development', templateId: 'development' } } },
        over: { id: 'simple:work', data: { current: { templateId: 'simple', stageId: 'work' } } },
      } as unknown as DragEndEvent)
    })

    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: '开发流程：明确目标与拆分' })).toContainElement(
      screen.getByRole('article', { name: '任务卡片：开发任务' }),
    )
  })
})
