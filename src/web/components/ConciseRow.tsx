import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { EyeOff } from 'lucide-react'
import type { Operation } from '../../shared/commands'
import type { AutoSaveItem, AutoSaveStatus } from '../auto-save-queue'
import { isClosedLifecycle, type ClosedLifecycle } from '../../shared/model'
import { PROGRESS_VALUE_ERROR, hasProgress, normalizeProgressPair, progressFraction } from '../../shared/progress-pair'
import { useWorkspace } from '../workspace/WorkspaceContext'
import type { ExecutionRowData } from '../view-models/execution-row'
import { useFieldAutoSave } from './inspector/use-field-auto-save'

export type ConciseTraceRole = 'upstream' | 'downstream' | 'related'

const TRACE_LABELS: Record<ConciseTraceRole, string> = {
  upstream: '上游任务',
  downstream: '下游任务',
  related: '关联任务',
}

/** Truthful lifecycle pill for closed rows (availability still reads 已结束). */
const CLOSED_LIFECYCLE_LABELS: Record<ClosedLifecycle, string> = {
  done: '已完成',
  archived: '已归档',
  discarded: '已废弃',
}

const WHOLE_NUMBER = /^\d+$/
const NO_AUTO_SAVE_STATUS: Readonly<Record<string, AutoSaveStatus>> = {}

export interface ConciseRowProps {
  data: ExecutionRowData
  /** Optional notification for graph linkage; the row always selects through the workspace context. */
  onSelectTask?: (taskId: string) => void
  selected?: boolean
  traceRole?: ConciseTraceRole
  highlighted?: boolean
  /** A step row beneath its parent goal; renders indented with its parent id. */
  nested?: boolean
  /** Displayed ancestor count; the CSS indents by depth, not a flat offset. */
  depth?: number
  parentTaskId?: string | null
  /** The row has displayed children, so it owns a fold control. */
  hasChildren?: boolean
  /** Its displayed children are hidden. */
  collapsed?: boolean
  /** Displayed rows it currently hides. */
  hiddenCount?: number
  onToggleCollapse?: (taskId: string, collapsed: boolean) => void
  /** Drag grip callbacks owned by ConciseList; the dragged id lives in one ref. */
  onDropTask?: (targetTaskId: string) => void
  onDragStartTask?: (taskId: string) => void
  onDragEndTask?: () => void
  onNudgeTask?: (taskId: string, direction: -1 | 1) => void
  /** The task is hidden in the dependency graph; the row offers the way back. */
  hiddenInGraph?: boolean
  onUnhideInGraph?: (taskId: string) => void
  /** Command pipeline for the row; without it the progress slot is read-only. */
  submitCommand?: (operations: Operation[], reason?: string) => Promise<boolean>
  /** The inline progress numbers are queued here on every keystroke. */
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
  submitting?: boolean
}

function isInteractiveTarget(target: EventTarget): boolean {
  return target instanceof Element && target.closest('button, a, input, select, textarea') !== null
}

function isEditableTarget(target: EventTarget): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return target.closest('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]') !== null
}

