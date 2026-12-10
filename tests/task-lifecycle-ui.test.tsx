// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Lifecycle, Task, WorkspaceSnapshot } from '../src/shared/model'
import { LifecycleActions } from '../src/web/components/inspector/LifecycleActions'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import type { WorkspaceSelectionGuard } from '../src/web/workspace/WorkspaceContext'
import { DEADLINE_FILTERS, WORKSPACE_VIEWS, type WorkspaceViewState } from '../src/web/workspace/types'
import { makeTask } from './factories'
import { expandCardSection, openCardMenu } from './card-actions'

const guardViewState: WorkspaceViewState = {
  view: WORKSPACE_VIEWS[0],
  search: '',
  filter: {
    goalId: null,
    deadline: DEADLINE_FILTERS[0],
    evidenceOlderThanDays: null,
    missingNextAction: false,
    hasMergeRequest: false,
    waitingOverdue: false,
    includeCompleted: false,
    templateId: 'all',
  },
  selectedTask: null,
  compareSet: [],
  inspector: true,
  activeAction: null,
  appliedFilterId: null,
}

function successfulSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

interface LifecycleRenderOptions {
  lifecycle?: Lifecycle
  task?: Task
  submitCommand?: ReturnType<typeof successfulSubmit>
  submitting?: boolean
  onRequestDelete?: (taskId: string) => void
  onDirtyChange?: (dirty: boolean) => void
}

function renderLifecycle(options: LifecycleRenderOptions = {}) {
  const task = options.task ?? makeTask({ id: 'lifecycle-task', title: '生命周期任务', lifecycle: options.lifecycle ?? 'active' })
  const submitCommand = options.submitCommand ?? successfulSubmit()
  const onRequestDelete = options.onRequestDelete ?? vi.fn()
  const onDirtyChange = options.onDirtyChange ?? vi.fn()
  const utils = render(
    <LifecycleActions
      task={task}
      submitting={options.submitting ?? false}
      submitCommand={submitCommand}
      onRequestDelete={onRequestDelete}
      onDirtyChange={onDirtyChange}
    />,
  )
  return { ...utils, task, submitCommand, onRequestDelete, onDirtyChange }
}

