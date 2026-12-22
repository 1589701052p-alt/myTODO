import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent as ReactFocusEvent, type FormEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Operation, TaskPatch } from '../../../shared/commands'
import { getAvailability, type Availability } from '../../../shared/availability'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatShortDate } from '../../../shared/date-display'
import { getStageRank, getWorkflow, type WorkflowStage } from '../../../shared/workflows'
import { confirmBlockedException } from '../../confirm-blocked-action'
import { summarizeTaskProgress } from '../../../shared/progress-summary'
import { hasProgress } from '../../../shared/progress-pair'
import { localDay } from '../../view-models/execution-row'
import { orderedSteps } from '../../view-models/next-action'
import { formatAvailabilityStatus, formatTaskStage, formatTaskTitle } from '../../view-models/task-display'
import type { WorkspaceAction } from '../../workspace/types'
import { acquireScrollLock } from '../../workspace/scroll-lock'
import { useMediaQuery } from '../../workspace/use-media-query'
import type { CreateRelatedTask } from './types'
import type { UndoStatus, UndoTarget } from '../../useWorkbench'
import type { AutoSaveItem, AutoSaveStatus } from '../../auto-save-queue'
import { AUTO_SAVE_REJECTED_MESSAGE } from '../../auto-save-queue'
import { CardSections } from './CardSections'
import { CardMenu } from './CardMenu'
import { LifecycleActions } from './LifecycleActions'
import { QuickActions } from './QuickActions'
import { SectionEditor, isSectionEditorSaveKey } from './SectionEditor'
import { PLANNED_RANGE_HINT, plannedRangeBroken } from './inspector-operations'
import { useInspectorSubmission } from './useInspectorSubmission'
import { useFieldAutoSave, usePagePointerDown } from './use-field-auto-save'
import { InlineProgress } from '../InlineProgress'

export interface TaskInspectorProps {
  task: Task | null
  snapshot: WorkspaceSnapshot
  activeAction: WorkspaceAction | null
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  /** Edits of existing fields are queued here on every keystroke; nothing is saved by a button. */
  autoSave: (item: AutoSaveItem) => void
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
  submitting?: boolean
  commandError?: string | null
  /** Quiet inline undo strip; absent on BASE-like embeddings and test fixtures. */
  lastUndoable?: UndoTarget | null
  undoStatus?: UndoStatus | null
  onUndo?: () => void
  onActionChange: (action: WorkspaceAction | null) => void
  onClose: (reason?: 'click-away') => void
  obscured?: boolean
  onSelectTask: (taskId: string) => void
  onShowHistory: () => void
  onCreateRelated?: CreateRelatedTask
  onRequestDelete?: (taskId: string) => void
}

/** The hero fields are editable in place; one draft slot is open at a time. */
type HeroField = 'title' | 'description' | 'due'
type HeroDueField = 'hardDue' | 'softDue' | 'plannedEnd' | 'plannedStart' | 'waitingFor'
interface HeroDraft {
  field: HeroField
  value: string
  /** The exact date field the hero was displaying; null for title/description. */
  dueField: HeroDueField | null
  /** Caret/selection to restore when the description textarea mounts. */
  selection?: { start: number; end: number }
  /** Scroll offset of the description display when editing began. */
  scrollTop?: number
}

interface BeginHeroEditOptions {
  selection?: { start: number; end: number }
  scrollTop?: number
}

type CaretDocument = Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }

/** A non-empty Selection whose both ends sit in the description's single text node. */
function descriptionSelection(selection: Selection | null, text: Node | null): { start: number; end: number } | null {
  if (!selection || selection.isCollapsed || !text) return null
  if (selection.anchorNode !== text || selection.focusNode !== text) return null
  const start = Math.min(selection.anchorOffset, selection.focusOffset)
  const end = Math.max(selection.anchorOffset, selection.focusOffset)
  return start === end ? null : { start, end }
}

function caretOffsetFromPoint(
  event: ReactMouseEvent<HTMLElement>,
  text: Node | null,
  value: string,
): number {
  // Chromium-only: a browser without it (or a press outside the text) falls back to the end.
  const caret = (document as CaretDocument).caretRangeFromPoint
  if (!caret || !text) return value.length
  try {
    const range = caret.call(document, event.clientX, event.clientY)
    if (range?.startContainer === text) return Math.min(Math.max(range.startOffset, 0), value.length)
  } catch { /* stale coordinates or a browser-specific Range implementation */ }
  return value.length
}

/**
 * A press on the description's scrollbar. Classic scrollbars take layout width,
 * so clientWidth is their left edge; overlay scrollbars paint over the rightmost
 * DESC_SCROLLBAR_WIDTH pixels instead. jsdom has no layout: never claim a hit.
 */
function descriptionScrollbarHit(element: HTMLElement, clientX: number): boolean {
  if (element.clientWidth <= 0 || element.scrollHeight <= element.clientHeight) return false
  const rect = element.getBoundingClientRect()
  const classic = element.offsetWidth - element.clientWidth > 2
  const left = classic ? element.clientWidth : rect.width - DESC_SCROLLBAR_WIDTH - 1
  return clientX - rect.left >= left
}

const CARD_POSITION_KEY = 'local-workbench.card.pos'

/** The quiet suffix LISTS the distinct operation labels (first 3, then 等). */
function stripSuffix(target: UndoTarget): string {
  const count = target.operationCount ?? 0
  const labels = target.operationLabels ?? []
  if (labels.length === 0) return `含 ${count} 条操作`
  return `含 ${count} 条操作：${labels.slice(0, 3).join('、')}${labels.length > 3 ? ' 等' : ''}`
}
const CARD_EDGE_MARGIN = 8
const CARD_INTERACTIVE_SELECTOR = 'button, input, textarea, select, a, [contenteditable="true"], .task-card-desc'
/** Matches the custom ::-webkit-scrollbar width on the description display/editor. */
const DESC_SCROLLBAR_WIDTH = 10
const CARD_GRIP_SELECTOR = '.task-card-grip'
const CARD_ARROW_STEPS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
}

interface CardPosition {
  x: number
  y: number
}

function readCardPosition(enabled: boolean): CardPosition | null {
  if (!enabled) return null
  try {
    const raw = window.localStorage.getItem(CARD_POSITION_KEY)
    if (!raw) return null
    const saved: unknown = JSON.parse(raw)
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null
    const candidate = saved as { x?: unknown; y?: unknown }
    if (typeof candidate.x !== 'number' || typeof candidate.y !== 'number') return null
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) return null
    return { x: candidate.x, y: candidate.y }
  } catch {
    // Private mode / blocked storage: fall back to the CSS default geometry.
    return null
  }
}

function writeCardPosition(position: CardPosition | null): void {
  if (!position) return
  try {
    window.localStorage.setItem(CARD_POSITION_KEY, JSON.stringify(position))
  } catch {
    // A blocked write must not interrupt the drag.
  }
}

function clearCardPosition(): void {
  try {
    window.localStorage.removeItem(CARD_POSITION_KEY)
  } catch {
    // A blocked removal still resets the live inline position.
  }
}

