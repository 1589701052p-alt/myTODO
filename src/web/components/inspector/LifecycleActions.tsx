import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { Operation } from '../../../shared/commands'
import { isClosedLifecycle, type Task } from '../../../shared/model'
import { useInspectorSubmission } from './useInspectorSubmission'

/** The legal lifecycle transitions are shared by the full editor and the card's ⋯ menu. */
export function lifecyclePermissions(task: Task) {
  const canArchive = task.lifecycle === 'inbox' || task.lifecycle === 'active'
  const canDiscard = canArchive || task.lifecycle === 'archived'
  const canRestore = task.lifecycle === 'archived' || task.lifecycle === 'discarded'
  const canReopen = task.lifecycle === 'done'
  // Completion is only legal in acceptance; a discarded task must be restored first.
  const canComplete = !isClosedLifecycle(task.lifecycle) && task.stageId === 'acceptance'
  return { canArchive, canDiscard, canRestore, canReopen, canComplete }
}

export type LifecycleOperationKind = 'archive' | 'restore' | 'reopen' | 'discard'

export function lifecycleOperation(
  kind: LifecycleOperationKind,
  taskId: string,
  reason?: string,
): Operation {
  const trimmed = reason?.trim()
  return {
    type: `task.${kind}`,
    taskId,
    ...(kind === 'discard' && trimmed ? { reason: trimmed } : {}),
  } as Operation
}

export interface LifecycleActionsProps {
  task: Task
  submitting: boolean
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  onRequestDelete: (taskId: string) => void
  onDirtyChange: (dirty: boolean) => void
}

export function LifecycleActions({
  task,
  submitting,
  submitCommand,
  onRequestDelete,
  onDirtyChange,
}: LifecycleActionsProps) {
  const headingId = useId()
  const dangerHeadingId = useId()
  const discardFormId = useId()
  const sectionRef = useRef<HTMLElement | null>(null)
  const discardToggleRef = useRef<HTMLButtonElement | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const disabled = submitting || pending
  const { canArchive, canDiscard, canRestore, canReopen } = lifecyclePermissions(task)

  useEffect(() => {
    onDirtyChange(reason.length > 0)
  }, [reason, onDirtyChange])

  useEffect(() => {
    if (!canDiscard) {
      if (discardOpen && (document.activeElement === document.body || document.activeElement === null)) {
        sectionRef.current?.focus({ preventScroll: true })
      }
      setDiscardOpen(false)
      setReason('')
    }
  }, [canDiscard, discardOpen])

  const run = async (operations: Operation[], commandReason: string, successNotice: string): Promise<boolean> => {
    setNotice('')
    if (!(await submit(operations, commandReason))) return false
    setNotice(successNotice)
    return true
  }

  const cancelDiscard = () => {
    setDiscardOpen(false)
    setReason('')
    setNotice('')
    const toggle = discardToggleRef.current
    if (toggle && !toggle.disabled) toggle.focus({ preventScroll: true })
    else sectionRef.current?.focus({ preventScroll: true })
  }

  const confirmDiscard = async (event: FormEvent) => {
    event.preventDefault()
    const operation = lifecycleOperation('discard', task.id, reason)
    if (await run([operation], '废弃任务', '任务已废弃，内容已保留。')) {
      setDiscardOpen(false)
      setReason('')
      sectionRef.current?.focus({ preventScroll: true })
    }
  }

  return (
    <>
      <section ref={sectionRef} tabIndex={-1} className="inspector-section inspector-lifecycle" aria-labelledby={headingId}>
        <h3 id={headingId}>生命周期</h3>
        <div className="inspector-lifecycle-actions">
          {canArchive && (
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => { void run([{ type: 'task.archive', taskId: task.id }], '归档任务', '任务已归档。') }}
            >归档</button>
          )}
          {canRestore && (
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => { void run([{ type: 'task.restore', taskId: task.id }], '恢复任务', '任务已恢复为进行中。') }}
            >恢复</button>
          )}
          {canReopen && (
            <button
              type="button"
              className="secondary-button"
              disabled={disabled}
              onClick={() => { void run([{ type: 'task.reopen', taskId: task.id }], '重开任务', '任务已重开为进行中。') }}
            >重开</button>
          )}
          {canDiscard && (
            <button
              ref={discardToggleRef}
              type="button"
              className="secondary-button"
              disabled={disabled}
              aria-expanded={discardOpen}
              aria-controls={discardOpen ? discardFormId : undefined}
              onClick={() => {
                if (discardOpen) cancelDiscard()
                else { setDiscardOpen(true); setNotice('') }
              }}
            >废弃</button>
          )}
        </div>
        {discardOpen && canDiscard && (
          <form
            id={discardFormId}
            className="inspector-action-form inspector-discard-form"
            noValidate
            onSubmit={(event) => { void confirmDiscard(event) }}
          >
            <label>
              废弃原因（可选）
              <textarea
                autoFocus
                disabled={pending}
                value={reason}
                onChange={(event) => { setReason(event.target.value); setNotice('') }}
              />
            </label>
            <div className="inspector-form-actions">
              <button type="submit" className="primary-button" disabled={disabled}>确认废弃</button>
              <button type="button" className="secondary-button" disabled={pending} onClick={cancelDiscard}>取消废弃</button>
            </div>
          </form>
        )}
        {notice && <p className="inspector-notice" role="status">{notice}</p>}
      </section>
      <section className="inspector-section inspector-danger-zone" aria-labelledby={dangerHeadingId}>
        <h3 id={dangerHeadingId}>危险操作</h3>
        <p>永久删除会移除该任务及其全部子任务、相关依赖和进展记录；删除前的快照仍保留在修改历史中，可以撤销。</p>
        <button
          type="button"
          className="secondary-button danger-button"
          disabled={disabled}
          onClick={(event) => { event.currentTarget.focus(); onRequestDelete(task.id) }}
        >永久删除任务</button>
      </section>
    </>
  )
}