function inspectorFixture(task: Task): WorkspaceSnapshot {
  return { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
}

interface InspectorRenderOptions {
  task?: Task
  activeAction?: 'progress' | 'evidence' | 'waiting' | 'details' | null
  submitCommand?: ReturnType<typeof successfulSubmit>
  onRequestDelete?: (taskId: string) => void
  onClose?: () => void
  registerSelectionGuard?: (guard: WorkspaceSelectionGuard) => () => void
}

function renderInspectorWithLifecycle(options: InspectorRenderOptions = {}) {
  const task = options.task ?? makeTask({ id: 'inspected', title: '被检查任务', lifecycle: 'active' })
  const submitCommand = options.submitCommand ?? successfulSubmit()
  const onRequestDelete = options.onRequestDelete ?? vi.fn()
  const utils = render(
    <TaskInspector
      task={task}
      snapshot={inspectorFixture(task)}
      activeAction={options.activeAction ?? null}
      submitCommand={submitCommand}
      onActionChange={vi.fn()}
      onClose={options.onClose ?? vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
      onRequestDelete={onRequestDelete}
      registerSelectionGuard={options.registerSelectionGuard}
    />,
  )
  openCardMenu()
  return { ...utils, task, submitCommand, onRequestDelete }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('state-specific lifecycle entries', () => {
  it.each([
    { lifecycle: 'inbox' as const, allowed: ['归档', '废弃'], forbidden: ['恢复', '重开'] },
    { lifecycle: 'active' as const, allowed: ['归档', '废弃'], forbidden: ['恢复', '重开'] },
    { lifecycle: 'archived' as const, allowed: ['恢复', '废弃'], forbidden: ['归档', '重开'] },
    { lifecycle: 'discarded' as const, allowed: ['恢复'], forbidden: ['归档', '废弃', '重开'] },
    { lifecycle: 'done' as const, allowed: ['重开'], forbidden: ['归档', '废弃', '恢复'] },
  ])('shows only the allowed operations for $lifecycle plus the separate danger entry', ({ lifecycle, allowed, forbidden }) => {
    renderLifecycle({ lifecycle })

    for (const label of allowed) expect(screen.getByRole('button', { name: label })).toBeEnabled()
    for (const label of forbidden) expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument()
    const danger = screen.getByRole('region', { name: '危险操作' })
    expect(danger).toContainElement(screen.getByRole('button', { name: '永久删除任务' }))
    expect(screen.queryByRole('button', { name: '确认废弃' })).not.toBeInTheDocument()
  })
})

describe('lifecycle command payloads and feedback', () => {
  it('archives an active task with a Chinese command reason and truthful success notice', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderLifecycle({ lifecycle: 'active', submitCommand })

    await user.click(screen.getByRole('button', { name: '归档' }))

    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.archive', taskId: task.id }], '归档任务')
    expect(await screen.findByRole('status')).toHaveTextContent('任务已归档。')
  })

  it.each(['archived', 'discarded'] as const)('restores a %s task back to active through task.restore', async (lifecycle) => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderLifecycle({ lifecycle, submitCommand })

    await user.click(screen.getByRole('button', { name: '恢复' }))

    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.restore', taskId: task.id }], '恢复任务')
    expect(await screen.findByRole('status')).toHaveTextContent('任务已恢复为进行中。')
  })

  it('reopens a done task through task.reopen without touching other fields', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderLifecycle({ lifecycle: 'done', submitCommand })

    await user.click(screen.getByRole('button', { name: '重开' }))

    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.reopen', taskId: task.id }], '重开任务')
    expect(await screen.findByRole('status')).toHaveTextContent('任务已重开为进行中。')
  })

  it('reveals the optional reason form and submits the trimmed discard reason', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderLifecycle({ lifecycle: 'active', submitCommand })

    expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '废弃' }))
    const reason = screen.getByLabelText('废弃原因（可选）')
    expect(reason).toBeVisible()
    await user.type(reason, '  需求已取消，保留记录  ')
    await user.click(screen.getByRole('button', { name: '确认废弃' }))

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.discard', taskId: task.id, reason: '需求已取消，保留记录',
    }], '废弃任务')
    expect(await screen.findByRole('status')).toHaveTextContent('任务已废弃，内容已保留。')
    expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument()
  })

  it.each(['', '   '])('sends undefined reason when the discard input is %j', async (input) => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderLifecycle({ lifecycle: 'archived', submitCommand })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    if (input) await user.type(screen.getByLabelText('废弃原因（可选）'), input)
    await user.click(screen.getByRole('button', { name: '确认废弃' }))

    expect(submitCommand).toHaveBeenCalledTimes(1)
    const [operations] = submitCommand.mock.calls[0]
    expect(operations).toEqual([{ type: 'task.discard', taskId: task.id }])
    expect((operations[0] as { reason?: string }).reason).toBeUndefined()
  })

  it('cancels discard without writing any data and clears the draft', async () => {
    const submitCommand = successfulSubmit()
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand, onDirtyChange })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '尚未确认的原因')
    await user.click(screen.getByRole('button', { name: '取消废弃' }))

    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    await user.click(screen.getByRole('button', { name: '废弃' }))
    expect(screen.getByLabelText('废弃原因（可选）')).toHaveValue('')
  })

  it('keeps the reason and form open on failure and never shows a success notice', async () => {
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(false)
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '失败后必须保留的原因')
    await user.click(screen.getByRole('button', { name: '确认废弃' }))

    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByLabelText('废弃原因（可选）')).toHaveValue('失败后必须保留的原因')
    expect(screen.getByRole('button', { name: '确认废弃' })).toBeEnabled()
  })

  it('shows success only after a true result, not while pending or after false', async () => {
    const submission = deferred<boolean>()
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
      .mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand })

    await user.click(screen.getByRole('button', { name: '归档' }))
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    await act(async () => { submission.resolve(false); await submission.promise })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

