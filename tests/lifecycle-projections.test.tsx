// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { summarizeTaskProgress } from '../src/shared/progress-summary'
import { FilterBar } from '../src/web/components/FilterBar'
import { GuidedCreateDialog } from '../src/web/components/create/GuidedCreateDialog'
import { InspectorProgress } from '../src/web/components/inspector/InspectorProgress'
import { InspectorRelations } from '../src/web/components/inspector/InspectorRelations'
import { ParentRollup } from '../src/web/components/ParentRollup'
import { BoardView } from '../src/web/views/BoardView'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { applyTaskFilter } from '../src/web/workspace/filter-tasks'
import { DEFAULT_FILTER_STATE } from '../src/web/workspace/types'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

const now = new Date('2026-11-19T12:00:00.000Z')

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

// One snapshot carrying every lifecycle state, reused across all projections.
function lifecycleSnapshot(): WorkspaceSnapshot {
  return snapshot([
    makeTask({ id: 'goal', title: '混合目标', nextAction: '推进目标', order: 0 }),
    makeTask({ id: 'active', title: '活动任务', nextAction: '推进活动任务', order: 1 }),
    makeTask({
      id: 'done', parentId: 'goal', title: '完成任务', lifecycle: 'done',
      stageId: 'acceptance', order: 0, nextAction: '已完成行动',
    }),
    makeTask({
      id: 'discarded', parentId: 'goal', title: '废弃任务', lifecycle: 'discarded',
      order: 1, nextAction: '已废弃行动',
    }),
    makeTask({
      id: 'archived', parentId: 'goal', title: '归档任务', lifecycle: 'archived',
      order: 2, nextAction: '已归档行动',
    }),
  ])
}