function clampCardPosition(x: number, y: number, rect?: DOMRect | null): CardPosition {
  const width = rect?.width ?? 0
  const height = rect?.height ?? 0
  const maxX = Math.max(CARD_EDGE_MARGIN, window.innerWidth - width - CARD_EDGE_MARGIN)
  const maxY = Math.max(CARD_EDGE_MARGIN, window.innerHeight - height - CARD_EDGE_MARGIN)
  return {
    x: Math.min(Math.max(x, CARD_EDGE_MARGIN), maxX),
    y: Math.min(Math.max(y, CARD_EDGE_MARGIN), maxY),
  }
}

/** Presentation-only gate reasons: an owner-completion stage, unfinished steps or criteria. */
function stageAdvanceReasons(snapshot: WorkspaceSnapshot, task: Task, next: WorkflowStage): string[] {
  const reasons: string[] = []
  if (next.requiresOwnerCompletion) reasons.push('该阶段为验收关口')
  const unfinishedSteps = orderedSteps(snapshot, task.id).filter((step) => step.lifecycle !== 'done').length
  if (unfinishedSteps > 0) reasons.push(`仍有 ${unfinishedSteps} 个步骤未完成`)
  const unsatisfiedCriteria = task.criteria.filter((criterion) => !criterion.satisfied).length
  if (unsatisfiedCriteria > 0) reasons.push(`仍有 ${unsatisfiedCriteria} 项完成条件未满足`)
  return reasons
}

/** ONE confirm for the chip: name the target, fold every reason and the blocked
 *  exception into that same prompt, and keep the ordinary all-done path instant. */
function confirmStageAdvance(target: string, reasons: string[], blocked: boolean): boolean {
  if (reasons.length === 0) return confirmBlockedException('推进', blocked)
  const question = `推进到「${target}」？${reasons.join('；')}。`
  return window.confirm(blocked
    ? `${question}该任务仍被前置依赖阻塞，确认记录这次异常推进吗？`
    : `${question}确认继续推进吗？`)
}

export function dueLine(task: Task, now: Date): string {
  const facts: string[] = []
  if (task.hardDue) facts.push(`截止 ${formatShortDate(task.hardDue)}`)
  else if (task.softDue) facts.push(`软提醒 ${formatShortDate(task.softDue)}`)
  else if (task.plannedEnd) facts.push(`计划结束 ${formatShortDate(task.plannedEnd)}`)
  if (task.plannedStart && task.plannedStart > localDay(now)) {
    facts.push(`未来 · 计划开始：${formatShortDate(task.plannedStart)}`)
  }
  return facts.join(' · ')
}

/** The hero due editor must edit the field it displays, never promote it to hardDue. */
function heroDueField(task: Task, dueFacts: string): HeroDueField {
  if (task.hardDue) return 'hardDue'
  if (task.softDue) return 'softDue'
  if (task.plannedEnd) return 'plannedEnd'
  // dueLine's only remaining contributor is 「未来 · 计划开始」.
  if (dueFacts) return 'plannedStart'
  if (task.waitingFor?.nextFollowUp) return 'waitingFor'
  // ＋ 截止 on an entirely empty hero creates a real hard due.
  return 'hardDue'
}

/** The hero's date edit would leave a planned start after the planned end. */
function heroBreaksPlannedRange(task: Task, draft: HeroDraft): boolean {
  if (draft.dueField !== 'plannedStart' && draft.dueField !== 'plannedEnd') return false
  return plannedRangeBroken(
    draft.dueField === 'plannedStart' ? draft.value : task.plannedStart,
    draft.dueField === 'plannedEnd' ? draft.value : task.plannedEnd,
  )
}

function heroDueValue(task: Task, field: HeroDueField): string {
  return field === 'waitingFor' ? task.waitingFor?.nextFollowUp ?? '' : task[field] ?? ''
}

function heroDuePatch(task: Task, field: HeroDueField, value: string | null): TaskPatch {
  switch (field) {
    case 'hardDue': return { hardDue: value }
    case 'softDue': return { softDue: value }
    case 'plannedEnd': return { plannedEnd: value }
    case 'plannedStart': return { plannedStart: value }
    case 'waitingFor': return {
      // Clear only nextFollowUp; the waiting person/date/note stay untouched.
      waitingFor: task.waitingFor ? { ...task.waitingFor, nextFollowUp: value } : null,
    }
  }
}

