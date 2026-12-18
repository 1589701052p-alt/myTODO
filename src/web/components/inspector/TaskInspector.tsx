import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Operation, TaskPatch } from '../../../shared/commands'
import { getAvailability, type Availability } from '../../../shared/availability'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatShortDate } from '../../../shared/date-display'
import { getStageRank, getWorkflow, type WorkflowStage } from '../../../shared/workflows'
import { confirmBlockedException } from '../../confirm-blocked-action'
import { summarizeTaskProgress } from '../../../shared/progress-summary'
import { localDay } from '../../view-models/execution-row'
import { orderedSteps } from '../../view-models/next-action'
import { formatAvailabilityStatus, formatTaskStage, formatTaskTitle } from '../../view-models/task-display'
import type { WorkspaceAction } from '../../workspace/types'
import type { WorkspaceSelectionGuard } from '../../workspace/WorkspaceContext'
import { acquireScrollLock } from '../../workspace/scroll-lock'
import { useMediaQuery } from '../../workspace/use-media-query'
import type { CreateRelatedTask } from './types'
import type { UndoStatus, UndoTarget } from '../../useWorkbench'
import { CardSections } from './CardSections'
import { CardMenu } from './CardMenu'
import { LifecycleActions } from './LifecycleActions'
import { QuickActions } from './QuickActions'
import { SectionEditor } from './SectionEditor'
import { useInspectorSubmission } from './useInspectorSubmission'

export interface TaskInspectorProps {
  task: Task | null
  snapshot: WorkspaceSnapshot
  activeAction: WorkspaceAction | null
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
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
  registerSelectionGuard?: (guard: WorkspaceSelectionGuard) => () => void
  /** Shared one-shot marker so URL-guarded action changes are not confirmed twice. */
  consumeConfirmedActionChange?: (taskId: string | null, action: WorkspaceAction | null) => boolean
  markConfirmedActionChange?: (taskId: string | null, action: WorkspaceAction | null) => void
  clearConfirmedActionChange?: () => void
  onRequestDelete?: (taskId: string) => void
}

