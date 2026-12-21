// @vitest-environment jsdom

// Regression pins for the card cross-wire fix wave. Every pin in this file was
// written BEFORE the production fix and watched RED on 6199bbe.

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { ConciseList } from '../src/web/components/ConciseList'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import { buildExecutionRows } from '../src/web/view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

function goalWithStep(): WorkspaceSnapshot {
  const goal = makeTask({ id: 'goal', title: '目标甲', nextAction: '' })
  const step = makeTask({ id: 'step', parentId: 'goal', title: '第一步', order: 0, nextAction: '执行第一步' })
  return { revision: 1, tasks: [goal, step], dependencies: [], progressEntries: [] }
}

function relationSnapshot(): WorkspaceSnapshot {
  const base = goalWithStep()
  const predecessor = makeTask({ id: 'pred', title: '前置任务', nextAction: '推进前置' })
  return {
    ...base,
    tasks: [...base.tasks, predecessor],
    dependencies: [{
      id: 'dep', predecessorId: predecessor.id, successorId: 'goal',
      kind: 'finish-to-start', source: 'human-report', revision: 0,
    }],
  }
}

function successfulSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

function renderCard(snapshot: WorkspaceSnapshot, overrides: {
  submitCommand?: ReturnType<typeof successfulSubmit>
  action?: 'stage' | null
  onCreateRelated?: (kind: string, taskId: string) => void
} = {}) {
  const task = snapshot.tasks.find((candidate) => candidate.id === 'goal')!
  const submitCommand = overrides.submitCommand ?? successfulSubmit()
  const view = render(
    <TaskInspector
      task={task}
      snapshot={snapshot}
      activeAction={overrides.action ?? null}
      submitCommand={submitCommand}
      onActionChange={vi.fn()}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
      onCreateRelated={overrides.onCreateRelated}
     autoSave={vi.fn()} autoSaveStatus={{}} />,
  )
  return { ...view, submitCommand, task }
}

function card(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.task-card')
  if (!element) throw new Error('Missing floating task card')
  return element
}

beforeEach(() => {
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('R1 — cold node open is the clean card', () => {
  it('keeps activeAction null when a parent graph node is opened', async () => {
    const user = userEvent.setup()
    const snapshot = goalWithStep()
    render(
      <WorkspaceProvider>
        <WorkspaceView snapshot={snapshot} visibleTaskIds={new Set(['goal', 'step'])} />
      </WorkspaceProvider>,
    )
    await user.click(screen.getByRole('button', { name: /图节点：目标甲/ }))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      selectedTask: 'goal', inspector: true, activeAction: null,
    })
  })
})

describe('R2 — an action never pops the ⋯ menu', () => {
  it('closes ⋯ when the stage action opens, while the stage form stays visible', async () => {
    const user = userEvent.setup()
    const snapshot = goalWithStep()
    const view = renderCard(snapshot)
    const more = screen.getByRole('button', { name: '卡片更多操作' })
    await user.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')

    const task = snapshot.tasks[0]
    const submitCommand = view.submitCommand
    view.rerender(
      <TaskInspector
        task={task}
        snapshot={snapshot}
        activeAction="stage"
        submitCommand={submitCommand}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
       autoSave={vi.fn()} autoSaveStatus={{}} />,
    )
    await waitFor(() => expect(more).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.getByLabelText('调整阶段', { selector: 'select' })).toBeInTheDocument()
  })
})

describe('R3 — the concise list keeps parents and nests their steps', () => {
  it('includes the parent goal in buildExecutionRows once it gains a step', () => {
    const snapshot = goalWithStep()
    const rows = buildExecutionRows(
      snapshot, getSnapshotPerformanceSelectors(snapshot), new Set(['goal', 'step']), new Date(),
    )
    expect(rows.map((row) => row.item.task.id).sort()).toEqual(['goal', 'step'])
  })

  it('renders the goal row and the step as an indented child, not a top-level sibling', () => {
    const snapshot = goalWithStep()
    const { container } = render(
      <WorkspaceProvider>
        <ConciseList snapshot={snapshot} visibleTaskIds={new Set(['goal', 'step'])} />
      </WorkspaceProvider>,
    )
    const goalRow = container.querySelector<HTMLElement>('.concise-row[data-task-id="goal"]')
    const stepRow = container.querySelector<HTMLElement>('.concise-row[data-task-id="step"]')
    expect(goalRow).toBeInTheDocument()
    expect(goalRow).not.toHaveClass('is-nested')
    expect(stepRow).toBeInTheDocument()
    expect(stepRow).toHaveClass('is-nested')
    expect(stepRow).toHaveAttribute('data-parent-task-id', 'goal')
    const ids = Array.from(container.querySelectorAll<HTMLElement>('.concise-row[data-task-id]'))
      .map((row) => row.dataset.taskId ?? '')
    expect(ids.indexOf('goal')).toBeLessThan(ids.indexOf('step'))
  })
})

describe('R4 — relations are a first-class card section', () => {
  it('shows a 关系 summary at rest, inline relation management on expand, and no 管理关系 in ⋯', async () => {
    const user = userEvent.setup()
    const snapshot = relationSnapshot()
    const submitCommand = successfulSubmit()
    renderCard(snapshot, {
      submitCommand,
      onCreateRelated: vi.fn(),
    })
    const relations = card().querySelector<HTMLElement>('.task-card-section[data-section-id="relations"]')
    expect(relations).toBeInTheDocument()
    expect(relations!.querySelector('.task-card-section-name')).toHaveTextContent('关系')
    expect(relations!.querySelector('.task-card-section-badge')).toHaveTextContent('上游 1 · 下游 0 · 关联 0')
    expect(relations!.querySelector('.task-card-section-head')).toHaveAttribute('aria-expanded', 'false')
    expect(card().querySelector('.task-card-relations')).toBeNull()

    await user.click(relations!.querySelector<HTMLElement>('.task-card-section-head')!)
    expect(screen.getByRole('button', { name: '新建前置任务' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '移除关系：依赖于前置任务' }))
    expect(submitCommand).toHaveBeenCalledWith(
      [{ type: 'dependency.remove', dependencyId: 'dep' }], '移除任务关系',
    )

    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    expect(screen.queryByRole('button', { name: '管理关系' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
    // An expanded 关系 section plus an open ⋯ must expose exactly one landmark.
    const landmarks = screen.getAllByRole('region', { name: '任务关系与外部引用' })
    expect(landmarks).toHaveLength(1)
    expect(relations).toContainElement(landmarks[0])
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
  })
})
