// @vitest-environment jsdom

import { StrictMode } from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskDeletionImpact } from '../src/shared/task-deletion'
import { DeleteTaskDialog, type DeleteTaskDialogProps } from '../src/web/components/inspector/DeleteTaskDialog'
import { makeTask } from './factories'

function deletionImpact(): TaskDeletionImpact {
  const root = makeTask({ id: 'root', title: '删除根任务' })
  const child = makeTask({ id: 'child', parentId: 'root', title: '删除子任务' })
  const grandchild = makeTask({ id: 'grandchild', parentId: 'child', title: '删除孙任务' })
  const outside = makeTask({ id: 'outside-origin', title: '树外来源任务', originTaskId: 'root' })
  return {
    rootTaskId: 'root',
    tasks: [root, child, grandchild],
    dependencies: [
      { id: 'dependency-1', predecessorId: 'root', successorId: 'outside-origin', kind: 'finish-to-start', source: 'human-report', revision: 0 },
      { id: 'dependency-2', predecessorId: 'child', successorId: 'grandchild', kind: 'related', source: 'human-report', revision: 0 },
    ],
    progressEntries: [
      { id: 'progress-1', taskId: 'root', kind: 'human-report', summary: '根任务进展', observedStageId: null, externalRef: null, observedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', conflict: false, revision: 0 },
      { id: 'progress-2', taskId: 'child', kind: 'external-evidence', summary: '子任务证据', observedStageId: null, externalRef: null, observedAt: '2026-01-02T00:00:00.000Z', createdAt: '2026-01-02T00:00:00.000Z', conflict: false, revision: 0 },
    ],
    originTasksToDetach: [outside],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

function renderDialog(overrides: Partial<DeleteTaskDialogProps> = {}) {
  const props: DeleteTaskDialogProps = {
    impact: deletionImpact(),
    workspaceRevision: 7,
    submitting: false,
    onConfirm: vi.fn().mockResolvedValue(true),
    onClose: vi.fn(),
    onRestoreFocus: vi.fn(),
    ...overrides,
  }
  return { ...render(<DeleteTaskDialog {...props} />), props }
}

async function reachConfirmation(user: ReturnType<typeof userEvent.setup>, confirmation = '永久删除') {
  await user.click(screen.getByRole('button', { name: '继续' }))
  const input = screen.getByLabelText('确认文字')
  if (confirmation) await user.type(input, confirmation)
  return input
}

function backdropMouseDownPrevented(): boolean {
  const backdrop = document.querySelector('.delete-task-backdrop')!
  const event = createEvent.mouseDown(backdrop, { cancelable: true })
  fireEvent(backdrop, event)
  return event.defaultPrevented
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('DeleteTaskDialog impact review', () => {
  it('lists every deleted title, dependency/progress counts, and outside-origin detachments before continuing', async () => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    renderDialog({ onConfirm })

    const dialog = screen.getByRole('dialog', { name: '永久删除任务' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByText('共 3 项任务')).toBeInTheDocument()
    expect(within(dialog).getByText('依赖关系：2 条')).toBeInTheDocument()
    expect(within(dialog).getByText('进展记录：2 条')).toBeInTheDocument()
    const taskList = within(dialog).getByRole('list', { name: '将删除的任务' })
    expect(within(taskList).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '删除根任务', '删除子任务', '删除孙任务',
    ])
    const detachList = within(dialog).getByRole('list', { name: '将解除来源关联的树外任务' })
    expect(within(detachList).getByText('树外来源任务')).toBeInTheDocument()
    expect(screen.queryByLabelText('确认文字')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '永久删除' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '继续' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.getByLabelText('确认文字')).toBeInTheDocument()
  })

  it.each(['', '永久删除 ', '永久 删除', ' 永久删除'])('keeps final submission disabled for %j', async (value) => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    renderDialog({ onConfirm })
    await user.click(screen.getByRole('button', { name: '继续' }))
    const input = screen.getByLabelText('确认文字')
    if (value) fireEvent.change(input, { target: { value } })

    const finalButton = screen.getByRole('button', { name: '永久删除' })
    expect(finalButton).toBeDisabled()
    fireEvent.click(finalButton)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('enables final submission only for the exact confirmation and passes the exact literal', async () => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    renderDialog({ onConfirm })
    await reachConfirmation(user)

    const finalButton = screen.getByRole('button', { name: '永久删除' })
    expect(finalButton).toBeEnabled()
    await user.click(finalButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith('永久删除')
  })
})

describe('DeleteTaskDialog dismissal and focus', () => {
  it.each(['review', 'confirm'] as const)('cancels the %s step without any deletion write', async (step) => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderDialog({ onConfirm, onClose })
    if (step === 'confirm') await reachConfirmation(user)

    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it.each(['review', 'confirm'] as const)('supports Escape and backdrop cancellation on the %s step without writes', async (step) => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderDialog({ onConfirm, onClose })
    if (step === 'confirm') await reachConfirmation(user)
    const dialog = screen.getByRole('dialog', { name: '永久删除任务' })

    fireEvent.keyDown(dialog, { key: 'Escape', isComposing: true })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(document.querySelector('.delete-task-backdrop')!)
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('keeps focus inside the dialog when returning from confirmation to review', async () => {
    const user = userEvent.setup()
    renderDialog()
    await reachConfirmation(user)

    await user.click(screen.getByRole('button', { name: '上一步' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭永久删除对话框' })).toHaveFocus())
    expect(screen.getByRole('dialog', { name: '永久删除任务' })).toContainElement(document.activeElement as HTMLElement)
  })

  it('traps Tab and restores the pre-modal trigger on unmount', async () => {
    const trigger = document.body.appendChild(document.createElement('button'))
    trigger.textContent = '危险操作入口'
    trigger.focus()
    const onRestoreFocus = vi.fn()
    const user = userEvent.setup()
    const view = renderDialog({ onRestoreFocus })
    const close = screen.getByRole('button', { name: '关闭永久删除对话框' })
    const last = screen.getByRole('button', { name: '继续' })
    expect(close).toHaveFocus()

    last.focus()
    await user.tab()
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(last).toHaveFocus()

    view.unmount()
    expect(trigger).toHaveFocus()
    expect(onRestoreFocus).not.toHaveBeenCalled()
    trigger.remove()
  })

  it('uses the fallback when the pre-modal trigger is gone', () => {
    const trigger = document.body.appendChild(document.createElement('button'))
    trigger.focus()
    const onRestoreFocus = vi.fn()
    const view = renderDialog({ onRestoreFocus })
    trigger.remove()

    view.unmount()
    expect(onRestoreFocus).toHaveBeenCalledTimes(1)
  })

  it('uses the restore-focus fallback when body was the previous focus instead of focusing body', () => {
    const onRestoreFocus = vi.fn()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    expect(document.activeElement).toBe(document.body)
    const bodyFocus = vi.spyOn(document.body, 'focus')
    const view = renderDialog({ onRestoreFocus })

    view.unmount()

    expect(onRestoreFocus).toHaveBeenCalledTimes(1)
    expect(bodyFocus).not.toHaveBeenCalled()
  })

  it('owns and releases the nested mobile scroll lock under StrictMode', () => {
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'auto'
    const impact = deletionImpact()
    const view = render(
      <StrictMode>
        <DeleteTaskDialog impact={impact} workspaceRevision={1} submitting={false} onConfirm={vi.fn()} onClose={vi.fn()} onRestoreFocus={vi.fn()} />
      </StrictMode>,
    )
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')

    view.unmount()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('auto')
  })
})

describe('DeleteTaskDialog submission boundaries', () => {
  it('prevents duplicate submission and every close path while pending, then retains the draft on false', async () => {
    const submission = deferred<boolean>()
    const onConfirm = vi.fn().mockReturnValue(submission.promise)
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderDialog({ onConfirm, onClose })
    await reachConfirmation(user)
    const finalButton = screen.getByRole('button', { name: '永久删除' })

    fireEvent.click(finalButton)
    fireEvent.click(finalButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(finalButton).toBeDisabled())
    expect(screen.getByLabelText('确认文字')).toBeDisabled()
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '关闭永久删除对话框' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.mouseDown(document.querySelector('.delete-task-backdrop')!)
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => { submission.resolve(false); await submission.promise })
    expect(screen.getByLabelText('确认文字')).toHaveValue('永久删除')
    expect(screen.getByRole('alert')).toHaveTextContent('删除失败，已保留当前确认内容')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps the confirmation step and text after a rejected submission and shows the real error', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('服务器拒绝删除'))
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderDialog({ onConfirm, onClose })
    await reachConfirmation(user)

    await user.click(screen.getByRole('button', { name: '永久删除' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务器拒绝删除')
    expect(screen.getByLabelText('确认文字')).toHaveValue('永久删除')
    expect(screen.getByRole('button', { name: '上一步' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('contains Tab and Shift+Tab during an actual pending submission', async () => {
    const submission = deferred<boolean>()
    const onConfirm = vi.fn().mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderDialog({ onConfirm })
    await reachConfirmation(user)
    const dialog = screen.getByRole('dialog', { name: '永久删除任务' })
    const finalButton = screen.getByRole('button', { name: '永久删除' })
    finalButton.focus()

    fireEvent.click(finalButton)
    await waitFor(() => expect(dialog).toHaveFocus())
    await user.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).not.toBe(document.body)
    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).not.toBe(document.body)

    await act(async () => { submission.resolve(false); await submission.promise })
  })

  it('contains Tab and Shift+Tab when mounted with external submission already pending', async () => {
    const user = userEvent.setup()
    renderDialog({ submitting: true })
    const dialog = screen.getByRole('dialog', { name: '永久删除任务' })

    await waitFor(() => expect(dialog).toHaveFocus())
    await user.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).not.toBe(document.body)
    await user.tab({ shift: true })
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('prevents the backdrop mousedown default while a deletion is pending', async () => {
    const submission = deferred<boolean>()
    const onConfirm = vi.fn().mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderDialog({ onConfirm })
    await reachConfirmation(user)
    const finalButton = screen.getByRole('button', { name: '永久删除' })
    fireEvent.click(finalButton)
    await waitFor(() => expect(finalButton).toBeDisabled())

    expect(backdropMouseDownPrevented()).toBe(true)

    await act(async () => { submission.resolve(false); await submission.promise })
  })

  it('prevents the backdrop mousedown default while the workspace is already submitting', () => {
    renderDialog({ submitting: true })

    expect(backdropMouseDownPrevented()).toBe(true)
  })

  it('blocks external-submitting close and reentry paths', async () => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderDialog({ onConfirm, onClose, submitting: true })

    expect(screen.getByRole('button', { name: '继续' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    fireEvent.mouseDown(document.querySelector('.delete-task-backdrop')!)
    expect(onClose).not.toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('resets to review and clears confirmation when the same task gets a new workspace revision', async () => {
    const props: DeleteTaskDialogProps = {
      impact: deletionImpact(), workspaceRevision: 7, submitting: false,
      onConfirm: vi.fn().mockResolvedValue(true), onClose: vi.fn(), onRestoreFocus: vi.fn(),
    }
    const user = userEvent.setup()
    const view = render(<DeleteTaskDialog {...props} />)
    await reachConfirmation(user)
    expect(screen.getByLabelText('确认文字')).toHaveValue('永久删除')

    view.rerender(<DeleteTaskDialog {...props} workspaceRevision={8} />)
    await waitFor(() => expect(screen.getByRole('button', { name: '继续' })).toBeInTheDocument())
    expect(screen.queryByLabelText('确认文字')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '继续' }))
    expect(screen.getByLabelText('确认文字')).toHaveValue('')
    expect(props.onConfirm).not.toHaveBeenCalled()
  })

  it('offers no delete or save keyboard shortcut', async () => {
    const onConfirm = vi.fn().mockResolvedValue(true)
    const user = userEvent.setup()
    renderDialog({ onConfirm })
    const input = await reachConfirmation(user)

    fireEvent.keyDown(input, { key: 'Delete' })
    fireEvent.keyDown(input, { key: 'Backspace', metaKey: true })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