/** The hero fields are editable in place; each draft shares the one-confirm broker. */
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
  registerSelectionGuard,
  consumeConfirmedActionChange,
  markConfirmedActionChange,
  clearConfirmedActionChange,
  onRequestDelete,
}: TaskInspectorProps) {
  // Any dirty draft must survive a rejected URL action change. The hold is applied
  // during render so deep-linked forms never flash before the confirm resolves.
  const [, forceRender] = useState(0)
  const heldActionRef = useRef<{ action: WorkspaceAction | null } | null>(null)
  const pendingExternalActionRef = useRef<WorkspaceAction | null | undefined>(undefined)
  const pendingConfirmedDropRef = useRef(false)
  const [dirty, setDirty] = useState(false)
  const [lifecycleDirty, setLifecycleDirty] = useState(false)
  // The ⋯ menu is toggled only by its own button; an action opening closes it.
  const [moreOpen, setMoreOpen] = useState(false)
  const [sectionsDirty, setSectionsDirty] = useState(false)
  const [sectionsExpanded, setSectionsExpanded] = useState(false)
  // Manually toggled through ⋯ only: a closed/inactive status must never auto-open it.
  const [dynamicsOpen, setDynamicsOpen] = useState(false)
  const rawDynamicsId = useId()
  const dynamicsPanelId = `card-dynamics-${rawDynamicsId.replace(/:/g, '')}`
  const [discardNonce, setDiscardNonce] = useState(0)
  const [heroDraft, setHeroDraft] = useState<HeroDraft | null>(null)
  const [heroDirty, setHeroDirty] = useState(false)
  const [heroPending, setHeroPending] = useState(false)
  // A deferred save must only hand focus/offset back if ITS draft is still open.
  const heroDraftRef = useRef<HeroDraft | null>(heroDraft)
  heroDraftRef.current = heroDraft
  // A session-global Ctrl+Z target is NOT a strip on every card: capture the
  // target present at THIS card's mount and only offer the strip for a target
  // that changed while this card was mounted (and only for a live task).
  const mountUndoTargetRef = useRef(lastUndoable?.changeSetId ?? null)
  const stripTarget = task && lastUndoable && lastUndoable.changeSetId !== mountUndoTargetRef.current
    ? lastUndoable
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
  const formRef = useRef<HTMLFormElement | null>(null)
  const heroFormRef = useRef<HTMLFormElement | null>(null)
  const heroTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const descDisplayRef = useRef<HTMLDivElement | null>(null)
  const descAddButtonRef = useRef<HTMLButtonElement | null>(null)
  // The one-shot hand-back must only fire for the edit that is actually ending.
  // The task id travels with the flag so a task switch cannot reuse A's focus.
  const descDisplayFocusRef = useRef<{ taskId: string | null; focused: boolean }>({ taskId: null, focused: false })
  // The editor's live scroll offset and the one-shot return to the read-only display.
  const descScrollTopRef = useRef<number | null>(null)
  const descReturnRef = useRef(false)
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

  // Synchronous view of the dirty union: a just-saved legacy form can be marked clean
  // before the guard runs, but no other dirty draft may be dropped without a confirm.
  const dirtyStateRef = useRef({ dirty, lifecycleDirty, heroDirty, sectionsDirty })
  dirtyStateRef.current = { dirty, lifecycleDirty, heroDirty, sectionsDirty }
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty || lifecycleDirty || heroDirty || sectionsDirty
  const mountedRef = useRef(false)
  const identityRef = useRef<{ taskId: string | null; action: WorkspaceAction | null }>({
    taskId: null, action: null,
  })
  const previousActionRef = useRef<WorkspaceAction | null>(activeAction)
  const acceptedActionRef = useRef<WorkspaceAction | null>(activeAction)
  const previousPropActionRef = useRef<WorkspaceAction | null>(activeAction)
  const previousProp = previousPropActionRef.current
  if (previousProp !== activeAction) {
    previousPropActionRef.current = activeAction
    const alreadyConfirmed = consumeConfirmedActionChange?.(task?.id ?? null, activeAction) ?? false
    if (activeAction === acceptedActionRef.current) {
      heldActionRef.current = null
      pendingExternalActionRef.current = undefined
      pendingConfirmedDropRef.current = false
    } else if (alreadyConfirmed) {
      // WorkspaceContext already resolved this exact action change through the
      // selection guard; accept it here without a second prompt.
      heldActionRef.current = null
      pendingExternalActionRef.current = undefined
      pendingConfirmedDropRef.current = true
      acceptedActionRef.current = activeAction
    } else {
      heldActionRef.current = dirtyRef.current
        ? { action: acceptedActionRef.current }
        : null
      pendingExternalActionRef.current = activeAction
      pendingConfirmedDropRef.current = false
    }
  }
  const currentAction = heldActionRef.current ? heldActionRef.current.action : activeAction
  identityRef.current = { taskId: task?.id ?? null, action: currentAction }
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
        { action: 'waiting', label: '设置等待' },
        { action: 'stage' as const, label: '推进阶段' },
      ]
    : []

  const registerForm = useCallback((form: HTMLFormElement | null) => {
    formRef.current = form
  }, [])

  const registerHeroForm = useCallback((form: HTMLFormElement | null) => {
    heroFormRef.current = form
  }, [])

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

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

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

  useEffect(() => registerSelectionGuard?.((next) => {
    if (!dirtyRef.current) return true
    if (!window.confirm('当前操作有未保存修改，确定放弃吗？')) return false
    // Only a prompt that was really shown and accepted may suppress the card's
    // prop-change confirm for this exact URL transition.
    markConfirmedActionChange?.(next.selectedTask, next.activeAction)
    return true
  }), [registerSelectionGuard, markConfirmedActionChange])

  // Deselection unmounts the card; a marker with no consumer must never leak into
  // a later dirty toggle-off.
  useEffect(() => () => clearConfirmedActionChange?.(), [clearConfirmedActionChange])

  // Task switches are guarded upstream by the selection guard; action changes are
  // accepted explicitly below so an open inline description draft is never dropped silently.
  useEffect(() => {
    setDirty(false)
    setLifecycleDirty(false)
  }, [task?.id])

  useEffect(() => {
    setSectionsDirty(false)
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
    setHeroDraft(null)
    setHeroDirty(false)
    setHeroPending(false)
    descReturnRef.current = false
    descScrollTopRef.current = null
    descDisplayFocusRef.current = { taskId: task?.id ?? null, focused: false }
  }, [task?.id])

  const beginHeroEdit = (field: HeroField, options: BeginHeroEditOptions = {}) => {
    if (!task || submitting) return
    // One shared hero draft slot: switching fields must not silently drop a dirty
    // draft. The existing one-confirm broker protects it (cancel keeps field + text).
    if (heroDraft && heroDirty && heroDraft.field !== field && !confirmDiscard()) return
    const dueField = field === 'due' ? heroDueField(task, dueLine(task, new Date())) : null
    const value = field === 'title' ? task.title
      // The draft is exactly the displayed text, so click offsets map 1:1.
      : field === 'description' ? task.description.trim()
        : heroDueValue(task, dueField!)
    heroSelectionRestoredRef.current = false
    if (field === 'description') descScrollTopRef.current = options.scrollTop ?? null
    setHeroDraft({
      field, value, dueField,
      ...(field === 'description' ? { selection: options.selection, scrollTop: options.scrollTop } : {}),
    })
    setHeroDirty(true)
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
      void saveHero()
    } else if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault()
      event.stopPropagation()
      cancelHeroEdit()
    }
  }

  const cancelHeroEdit = () => {
    if (heroDraft?.field === 'description') descReturnRef.current = true
    setHeroDraft(null)
    setHeroDirty(false)
    setHeroPending(false)
  }

  const saveHero = async () => {
    if (!task || heroDraft === null || heroPending) return
    const submittedDraft = heroDraft
    const { field, value, dueField } = submittedDraft
    const trimmed = value.trim()
    const patch: TaskPatch = field === 'title' ? { title: trimmed }
      : field === 'description' ? { description: trimmed }
        : heroDuePatch(task, dueField ?? 'hardDue', trimmed || null)
    const reason = field === 'title' ? '编辑任务标题'
      : field === 'description' ? '编辑任务描述' : '编辑任务截止'
    if (field === 'title' && !trimmed) return
    setHeroPending(true)
    const succeeded = await submitWithFocusRestore([{ type: 'task.update', taskId: task.id, patch }], reason)
    setHeroPending(false)
    // The draft can be dropped while the command is in flight (full-editor
    // discard, task switch); its one-shot focus/offset hand-back is not ours.
    if (!succeeded || heroDraftRef.current !== submittedDraft) return
    if (field === 'description') descReturnRef.current = true
    setHeroDraft(null)
    setHeroDirty(false)
  }

  const submitHero = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void saveHero()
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
    if (!descReturnRef.current && !emptiedWithFocus) return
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
    if (!target) return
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

  const hasDirtyDraft = () => {
    const pending = dirtyStateRef.current
    return pending.dirty || pending.lifecycleDirty || pending.heroDirty || pending.sectionsDirty
  }
  const dropDrafts = () => {
    // A confirmed discard of an inline section draft remounts only those forms.
    if (sectionsDirty) setDiscardNonce((current) => current + 1)
    setDirty(false)
    setLifecycleDirty(false)
    setHeroDraft(null)
    setHeroPending(false)
    setHeroDirty(false)
    setSectionsDirty(false)
    descReturnRef.current = false
    descScrollTopRef.current = null
  }

  const confirmDiscard = () => !hasDirtyDraft()
    || window.confirm('当前操作有未保存修改，确定放弃吗？')

  const changeAction = (action: WorkspaceAction | null) => {
    if (action === currentAction) return
    if (!confirmDiscard()) return
    dropDrafts()
    heldActionRef.current = null
    pendingExternalActionRef.current = undefined
    pendingConfirmedDropRef.current = false
    acceptedActionRef.current = action
    onActionChange(action)
  }

  // Deep links and programmatic URL changes arrive as props, bypassing changeAction.
  // The URL selection guard may already have confirmed the transition; otherwise every
  // dirty draft gets the same discard confirm. Cancel keeps the drafts and the action.
  useEffect(() => {
    if (pendingConfirmedDropRef.current) {
      pendingConfirmedDropRef.current = false
      dropDrafts()
      return
    }
    if (pendingExternalActionRef.current === undefined) return
    pendingExternalActionRef.current = undefined
    if (!confirmDiscard()) {
      const previous = acceptedActionRef.current
      heldActionRef.current = { action: previous }
      onActionChange(previous)
      return
    }
    dropDrafts()
    heldActionRef.current = null
    acceptedActionRef.current = activeAction
    forceRender((current) => current + 1)
  }, [activeAction])

  const close = useCallback((reason?: 'click-away') => {
    if (!hasDirtyDraft() || window.confirm('当前操作有未保存修改，确定放弃吗？')) {
      dropDrafts()
      // The confirmed discard is already resolved; do not ask again through the selection guard.
      dirtyRef.current = false
      onClose(reason)
    }
  }, [dirty, lifecycleDirty, heroDirty, sectionsDirty, onClose])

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

  const handleSaved = (taskId: string, action: WorkspaceAction) => {
    const current = identityRef.current
    if (!mountedRef.current || current.taskId !== taskId || current.action !== action) return
    // The form that just saved is clean even though its dirty flag may be stale in
    // this render; every other dirty draft still needs the shared discard confirm.
    const savedDirty = dirtyStateRef.current.dirty
    dirtyStateRef.current.dirty = false
    if (!confirmDiscard()) {
      dirtyStateRef.current.dirty = savedDirty
      return
    }
    dropDrafts()
    heldActionRef.current = null
    pendingExternalActionRef.current = undefined
    pendingConfirmedDropRef.current = false
    acceptedActionRef.current = null
    onActionChange(null)
  }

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
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's'
      && (currentAction || heroDraft !== null || sectionsDirty)) {
      event.preventDefault()
      const target = event.target instanceof Element ? event.target : null
      // Only the hidden DYNAMICS panel subtree is excluded: collapsed stack
      // sections keep their drafts reachable by the explicit save shortcut.
      const inHiddenDynamics = (element: Element | null): boolean =>
        Boolean(element?.closest('.task-card-dynamics-panel[hidden]'))
      const composerForms = Array.from(inspectorRef.current?.querySelectorAll<HTMLFormElement>('form.card-composer') ?? [])
        .filter((form) => !form.hidden && !inHiddenDynamics(form))
      const focusedComposer = target?.closest<HTMLFormElement>('form.card-composer') ?? null
      const reachableFocusedComposer = focusedComposer && !inHiddenDynamics(focusedComposer) ? focusedComposer : null
      const activeElement = document.activeElement instanceof Element ? document.activeElement : null
      const activeComposer = composerForms.find((form) => activeElement && form.contains(activeElement)) ?? reachableFocusedComposer
      const dirtyComposers = composerForms.filter((form) => form.dataset.composerDirty === 'true')
      const activeDirtyComposer = activeComposer && dirtyComposers.includes(activeComposer) ? activeComposer : null
      const firstReachableComposer = composerForms[0] ?? null
      const heroForm = heroFormRef.current
      const legacyForm = formRef.current
      const composerFallback = sectionsDirty
        ? activeDirtyComposer ?? dirtyComposers[0] ?? reachableFocusedComposer ?? firstReachableComposer ?? heroForm ?? legacyForm
        : reachableFocusedComposer ?? heroForm ?? legacyForm
      const form = heroForm && target && heroForm.contains(target)
        ? heroForm
        : legacyForm && target && legacyForm.contains(target)
          ? legacyForm
          : composerFallback
      if (!form) return
      if (typeof form.requestSubmit === 'function') form.requestSubmit()
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      return
    }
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

  const heroLabels: Record<HeroField, { input: string; save: string; cancel: string }> = {
    title: { input: '卡片标题', save: '保存标题', cancel: '取消标题' },
    description: { input: '任务描述', save: '保存描述', cancel: '取消描述' },
    due: { input: '截止日期', save: '保存截止', cancel: '取消截止' },
  }
  const heroEditor = heroDraft ? (
    <form
      className={`task-card-hero-form inspector-action-form task-card-${heroDraft.field}-form`}
      ref={registerHeroForm}
      onSubmit={submitHero}
    >
      {heroDraft.field === 'description' ? (
        <textarea
          ref={(element) => { heroTextareaRef.current = element }}
          aria-label={heroLabels.description.input}
          autoFocus
          disabled={heroPending || submitting}
          value={heroDraft.value}
          onKeyDown={handleDescriptionEditorKeyDown}
          onScroll={(event) => { descScrollTopRef.current = event.currentTarget.scrollTop }}
          onChange={(event) => setHeroDraft((current) => current && { ...current, value: event.target.value })}
        />
      ) : (
        <input
          type={heroDraft.field === 'due' ? 'date' : 'text'}
          aria-label={heroLabels[heroDraft.field].input}
          autoFocus
          disabled={heroPending || submitting}
          value={heroDraft.value}
          onChange={(event) => setHeroDraft((current) => current && { ...current, value: event.target.value })}
        />
      )}
      <div className="task-card-desc-form-actions">
        <button type="submit" className="primary-button" disabled={heroPending || submitting}>{heroLabels[heroDraft.field].save}</button>
        <button type="button" className="secondary-button" disabled={heroPending} onClick={cancelHeroEdit}>{heroLabels[heroDraft.field].cancel}</button>
      </div>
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
      {commandError && (
        <div className="inspector-command-error" role="alert">
          <strong>保存失败</strong><p>{commandError}</p><p>草稿和当前数据已保留，请根据提示重试。</p>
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
            {currentAction && currentAction !== 'details' && (
              <QuickActions
                key={`${task.id}-${currentAction}`}
                task={task}
                action={currentAction}
                submitCommand={submitWithFocusRestore}
                submitting={submitting}
                blocked={getAvailability(snapshot, task.id).status === 'blocked'}
                onCancel={() => changeAction(null)}
                onSaved={() => handleSaved(task.id, currentAction)}
                onDirtyChange={setDirty}
                registerForm={registerForm}
              />
            )}
            {currentAction === 'details' && (
              <SectionEditor
                key={task.id}
                task={task}
                submitCommand={submitWithFocusRestore}
                submitting={submitting}
                onCancel={() => changeAction(null)}
                onSaved={() => handleSaved(task.id, currentAction)}
                onDirtyChange={setDirty}
                registerForm={registerForm}
              />
            )}
            <CardSections
              task={task}
              snapshot={snapshot}
              entries={entries}
              submitCommand={submitWithFocusRestore}
              submitting={submitting}
              onSelectTask={onSelectTask}
              onCreateRelated={onCreateRelated}
              onDirtyChange={setSectionsDirty}
              onExpandedChange={reportSectionsExpanded}
              resetKey={discardNonce}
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
                    onDirtyChange={setLifecycleDirty}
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
