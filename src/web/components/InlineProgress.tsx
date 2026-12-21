import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { AutoSaveItem, AutoSaveStatus } from '../auto-save-queue'
import { PROGRESS_VALUE_ERROR, hasProgress, normalizeProgressPair, progressFraction } from '../../shared/progress-pair'
import { useFieldAutoSave } from './inspector/use-field-auto-save'

const WHOLE_NUMBER = /^\d+$/
const NO_AUTO_SAVE_STATUS: Readonly<Record<string, AutoSaveStatus>> = {}

export interface InlineProgressProps {
  taskId: string
  progressCurrent: number | null
  progressTotal: number | null
  /** What the slot shows while there is no progress. */
  emptyContent: ReactNode
  /** The slot's accessible name. */
  label: string
  /** Classes of the slot. */
  className: string
  /** Tooltip of the empty slot; none when omitted. */
  emptyTitle?: string
  /** Without it the slot is a plain span (a read-only list row). */
  editable: boolean
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
}

/**
 * A task's progress (当前 / 总数) as one slot: the bar or the empty entry, and
 * the two-number editor that opens in its place. Every keystroke is queued as
 * it is typed; the list row and the task card both use this.
 */
export function InlineProgress({
  taskId,
  progressCurrent,
  progressTotal,
  emptyContent,
  label,
  className,
  emptyTitle,
  editable,
  autoSave,
  autoSaveStatus,
}: InlineProgressProps) {
  const [editing, setEditing] = useState(false)
  const [currentText, setCurrentText] = useState('')
  const [totalText, setTotalText] = useState('')
  const [progressError, setProgressError] = useState<string | null>(null)
  // The texts as they stand after the latest keystroke, readable without waiting for a render.
  const textsRef = useRef({ current: '', total: '' })
  const noAutoSave = useCallback(() => {}, [])
  const progressSave = useFieldAutoSave(
    `${taskId}:progress`, autoSave ?? noAutoSave, autoSaveStatus ?? NO_AUTO_SAVE_STATUS,
  )
  const slotRef = useRef<HTMLButtonElement>(null)
  const currentInputRef = useRef<HTMLInputElement>(null)
  const totalInputRef = useRef<HTMLInputElement>(null)
  const restoreFocus = useRef(false)
  const progress = hasProgress(progressTotal)
    ? { current: progressCurrent ?? 0, total: progressTotal }
    : null

  // Closing by Enter or Escape hands focus back to the slot; closing by
  // leaving it must not steal focus from wherever the user went.
  useEffect(() => {
    if (editing || !restoreFocus.current) return
    restoreFocus.current = false
    slotRef.current?.focus()
  }, [editing])

  const closeEditor = (returnFocus: boolean) => {
    // An edit that has not been saved yet keeps its editor open.
    if (progressSave.status === 'failed') return
    restoreFocus.current = returnFocus
    setProgressError(null)
    setEditing(false)
    progressSave.commit()
  }

  const openEditor = () => {
    // Each side is seeded on its own: a current kept without a total must
    // reappear in the editor, not be wiped by opening it.
    const current = progressCurrent !== null ? String(progressCurrent) : ''
    const total = progressTotal !== null ? String(progressTotal) : ''
    textsRef.current = { current, total }
    setCurrentText(current)
    setTotalText(total)
    setProgressError(null)
    setEditing(true)
  }

  /**
   * One keystroke: the pair is queued as it now stands when both texts are whole
   * numbers (or empty); anything else only shows the hint and saves nothing.
   */
  const updateEditor = (field: 'current' | 'total', value: string) => {
    const current = (field === 'current' ? value : textsRef.current.current).trim()
    const total = (field === 'total' ? value : textsRef.current.total).trim()
    textsRef.current = { current, total }
    setCurrentText(current)
    setTotalText(total)
    const whole = (current === '' || WHOLE_NUMBER.test(current)) && (total === '' || WHOLE_NUMBER.test(total))
    // A number input reads as empty when it holds text it cannot parse (a
    // pasted "3/5"); without this check the pair would look empty and clear
    // the progress instead of reporting the error.
    if (!whole || currentInputRef.current?.validity.badInput || totalInputRef.current?.validity.badInput) {
      setProgressError(PROGRESS_VALUE_ERROR)
      return
    }
    setProgressError(null)
    if (!autoSave) return
    progressSave.change([{
      type: 'task.update', taskId,
      patch: normalizeProgressPair(current === '' ? null : Number(current), total === '' ? null : Number(total)),
    }], '更新进度')
  }

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' || event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault()
      event.stopPropagation()
      closeEditor(true)
    }
  }

  const handleEditorBlur = (event: FocusEvent<HTMLSpanElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    closeEditor(false)
  }

  const keepClicksInside = (event: MouseEvent<HTMLElement>) => { event.stopPropagation() }

  if (editing) {
    return (
      <span
        className="concise-progress-editor"
        onClick={keepClicksInside}
        onBlur={handleEditorBlur}
      >
        <input
          type="number"
          min="0"
          step="1"
          inputMode="numeric"
          aria-label="进度当前值"
          ref={currentInputRef}
          autoFocus
          value={currentText}
          onChange={(event) => updateEditor('current', event.target.value)}
          onKeyDown={handleEditorKeyDown}
        />
        <span aria-hidden="true">/</span>
        <input
          type="number"
          min="1"
          step="1"
          inputMode="numeric"
          aria-label="进度总数"
          ref={totalInputRef}
          value={totalText}
          onChange={(event) => updateEditor('total', event.target.value)}
          onKeyDown={handleEditorKeyDown}
        />
        {progressError && <span className="concise-progress-error" role="alert">{progressError}</span>}
        {progressSave.status === 'failed' && <span className="field-unsaved" role="status">未保存</span>}
      </span>
    )
  }

  const content = progress ? (
    <span className="concise-progress-bar" aria-hidden="true">
      <span className="concise-progress-fill" style={{ width: `${progressFraction(progress.current, progress.total) * 100}%` }} />
      <span className="concise-progress-text">{progress.current}/{progress.total}</span>
    </span>
  ) : emptyContent

  return editable ? (
    <button
      type="button"
      ref={slotRef}
      className={`${className}${progress ? '' : ' is-empty'}`}
      aria-label={label}
      title={progress ? undefined : emptyTitle}
      onClick={openEditor}
    >{content}</button>
  ) : (
    <span className={className}>{content}</span>
  )
}
