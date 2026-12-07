// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvailabilityInfo } from '../src/shared/availability'
import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { ConciseList } from '../src/web/components/ConciseList'
import { ConciseRow } from '../src/web/components/ConciseRow'
import {
  buildExecutionRow,
  buildExecutionRows,
  classifyExecutionRow,
  nestExecutionRows,
  type ExecutionRowData,
} from '../src/web/view-models/execution-row'
import { VirtualTaskList } from '../src/web/components/VirtualTaskList'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { formatTaskStage } from '../src/web/view-models/task-display'
import { WORKSPACE_PREFERENCES_STORAGE_KEY } from '../src/web/workspace/preferences'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

function snapshotOf(tasks: Task[], dependencies: Dependency[] = [], progressEntries: ProgressEntry[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries }
}

function dependency(id: string, predecessorId: string, successorId: string): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source: 'human-report', revision: 0 }
}

function evidence(taskId: string, label: string, observedAt: string): ProgressEntry {
  return {
    id: `evidence-${taskId}`,
    taskId,
    kind: 'external-evidence',
    summary: `${label}已记录`,
    observedStageId: 'work',
    externalRef: { kind: 'ci', label },
    observedAt,
    createdAt: observedAt,
    conflict: false,
    revision: 0,
  }
}

function richSnapshot(): WorkspaceSnapshot {
  const observedAt = new Date().toISOString()
  return snapshotOf([
    makeTask({ id: 'goal', title: '目标甲' }),
    makeTask({
      id: 'rich',
      parentId: 'goal',
      title: '简洁任务',
      nextAction: '执行下一步',
      templateId: 'development',
      stageId: 'review',
      hardDue: '2999-12-31',
      criteria: [{ id: 'criterion', text: '验收条件', required: true, satisfied: false }],
      externalRefs: [{ kind: 'ci', label: 'CI 来源' }],
    }),
  ], [], [evidence('rich', 'CI 来源', observedAt)])
}

function richRow(): ExecutionRowData {
  const snapshot = richSnapshot()
  const selectors = getSnapshotPerformanceSelectors(snapshot)
  const task = snapshot.tasks.find((candidate) => candidate.id === 'rich')!
  return buildExecutionRow(snapshot, selectors, { task, reasons: [] }, new Date())
}

function simpleRow(task: Task): ExecutionRowData {
  const availability: AvailabilityInfo = { status: 'ready', reasons: [], blockingDependencyIds: [] }
  return {
    item: { task, reasons: [] },
    title: task.title,
    goalLabel: null,
    stageLabel: '阶段',
    nextActionLabel: task.nextAction.trim(),
    nextIsAuto: false,
    missingNextAction: false,
    criteriaLabel: null,
    impactLabel: null,
    evidenceLabel: null,
    evidenceDescription: '',
    dueLabel: null,
    statusLabel: '可推进',
    availability,
    availabilityDescription: '',
    predecessors: [],
    future: false,
    intervention: false,
  }
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('.concise-row[data-task-id]'))
    .map((row) => row.dataset.taskId ?? '')
}

const originalInnerWidth = window.innerWidth
const originalGetContext = HTMLCanvasElement.prototype.getContext

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true })
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  // jsdom has no canvas; axe-core probes it while collecting color information.
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  HTMLCanvasElement.prototype.getContext = originalGetContext
  Object.defineProperty(window, 'innerWidth', {
    value: originalInnerWidth,
    configurable: true,
    writable: true,
  })
})

