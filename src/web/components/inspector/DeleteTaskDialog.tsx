import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { TaskDeletionImpact } from '../../../shared/task-deletion'
import { formatTaskTitle } from '../../view-models/task-display'
import { acquireScrollLock } from '../../workspace/scroll-lock'

export interface DeleteTaskDialogProps {
  impact: TaskDeletionImpact
  workspaceRevision: number
  submitting: boolean
  error?: string | null
  onConfirm: (confirmation: '永久删除') => Promise<boolean>
  onClose: () => void
  onRestoreFocus: () => void
}

export function DeleteTaskDialog({
  impact,
  workspaceRevision,
  submitting,
  error = null,
  onConfirm,
  onClose,
  onRestoreFocus,
}: DeleteTaskDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const inputId = useId()
  const [previousFocus] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const [step, setStep] = useState<'review' | 'confirm'>('review')
  const [confirmation, setConfirmation] = useState('')
  const [pending, setPending] = useState(false)
  const [localError, setLocalError] = useState('')
  const pendingRef = useRef(false)
  const mountedRef = useRef(false)
  const revisionRef = useRef(workspaceRevision)
  const onCloseRef = useRef(onClose)
  const restoreFocusRef = useRef(onRestoreFocus)
  revisionRef.current = workspaceRevision
  onCloseRef.current = onClose
  restoreFocusRef.current = onRestoreFocus
  const busy = submitting || pending
  const displayedError = error ?? localError

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    setStep('review')
    setConfirmation('')
    setLocalError('')
  }, [impact.rootTaskId, workspaceRevision])

  useEffect(() => {
    if (step !== 'review') return
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) closeButtonRef.current?.focus({ preventScroll: true })
  }, [step])

  useEffect(() => {
    if (!busy) return
    const dialog = dialogRef.current
    if (!dialog) return
    dialog.focus({ preventScroll: true })
    const containPendingKeyboard = (event: KeyboardEvent) => {
      if (event.isComposing) return
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key !== 'Tab') return
      event.preventDefault()
      event.stopPropagation()
      dialog.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', containPendingKeyboard, true)
    return () => document.removeEventListener('keydown', containPendingKeyboard, true)
  }, [busy])

  useEffect(() => {
    const release = acquireScrollLock({ documentElement: true })
    return () => {
      release()
      const operable = previousFocus?.isConnected && previousFocus !== document.body && !previousFocus.matches(':disabled')
        && !previousFocus.closest('[inert], [hidden], [aria-hidden="true"]')
      if (operable) previousFocus.focus({ preventScroll: true })
      else restoreFocusRef.current()
    }
  }, [previousFocus])

  const requestClose = () => {
    if (pendingRef.current || submitting) return
    onClose()
  }

  const handleKeyboard = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault()
      event.stopPropagation()
      requestClose()
      return
    }
    if (event.key !== 'Tab') return
    const dialog = dialogRef.current
    if (!dialog) return
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]'))
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first || !last) {
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    const focusOutsideControls = active === dialog || !dialog.contains(active)
    if (event.shiftKey && (active === first || focusOutsideControls)) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    } else if (!event.shiftKey && (active === last || focusOutsideControls)) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (step !== 'confirm' || confirmation !== '永久删除' || pendingRef.current || submitting) return
    const submittedRevision = workspaceRevision
    pendingRef.current = true
    setPending(true)
    setLocalError('')
    try {
      const succeeded = await onConfirm('永久删除')
      if (!mountedRef.current || revisionRef.current !== submittedRevision) return
      if (succeeded) onCloseRef.current()
      else if (!error) setLocalError('删除失败，已保留当前确认内容。请检查反馈后重试。')
    } catch (submitError) {
      if (!mountedRef.current || revisionRef.current !== submittedRevision) return
      setLocalError(submitError instanceof Error ? submitError.message : '删除失败，已保留当前确认内容。')
    } finally {
      pendingRef.current = false
      if (mountedRef.current) setPending(false)
    }
  }

  return (
    <div
      className="delete-task-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          if (busy) event.preventDefault()
          requestClose()
        }
      }}
    >
      <section
        ref={dialogRef}
        className="delete-task-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="永久删除任务"
        tabIndex={-1}
        onKeyDown={handleKeyboard}
      >
        <header className="delete-task-heading">
          <div>
            <p className="view-kicker">危险操作 · {step === 'review' ? '第 1 步，共 2 步' : '第 2 步，共 2 步'}</p>
            <h2>永久删除任务</h2>
          </div>
          <button ref={closeButtonRef} type="button" className="secondary-button" autoFocus={step === 'review'} disabled={busy} aria-label="关闭永久删除对话框" onClick={requestClose}>关闭</button>
        </header>
        <form noValidate onSubmit={(event) => { void submit(event) }}>
          {step === 'review' ? (
            <div className="delete-task-review">
              <p>永久删除会移除以下任务树、相关依赖和进展记录；删除前的快照仍保留在修改历史中，可以撤销。</p>
              <div className="delete-task-summary" aria-label="删除影响汇总">
                <strong>共 {impact.tasks.length} 项任务</strong>
                <span>依赖关系：{impact.dependencies.length} 条</span>
                <span>进展记录：{impact.progressEntries.length} 条</span>
              </div>
              <ul className="delete-task-impact-list" aria-label="将删除的任务">
                {impact.tasks.map((task) => {
                  const title = formatTaskTitle(task)
                  return <li key={task.id} title={title}>{title}</li>
                })}
              </ul>
              {impact.originTasksToDetach.length > 0 && (
                <section className="delete-task-detach" aria-label="树外来源清理">
                  <h3>树外来源任务不会被删除</h3>
                  <p>以下来源副本不在删除树中，但会解除与已删任务的来源关联：</p>
                  <ul aria-label="将解除来源关联的树外任务">
                    {impact.originTasksToDetach.map((task) => {
                      const title = formatTaskTitle(task)
                      return <li key={task.id} title={title}>{title}</li>
                    })}
                  </ul>
                </section>
              )}
            </div>
          ) : (
            <div className="delete-task-confirm">
              <p>最后确认：此操作将永久删除上述 {impact.tasks.length} 项任务。历史快照仍会保留，可通过修改历史撤销。</p>
              <label htmlFor={inputId}>确认文字</label>
              <input
                id={inputId}
                autoFocus
                autoComplete="off"
                disabled={busy}
                value={confirmation}
                aria-describedby={`${inputId}-help`}
                onChange={(event) => { setConfirmation(event.target.value); setLocalError('') }}
              />
              <p id={`${inputId}-help`} className="delete-task-confirmation-help">请输入“永久删除”。仅完全一致的文字可以提交，额外空格不会被忽略。</p>
            </div>
          )}
          {displayedError && <p className="field-error delete-task-error" role="alert">{displayedError}</p>}
          <footer className="delete-task-footer">
            {step === 'confirm' && (
              <button type="button" className="secondary-button" disabled={busy} onClick={() => { setStep('review'); setLocalError('') }}>上一步</button>
            )}
            <button type="button" className="secondary-button" disabled={busy} onClick={requestClose}>取消</button>
            {step === 'review' ? (
              <button type="button" className="primary-button" disabled={busy} onClick={() => { setStep('confirm'); setLocalError('') }}>继续</button>
            ) : (
              <button type="submit" className="danger-button delete-task-submit" disabled={busy || confirmation !== '永久删除'}>
                {busy ? '正在删除…' : '永久删除'}
              </button>
            )}
          </footer>
        </form>
      </section>
    </div>
  )
}