describe('duplicate submission guards', () => {
  it('submits discard only once for rapid repeated confirmation clicks', async () => {
    const submission = deferred<boolean>()
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
      .mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '只提交一次')
    const confirm = screen.getByRole('button', { name: '确认废弃' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(submitCommand).toHaveBeenCalledTimes(1)

    await waitFor(() => expect(confirm).toBeDisabled())
    expect(screen.getByLabelText('废弃原因（可选）')).toBeDisabled()
    await act(async () => { submission.resolve(true); await submission.promise })
    await waitFor(() => expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument())
    expect(submitCommand).toHaveBeenCalledTimes(1)
  })

  it('submits archive only once for rapid repeated clicks and disables the entry while pending', async () => {
    const submission = deferred<boolean>()
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
      .mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand })

    const archive = screen.getByRole('button', { name: '归档' })
    fireEvent.click(archive)
    fireEvent.click(archive)
    expect(submitCommand).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(archive).toBeDisabled())
    expect(screen.getByRole('button', { name: '废弃' })).toBeDisabled()

    await act(async () => { submission.resolve(true); await submission.promise })
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('status')).toHaveTextContent('任务已归档。')
  })

  it('blocks lifecycle submissions while the workspace is already submitting', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand, submitting: true })

    const archive = screen.getByRole('button', { name: '归档' })
    expect(archive).toBeDisabled()
    fireEvent.click(archive)
    expect(submitCommand).not.toHaveBeenCalled()
  })
})

describe('danger entry boundary', () => {
  it('only requests deletion through the callback and never submits task.delete itself', async () => {
    const submitCommand = successfulSubmit()
    const onRequestDelete = vi.fn()
    const user = userEvent.setup()
    const { task } = renderLifecycle({ lifecycle: 'done', submitCommand, onRequestDelete })

    await user.click(screen.getByRole('button', { name: '永久删除任务' }))

    expect(onRequestDelete).toHaveBeenCalledTimes(1)
    expect(onRequestDelete).toHaveBeenCalledWith(task.id)
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('focuses the delete trigger itself when a mouse click does not pre-focus it', () => {
    const onRequestDelete = vi.fn()
    const { task } = renderLifecycle({ lifecycle: 'active', onRequestDelete })
    const danger = screen.getByRole('button', { name: '永久删除任务' })
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    expect(document.activeElement).toBe(document.body)

    fireEvent.click(danger)

    expect(danger).toHaveFocus()
    expect(onRequestDelete).toHaveBeenCalledTimes(1)
    expect(onRequestDelete).toHaveBeenCalledWith(task.id)
  })

  it('offers no keyboard shortcut that submits a deletion', async () => {
    const submitCommand = successfulSubmit()
    const onRequestDelete = vi.fn()
    renderLifecycle({ lifecycle: 'active', submitCommand, onRequestDelete })
    const danger = screen.getByRole('button', { name: '永久删除任务' })

    fireEvent.keyDown(danger, { key: 's', ctrlKey: true })
    fireEvent.keyDown(danger, { key: 'Delete' })
    fireEvent.keyDown(danger, { key: 'Backspace', metaKey: true })

    expect(onRequestDelete).not.toHaveBeenCalled()
    expect(submitCommand).not.toHaveBeenCalled()
  })
})

describe('dirty reason reporting', () => {
  it('reports dirty while a reason is drafted and clean after cancel or success', async () => {
    const submitCommand = successfulSubmit()
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active', submitCommand, onDirtyChange })

    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '草稿')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    await user.clear(screen.getByLabelText('废弃原因（可选）'))
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    await user.type(screen.getByLabelText('废弃原因（可选）'), '再次草稿')
    await user.click(screen.getByRole('button', { name: '确认废弃' }))
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false))
  })
})