describe('ConciseRow', () => {
  it('shows only status, title, next action, due, focus and compare; no dense fact columns', () => {
    const data = richRow()
    const onToggleFocus = vi.fn()
    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={data} onToggleFocus={onToggleFocus} />
      </WorkspaceProvider>,
    )
    const row = container.querySelector<HTMLElement>('article.concise-row')!
    expect(row).toBeInTheDocument()
    expect(row).toHaveAttribute('data-task-id', 'rich')
    expect(row).toHaveAttribute('data-primary-task', 'rich')
    expect(row).toHaveAttribute('tabindex', '0')
    expect(row.querySelector('.concise-status-dot.ready')).toBeInTheDocument()
    expect(row).toHaveTextContent('状态：可推进')
    expect(row).toHaveTextContent('简洁任务')
    expect(row).toHaveTextContent('下一行动：执行下一步')
    expect(row).toHaveTextContent('硬截止：2999-12-31')
    expect(row).not.toHaveTextContent('目标：目标甲')
    expect(formatTaskStage(data.item.task)).toBe('他人检视')
    expect(row).not.toHaveTextContent('他人检视')
    expect(row).not.toHaveTextContent('必需完成条件')
    expect(row).not.toHaveTextContent('最近进展记录')
    expect(row).not.toHaveTextContent('CI 来源')
    expect(row.querySelectorAll('div')).toHaveLength(0)
    expect(screen.getByRole('button', { name: '加入聚焦：简洁任务' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '加入比较：简洁任务' })).toBeInTheDocument()
  })

  it('omits the due field when no due date exists', () => {
    const withoutDue = { ...richRow(), dueLabel: null }
    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={withoutDue} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    expect(container.querySelector('.concise-row')).not.toHaveTextContent('截止')
  })

  it('renders a quiet optional hint for a leaf with no next action without a warning or a new status', () => {
    const snapshot = snapshotOf([makeTask({ id: 'leaf', title: '缺下一步任务', nextAction: '  ' })])
    const selectors = getSnapshotPerformanceSelectors(snapshot)
    const data = buildExecutionRow(snapshot, selectors, { task: snapshot.tasks[0], reasons: [] }, new Date())
    expect(data).toMatchObject({
      statusLabel: '可推进',
      missingNextAction: true,
      nextActionLabel: '',
      nextIsAuto: false,
    })

    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={data} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    const hint = container.querySelector('.concise-next-action')!
    expect(hint).toHaveTextContent('下一行动：可选补一句')
    expect(hint).toHaveClass('is-optional')
    expect(hint).toHaveAttribute('title', '下一行动：可选补一句')
    expect(container.querySelector('.visually-hidden')).toHaveTextContent('状态：可推进')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).not.toContain('需要澄清')
    expect(container.textContent).not.toContain('请先补充具体行动')
  })

  it('shows the first unfinished step as an automatic next action for a goal', () => {
    const snapshot = snapshotOf([
      makeTask({ id: 'goal', title: '目标甲', nextAction: '' }),
      makeTask({ id: 'step-2', parentId: 'goal', order: 2, title: '第二步' }),
      makeTask({ id: 'step-1', parentId: 'goal', order: 1, title: '第一步', lifecycle: 'done' }),
    ])
    const selectors = getSnapshotPerformanceSelectors(snapshot)
    const data = buildExecutionRow(snapshot, selectors, { task: snapshot.tasks[0], reasons: [] }, new Date())
    expect(data).toMatchObject({
      missingNextAction: false,
      nextActionLabel: '第二步',
      nextIsAuto: true,
    })

    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={data} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    expect(container.querySelector('.concise-next-action')).toHaveTextContent('下一行动：第二步（自动取自步骤）')
  })

  it('keeps a future planned start on the due line and out of the status', () => {
    const snapshot = snapshotOf([
      makeTask({ id: 'future', title: '未来任务', nextAction: '推进', plannedStart: '2999-01-01' }),
    ])
    const selectors = getSnapshotPerformanceSelectors(snapshot)
    const data = buildExecutionRow(
      snapshot, selectors, { task: snapshot.tasks[0], reasons: [] }, new Date(2026, 11, 3, 12),
    )
    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={data} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    const status = container.querySelector('.visually-hidden')!
    const due = container.querySelector('.concise-due')!
    expect(status).toHaveTextContent('状态：可推进')
    expect(status).not.toHaveTextContent('未来')
    expect(due).toHaveTextContent('未来 · 计划开始：2999-01-01')
    expect(due).toHaveAttribute('title', '未来 · 计划开始：2999-01-01')
  })

  it('toggles focus with the ★ control without selecting the task', async () => {
    const onToggleFocus = vi.fn()
    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={richRow()} onToggleFocus={onToggleFocus} />
      </WorkspaceProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: '加入聚焦：简洁任务' }))
    expect(onToggleFocus).toHaveBeenCalledWith('rich', true)
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    expect(container.querySelector('.concise-row')).toBeInTheDocument()
  })

  it('opens the inspector on row click and Enter', () => {
    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={richRow()} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    const row = container.querySelector<HTMLElement>('article.concise-row')!
    fireEvent.click(row)
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'rich', inspector: true })
    window.history.replaceState(null, '', '/')
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'rich', inspector: true })
  })

  it('toggles comparison with x and with the compare button', () => {
    const { container } = render(
      <WorkspaceProvider>
        <ConciseRow data={richRow()} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    const row = container.querySelector<HTMLElement>('article.concise-row')!
    fireEvent.keyDown(row, { key: 'x' })
    expect(screen.getByRole('button', { name: '移出比较：简洁任务' })).toHaveAttribute('aria-pressed', 'true')
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '移出比较：简洁任务' }))
    expect(screen.getByRole('button', { name: '加入比较：简洁任务' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('does not select the row when Enter activates an inner control', () => {
    render(
      <WorkspaceProvider>
        <ConciseRow data={richRow()} onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    fireEvent.keyDown(screen.getByRole('button', { name: '加入聚焦：简洁任务' }), { key: 'Enter' })
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
  })
})

function attentionSnapshot(): WorkspaceSnapshot {
  // Divergent manual orders: an attention-first sort would put intervention
  // first and waiting last, so this fixture discriminates the two semantics.
  return snapshotOf([
    makeTask({ id: 'ready-a', title: '可推进任务', order: 1, nextAction: '推进可推进任务' }),
    makeTask({ id: 'intervention', title: '干预任务', order: 2, nextAction: '处理干预', blockedPeople: ['阻塞者'] }),
    makeTask({ id: 'missing-next', title: '缺下一步任务', order: 3, nextAction: '' }),
    makeTask({
      id: 'waiting', title: '等待任务', order: 0, nextAction: '等待反馈',
      waitingFor: { person: '检视者', since: '2026-11-01', nextFollowUp: null, note: '' },
    }),
  ])
}

function attentionIds(): ReadonlySet<string> {
  return new Set(['ready-a', 'intervention', 'missing-next', 'waiting'])
}

describe('closed lifecycle never asks for a next action', () => {
  it.each(['done', 'archived', 'discarded'] as const)(
    'keeps a %s task out of the missing-next-action hint at the view-model source',
    (lifecycle) => {
      const snapshot = snapshotOf([
        makeTask({ id: 'closed-empty', title: '已结束但缺少行动', nextAction: '', lifecycle }),
      ])
      const selectors = getSnapshotPerformanceSelectors(snapshot)
      const row = buildExecutionRow(snapshot, selectors, { task: snapshot.tasks[0], reasons: [] }, new Date())
      expect(row).toMatchObject({
        statusLabel: '已结束',
        missingNextAction: false,
        nextActionLabel: '',
        nextIsAuto: false,
      })
      expect(classifyExecutionRow(row, [])).not.toBe('intervention')
    },
  )

  it('renders 已结束 without the 需要澄清 nag and excludes a done task from the 需要处理 chip', () => {
    const input = snapshotOf([
      makeTask({ id: 'open', title: '开放任务', nextAction: '继续推进' }),
      makeTask({ id: 'closed', title: '已完成任务', nextAction: '', lifecycle: 'done' }),
    ])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(['open', 'closed'])} />
      </WorkspaceProvider>,
    )
    // Manual order: both roots share order 0, so id is the stable tie-break.
    // Attention no longer repositions root rows; the closed row stays visible.
    expect(rowIds(container)).toEqual(['closed', 'open'])
    const closedRow = container.querySelector<HTMLElement>('.concise-row[data-task-id="closed"]')!
    expect(closedRow).toHaveTextContent('状态：已结束')
    expect(closedRow).not.toHaveTextContent('需要澄清')
    expect(closedRow).toHaveTextContent('下一行动：—')
    expect(closedRow.querySelector('.concise-next-action')).not.toHaveClass('is-optional')
    const chips = screen.getByRole('group', { name: '清单筛选' })
    fireEvent.click(within(chips).getByRole('button', { name: '需要处理' }))
    expect(container.querySelector('.concise-row[data-task-id="closed"]')).toBeNull()
  })
})