export function TaskInspector({
  task,
  snapshot,
  activeAction,
  submitCommand,
  autoSave,
  autoSaveStatus,
  submitting = false,
  commandError = null,
  lastUndoable = null,
  undoStatus = null,
  onUndo,
  onActionChange,
  onClose,
  obscured = false,
  onSelectTask,
  onShowHistory,
  onCreateRelated,
  onRequestDelete,
}: TaskInspectorProps) {
  // The ⋯ menu is toggled only by its own button; an action opening closes it.
  const [moreOpen, setMoreOpen] = useState(false)
  const [sectionsExpanded, setSectionsExpanded] = useState(false)
  // Manually toggled through ⋯ only: a closed/inactive status must never auto-open it.
  const [dynamicsOpen, setDynamicsOpen] = useState(false)
  const rawDynamicsId = useId()
  const dynamicsPanelId = `card-dynamics-${rawDynamicsId.replace(/:/g, '')}`
  const [heroDraft, setHeroDraft] = useState<HeroDraft | null>(null)
  // The open draft, readable from event handlers without waiting for a render.
  const heroDraftRef = useRef<HeroDraft | null>(null)
  const setHeroDraftNow = useCallback((draft: HeroDraft | null) => {
    heroDraftRef.current = draft
    setHeroDraft(draft)
  }, [])
  // Each hero field saves as it is typed; a burst of edits is one undo step.
  const heroTaskKey = task?.id ?? ''
  const titleSave = useFieldAutoSave(`${heroTaskKey}:title`, autoSave, autoSaveStatus)
  const descriptionSave = useFieldAutoSave(`${heroTaskKey}:description`, autoSave, autoSaveStatus)
  const dueSave = useFieldAutoSave(`${heroTaskKey}:due`, autoSave, autoSaveStatus)
  // A session-global Ctrl+Z target is NOT a strip on every card: capture the
  // target present at THIS card's mount and only offer the strip for a target
  // that changed while this card was mounted (and only for a live task).
  const mountUndoTargetRef = useRef(lastUndoable?.changeSetId ?? null)
  // A successful undo removes the strip: the older step it reveals stays reachable
  // by Ctrl+Z and 修改历史, but it is not offered as a fresh strip on this card.
  const revealedByUndoRef = useRef<string | null>(null)
  const undoStatusKindRef = useRef<UndoStatus['kind'] | undefined>(undefined)
  const undoCandidate = task && lastUndoable && lastUndoable.changeSetId !== mountUndoTargetRef.current
    ? lastUndoable
    : null
  const justUndid = undoStatus?.kind === 'success' && undoStatusKindRef.current !== 'success'
  undoStatusKindRef.current = undoStatus?.kind
  if (justUndid && undoCandidate) revealedByUndoRef.current = undoCandidate.changeSetId
  const stripTarget = undoCandidate && undoCandidate.changeSetId !== revealedByUndoRef.current
    ? undoCandidate
    : null
  const stripTargetId = stripTarget?.changeSetId ?? null
  // The strip dismisses itself after ~10s, pausing while it holds focus; the
  // session's undo target stays available to Ctrl+Z until a successful undo or
  // the next user command.
  const [stripVisible, setStripVisible] = useState(false)
  const stripRef = useRef<HTMLDivElement | null>(null)
  const stripTimerRef = useRef<number | null>(null)
  const clearStripTimer = useCallback(() => {
    if (stripTimerRef.current !== null) window.clearTimeout(stripTimerRef.current)
    stripTimerRef.current = null
  }, [])
  const scheduleStripDismiss = useCallback(() => {
    clearStripTimer()
    stripTimerRef.current = window.setTimeout(() => {
      stripTimerRef.current = null
      // Focus inside the strip pauses the window; onBlur resumes a fresh one.
      if (stripRef.current?.contains(document.activeElement)) return
      setStripVisible(false)
    }, 10_000)
  }, [clearStripTimer])
  useEffect(() => {
    if (!stripTargetId) {
      clearStripTimer()
      setStripVisible(false)
      return
    }
    setStripVisible(true)
    if (!stripRef.current?.contains(document.activeElement)) scheduleStripDismiss()
    return clearStripTimer
  }, [stripTargetId, clearStripTimer, scheduleStripDismiss])

  // A successful undo removes the strip (and its focused button): hand focus to
  // a stable card control instead of letting it fall back to document.body.
  useEffect(() => {
    if (undoStatus?.kind !== 'success') return
    const card = inspectorRef.current
    if (!card) return
    const active = document.activeElement
    if (active && active !== document.body && active !== card && active.isConnected) return
    const target = card.querySelector<HTMLElement>('.task-card-stage-chip, .task-card-close') ?? card
    target.focus({ preventScroll: true })
  }, [undoStatus])
  const mobile = useMediaQuery('(max-width: 800px)')
  const [cardPosition, setCardPosition] = useState<CardPosition | null>(
    () => readCardPosition(!mobile && window.innerWidth > 800),
  )
  // Updated synchronously with the state so pointerup always persists the last move.
  const cardPositionRef = useRef<CardPosition | null>(cardPosition)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ offsetX: number; offsetY: number } | null>(null)
  const dragClickGuardRef = useRef(false)
  const [portalHost] = useState(() => document.createElement('div'))
  const [visualViewportStyle, setVisualViewportStyle] = useState<CSSProperties>({})
  const heroTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const descDisplayRef = useRef<HTMLDivElement | null>(null)
  const descAddButtonRef = useRef<HTMLButtonElement | null>(null)
  // The one-shot hand-back must only fire for the edit that is actually ending.
  // The task id travels with the flag so a task switch cannot reuse A's focus.
  const descDisplayFocusRef = useRef<{ taskId: string | null; focused: boolean }>({ taskId: null, focused: false })
  // The editor's live scroll offset and the one-shot return to the read-only display.
  const descScrollTopRef = useRef<number | null>(null)
  // 'focus' hands focus back to the display, 'scroll' only its offset (the user
  // clicked elsewhere), false does neither.
  const descReturnRef = useRef<'focus' | 'scroll' | false>(false)
  // The description display is a read-only selection surface, not a button:
  // mousedown either keeps a prior selection or starts a drag selection.
  const descSelectionRef = useRef<{ start: number; end: number } | null>(null)
  const descCollapsedAtPressRef = useRef(false)
  const descScrollbarPressRef = useRef(false)
  const heroSelectionRestoredRef = useRef(false)
  const inspectorRef = useRef<HTMLElement | null>(null)
  // A hero drag may synthesize a click; a deliberate single click edits, a drag does not.
  const dragMovedRef = useRef(false)
  const heroPointerTargetRef = useRef<Element | null>(null)
  const pagePointerDownRef = usePagePointerDown()

  const applyCardPosition = useCallback((x: number, y: number): CardPosition => {
    const rect = inspectorRef.current?.getBoundingClientRect()
    const next = clampCardPosition(x, y, rect)
    const current = cardPositionRef.current
    if (current && current.x === next.x && current.y === next.y) return next
    cardPositionRef.current = next
    setCardPosition(next)
    return next
  }, [])

  const resetCardPosition = useCallback(() => {
    cardPositionRef.current = null
    setCardPosition(null)
    setDragging(false)
    clearCardPosition()
  }, [])

  const reclampCardPosition = useCallback(() => {
    if (mobile || !cardPositionRef.current) return
    const rect = inspectorRef.current?.getBoundingClientRect()
    // jsdom has no layout; with no real rect there is nothing to clamp against.
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    applyCardPosition(rect.left, rect.top)
  }, [applyCardPosition, mobile])

  // Grow-on-expand and viewport changes must keep a moved card fully visible.
  useLayoutEffect(() => {
    reclampCardPosition()
  }, [reclampCardPosition, sectionsExpanded])

  useEffect(() => {
    if (mobile) return
    const handleResize = () => reclampCardPosition()
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [mobile, reclampCardPosition])

  // The click synthesized by a drag must not dismiss the card. A new pointerdown
  // is a deliberate interaction, so it clears any guard left by a drag with no click.
  useEffect(() => {
    const clearDragClickGuard = () => { dragClickGuardRef.current = false }
    document.addEventListener('pointerdown', clearDragClickGuard, true)
    return () => document.removeEventListener('pointerdown', clearDragClickGuard, true)
  }, [])

  const previousActionRef = useRef<WorkspaceAction | null>(activeAction)
  const currentAction = activeAction
  const title = task ? formatTaskTitle(task) : '任务检查器'
  const summary = useMemo(() => task ? summarizeTaskProgress(snapshot, task.id) : null, [snapshot, task])
  const entries = useMemo(() => task
    ? snapshot.progressEntries.filter((entry) => entry.taskId === task.id)
    : [], [snapshot.progressEntries, task])
  const status: Availability = task ? getAvailability(snapshot, task.id).status : 'inactive'
  const closedLifecycle = !task || isClosedLifecycle(task.lifecycle)
  const stageLabel = task ? formatTaskStage(task) : ''
  const nextStage = task
    ? getWorkflow(task.templateId).stages[getStageRank(task.templateId, task.stageId) + 1]
    : undefined
  // At the owner-completion gate the visible stage chip IS the completion entry:
  // it opens the same action channel as ⋯ → 完成任务 (one-confirm broker included).
  // Every other stage keeps today's advance label and behavior byte-for-byte.
  const ownerCompletionGate = Boolean(task && !closedLifecycle
    && getWorkflow(task.templateId).stages.find((stage) => stage.id === task.stageId)?.requiresOwnerCompletion)
  const completionChipLabel = `完成任务：当前阶段 ${stageLabel}`
  const stageChipTitle = ownerCompletionGate ? completionChipLabel
    : nextStage ? `点击推进到：${nextStage.label}` : '已是最后阶段，点击选择阶段'
  const stageChipLabel = ownerCompletionGate ? completionChipLabel : nextStage
    ? `推进阶段：${stageLabel} → ${nextStage.label}`
    : `选择阶段：${stageLabel}（已是最后阶段）`
  // Advanced forms live in the folded ⋯ surface; the ⋯ menu itself stays concise.
  const advancedActions: Array<{ action: WorkspaceAction; label: string }> = task && !isClosedLifecycle(task.lifecycle)
    ? [
        { action: 'progress', label: '记录进展' },
        { action: 'evidence', label: '记进展（外部来源）' },
        { action: 'stage' as const, label: '推进阶段' },
      ]
    : []

  const reportSectionsExpanded = useCallback((expanded: boolean) => {
    setSectionsExpanded((current) => current === expanded ? current : expanded)
  }, [])

  // A saving-disabled input loses focus in a real browser. Remember the control
  // that started the submit and restore it (or the nearest still-enabled retry
  // control in the same form) once the failed command has re-enabled inputs.
  const retryFocusRef = useRef<HTMLElement | null>(null)
  const [retryFocusTick, setRetryFocusTick] = useState(0)
  const submitWithFocusRestore = useCallback(async (operations: Operation[], reason?: string): Promise<boolean> => {
    const active = document.activeElement
    retryFocusRef.current = active instanceof HTMLElement && inspectorRef.current?.contains(active) ? active : null
    const saved = await submitCommand(operations, reason)
    if (saved) {
      retryFocusRef.current = null
      return saved
    }
    setRetryFocusTick((current) => current + 1)
    return saved
  }, [submitCommand])
  const { pending: stagePending, submit: submitStageAdvance } = useInspectorSubmission(submitWithFocusRestore, submitting)

  useLayoutEffect(() => {
    if (retryFocusTick === 0) return
    const card = inspectorRef.current
    const previous = retryFocusRef.current
    retryFocusRef.current = null
    if (!card) return
    const enabled = (element: Element | null): element is HTMLElement => element instanceof HTMLElement
      && !element.hasAttribute('disabled') && !element.closest('[hidden], [inert]')
    const original = enabled(previous) && previous.isConnected && card.contains(previous) ? previous : null
    const form = previous?.closest('form') ?? null
    const retry = original ?? (form
      ? Array.from(form.querySelectorAll<HTMLElement>('input, textarea, select, button'))
        .find((candidate) => enabled(candidate) && candidate.getAttribute('type') !== 'hidden') ?? null
      : null)
    retry?.focus({ preventScroll: true })
  }, [retryFocusTick])

  // The card is a floating overlay: its portal lives on the body on both desktop and mobile.
  useLayoutEffect(() => {
    portalHost.className = 'task-inspector-portal-host'
    document.body.appendChild(portalHost)
  }, [portalHost])

  useLayoutEffect(() => () => {
    portalHost.remove()
  }, [portalHost])

  // A second section, a composer or new content can grow the card without the
  // sectionsExpanded flag changing. Re-clamp on real size changes instead.
  useEffect(() => {
    if (mobile || typeof ResizeObserver === 'undefined') return
    const card = inspectorRef.current
    if (!card) return
    const observer = new ResizeObserver(() => reclampCardPosition())
    observer.observe(card)
    return () => observer.disconnect()
  }, [mobile, reclampCardPosition])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!mobile || !viewport || window.innerWidth <= 800) {
      setVisualViewportStyle({})
      return
    }
    const update = () => {
      if (viewport.scale <= 1) {
        setVisualViewportStyle({})
        return
      }
      setVisualViewportStyle({
        position: 'fixed',
        left: viewport.offsetLeft,
        top: viewport.offsetTop,
        right: 'auto',
        bottom: 'auto',
        width: viewport.width,
        height: viewport.height,
        maxHeight: 'none',
      })
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [mobile])

  useEffect(() => {
    setDynamicsOpen(false)
  }, [task?.id])

  // Deep links, quick actions and section actions must never cross-wire the ⋯
  // menu open. The menu is user-toggled only; showing a form closes it.
  useEffect(() => {
    if (currentAction) setMoreOpen(false)
  }, [currentAction])

  // Switching tasks ends any inline hero edit; action changes go through the
  // guarded transitions below (confirm, then discard, or keep the draft and action).
  useEffect(() => {
    setHeroDraftNow(null)
    descReturnRef.current = false
    descScrollTopRef.current = null
    descDisplayFocusRef.current = { taskId: task?.id ?? null, focused: false }
  }, [task?.id, setHeroDraftNow])

  const heroSaver = (field: HeroField) => field === 'title' ? titleSave
    : field === 'description' ? descriptionSave : dueSave

  const beginHeroEdit = (field: HeroField, options: BeginHeroEditOptions = {}) => {
    if (!task || submitting) return
    // An editor whose change is not saved yet stays open; nothing replaces it.
    if (heroDraftRef.current && heroSaver(heroDraftRef.current.field).status === 'failed') return
    // One shared hero draft slot: another field's editor closes (its text is saved).
    if (heroDraftRef.current && heroDraftRef.current.field !== field) {
      collapseHeroEdit()
      // The next editor takes focus; nothing is handed back to the description display.
      descReturnRef.current = false
    }
    const dueField = field === 'due' ? heroDueField(task, dueLine(task, new Date())) : null
    const value = field === 'title' ? task.title
      // The draft is exactly the displayed text, so click offsets map 1:1.
      : field === 'description' ? task.description.trim()
        : heroDueValue(task, dueField!)
    heroSelectionRestoredRef.current = false
    if (field === 'description') descScrollTopRef.current = options.scrollTop ?? null
    setHeroDraftNow({
      field, value, dueField,
      ...(field === 'description' ? { selection: options.selection, scrollTop: options.scrollTop } : {}),
    })
  }

  /**
   * Every keystroke is saved as it is typed; nothing waits for a save button.
   * The half-typed text of an IME composition is not an edit yet: it is saved
   * when the composition ends.
   */
  const handleHeroChange = (value: string, composing = false) => {
    const draft = heroDraftRef.current
    if (!draft || !task) return
    heroDraftRef.current = { ...draft, value }
    setHeroDraft((current) => current && { ...current, value })
    if (composing) return
    if (draft.field === 'title') {
      // An empty title is never saved: the last saved one stays.
      if (value.trim()) {
        titleSave.change([{ type: 'task.update', taskId: task.id, patch: { title: value } }], '编辑任务标题')
      }
    } else if (draft.field === 'description') {
      descriptionSave.change([{ type: 'task.update', taskId: task.id, patch: { description: value } }], '编辑任务描述')
    } else {
      // The server refuses a planned start after the planned end: the edit is held and says why.
      if (heroBreaksPlannedRange(task, { ...draft, value })) return
      dueSave.change([{
        type: 'task.update', taskId: task.id,
        patch: heroDuePatch(task, draft.dueField ?? 'hardDue', value || null),
      }], '编辑任务截止')
    }
  }

  /** Esc, Enter, blur or submit: close the editor and end this field's undo step. */
  const collapseHeroEdit = (handBackFocus = true) => {
    const draft = heroDraftRef.current
    if (!draft) return
    // An edit that has not been saved yet keeps its editor open.
    if (heroSaver(draft.field).status === 'failed') return
    setHeroDraftNow(null)
    if (draft.field === 'description') descReturnRef.current = handBackFocus ? 'focus' : 'scroll'
    if (!task) return
    if (draft.field === 'due') {
      dueSave.commit()
      return
    }
    const trimmed = draft.value.trim()
    if (draft.field === 'title') {
      // Surrounding spaces are dropped inside the SAME step the typing made.
      if (trimmed && trimmed !== draft.value) {
        titleSave.change([{ type: 'task.update', taskId: task.id, patch: { title: trimmed } }], '编辑任务标题')
      }
      titleSave.commit()
    } else {
      if (trimmed !== draft.value) {
        descriptionSave.change([{ type: 'task.update', taskId: task.id, patch: { description: trimmed } }], '编辑任务描述')
      }
      descriptionSave.commit()
    }
  }

  /**
   * A press that is still down when the hero editor loses focus must not collapse
   * it yet: the collapse moves what is under the pointer before its click lands.
   * The editor waits for the release; a newer editor is never touched by it.
   */
  const pendingReleaseRef = useRef<(() => void) | null>(null)
  const collapseAfterRelease = (draft: HeroDraft) => {
    pendingReleaseRef.current?.()
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      window.removeEventListener('pointerup', released, true)
      window.removeEventListener('pointercancel', released, true)
      window.removeEventListener('blur', released, true)
      window.clearTimeout(fallback)
      if (pendingReleaseRef.current === finish) pendingReleaseRef.current = null
      if (heroDraftRef.current === draft) collapseHeroEdit(false)
    }
    const released = () => { window.setTimeout(finish, 0) }
    const fallback = window.setTimeout(finish, 600)
    window.addEventListener('pointerup', released, true)
    window.addEventListener('pointercancel', released, true)
    window.addEventListener('blur', released, true)
    pendingReleaseRef.current = finish
  }
  useEffect(() => () => { pendingReleaseRef.current?.() }, [])

  /** Leaving the field closes the editor; switching to another window does not. */
  const handleHeroBlur = (event: ReactFocusEvent<HTMLElement>) => {
    const draft = heroDraftRef.current
    if (!draft) return
    if (pagePointerDownRef.current) { collapseAfterRelease(draft); return }
    if (event.relatedTarget !== null) collapseHeroEdit(false)
  }

  const handleDescriptionMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const element = event.currentTarget
    // A press on the (classic or overlay) scrollbar must neither keep a selection
    // nor open the editor; clientWidth excludes a classic scrollbar's gutter.
    const onScrollbar = descriptionScrollbarHit(element, event.clientX)
    descScrollbarPressRef.current = onScrollbar
    descSelectionRef.current = null
    // A thumb drag is not a text gesture: never leave a selection behind for
    // the next deliberate click to mistake for 「先选中一段再单击」.
    if (onScrollbar) {
      window.getSelection()?.removeAllRanges()
      descCollapsedAtPressRef.current = false
      return
    }
    const text = element.firstChild?.nodeType === Node.TEXT_NODE ? element.firstChild : null
    const selected = descriptionSelection(window.getSelection(), text)
    descCollapsedAtPressRef.current = !onScrollbar && !selected && Boolean(text)
    if (onScrollbar || !selected) return
    event.preventDefault()
    descSelectionRef.current = selected
  }

  const handleDescriptionClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (descScrollbarPressRef.current) {
      descScrollbarPressRef.current = false
      return
    }
    const element = event.currentTarget
    const text = element.firstChild?.nodeType === Node.TEXT_NODE ? element.firstChild : null
    const value = task?.description.trim() ?? ''
    const scrollTop = element.scrollTop
    const selection = window.getSelection()
    const nonEmpty = Boolean(selection && !selection.isCollapsed)
    const inside = descriptionSelection(selection, text)
    // A drag may end outside the element, so one end in the description counts too.
    const touches = Boolean(inside || (selection && (
      (selection.anchorNode && element.contains(selection.anchorNode))
      || (selection.focusNode && element.contains(selection.focusNode))
    )))
    const kept = descSelectionRef.current
    descSelectionRef.current = null
    const collapsedAtPress = descCollapsedAtPressRef.current
    descCollapsedAtPressRef.current = false
    if (kept) {
      beginHeroEdit('description', { selection: kept, scrollTop })
      return
    }
    // A selection dragged out since mousedown is for copying, not for editing;
    // a selection elsewhere in the document must not block a deliberate click.
    if (nonEmpty && (collapsedAtPress ? touches : Boolean(inside))) return
    const offset = caretOffsetFromPoint(event, text, value)
    beginHeroEdit('description', { selection: { start: offset, end: offset }, scrollTop })
  }

  const handleDescriptionKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== 'F2') return
    if (event.nativeEvent.isComposing) return
    event.preventDefault()
    const value = task?.description.trim() ?? ''
    // Caret at the end; the open effect scrolls it to the bottom after layout.
    beginHeroEdit('description', {
      selection: { start: value.length, end: value.length },
      scrollTop: event.currentTarget.scrollTop,
    })
  }

  const handleDescriptionEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      collapseHeroEdit()
    } else if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault()
      event.stopPropagation()
      collapseHeroEdit()
    }
  }

  const handleHeroInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      collapseHeroEdit()
    } else if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault()
      event.stopPropagation()
      collapseHeroEdit()
    }
  }

  const submitHero = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    collapseHeroEdit()
  }

  // Auto-grow on open and on every value change; on the first commit of the
  // editor only, restore the display's scroll offset and the requested selection.
  useLayoutEffect(() => {
    if (!heroDraft) {
      heroSelectionRestoredRef.current = false
      return
    }
    if (heroDraft.field !== 'description') return
    const textarea = heroTextareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${textarea.scrollHeight + 2}px`
    if (heroSelectionRestoredRef.current) return
    heroSelectionRestoredRef.current = true
    if (heroDraft.scrollTop !== undefined) textarea.scrollTop = heroDraft.scrollTop
    if (heroDraft.selection) {
      const length = textarea.value.length
      const start = Math.min(Math.max(heroDraft.selection.start, 0), length)
      const end = Math.min(Math.max(heroDraft.selection.end, 0), length)
      textarea.setSelectionRange(start, end)
      // Enter / F2 land at the end; with shared metrics the clicked line stays in view.
      if (start === end && end === length) textarea.scrollTop = textarea.scrollHeight
    }
    // The browser may clamp the restored offset; keep the value actually in use.
    descScrollTopRef.current = textarea.scrollTop
  }, [heroDraft?.field, heroDraft?.value])

  // Leaving a description edit hands the editor's scroll offset back to the
  // display and returns focus there; on the empty path the ＋ 添加描述 button is
  // the only target. An undo that empties a focused description uses it too.
  useLayoutEffect(() => {
    // While the description editor itself is mounted there is nothing to hand
    // focus/offset back to; keep the live offset for the eventual exit.
    if (heroDraft?.field === 'description') return
    const display = descDisplayRef.current
    const target = display ?? descAddButtonRef.current
    const emptiedWithFocus = !display && descDisplayFocusRef.current.focused
      && descDisplayFocusRef.current.taskId === task?.id
    const mode = descReturnRef.current
    if (!mode && !emptiedWithFocus) return
    descReturnRef.current = false
    if (display) {
      if (descScrollTopRef.current !== null) {
        display.scrollTop = descScrollTopRef.current
        descScrollTopRef.current = null
      }
    } else {
      // No display exists any more: a stale offset must never be replayed later.
      descScrollTopRef.current = null
      descDisplayFocusRef.current.focused = false
    }
    // Focus left by clicking elsewhere: it stays where the user put it.
    if (mode === 'scroll' || !target) return
    if (!inspectorRef.current?.contains(document.activeElement)) target.focus({ preventScroll: true })
  }, [heroDraft?.field, task?.id, task?.description])

  useLayoutEffect(() => {
    if (obscured) return
    const dialog = inspectorRef.current
    if (!dialog || dialog.contains(document.activeElement)) return
    const target = currentAction
      ? dialog.querySelector<HTMLElement>('.inspector-action-form input, .inspector-action-form textarea, .inspector-action-form select')
      : dialog.querySelector<HTMLElement>('.inspector-close')
    target?.focus({ preventScroll: true })
  }, [currentAction, mobile, obscured, task?.id])

  useLayoutEffect(() => {
    const previousAction = previousActionRef.current
    previousActionRef.current = currentAction
    if (!previousAction || currentAction) return
    const dialog = inspectorRef.current
    if (!dialog) return
    const target = dialog.querySelector<HTMLElement>(`[data-inspector-action="${previousAction}"]`)
      ?? dialog.querySelector<HTMLElement>('.task-card-more')
    target?.focus({ preventScroll: true })
  }, [currentAction])

  useEffect(() => {
    if (!mobile) return
    return acquireScrollLock()
  }, [mobile])

  // The full editor keeps unsaved text on screen: it does not close while one of its fields is unsaved.
  const editorUnsaved = useMemo(() => Object.entries(autoSaveStatus).some(
    ([key, status]) => status === 'failed' && isSectionEditorSaveKey(task?.id ?? '', key),
  ), [autoSaveStatus, task?.id])

  const changeAction = (action: WorkspaceAction | null) => {
    if (action === currentAction) return
    if (currentAction === 'details' && editorUnsaved) return
    onActionChange(action)
  }

  const close = useCallback((reason?: 'click-away') => {
    onClose(reason)
  }, [onClose])

  // Click-away closes the desktop card and clears the selection; task controls switch content instead.
  useEffect(() => {
    if (mobile || obscured) return
    const handleClickAway = (event: MouseEvent) => {
      if (dragClickGuardRef.current) {
        dragClickGuardRef.current = false
        // detail 0 marks a keyboard/programmatic click: deliberate, not the
        // mouse click synthesized immediately after this drag's pointerup.
        if (event.detail > 0) return
      }
      if (!(event.target instanceof Element)) return
      const target = event.target
      // Only selection-switching and overlay-launching surfaces are exempt: ordinary outside controls dismiss.
      if (target.closest('.task-inspector, [data-primary-task], [data-graph-target], .dependency-graph-list, .gantt-relationship-navigator')) return
      if (target.closest('[role="dialog"], .guided-create-backdrop, .delete-task-backdrop')) return
      if (!target.closest('.workspace-background')) return
      close('click-away')
    }
    document.addEventListener('click', handleClickAway)
    return () => document.removeEventListener('click', handleClickAway)
  }, [close, mobile, obscured])

  const trapMobileFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (!mobile || event.key !== 'Tab') return
    const dialog = inspectorRef.current
    if (!dialog) return
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]'))
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first || !last) {
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    trapMobileFocus(event)
    if (event.defaultPrevented) return
    if (event.nativeEvent.isComposing) return
    if (event.key !== 'Escape' && event.key !== 'Esc') return
    event.preventDefault()
    event.stopPropagation()
    if (currentAction) changeAction(null)
    else close()
  }

  const handleHeroPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    dragMovedRef.current = false
    heroPointerTargetRef.current = event.target instanceof Element ? event.target : null
    if (mobile || obscured) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target instanceof Element ? event.target : null
    // The grip is a real button for keyboard access, but it is also the visible
    // drag handle: allow its mouse drag while every other control stays inert.
    const isGrip = Boolean(target?.closest(CARD_GRIP_SELECTOR))
    if (!isGrip && target?.closest(CARD_INTERACTIVE_SELECTOR)) return
    const card = inspectorRef.current
    if (!card) return
    const rect = card.getBoundingClientRect()
    dragRef.current = { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top }
    setDragging(true)
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* inactive pointer or jsdom */ }
    event.preventDefault()
  }

  const handleHeroPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag) return
    dragMovedRef.current = true
    applyCardPosition(event.clientX - drag.offsetX, event.clientY - drag.offsetY)
  }

  const finishCardDrag = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    const drag = dragRef.current
    if (!drag) {
      // The mobile sheet never drags, so pointer capture cannot retarget its tap.
      // Resolve a deliberate title tap here; buttons keep their own onClick.
      if (!cancelled && mobile && heroPointerTargetRef.current?.closest('.task-card-title')) {
        beginHeroEdit('title')
      }
      heroPointerTargetRef.current = null
      return
    }
    dragRef.current = null
    setDragging(false)
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* already released */ }
    writeCardPosition(cardPositionRef.current)
    // Only pointerup is followed by a synthetic mouse click. A cancel produces
    // no click, so no guard may linger for the next deliberate interaction.
    dragClickGuardRef.current = !cancelled
    // Pointer capture retargets the synthesized click to the hero, so a deliberate
    // click on the title is resolved here instead of on the h2's onClick handler.
    if (!cancelled && !dragMovedRef.current && heroPointerTargetRef.current?.closest('.task-card-title')) {
      beginHeroEdit('title')
    }
    heroPointerTargetRef.current = null
  }

  const endCardDrag = (event: ReactPointerEvent<HTMLElement>) => finishCardDrag(event, false)
  const cancelCardDrag = (event: ReactPointerEvent<HTMLElement>) => finishCardDrag(event, true)

  const handleHeroDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (mobile || obscured) return
    const target = event.target instanceof Element ? event.target : null
    const isGrip = Boolean(target?.closest(CARD_GRIP_SELECTOR))
    if (!isGrip && target?.closest(CARD_INTERACTIVE_SELECTOR)) return
    resetCardPosition()
  }

  const handleGripKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (mobile || obscured) return
    const delta = CARD_ARROW_STEPS[event.key]
    if (!delta) return
    event.preventDefault()
    const rect = inspectorRef.current?.getBoundingClientRect()
    const step = event.shiftKey ? 48 : 16
    const x = (rect?.left ?? cardPositionRef.current?.x ?? CARD_EDGE_MARGIN) + delta[0] * step
    const y = (rect?.top ?? cardPositionRef.current?.y ?? CARD_EDGE_MARGIN) + delta[1] * step
    applyCardPosition(x, y)
    writeCardPosition(cardPositionRef.current)
  }

  // The chip advances directly to the NEXT stage with the existing stage
  // operation. Arbitrary stage choice stays in ⋯/full editor. An owner-completion
  // gate or unfinished work asks ONE confirm naming the target and the reasons;
  // a blocked exception is folded into that same prompt, never a second one.
  const advanceStage = () => {
    if (!task || closedLifecycle || submitting || stagePending) return
    const stages = getWorkflow(task.templateId).stages
    const next = stages[getStageRank(task.templateId, task.stageId) + 1]
    if (!next) {
      changeAction('stage')
      return
    }
    if (!confirmStageAdvance(next.label, stageAdvanceReasons(snapshot, task, next), status === 'blocked')) return
    void submitStageAdvance([{
      type: 'task.stage.change', taskId: task.id, stageId: next.id,
      source: 'human-report', summary: `推进至${next.label}`,
    }], '人工推进阶段')
  }

  const today = localDay(new Date())
  const dueText = task
    ? dueLine(task, new Date()) || (task.waitingFor?.nextFollowUp ? `跟进 ${formatShortDate(task.waitingFor.nextFollowUp)}` : '')
    : ''
  const dueDate = task
    ? task.hardDue ?? task.softDue ?? task.plannedEnd ?? task.waitingFor?.nextFollowUp ?? null
    : null
  const overdue = Boolean(dueDate && dueDate < today)
  const dragStyle: CSSProperties = cardPosition && !mobile
    ? { position: 'fixed', left: cardPosition.x, top: cardPosition.y, right: 'auto', bottom: 'auto' }
    : {}

  const heroLabels: Record<HeroField, string> = {
    title: '卡片标题',
    description: '任务描述',
    due: '截止日期',
  }
  const heroEditor = heroDraft ? (
    <form
      className={`task-card-hero-form inspector-action-form task-card-${heroDraft.field}-form`}
      onSubmit={submitHero}
    >
      {heroDraft.field === 'description' ? (
        <textarea
          ref={(element) => { heroTextareaRef.current = element }}
          aria-label={heroLabels.description}
          autoFocus
          disabled={submitting}
          value={heroDraft.value}
          onKeyDown={handleDescriptionEditorKeyDown}
          onBlur={handleHeroBlur}
          onScroll={(event) => { descScrollTopRef.current = event.currentTarget.scrollTop }}
          onChange={(event) => handleHeroChange(event.target.value, (event.nativeEvent as InputEvent).isComposing === true)}
          onCompositionEnd={(event) => handleHeroChange(event.currentTarget.value)}
        />
      ) : (
        <input
          type={heroDraft.field === 'due' ? 'date' : 'text'}
          aria-label={heroLabels[heroDraft.field]}
          autoFocus
          disabled={submitting}
          value={heroDraft.value}
          onKeyDown={handleHeroInputKeyDown}
          onBlur={handleHeroBlur}
          onChange={(event) => handleHeroChange(event.target.value, (event.nativeEvent as InputEvent).isComposing === true)}
          onCompositionEnd={(event) => handleHeroChange(event.currentTarget.value)}
        />
      )}
      {heroSaver(heroDraft.field).status === 'failed' && (
        <span className="field-unsaved" role="status">未保存</span>
      )}
      {task && heroBreaksPlannedRange(task, heroDraft) && (
        <p className="field-error" role="alert">{PLANNED_RANGE_HINT}</p>
      )}
    </form>
  ) : null

  const inspector = (
    <aside
      ref={inspectorRef}
      className={`task-inspector task-card${mobile ? ' is-mobile' : ''}${currentAction ? ' has-active-action' : ''}${dragging ? ' is-dragging' : ''}`}
      role={mobile ? 'dialog' : undefined}
      aria-modal={mobile ? 'true' : undefined}
      inert={obscured ? true : undefined}
      aria-label={task ? `任务检查器：${title}` : '任务检查器'}
      tabIndex={-1}
      style={{ ...dragStyle, ...visualViewportStyle }}
      onKeyDown={handleKeyDown}
    >
      <header
        className="inspector-header task-card-hero"
        onPointerDown={handleHeroPointerDown}
        onPointerMove={handleHeroPointerMove}
        onPointerUp={endCardDrag}
        onPointerCancel={cancelCardDrag}
        onDoubleClick={handleHeroDoubleClick}
      >
        <div className="task-card-hero-top">
          {!mobile && (
            <button
              type="button"
              className="task-card-grip"
              aria-label="拖动卡片"
              title="拖动卡片（聚焦后可用方向键微调）"
              onKeyDown={handleGripKeyDown}
            >⋮⋮</button>
          )}
          {task ? (
            <span className="task-card-status-pill" data-status={status}>
              <span className={`task-card-status-dot ${status}`} aria-hidden="true" />
              <span>{formatAvailabilityStatus(status)}</span>
            </span>
          ) : <span className="task-card-hero-spacer" aria-hidden="true" />}
          <button
            type="button"
            className="secondary-button inspector-close task-card-close"
            autoFocus={!currentAction}
            aria-label="关闭任务检查器"
            onClick={() => close()}
          >✕</button>
        </div>
        {task ? (heroDraft?.field === 'title' ? heroEditor : (
          <h2
            className="task-card-title"
            tabIndex={0}
            title="点击编辑标题"
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); beginHeroEdit('title') }
            }}
          >{title}</h2>
        )) : <h2 className="task-card-title">所选任务不可用</h2>}
        {task && (heroDraft?.field === 'description' ? heroEditor : (
          task.description.trim() ? (
            <div
              ref={descDisplayRef}
              role="textbox"
              aria-readonly="true"
              aria-multiline="true"
              aria-label="任务描述（只读，按 Enter 或点击编辑）"
              tabIndex={0}
              className="task-card-desc task-card-desc-trigger"
              title="点击编辑描述"
              onMouseDown={handleDescriptionMouseDown}
              onClick={handleDescriptionClick}
              onKeyDown={handleDescriptionKeyDown}
              onFocus={() => { descDisplayFocusRef.current = { taskId: task?.id ?? null, focused: true } }}
              onBlur={() => { descDisplayFocusRef.current.focused = false }}
            >{task.description.trim()}</div>
          ) : (
            // 可见即可改：空字段给出真实入口，而不是伪造的占位文案。
            <button
              ref={descAddButtonRef}
              type="button"
              className="task-card-desc-add"
              aria-label="添加描述"
              title="添加任务描述"
              onClick={() => beginHeroEdit('description')}
            >＋ 添加描述</button>
          )
        ))}
        {task && (
          <div className="task-card-meta">
            {closedLifecycle ? (
              <span className="task-card-stage-chip" data-static="true">阶段：{stageLabel} ▾</span>
            ) : (
              <button
                type="button"
                className="task-card-stage-chip"
                data-inspector-action={ownerCompletionGate ? 'complete' : 'stage'}
                title={stageChipTitle}
                aria-label={stageChipLabel}
                disabled={stagePending || submitting}
                onClick={ownerCompletionGate ? () => changeAction('complete') : advanceStage}
              >{ownerCompletionGate ? '完成任务' : `阶段：${stageLabel} ▾`}</button>
            )}
            {ownerCompletionGate && (
              <button
                type="button"
                className="task-card-stage-picker"
                data-inspector-action="stage"
                title="点击选择阶段（可退回更早阶段）"
                aria-label={`选择阶段：${stageLabel}（可退回更早阶段）`}
                disabled={stagePending || submitting}
                onClick={() => changeAction('stage')}
              >阶段：{stageLabel} ▾</button>
            )}
            {heroDraft?.field === 'due' ? heroEditor : (
              <>
                {dueText && (
                  <button
                    type="button"
                    className={`task-card-due${overdue ? ' is-overdue' : ''}`}
                    aria-label={`编辑截止：${dueText}`}
                    title="点击编辑截止"
                    onClick={() => beginHeroEdit('due')}
                  >{dueText}</button>
                )}
                {!dueText && (
                  // 可见即可改：空截止给出真实入口，而不是伪造的占位文案。
                  <button
                    type="button"
                    className="task-card-due-add"
                    aria-label="添加截止"
                    title="添加截止日期"
                    onClick={() => beginHeroEdit('due')}
                  >＋ 截止</button>
                )}
              </>
            )}
            <button
              type="button"
              className="secondary-button task-card-more"
              aria-label="卡片更多操作"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((current) => !current)}
            >⋯</button>
          </div>
        )}
      </header>
      {/* Floats over the header's empty top row: an undo notice never sits between the card's parts. */}
      <div className={`task-card-undo-float${undoStatus ? ' has-notice' : ''}`}>
        {stripTargetId && (stripVisible || undoStatus?.kind === 'error') && (
          <div
            ref={stripRef}
            className="task-card-undo-strip"
            aria-live="polite"
            onFocus={clearStripTimer}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) scheduleStripDismiss()
            }}
          >
            <span className="task-card-undo-label">{stripTarget?.label} ·</span>
            <button type="button" className="task-card-undo-button" onClick={() => onUndo?.()}>
              撤销 (Ctrl+Z)
            </button>
            {stripTarget?.operationCount !== undefined && stripTarget.operationCount > 1 && (
              <span className="task-card-undo-count">{stripSuffix(stripTarget)}</span>
            )}
          </div>
        )}
        {undoStatus && (
          <div
            className={`task-card-undo-notice${undoStatus.kind === 'error' ? ' is-error' : ''}`}
            role={undoStatus.kind === 'error' ? 'alert' : 'status'}
          >{undoStatus.message}</div>
        )}
      </div>
      {commandError && (
        <div className="inspector-command-error" role="alert">
          <strong>保存失败</strong><p>{commandError}</p>
          {/* A refused auto-save has no hint to retry from: the field it left unsaved carries the 未保存 mark. */}
          {commandError !== AUTO_SAVE_REJECTED_MESSAGE && <p>草稿和当前数据已保留，请根据提示重试。</p>}
        </div>
      )}
      {!task || !summary ? (
        <section className="inspector-missing" role="status">
          <h3>未找到所选任务</h3>
          <p>可能已被移除或当前数据尚未同步。请关闭检查器后重新选择，或同步工作台数据。</p>
        </section>
      ) : (
        <>
          {moreOpen && (
            <CardMenu
              task={task}
              submitting={submitting}
              submitCommand={submitWithFocusRestore}
              onOpenFullEditor={() => changeAction('details')}
              onShowHistory={onShowHistory}
              onSelectAction={(action) => changeAction(action)}
              onResetPosition={resetCardPosition}
              onRequestDelete={onRequestDelete}
              dynamicsOpen={dynamicsOpen}
              dynamicsPanelId={dynamicsPanelId}
              onToggleDynamics={() => setDynamicsOpen((current) => !current)}
            />
          )}
          <div className="inspector-content">
            {!currentAction && (hasProgress(task.progressTotal) || !closedLifecycle) && (
              <div className="task-card-progress">
                <span className="task-card-progress-label">进度</span>
                <InlineProgress
                  key={task.id}
                  taskId={task.id}
                  progressCurrent={task.progressCurrent}
                  progressTotal={task.progressTotal}
                  emptyContent="＋ 添加进度"
                  label={hasProgress(task.progressTotal) ? `进度 ${task.progressCurrent ?? 0}/${task.progressTotal}` : '添加进度'}
                  className="concise-progress task-card-progress-slot"
                  editable
                  autoSave={autoSave}
                  autoSaveStatus={autoSaveStatus}
                />
              </div>
            )}
            {currentAction && currentAction !== 'details' && (
              <QuickActions
                key={`${task.id}-${currentAction}`}
                task={task}
                action={currentAction}
                submitCommand={submitWithFocusRestore}
                submitting={submitting}
                blocked={getAvailability(snapshot, task.id).status === 'blocked'}
                onCancel={() => changeAction(null)}
                onSaved={() => onActionChange(null)}
              />
            )}
            {currentAction === 'details' && (
              <SectionEditor
                key={task.id}
                task={task}
                submitCommand={submitWithFocusRestore}
                autoSave={autoSave}
                autoSaveStatus={autoSaveStatus}
                onCancel={() => changeAction(null)}
              />
            )}
            <CardSections
              task={task}
              snapshot={snapshot}
              entries={entries}
              submitCommand={submitWithFocusRestore}
              autoSave={autoSave}
              autoSaveStatus={autoSaveStatus}
              submitting={submitting}
              onSelectTask={onSelectTask}
              onCreateRelated={onCreateRelated}
              onExpandedChange={reportSectionsExpanded}
              dynamicsOpen={dynamicsOpen}
              dynamicsPanelId={dynamicsPanelId}
            />
            {moreOpen && (!currentAction || currentAction === 'details') && (
              <div className="task-card-advanced">
                {advancedActions.length > 0 && (
                  <div className="task-card-advanced-actions" role="group" aria-label="高级操作">
                    {advancedActions.map(({ action, label }) => (
                      <button
                        type="button"
                        className="secondary-button"
                        key={action}
                        data-inspector-action={action}
                        onClick={() => changeAction(action)}
                      >{label}</button>
                    ))}
                  </div>
                )}
                {onRequestDelete && (
                  <LifecycleActions
                    key={task.id}
                    task={task}
                    submitting={submitting}
                    submitCommand={submitWithFocusRestore}
                    onRequestDelete={onRequestDelete}
                  />
                )}
              </div>
            )}
          </div>
        </>
      )}
    </aside>
  )

  return createPortal(inspector, portalHost)
}