describe('discard form accessibility', () => {
  it('references the discard form only while it is expanded', async () => {
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active' })

    const discard = screen.getByRole('button', { name: '废弃' })
    expect(discard).toHaveAttribute('aria-expanded', 'false')
    expect(discard).not.toHaveAttribute('aria-controls')

    await user.click(discard)
    expect(discard).toHaveAttribute('aria-expanded', 'true')
    const formId = discard.getAttribute('aria-controls')
    expect(formId).toBeTruthy()
    expect(document.getElementById(formId!)).toBe(screen.getByLabelText('废弃原因（可选）').closest('form'))
  })

  it('keeps focus inside the lifecycle section after a successful discard collapses the form', async () => {
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active' })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '提交后收起表单')
    await user.click(screen.getByRole('button', { name: '确认废弃' }))

    await waitFor(() => expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument())
    const section = screen.getByRole('region', { name: '生命周期' })
    expect(section).toContainElement(document.activeElement as HTMLElement)
  })

  it('returns focus to the discard toggle after canceling an open form', async () => {
    const user = userEvent.setup()
    renderLifecycle({ lifecycle: 'active' })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '取消前的草稿')
    await user.click(screen.getByRole('button', { name: '取消废弃' }))

    await waitFor(() => expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument())
    const toggle = screen.getByRole('button', { name: '废弃' })
    expect(toggle).toHaveFocus()
    const section = screen.getByRole('region', { name: '生命周期' })
    expect(section).toContainElement(document.activeElement as HTMLElement)
  })

  it('focuses the lifecycle section when external submission disables the cancel focus target', async () => {
    const user = userEvent.setup()
    const view = renderLifecycle({ lifecycle: 'active' })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '取消时外部提交已开始')
    view.rerender(
      <LifecycleActions
        task={view.task}
        submitting={true}
        submitCommand={view.submitCommand}
        onRequestDelete={view.onRequestDelete}
        onDirtyChange={view.onDirtyChange}
      />,
    )
    await user.click(screen.getByRole('button', { name: '取消废弃' }))

    await waitFor(() => expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument())
    const toggle = screen.getByRole('button', { name: '废弃' })
    expect(toggle).toBeDisabled()
    expect(screen.getByRole('region', { name: '生命周期' })).toHaveFocus()
    expect(document.activeElement).not.toBe(document.body)
  })

  it('restores focus to the section when an external state change collapses a focused form', async () => {
    const user = userEvent.setup()
    const view = renderLifecycle({ lifecycle: 'active' })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    const reason = screen.getByLabelText('废弃原因（可选）')
    await user.type(reason, '外部变更前的草稿')
    expect(reason).toHaveFocus()

    view.rerender(
      <LifecycleActions
        task={{ ...view.task, lifecycle: 'discarded' }}
        submitting={false}
        submitCommand={view.submitCommand}
        onRequestDelete={view.onRequestDelete}
        onDirtyChange={view.onDirtyChange}
      />,
    )

    await waitFor(() => expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument())
    const section = screen.getByRole('region', { name: '生命周期' })
    expect(section).toContainElement(document.activeElement as HTMLElement)
  })
})