describe('ConciseList', () => {
  it('keeps a blank-next ready task among ready rows instead of after the waiting bucket', () => {
    const input = snapshotOf([
      makeTask({ id: 'ready-a', title: '可推进任务', order: 0, nextAction: '推进' }),
      makeTask({ id: 'blank-next', title: '缺下一步任务', order: 1, nextAction: '' }),
      makeTask({
        id: 'waiting', title: '等待任务', order: 2, nextAction: '跟进',
        waitingFor: { person: '检视者', since: '2026-11-01', nextFollowUp: null, note: '' },
      }),
    ])

    const rows = buildExecutionRows(
      input, getSnapshotPerformanceSelectors(input), undefined, new Date(2026, 11, 3, 12),
    )

    expect(rows.map((row) => row.item.task.id)).toEqual(['ready-a', 'blank-next', 'waiting'])
    expect(rows[1]).toMatchObject({ missingNextAction: true, statusLabel: '可推进' })
    expect(rows[1]?.availability.status).toBe('ready')
  })

  it('keeps manual root order while attention stays a band badge and chip filter', () => {
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={attentionSnapshot()} visibleTaskIds={attentionIds()} />
      </WorkspaceProvider>,
    )
    // Divergent task.order values make manual order disagree with the old
    // attention-first order (which would lead with the intervention row).
    expect(rowIds(container)).toEqual(['waiting', 'ready-a', 'intervention', 'missing-next'])
    expect(rowIds(container)[0]).toBe('waiting')
    expect(container.querySelector('.concise-row[data-task-id="intervention"]'))
      .toHaveAttribute('data-attention-band', 'intervention')
    expect(container.querySelector('.concise-row[data-task-id="ready-a"]'))
      .toHaveAttribute('data-attention-band', 'ready')
    expect(container.querySelector('.concise-row[data-task-id="waiting"]'))
      .toHaveAttribute('data-attention-band', 'waitingBlocked')
    const chips = screen.getByRole('group', { name: '清单筛选' })
    fireEvent.click(within(chips).getByRole('button', { name: '需要处理' }))
    expect(rowIds(container)).toEqual(['intervention'])
    fireEvent.click(within(chips).getByRole('button', { name: '全部' }))
    expect(container.querySelector('.concise-row[data-task-id="missing-next"] .concise-next-action'))
      .toHaveClass('is-optional')
    expect(screen.queryByRole('heading', { name: /需要干预|需要澄清/ })).not.toBeInTheDocument()
    expect(screen.queryByText('当前聚焦工作')).not.toBeInTheDocument()
  })

  it('keeps the four chips mutually exclusive and filters attention, ready and waiting scopes', () => {
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={attentionSnapshot()} visibleTaskIds={attentionIds()} />
      </WorkspaceProvider>,
    )
    const chips = screen.getByRole('group', { name: '清单筛选' })
    const all = within(chips).getByRole('button', { name: '全部' })
    expect(all).toHaveAttribute('aria-pressed', 'true')
    expect(rowIds(container)).toHaveLength(4)

    fireEvent.click(within(chips).getByRole('button', { name: '需要处理' }))
    expect(rowIds(container)).toEqual(['intervention'])
    expect(within(chips).getByRole('button', { name: '需要处理' })).toHaveAttribute('aria-pressed', 'true')
    expect(all).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(within(chips).getByRole('button', { name: '可推进' }))
    expect(rowIds(container)).toEqual(['ready-a', 'missing-next'])

    fireEvent.click(within(chips).getByRole('button', { name: '等待' }))
    expect(rowIds(container)).toEqual(['waiting'])

    fireEvent.click(all)
    expect(rowIds(container)).toEqual(['waiting', 'ready-a', 'intervention', 'missing-next'])
  })

  it('keeps blocked and overdue waiting in 需要处理 but not a task that only lacks a next action', () => {
    const input = snapshotOf([
      makeTask({ id: 'predecessor', title: '前置任务', nextAction: '推进' }),
      makeTask({ id: 'blocked', title: '受阻任务', nextAction: '联调' }),
      makeTask({
        id: 'waiting-overdue', title: '超期等待任务', nextAction: '跟进',
        waitingFor: { person: '王检视', since: '2000-01-01', nextFollowUp: '2000-01-02', note: '' },
      }),
      makeTask({ id: 'missing-next', title: '缺下一步任务', nextAction: '' }),
      makeTask({ id: 'ready', title: '可推进任务', nextAction: '推进' }),
    ], [dependency('blocking-edge', 'predecessor', 'blocked')])
    const scope = new Set(['blocked', 'waiting-overdue', 'missing-next', 'ready'])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={scope} />
      </WorkspaceProvider>,
    )
    const chips = screen.getByRole('group', { name: '清单筛选' })
    fireEvent.click(within(chips).getByRole('button', { name: '需要处理' }))

    expect(rowIds(container).sort()).toEqual(['blocked', 'waiting-overdue'])
    expect(rowIds(container)).not.toContain('missing-next')
    expect(rowIds(container)).not.toContain('ready')
  })

  it('warns when focus exceeds the WIP limit and persists the changed limit', () => {
    const input = snapshotOf(['一', '二', '三'].map((label, index) => makeTask({
      id: `task-${index + 1}`, title: `任务${label}`, nextAction: `行动${label}`,
    })))
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(['task-1', 'task-2', 'task-3'])} />
      </WorkspaceProvider>,
    )
    for (const label of ['一', '二', '三']) {
      fireEvent.click(screen.getByRole('button', { name: `加入聚焦：任务${label}` }))
    }
    const limit = screen.getByLabelText('WIP 上限')
    fireEvent.change(limit, { target: { value: '1' } })
    expect(screen.getByRole('alert')).toHaveTextContent('当前聚焦为 3 项，超过 WIP 上限 1 项')
    expect(window.localStorage.getItem('local-workbench.agenda.wip-limit')).toBe('1')
    expect(rowIds(container)).toHaveLength(3)
    fireEvent.change(limit, { target: { value: '5' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps nonfocused work visible while persisting focus and the WIP limit across a remount', async () => {
    const user = userEvent.setup()
    const input = snapshotOf(['一', '二', '三', '四'].map((label, index) => makeTask({
      id: `task-${index + 1}`, title: `第${label}项`, order: index, nextAction: `执行第${label}项`,
    })))
    const visibleTaskIds = new Set(['task-1', 'task-2', 'task-3', 'task-4'])
    const first = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={visibleTaskIds} />
      </WorkspaceProvider>,
    )

    await user.click(screen.getByRole('button', { name: '加入聚焦：第一项' }))
    await user.click(screen.getByRole('button', { name: '加入聚焦：第二项' }))
    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '1' } })

    expect(screen.getByRole('alert')).toHaveTextContent('当前聚焦为 2 项，超过 WIP 上限 1 项')
    expect(rowIds(first.container)).toHaveLength(4)
    expect(window.location.search).not.toContain('task-1')
    expect(window.localStorage.getItem('local-workbench.workspace-preferences.v1')).toContain('task-1')

    first.unmount()
    const remounted = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={visibleTaskIds} />
      </WorkspaceProvider>,
    )
    expect(screen.getByRole('button', { name: '取消聚焦：第一项' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('WIP 上限')).toHaveValue(1)
    expect(rowIds(remounted.container)).toHaveLength(4)
  })

  it('restores keyboard focus to the focus toggle after its row regroups', async () => {
    const user = userEvent.setup()
    const task = makeTask({ id: 'keyboard-focus', title: '键盘聚焦任务', nextAction: '验证焦点恢复' })
    render(
      <WorkspaceProvider>
        <ConciseList snapshot={snapshotOf([task])} />
      </WorkspaceProvider>,
    )
    const originalToggle = screen.getByRole('button', { name: '加入聚焦：键盘聚焦任务' })
    originalToggle.focus()
    expect(originalToggle).toHaveFocus()

    await user.keyboard('{Enter}')

    const movedToggle = screen.getByRole('button', { name: '取消聚焦：键盘聚焦任务' })
    expect(movedToggle).toHaveFocus()
    expect(movedToggle).toHaveAttribute('aria-pressed', 'true')
  })

  it('uses x for comparison, shows the tray, and highlights the selected row', () => {
    const onRegisterTaskNavigation = vi.fn()
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={attentionSnapshot()}
          visibleTaskIds={attentionIds()}
          selectedTaskId="ready-a"
          onRegisterTaskNavigation={onRegisterTaskNavigation}
        />
      </WorkspaceProvider>,
    )
    expect(container.querySelector('.concise-row[data-task-id="ready-a"]')).toHaveClass('is-selected')
    const navigation = onRegisterTaskNavigation.mock.calls.at(-1)?.[0]
    expect(navigation.taskIds).toEqual(['waiting', 'ready-a', 'intervention', 'missing-next'])
    const firstRow = container.querySelector<HTMLElement>('.concise-row[data-task-id="intervention"]')!
    fireEvent.keyDown(firstRow, { key: 'x' })
    expect(screen.getByRole('complementary', { name: '比较选择' })).toHaveTextContent('已选 1 项')
    expect(screen.getByRole('button', { name: '移出比较：干预任务' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('notifies the parent on row activation while always selecting with the inspector', () => {
    const onSelectTask = vi.fn()
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={attentionSnapshot()} visibleTaskIds={attentionIds()} onSelectTask={onSelectTask} />
      </WorkspaceProvider>,
    )
    fireEvent.click(container.querySelector<HTMLElement>('.concise-row[data-task-id="ready-a"]')!)
    expect(onSelectTask).toHaveBeenCalledWith('ready-a')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'ready-a', inspector: true })
  })

  it('clears row highlighting for an explicit null selection even when the context has a selected task', () => {
    window.history.replaceState(null, '', '/?selected=ready-a')
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={attentionSnapshot()}
          visibleTaskIds={attentionIds()}
          selectedTaskId={null}
        />
      </WorkspaceProvider>,
    )
    expect(container.querySelector('.concise-row[data-task-id="ready-a"]')).not.toHaveClass('is-selected')
    expect(container.querySelectorAll('.concise-row.is-selected')).toHaveLength(0)
  })

  it('keeps the context fallback when selectedTaskId is omitted', () => {
    window.history.replaceState(null, '', '/?selected=ready-a')
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={attentionSnapshot()} visibleTaskIds={attentionIds()} />
      </WorkspaceProvider>,
    )
    expect(container.querySelector('.concise-row[data-task-id="ready-a"]')).toHaveClass('is-selected')
  })

  it('only renders tasks in the supplied scope, including closed leaf tasks', () => {
    const input = snapshotOf([
      makeTask({ id: 'open', title: '开放任务', nextAction: '继续推进' }),
      makeTask({ id: 'closed', title: '已完成任务', nextAction: '收尾', lifecycle: 'done' }),
      makeTask({ id: 'hidden', title: '范围外任务', nextAction: '不显示' }),
    ])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(['open', 'closed'])} />
      </WorkspaceProvider>,
    )
    expect(rowIds(container).sort()).toEqual(['closed', 'open'])
    expect(container.querySelector('.concise-row[data-task-id="closed"]')).toHaveTextContent('状态：已结束')
    const chips = screen.getByRole('group', { name: '清单筛选' })
    fireEvent.click(within(chips).getByRole('button', { name: '需要处理' }))
    expect(rowIds(container)).toEqual([])
    fireEvent.click(within(chips).getByRole('button', { name: '等待' }))
    expect(rowIds(container)).toEqual(['closed'])
  })

  it('exposes a related-only toggle placeholder without changing the list by itself', () => {
    const onRelatedOnlyChange = vi.fn()
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={attentionSnapshot()}
          visibleTaskIds={attentionIds()}
          selectedTaskId="ready-a"
          relatedOnly={false}
          onRelatedOnlyChange={onRelatedOnlyChange}
        />
      </WorkspaceProvider>,
    )
    const toggle = screen.getByRole('checkbox', { name: '只看所选上下游' })
    expect(toggle).toBeEnabled()
    fireEvent.click(toggle)
    expect(onRelatedOnlyChange).toHaveBeenCalledWith(true)
    expect(rowIds(container)).toHaveLength(4)
  })

  it('registers logical navigation in display order and reveals a mounted row', async () => {
    const onRegisterTaskNavigation = vi.fn()
    render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={attentionSnapshot()}
          visibleTaskIds={attentionIds()}
          onRegisterTaskNavigation={onRegisterTaskNavigation}
        />
      </WorkspaceProvider>,
    )
    const navigation = onRegisterTaskNavigation.mock.calls.at(-1)?.[0]
    expect(navigation.taskIds).toEqual(['waiting', 'ready-a', 'intervention', 'missing-next'])
    const revealed = await navigation.revealTask('waiting')
    expect(revealed).toHaveAttribute('data-task-id', 'waiting')
    expect(await navigation.revealTask('not-in-list')).toBeNull()
  })

  it('restores the persisted WIP limit after a remount', () => {
    const input = snapshotOf([makeTask({ id: 'only', title: '唯一任务', nextAction: '推进' })])
    const view = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(['only'])} />
      </WorkspaceProvider>,
    )
    fireEvent.change(screen.getByLabelText('WIP 上限'), { target: { value: '2' } })
    view.unmount()
    render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(['only'])} />
      </WorkspaceProvider>,
    )
    expect(screen.getByLabelText('WIP 上限')).toHaveValue(2)
  })

  it('passes an axe-core scan with keyboard-reachable controls and labelled fields', async () => {
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList
          snapshot={attentionSnapshot()}
          visibleTaskIds={attentionIds()}
          selectedTaskId="ready-a"
          relatedOnly={false}
          onRelatedOnlyChange={vi.fn()}
        />
      </WorkspaceProvider>,
    )
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    })
    expect(results.violations.map((violation) => violation.id)).toEqual([])
    const row = container.querySelector<HTMLElement>('.concise-row[data-task-id="ready-a"]')!
    expect(row).toHaveAttribute('tabindex', '0')
    expect(row.querySelector('.visually-hidden')).toHaveTextContent('状态：')
    expect(container.querySelector('div[aria-label]:not([role])')).toBeNull()
    expect(container.querySelector('span[aria-label]')).toBeNull()
  })

  it('keeps 120 tasks virtually bounded through ConciseList with concise rows only', () => {
    setViewportWidth(1440)
    const tasks = Array.from({ length: 120 }, (_, index) => makeTask({
      id: `task-${String(index + 1).padStart(3, '0')}`,
      title: `任务 ${index + 1}`,
      nextAction: `行动 ${index + 1}`,
    }))
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={snapshotOf(tasks)} visibleTaskIds={new Set(tasks.map((task) => task.id))} />
      </WorkspaceProvider>,
    )
    const list = container.querySelector<HTMLElement>('.virtual-task-list')!
    expect(container.querySelector('.concise-list')).toHaveAttribute('data-logical-count', '120')
    expect(list).toHaveAttribute('data-logical-count', '120')
    expect(container.querySelectorAll('.concise-row').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('.concise-row').length).toBeLessThan(60)
    expect(list.style.height).toBe(`${120 * 44}px`)
    expect(container.querySelectorAll('article:not(.concise-row)')).toHaveLength(0)
  })

  // I2 pins migrated from attention-order to manual-order + group contiguity.
  it('keeps the waiting-step group contiguous in manual root order with its attention band', () => {
    const goalWaiting = makeTask({ id: 'goal-wait', title: '等待步骤的目标', nextAction: '', order: 1 })
    const waitingStep = makeTask({
      id: 'waiting-step', parentId: 'goal-wait', title: '等待的步骤', order: 0, nextAction: '等待反馈',
      waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' },
    })
    const goalReady = makeTask({ id: 'goal-ready', title: '可推进目标', nextAction: '', order: 0 })
    const readyStep = makeTask({ id: 'ready-step', parentId: 'goal-ready', title: '可推进步骤', order: 0, nextAction: '推进' })
    const readyLeaf = makeTask({ id: 'ready-leaf', title: '独立可推进', nextAction: '推进', order: 2 })
    const input = snapshotOf([goalWaiting, waitingStep, goalReady, readyStep, readyLeaf])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(input.tasks.map((task) => task.id))} />
      </WorkspaceProvider>,
    )
    const ids = rowIds(container)
    expect(ids.indexOf('goal-ready')).toBeLessThan(ids.indexOf('goal-wait'))
    expect(ids.indexOf('goal-wait') + 1).toBe(ids.indexOf('waiting-step'))
    expect(container.querySelector('.concise-row[data-task-id="waiting-step"]')).toHaveClass('is-nested')
    expect(container.querySelector('.concise-row[data-task-id="waiting-step"]'))
      .toHaveAttribute('data-attention-band', 'waitingBlocked')
    expect(container.querySelector('.concise-row[data-task-id="goal-ready"]'))
      .toHaveAttribute('data-attention-band', 'ready')
  })

  it('keeps focus counts and group contiguity in manual order instead of attention reordering', () => {
    window.localStorage.setItem(WORKSPACE_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1, focusTaskIds: ['focus-step'], savedFilters: [],
    }))
    const interventionLeaf = makeTask({ id: 'intervention-leaf', title: '受阻独立任务', order: 1, blockedPeople: ['阻塞者'] })
    const goal = makeTask({ id: 'focus-goal', title: '聚焦步骤的目标', order: 0, nextAction: '' })
    const focusStep = makeTask({ id: 'focus-step', parentId: 'focus-goal', title: '聚焦步骤', order: 0, nextAction: '推进' })
    const readyLeaf = makeTask({ id: 'ready-leaf', title: '独立可推进', order: 2, nextAction: '推进' })
    const input = snapshotOf([interventionLeaf, goal, focusStep, readyLeaf])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(input.tasks.map((task) => task.id))} />
      </WorkspaceProvider>,
    )
    const ids = rowIds(container)
    expect(ids).toEqual(['focus-goal', 'focus-step', 'intervention-leaf', 'ready-leaf'])
    expect(container.querySelector('.concise-row[data-task-id="focus-goal"]'))
      .toHaveAttribute('data-attention-band', 'focus')
    expect(container.querySelector('.concise-row[data-task-id="focus-step"]')).toHaveClass('is-focused')
    expect(container.querySelector('.focused-count, .concise-focus-count')).toHaveTextContent('当前聚焦 1 项')
  })

  it('gives each nested row a real depth so indentation can be depth-proportional', () => {
    const goal = makeTask({ id: 'depth-goal', title: '目标', order: 0 })
    const child = makeTask({ id: 'depth-child', parentId: goal.id, title: '子目标', order: 1 })
    const grandchild = makeTask({ id: 'depth-grandchild', parentId: child.id, title: '孙步骤', order: 2 })
    const input = snapshotOf([goal, child, grandchild])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(input.tasks.map((task) => task.id))} />
      </WorkspaceProvider>,
    )

    expect(nestExecutionRows([
      simpleRow(goal), simpleRow(child), simpleRow(grandchild),
    ]).map((row) => row.nestedDepth)).toEqual([0, 1, 2])
    expect(container.querySelector('.concise-row[data-task-id="depth-goal"]')).not.toHaveAttribute('data-nest-depth')
    expect(container.querySelector('.concise-row[data-task-id="depth-child"]')).toHaveAttribute('data-nest-depth', '1')
    expect(container.querySelector('.concise-row[data-task-id="depth-grandchild"]')).toHaveAttribute('data-nest-depth', '2')
    expect(container.querySelector<HTMLElement>('.concise-row[data-task-id="depth-grandchild"]')!.style.getPropertyValue('--nest-depth')).toBe('2')
    const grandchildRow = container.querySelector<HTMLElement>('.concise-row[data-task-id="depth-grandchild"]')!
    expect(within(grandchildRow).getByText('上级任务下的步骤')).toBeInTheDocument()
    expect(grandchildRow.textContent).not.toContain('└')
  })

  // I3 migrated: 包含已完成 keeps closed members visible and contiguous, while
  // the manual root order (task.order) decides where each group sits.
  it('keeps manual root order and group contiguity with done children and an all-closed group last', () => {
    const goal = makeTask({ id: 'closed-child-goal', title: '含完成步骤的目标', order: 0, nextAction: '' })
    const readyStep = makeTask({ id: 'closed-child-ready', parentId: goal.id, title: '可推进步骤', order: 0, nextAction: '推进' })
    const doneChild = makeTask({ id: 'closed-child-done', parentId: goal.id, title: '已完成步骤', order: 1, lifecycle: 'done' })
    const futureLeaf = makeTask({ id: 'closed-child-future', title: '未来独立任务', order: 1, plannedStart: '2999-01-01' })
    const closedLeaf = makeTask({ id: 'closed-child-closed', title: '已结束独立任务', order: 2, lifecycle: 'done' })
    const closedGoal = makeTask({ id: 'all-closed-goal', title: '已结束目标', order: 3, lifecycle: 'done' })
    const closedGoalStep = makeTask({ id: 'all-closed-step', parentId: closedGoal.id, title: '已结束目标步骤', order: 0, lifecycle: 'done' })
    const input = snapshotOf([goal, readyStep, doneChild, futureLeaf, closedLeaf, closedGoal, closedGoalStep])
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={input} visibleTaskIds={new Set(input.tasks.map((task) => task.id))} />
      </WorkspaceProvider>,
    )
    const ids = rowIds(container)
    expect(ids.indexOf('closed-child-goal')).toBeLessThan(ids.indexOf('closed-child-future'))
    expect(ids.indexOf('closed-child-goal')).toBeLessThan(ids.indexOf('closed-child-closed'))
    // The done child stays visible and nested (包含已完成) without changing
    // the group's ready band.
    expect(container.querySelector('.concise-row[data-task-id="closed-child-done"]')).toHaveClass('is-nested')
    expect(container.querySelector('.concise-row[data-task-id="closed-child-goal"]'))
      .toHaveAttribute('data-attention-band', 'ready')
    // A group whose members are all closed carries the closed band and stays last.
    expect(container.querySelector('.concise-row[data-task-id="all-closed-goal"]'))
      .toHaveAttribute('data-attention-band', 'closed')
    expect(ids.indexOf('all-closed-goal')).toBeGreaterThan(ids.indexOf('closed-child-future'))
    expect(ids.indexOf('all-closed-goal') + 1).toBe(ids.indexOf('all-closed-step'))
  })
})