export function ConciseRow({
  data,
  onSelectTask,
  selected,
  traceRole,
  highlighted = false,
  nested = false,
  depth = 0,
  parentTaskId = null,
  hasChildren = false,
  collapsed = false,
  hiddenCount = 0,
  onToggleCollapse,
  onDropTask,
  onDragStartTask,
  onDragEndTask,
  onNudgeTask,
  hiddenInGraph = false,
  onUnhideInGraph,
  submitCommand,
  autoSave,
  autoSaveStatus,
  submitting = false,
}: ConciseRowProps) {
  const { state, selectTask } = useWorkspace()
  const { task } = data.item
  const [editing, setEditing] = useState(false)
  const [currentText, setCurrentText] = useState('')
  const [totalText, setTotalText] = useState('')
  const [progressError, setProgressError] = useState<string | null>(null)
  // The texts as they stand after the latest keystroke, readable without waiting for a render.
  const textsRef = useRef({ current: '', total: '' })
  const noAutoSave = useCallback(() => {}, [])
  const progressSave = useFieldAutoSave(
    `${task.id}:progress`, autoSave ?? noAutoSave, autoSaveStatus ?? NO_AUTO_SAVE_STATUS,
  )
  const slotRef = useRef<HTMLButtonElement>(null)
  const currentInputRef = useRef<HTMLInputElement>(null)
  const totalInputRef = useRef<HTMLInputElement>(null)
  const restoreFocus = useRef(false)
  const isSelected = selected ?? state.selectedTask === task.id
  const closedLabel = isClosedLifecycle(task.lifecycle) ? CLOSED_LIFECYCLE_LABELS[task.lifecycle] : null
  const hiddenContext = [traceRole ? TRACE_LABELS[traceRole] : null, highlighted ? '目标子项' : null, nested ? '上级任务下的步骤' : null]
    .filter(Boolean)
    .join('，')
  const progress = hasProgress(data.progressTotal)
    ? { current: data.progressCurrent ?? 0, total: data.progressTotal }
    : null
  // The visible text must be part of the accessible name (WCAG 2.5.3): the status
  // word leads the name when there is no progress, the fraction when there is.
  const progressLabel = progress
    ? `进度 ${progress.current}/${progress.total}：${data.title}`
    : `${data.statusWord}，填写进度：${data.title}`
  const progressContent = progress ? (
    <span className="concise-progress-bar" aria-hidden="true">
      <span className="concise-progress-fill" style={{ width: `${progressFraction(progress.current, progress.total) * 100}%` }} />
      <span className="concise-progress-text">{progress.current}/{progress.total}</span>
    </span>
  ) : (
    <span className="concise-progress-status">{data.statusWord}</span>
  )

  const open = () => {
    selectTask(task.id, { inspector: true })
    onSelectTask?.(task.id)
  }

  const handleClick = (event: MouseEvent<HTMLElement>) => {
    if (isInteractiveTarget(event.target)) return
    open()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      if (event.target !== event.currentTarget || isEditableTarget(event.target)) return
      event.preventDefault()
      open()
    }
  }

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
    const current = data.progressCurrent !== null ? String(data.progressCurrent) : ''
    const total = data.progressTotal !== null ? String(data.progressTotal) : ''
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
      type: 'task.update', taskId: task.id,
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

  return (
    <article
      className={`concise-row${isSelected ? ' is-selected' : ''}${closedLabel ? ' is-closed' : ''}${traceRole ? ` is-${traceRole}` : ''}${highlighted ? ' is-goal-highlight' : ''}${nested ? ' is-nested' : ''}`}
      data-task-id={task.id}
      data-lifecycle={task.lifecycle}
      data-primary-task={task.id}
      data-parent-task-id={nested && parentTaskId ? parentTaskId : undefined}
      data-nest-depth={nested ? depth : undefined}
      style={nested ? { '--nest-depth': depth } as CSSProperties : undefined}
      aria-label={`简洁项：${data.title}`}
      data-attention-band={data.attentionBand}
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => { event.preventDefault(); onDropTask?.(task.id) }}
    >
      {hasChildren ? (
        <button
          type="button"
          className="concise-row-fold"
          aria-expanded={!collapsed}
          aria-label={collapsed ? `展开下级：${data.title}（已收起 ${hiddenCount} 项）` : `收起下级：${data.title}`}
          title={collapsed ? `已收起 ${hiddenCount} 项` : undefined}
          onClick={() => onToggleCollapse?.(task.id, !collapsed)}
        >
          <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
          {collapsed && <span className="concise-fold-count" aria-hidden="true">{hiddenCount}</span>}
        </button>
      ) : (
        <span className="concise-row-fold is-empty" aria-hidden="true" />
      )}
      <span className="concise-status">
        <span className={`concise-status-dot ${data.availability.status}`} aria-hidden="true" />
      </span>
      <button
        type="button"
        draggable={!submitting}
        className="concise-row-grip"
        aria-label={`调整清单顺序：${data.title}`}
        aria-keyshortcuts="ArrowUp ArrowDown"
        title="按住拖动排序，聚焦后可用 ↑↓ 微调"
        // aria-disabled (not disabled) keeps the focusable grip focused while a
        // save is in flight; Chrome blurs a disabled button. The command guards
        // in ConciseList still reject moves while submitting.
        aria-disabled={submitting}
        onDragStart={(event: DragEvent<HTMLButtonElement>) => {
          if (submitting) { event.preventDefault(); return }
          event.stopPropagation()
          if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', task.id)
          }
          onDragStartTask?.(task.id)
        }}
        onDragEnd={(event) => { event.stopPropagation(); onDragEndTask?.() }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            event.stopPropagation()
            if (!submitting) onNudgeTask?.(task.id, event.key === 'ArrowUp' ? -1 : 1)
          }
        }}
      >⋮⋮</button>
      {hiddenContext && <span className="visually-hidden">{hiddenContext}</span>}
      <span className="concise-title" title={data.title}>{data.title}</span>
      {closedLabel && <span className="concise-lifecycle-pill" data-lifecycle={task.lifecycle}>{closedLabel}</span>}
      {hiddenInGraph && (
        <button
          type="button"
          className="concise-graph-hidden"
          aria-label={`在依赖图里显示：${data.title}`}
          title="依赖图里已隐藏，点此显示"
          onClick={() => onUnhideInGraph?.(task.id)}
        >
          <EyeOff size={12} aria-hidden="true" />图里已隐藏
        </button>
      )}
      {(progress !== null || !closedLabel) && (editing ? (
        <span
          className="concise-progress-editor"
          onClick={(event) => event.stopPropagation()}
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
      ) : submitCommand ? (
        <button
          type="button"
          ref={slotRef}
          className="concise-progress"
          aria-label={progressLabel}
          title={progress ? undefined : '点击填写进度'}
          onClick={openEditor}
        >{progressContent}</button>
      ) : (
        <span className="concise-progress">{progressContent}</span>
      ))}
      {data.dueLabel && <span className="concise-due" title={data.dueLabel}>{data.dueLabel}</span>}
    </article>
  )
}