describe('inspector integration', () => {
  it('keeps the lifecycle area hidden until the delete callback is provided', () => {
    const task = makeTask({ id: 'no-callback', title: '无回调任务' })
    render(
      <TaskInspector
        task={task}
        snapshot={inspectorFixture(task)}
        activeAction={null}
        submitCommand={successfulSubmit()}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
      />,
    )

    expect(screen.queryByRole('heading', { name: '生命周期' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '永久删除任务' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '归档' })).not.toBeInTheDocument()
  })

  it('mounts lifecycle and danger sections in the non-edit view with card sections and the ⋯ menu', () => {
    renderInspectorWithLifecycle()

    expect(screen.getByRole('heading', { name: '生命周期' })).toBeVisible()
    expect(screen.getByRole('region', { name: '危险操作' })).toBeInTheDocument()
    // MIGRATED: ⋯ holds actions only; the 关系 section owns the one relations landmark.
    expect(screen.queryByRole('heading', { name: '概览与下一行动' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
    expect(document.querySelector('.inspector-overview')).toBeNull()
    expandCardSection('关系')
    expect(screen.getByRole('heading', { name: '任务关系与外部引用' })).toBeVisible()
    expect(screen.getAllByRole('region', { name: '任务关系与外部引用' })).toHaveLength(1)
    expandCardSection('验收')
    expect(document.querySelector('.task-card-section[data-section-id="acceptance"] .card-accept-progress')).toBeInTheDocument()
    expect(document.querySelector('.task-card-section[data-section-id="acceptance"] .card-add-form')).toBeInTheDocument()
    expandCardSection('最近动态')
    expect(document.querySelector('.task-card-section[data-section-id="dynamics"] .card-dyn-list')
      ?? document.querySelector('.task-card-section[data-section-id="dynamics"] .card-empty')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看完整修改历史' })).toBeVisible()
    expect(screen.getByRole('button', { name: '卡片更多操作' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: '记录进展' })).toBeVisible()
  })

  it.each(['progress', 'evidence', 'waiting'] as const)('hides the lifecycle area while the %s action is active', (activeAction) => {
    renderInspectorWithLifecycle({ activeAction })

    expect(screen.queryByRole('heading', { name: '生命周期' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '永久删除任务' })).not.toBeInTheDocument()
  })

  it('routes the inspector danger entry to the callback without a delete command', async () => {
    const submitCommand = successfulSubmit()
    const onRequestDelete = vi.fn()
    const user = userEvent.setup()
    const { task } = renderInspectorWithLifecycle({ submitCommand, onRequestDelete })

    await user.click(screen.getByRole('button', { name: '永久删除任务' }))

    expect(onRequestDelete).toHaveBeenCalledWith(task.id)
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('guards close and selection while a discard reason is unsaved', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    let guard!: WorkspaceSelectionGuard
    const user = userEvent.setup()
    renderInspectorWithLifecycle({
      onClose,
      registerSelectionGuard: (registered) => { guard = registered; return () => {} },
    })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '未保存的废弃原因')

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(guard(guardViewState, guardViewState)).toBe(false)
    expect(confirm).toHaveBeenCalledTimes(2)

    confirm.mockReturnValue(true)
    expect(guard(guardViewState, guardViewState)).toBe(true)
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not submit the discard form through the section save shortcut', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderInspectorWithLifecycle({ submitCommand })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    const reason = screen.getByLabelText('废弃原因（可选）')
    await user.type(reason, '快捷键不应提交')
    fireEvent.keyDown(reason, { key: 's', ctrlKey: true })
    fireEvent.keyDown(reason, { key: 's', metaKey: true })

    expect(submitCommand).not.toHaveBeenCalled()
    expect(reason).toHaveValue('快捷键不应提交')
  })

  it('resets an unsaved discard draft when the inspected task changes', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onClose = vi.fn()
    const user = userEvent.setup()
    const first = makeTask({ id: 'first-task', title: '第一个任务', lifecycle: 'active' })
    const view = renderInspectorWithLifecycle({ task: first, onClose })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '第一个任务的草稿')

    const second = makeTask({ id: 'second-task', title: '第二个任务', lifecycle: 'active' })
    view.rerender(
      <TaskInspector
        task={second}
        snapshot={inspectorFixture(second)}
        activeAction={null}
        submitCommand={view.submitCommand}
        onActionChange={vi.fn()}
        onClose={onClose}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
        onRequestDelete={view.onRequestDelete}
      />,
    )

    expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