describe('VirtualTaskList concise rows', () => {
  const manyRows = Array.from({ length: 120 }, (_, index) => simpleRow(makeTask({
    id: `task-${String(index + 1).padStart(3, '0')}`,
    title: `任务 ${index + 1}`,
    nextAction: `行动 ${index + 1}`,
  })))

  it('mounts far fewer concise rows than 120 logical tasks on desktop with ~44px estimates', () => {
    setViewportWidth(1440)
    const { container } = render(
      <WorkspaceProvider>
        <VirtualTaskList rows={manyRows} label="简洁清单" onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    const list = container.querySelector<HTMLElement>('.virtual-task-list')!
    expect(list).toHaveAttribute('data-logical-count', '120')
    expect(container.querySelectorAll('.concise-row').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('.concise-row').length).toBeLessThan(60)
    expect(list.style.height).toBe(`${120 * 44}px`)
    expect(container.querySelectorAll('article:not(.concise-row)')).toHaveLength(0)
  })

  it('uses a ~64px mobile estimate instead of the desktop 44px estimate', () => {
    setViewportWidth(800)
    const { container } = render(
      <WorkspaceProvider>
        <VirtualTaskList rows={manyRows} label="简洁清单" onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    const list = container.querySelector<HTMLElement>('.virtual-task-list')!
    expect(list).toHaveAttribute('data-logical-count', '120')
    expect(container.querySelectorAll('.concise-row').length).toBeLessThan(60)
    expect(list.style.height).toBe(`${120 * 64}px`)
  })

  it('always renders concise rows without a variant prop', () => {
    const { container } = render(
      <WorkspaceProvider>
        <VirtualTaskList rows={manyRows.slice(0, 3)} label="简洁清单" onToggleFocus={vi.fn()} />
      </WorkspaceProvider>,
    )
    expect(container.querySelectorAll('.concise-row')).toHaveLength(3)
    expect(container.querySelectorAll('article:not(.concise-row)')).toHaveLength(0)
    expect(container.querySelector<HTMLElement>('.virtual-task-list')!.style.height).toBe(`${3 * 44}px`)
  })
})
