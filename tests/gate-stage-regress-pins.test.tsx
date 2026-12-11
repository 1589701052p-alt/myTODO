// @vitest-environment jsdom

// RED-first pins for the acceptance-gate stage picker and direction-aware StageForm.
// Written and watched RED on BASE 508afb8 before any production change.

import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import type { WorkspaceAction } from '../src/web/workspace/types'
import { makeTask } from './factories'

function successfulSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

/** URL-driven action state, so a picker click can really open the QuickActions panel. */
function LiveCard({
  task, snapshot, submitCommand, onActionChange,
}: {
  task: Task
  snapshot: WorkspaceSnapshot
  submitCommand: ReturnType<typeof successfulSubmit>
  onActionChange: (action: WorkspaceAction | null) => void
}) {
  const [action, setAction] = useState<WorkspaceAction | null>(null)
  return (
    <TaskInspector
      task={task}
      snapshot={snapshot}
      activeAction={action}
      submitCommand={submitCommand}
      onActionChange={(next) => { setAction(next); onActionChange(next) }}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />
  )
}

function gateTask(overrides: Partial<Task> = {}): Task {
  return makeTask({
    id: 'gate-task', title: '待验收任务', templateId: 'simple', stageId: 'acceptance',
    nextAction: '核对结果', ...overrides,
  })
}

function workTask(): Task {
  return makeTask({ id: 'work-task', title: '执行任务', templateId: 'simple', stageId: 'work' })
}

function renderLiveCard(options: {
  task: Task
  submitCommand?: ReturnType<typeof successfulSubmit>
  onActionChange?: (action: WorkspaceAction | null) => void
}) {
  const submitCommand = options.submitCommand ?? successfulSubmit()
  const onActionChange = options.onActionChange ?? vi.fn()
  const snapshot: WorkspaceSnapshot = {
    revision: 1, tasks: [options.task], dependencies: [], progressEntries: [],
  }
  const view = render(
    <LiveCard
      task={options.task}
      snapshot={snapshot}
      submitCommand={submitCommand}
      onActionChange={onActionChange}
    />,
  )
  return { ...view, task: options.task, submitCommand, onActionChange }
}

function chips(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.task-card-stage-chip'))
}

function pickers(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.task-card-stage-picker'))
}

beforeEach(() => {
  try { window.localStorage.clear() } catch { /* privacy mode */ }
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  try { window.localStorage.clear() } catch { /* privacy mode */ }
  window.history.replaceState(null, '', '/')
})

describe('gate stage picker and directional stage form', () => {
  it('shows both the completion chip and a stage picker at the acceptance gate', async () => {
    const user = userEvent.setup()
    const onActionChange = vi.fn()
    renderLiveCard({ task: gateTask(), onActionChange })

    expect(chips()).toHaveLength(1)
    expect(chips()[0].textContent).toBe('完成任务')
    expect(pickers()).toHaveLength(1)
    const picker = pickers()[0]
    expect(picker.tagName).toBe('BUTTON')
    expect(picker.textContent).toBe('阶段：待验收 ▾')
    expect(picker).toHaveAttribute('title', '点击选择阶段（可退回更早阶段）')
    expect(picker).toHaveAttribute('aria-label', '选择阶段：待验收（可退回更早阶段）')
    expect(picker).toHaveAttribute('data-inspector-action', 'stage')

    await user.click(picker)
    expect(onActionChange).toHaveBeenCalledWith('stage')
    expect(screen.getByLabelText('调整阶段', { selector: 'select' })).toBeInTheDocument()
  })

  it('opens the gate picker under a visible 调整阶段 heading', async () => {
    const user = userEvent.setup()
    renderLiveCard({ task: gateTask() })

    await user.click(pickers()[0])
    // FIX ROUND F1: the panel opened from 「选择阶段（可退回更早阶段）」 must
    // not greet the user with forward-only 「推进阶段」 above 调整阶段.
    const heading = await screen.findByRole('heading', { name: '调整阶段' })
    expect(heading.tagName).toBe('H3')
    expect(heading).toBeVisible()
    expect(heading.textContent).toBe('调整阶段')
    expect(screen.queryByRole('heading', { name: '推进阶段' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('调整阶段', { selector: 'select' })).toBeInTheDocument()
  })

  it('never renders the stage picker on a non-gate or closed card', () => {
    const work = renderLiveCard({ task: workTask() })
    expect(pickers()).toHaveLength(0)
    expect(chips()).toHaveLength(1)
    expect(chips()[0].textContent).toBe('阶段：执行 ▾')
    work.unmount()

    const closed = renderLiveCard({ task: gateTask({ lifecycle: 'done' }) })
    expect(pickers()).toHaveLength(0)
    expect(chips()).toHaveLength(1)
    expect(chips()[0].tagName).toBe('SPAN')
    expect(chips()[0]).toHaveAttribute('data-static', 'true')
    closed.unmount()
  })

  it('regresses to an earlier stage with 退回 wording and no confirm', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm')
    const submitCommand = successfulSubmit()
    const { task } = renderLiveCard({ task: gateTask(), submitCommand })

    await user.click(pickers()[0])
    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'work')
    expect(confirm).not.toHaveBeenCalled()
    const submit = screen.getByRole('button', { name: '确认退回' })
    expect(submit.textContent).toBe('确认退回')
    await user.click(submit)
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: task.id, stageId: 'work',
      source: 'human-report', summary: '退回至执行',
    }], '人工退回阶段')
    expect(await screen.findByText('任务阶段已退回。')).toBeInTheDocument()
  })

  it('keeps forward wording byte-identical under the neutral label', async () => {
    const user = userEvent.setup()
    const submitCommand = successfulSubmit()
    const { task } = renderLiveCard({ task: workTask(), submitCommand })

    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    await user.click(screen.getByRole('button', { name: /^推进阶段$/ }))
    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'acceptance')
    const submit = screen.getByRole('button', { name: '确认推进' })
    expect(submit.textContent).toBe('确认推进')
    await user.click(submit)
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: task.id, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    }], '人工推进阶段')
    expect(await screen.findByText('任务阶段已推进。')).toBeInTheDocument()
  })

  it('submits nothing when the stage is unchanged', async () => {
    const user = userEvent.setup()
    const submitCommand = successfulSubmit()
    renderLiveCard({ task: gateTask(), submitCommand })

    await user.click(pickers()[0])
    // An unchanged selection is not a regression, so the forward label stays.
    await user.click(screen.getByRole('button', { name: '确认推进' }))
    expect(submitCommand).not.toHaveBeenCalled()
  })
})