function successfulSubmit() {
  return vi.fn().mockResolvedValue(true)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('discarded tasks share one projection across every view', () => {
  it('default filtering hides done, discarded, and archived while includeCompleted restores all', () => {
    const input = lifecycleSnapshot()

    expect(applyTaskFilter(input, { search: '', filter: DEFAULT_FILTER_STATE }, now).map((task) => task.id))
      .toEqual(['goal', 'active'])
    expect(applyTaskFilter(input, {
      search: '',
      filter: { ...DEFAULT_FILTER_STATE, includeCompleted: true },
    }, now).map((task) => task.id)).toEqual(['goal', 'active', 'done', 'discarded', 'archived'])
  })

  it('buildAgenda keeps discarded out of every section like done and archived', () => {
    const agenda = buildAgenda(lifecycleSnapshot())

    expect(agenda.ready.map((item) => item.task.id)).toEqual(['active'])
    expect(agenda.waiting).toEqual([])
    expect(agenda.blocked).toEqual([])
    const visibleIds = [...agenda.ready, ...agenda.waiting, ...agenda.blocked].map((item) => item.task.id)
    expect(visibleIds).not.toContain('done')
    expect(visibleIds).not.toContain('discarded')
    expect(visibleIds).not.toContain('archived')
  })

  it('marks a discarded task inactive with a Chinese reason', () => {
    expect(getAvailability(lifecycleSnapshot(), 'discarded')).toEqual({
      status: 'inactive', reasons: ['任务已废弃'], blockingDependencyIds: [],
    })
  })

  it('reports a discarded predecessor as an explicit unfinished conflict', () => {
    const base = lifecycleSnapshot()
    const successor = makeTask({ id: 'successor', title: '后续任务', nextAction: '推进后续' })
    const input: WorkspaceSnapshot = {
      ...base,
      tasks: [...base.tasks, successor],
      dependencies: [{
        id: 'discarded-edge', predecessorId: 'discarded', successorId: 'successor',
        kind: 'finish-to-start', source: 'human-report', revision: 0,
      }],
    }

    expect(getAvailability(input, 'successor')).toEqual({
      status: 'blocked',
      reasons: ['前置任务 discarded 已废弃但未完成，请解决此冲突'],
      blockingDependencyIds: ['discarded-edge'],
    })
  })

  it('summarizes done, discarded, and archived as separate exact counts', () => {
    expect(summarizeTaskProgress(lifecycleSnapshot(), 'goal')).toEqual({
      total: 3,
      done: 1,
      discarded: 1,
      archived: 1,
      stageCounts: { acceptance: 1, work: 2 },
      ready: 0,
      waiting: 0,
      blocked: 0,
      latestEvidence: null,
      criteriaSatisfied: 0,
      criteriaRequired: 0,
      nextActionTaskId: null,
    })
  })

  it('keeps the performance selectors identical to the shared projection for discarded tasks', () => {
    const input = lifecycleSnapshot()
    const selectors = getSnapshotPerformanceSelectors(input)

    expect(selectors.summaryById.get('goal')).toEqual(summarizeTaskProgress(input, 'goal'))
    expect(selectors.availabilityById.get('discarded')).toEqual(getAvailability(input, 'discarded'))
  })
})

describe('discarded board and rollup projections', () => {
  it('shows a discarded badge and disables stage and drag controls on the card', () => {
    render(<BoardView snapshot={lifecycleSnapshot()} submitCommand={successfulSubmit()} />)

    const card = screen.getByRole('article', { name: '任务卡片：废弃任务' })
    expect(within(card).getByText('已废弃', { selector: '.board-lifecycle' })).toBeInTheDocument()
    expect(screen.getByLabelText('调整阶段：废弃任务')).toBeDisabled()
    expect(screen.getByRole('button', { name: '拖动任务：废弃任务' })).toBeDisabled()
  })

  it('excludes discarded leaves from WIP while keeping them counted as leaves', () => {
    render(<BoardView snapshot={lifecycleSnapshot()} submitCommand={successfulSubmit()} />)

    const workColumn = screen.getByRole('region', { name: '简单流程：执行' })
    expect(workColumn).toHaveAttribute('data-leaf-count', '3')
    expect(workColumn).toHaveAttribute('data-wip-count', '1')
  })

  it('rolls up done, discarded, and archived counts separately instead of merging them', () => {
    render(<BoardView snapshot={lifecycleSnapshot()} submitCommand={successfulSubmit()} />)

    const rollup = screen.getByRole('region', { name: '目标汇总：混合目标' })
    expect(rollup).toHaveTextContent('总计 3 项 · 完成 1 项 · 已废弃 1 项 · 已归档 1 项')
  })

  it('disables new child tasks and acceptance guidance under a discarded parent', () => {
    const parent = makeTask({ id: 'discarded-parent', title: '废弃目标', lifecycle: 'discarded' })
    const child = makeTask({
      id: 'child', parentId: 'discarded-parent', title: '旧步骤', lifecycle: 'done', stageId: 'acceptance',
    })
    render(<ParentRollup
      task={parent}
      snapshot={snapshot([parent, child])}
      now={now}
      submitCommand={successfulSubmit()}
      onCreateRelated={vi.fn()}
    />)

    const create = screen.getByRole('button', { name: '新建子任务' })
    expect(create).toBeDisabled()
    expect(create).toHaveAttribute('title', '父任务已完成、已废弃或已归档，请先明确重开或恢复')
    expect(screen.queryByText('所有步骤已完成，待确认完成')).not.toBeInTheDocument()
  })
})

describe('discarded inspector and creation projections', () => {
  it('disables child creation for a discarded task in the inspector relations', () => {
    const current = makeTask({ id: 'discarded', title: '废弃任务', lifecycle: 'discarded' })
    render(<InspectorRelations
      snapshot={snapshot([current])}
      task={current}
      onSelectTask={vi.fn()}
      onCreateRelated={vi.fn()}
    />)

    expect(screen.getByRole('button', { name: '新建子任务' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '新建前置任务' })).toBeEnabled()
  })

  it('renders discarded acceptance progress read-only without a completion affordance', () => {
    const task = makeTask({ id: 'discarded', title: '废弃任务', lifecycle: 'discarded', stageId: 'acceptance', criteria: [{ id: 'c', text: '条件', required: true, satisfied: false }] })
    const input = snapshot([task])
    render(<InspectorProgress
      task={task}
      summary={summarizeTaskProgress(input, task.id)}
    />)

    expect(screen.queryByRole('region', { name: '所有者验收' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认完成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(screen.getByText(/完成条件：0\/1 已满足/)).toBeInTheDocument()
  })

  it('labels closed parents in guided creation with the restore or reopen remedy they need', async () => {
    const discardedParent = makeTask({ id: 'discarded-parent', title: '废弃目标', lifecycle: 'discarded' })
    const archivedParent = makeTask({ id: 'archived-parent', title: '归档目标', lifecycle: 'archived' })
    const doneParent = makeTask({ id: 'done-parent', title: '完成目标', lifecycle: 'done' })
    const activeParent = makeTask({ id: 'active-parent', title: '活动目标' })
    const user = userEvent.setup()
    render(<GuidedCreateDialog
      snapshot={snapshot([discardedParent, archivedParent, doneParent, activeParent])}
      templateId="simple"
      onSubmit={successfulSubmit()}
      onClose={vi.fn()}
    />)

    await user.click(screen.getByRole('button', { name: '连接其他任务' }))
    const picker = screen.getByLabelText('属于某个上级任务')
    expect(within(picker).getByRole('option', { name: '废弃目标（需先恢复）' })).toBeDisabled()
    const archivedOption = within(picker).getByRole('option', { name: /归档目标/ })
    expect(archivedOption).toBeDisabled()
    expect(archivedOption).toHaveTextContent('归档目标（需先恢复）')
    expect(archivedOption).not.toHaveTextContent('重开')
    expect(within(picker).getByRole('option', { name: '完成目标（需先重开）' })).toBeDisabled()
    expect(within(picker).getByRole('option', { name: '活动目标' })).toBeEnabled()
  })

  it('labels the include-completed filter with the discarded state', async () => {
    const user = userEvent.setup()
    render(<WorkspaceProvider><FilterBar tasks={[]} /></WorkspaceProvider>)

    await user.click(screen.getByText('更多筛选'))
    expect(screen.getByRole('checkbox', { name: '包含已完成、已废弃和归档' })).toBeInTheDocument()
  })
})
