import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Operation } from '../../../shared/commands'
import { getAvailability, type Availability } from '../../../shared/availability'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { summarizeTaskProgress } from '../../../shared/progress-summary'
import { deriveNextAction } from '../../view-models/next-action'
import { localDay } from '../../view-models/execution-row'
import { formatAvailabilityStatus, formatTaskTitle } from '../../view-models/task-display'
import type { WorkspaceAction } from '../../workspace/types'
import type { WorkspaceSelectionGuard } from '../../workspace/WorkspaceContext'
import { acquireScrollLock } from '../../workspace/scroll-lock'
import { useMediaQuery } from '../../workspace/use-media-query'
import type { CreateRelatedTask } from './types'
import { CardSections } from './CardSections'
import { CardMenu } from './CardMenu'
import { InspectorMoreMenu } from './InspectorMoreMenu'
import { InspectorOverview } from './InspectorOverview'
import { InspectorRelations } from './InspectorRelations'
import { LifecycleActions } from './LifecycleActions'
import { QuickActions } from './QuickActions'
import { SectionEditor } from './SectionEditor'

export interface TaskInspectorProps {
  task: Task | null
  snapshot: WorkspaceSnapshot
  activeAction: WorkspaceAction | null
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  commandError?: string | null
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

interface PrimaryAction {
  label: string
  action?: WorkspaceAction
  operation?: Operation
  reason?: string
}

const CARD_POSITION_KEY = 'local-workbench.card.pos'
const CARD_EDGE_MARGIN = 8
const CARD_INTERACTIVE_SELECTOR = 'button, input, textarea, select, a, [contenteditable="true"]'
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

function primaryAction(task: Task): PrimaryAction {
  if (task.lifecycle === 'done') {
    return { label: '重开', operation: { type: 'task.reopen', taskId: task.id }, reason: '重开任务' }
  }
  if (task.lifecycle === 'archived' || task.lifecycle === 'discarded') {
    return { label: '恢复', operation: { type: 'task.restore', taskId: task.id }, reason: '恢复任务' }
  }
  if (task.stageId === 'acceptance') return { label: '完成', action: 'complete' }
  return { label: '推进阶段', action: 'stage' }
}

export function dueLine(task: Task, now: Date): string {
  const facts: string[] = []
  if (task.hardDue) facts.push(`截止 ${task.hardDue}`)
  else if (task.softDue) facts.push(`软提醒 ${task.softDue}`)
  else if (task.plannedEnd) facts.push(`计划结束 ${task.plannedEnd}`)
  if (task.plannedStart && task.plannedStart > localDay(now)) {
    facts.push(`未来 · 计划开始：${task.plannedStart}`)
  }
  return facts.join(' · ')
}

export function TaskInspector({
  task,
  snapshot,
  activeAction,
  submitCommand,
  submitting = false,
  commandError = null,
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
  const [moreOpen, setMoreOpen] = useState(() => activeAction !== null)
  const [relationsOpen, setRelationsOpen] = useState(false)
  const [sectionsDirty, setSectionsDirty] = useState(false)
  const [sectionsExpanded, setSectionsExpanded] = useState(false)
  const [discardNonce, setDiscardNonce] = useState(0)
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null)
  const [descriptionDirty, setDescriptionDirty] = useState(false)
  const [descriptionPending, setDescriptionPending] = useState(false)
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
  const descriptionFormRef = useRef<HTMLFormElement | null>(null)
  const inspectorRef = useRef<HTMLElement | null>(null)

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
  const dirtyStateRef = useRef({ dirty, lifecycleDirty, descriptionDirty, sectionsDirty })
  dirtyStateRef.current = { dirty, lifecycleDirty, descriptionDirty, sectionsDirty }
  const dirtyRef = useRef(false)
  dirtyRef.current = dirty || lifecycleDirty || descriptionDirty || sectionsDirty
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
  const primary = task ? primaryAction(task) : null
  const derivedNext = task ? deriveNextAction(snapshot, task) : null
  const relations = useMemo(() => ({
    upstream: task ? snapshot.dependencies.filter((dependency) =>
      dependency.kind === 'finish-to-start' && dependency.successorId === task.id).length : 0,
    downstream: task ? snapshot.dependencies.filter((dependency) =>
      dependency.kind === 'finish-to-start' && dependency.predecessorId === task.id).length : 0,
    related: task ? snapshot.dependencies.filter((dependency) =>
      dependency.kind === 'related' && (dependency.successorId === task.id || dependency.predecessorId === task.id)).length : 0,
  }), [snapshot.dependencies, task])
  // Advanced forms live in the folded ⋯ surface; the ⋯ menu itself stays concise.
  const advancedActions: Array<{ action: WorkspaceAction; label: string }> = task && !isClosedLifecycle(task.lifecycle)
    ? [
        { action: 'progress', label: '记录进展' },
        { action: 'evidence', label: '记进展（外部来源）' },
        { action: 'waiting', label: '设置等待' },
        ...(task.stageId === 'acceptance' ? [{ action: 'stage' as const, label: '推进阶段' }] : []),
      ]
    : []

  const registerForm = useCallback((form: HTMLFormElement | null) => {
    formRef.current = form
  }, [])

  const registerDescriptionForm = useCallback((form: HTMLFormElement | null) => {
    descriptionFormRef.current = form
  }, [])

  const reportSectionsExpanded = useCallback((expanded: boolean) => {
    setSectionsExpanded((current) => current === expanded ? current : expanded)
  }, [])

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
  // is-expanded boolean changing. Re-clamp on real size changes instead.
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
    setRelationsOpen(false)
  }, [task?.id])

  // Deep links and keyboard shortcuts can activate a form without opening ⋯ first.
  useEffect(() => {
    if (activeAction) setMoreOpen(true)
  }, [activeAction])

  // Switching tasks ends the inline description edit; action changes go through the
  // guarded transitions below (confirm, then discard, or keep the draft and action).
  useEffect(() => {
    setDescriptionDraft(null)
    setDescriptionDirty(false)
    setDescriptionPending(false)
  }, [task?.id])

  const beginDescriptionEdit = () => {
    if (!task || submitting) return
    setDescriptionDraft(task.description)
    setDescriptionDirty(true)
  }

  const cancelDescriptionEdit = () => {
    setDescriptionDraft(null)
    setDescriptionDirty(false)
    setDescriptionPending(false)
  }

  const saveDescription = async () => {
    if (!task || descriptionDraft === null || descriptionPending) return
    setDescriptionPending(true)
    const succeeded = await submitCommand([{
      type: 'task.update', taskId: task.id, patch: { description: descriptionDraft.trim() },
    }], '编辑任务描述')
    setDescriptionPending(false)
    if (!succeeded) return
    setDescriptionDraft(null)
    setDescriptionDirty(false)
  }

  const submitDescription = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void saveDescription()
  }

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
      ?? dialog.querySelector<HTMLElement>('.task-card-primary')
    target?.focus({ preventScroll: true })
  }, [currentAction])

  useEffect(() => {
    if (!mobile) return
    return acquireScrollLock()
  }, [mobile])

  const hasDirtyDraft = () => {
    const pending = dirtyStateRef.current
    return pending.dirty || pending.lifecycleDirty || pending.descriptionDirty || pending.sectionsDirty
  }
  const dropDrafts = () => {
    // A confirmed discard of an inline section draft remounts only those forms.
    if (sectionsDirty) setDiscardNonce((current) => current + 1)
    setDirty(false)
    setLifecycleDirty(false)
    setDescriptionDraft(null)
    setDescriptionPending(false)
    setDescriptionDirty(false)
    setSectionsDirty(false)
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
  }, [dirty, lifecycleDirty, descriptionDirty, sectionsDirty, onClose])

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
      if (target.closest('.task-inspector, [data-primary-task], [data-graph-node], .dependency-graph-list, .gantt-relationship-navigator, .compare-tray')) return
      if (target.closest('[role="dialog"], .comparison-view, .guided-create-backdrop, .delete-task-backdrop')) return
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
      && (currentAction || descriptionDraft !== null || sectionsDirty)) {
      event.preventDefault()
      const target = event.target instanceof Element ? event.target : null
      const composerForms = Array.from(inspectorRef.current?.querySelectorAll<HTMLFormElement>('form.card-composer') ?? [])
      const focusedComposer = target?.closest<HTMLFormElement>('form.card-composer') ?? null
      const activeElement = document.activeElement instanceof Element ? document.activeElement : null
      const activeComposer = composerForms.find((form) => activeElement && form.contains(activeElement)) ?? focusedComposer
      const dirtyComposers = composerForms.filter((form) => form.dataset.composerDirty === 'true')
      const activeDirtyComposer = activeComposer && dirtyComposers.includes(activeComposer) ? activeComposer : null
      const firstOpenComposer = composerForms.find((form) => !form.hidden) ?? null
      const descriptionForm = descriptionFormRef.current
      const legacyForm = formRef.current
      const composerFallback = sectionsDirty
        ? activeDirtyComposer ?? dirtyComposers[0] ?? focusedComposer ?? firstOpenComposer ?? descriptionForm ?? legacyForm
        : focusedComposer ?? descriptionForm ?? legacyForm
      const form = descriptionForm && target && descriptionForm.contains(target)
        ? descriptionForm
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
    applyCardPosition(event.clientX - drag.offsetX, event.clientY - drag.offsetY)
  }

  const finishCardDrag = (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
    if (!dragRef.current) return
    dragRef.current = null
    setDragging(false)
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* already released */ }
    writeCardPosition(cardPositionRef.current)
    // Only pointerup is followed by a synthetic mouse click. A cancel produces
    // no click, so no guard may linger for the next deliberate interaction.
    dragClickGuardRef.current = !cancelled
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

  const runPrimary = () => {
    if (!primary) return
    if (primary.action) {
      changeAction(primary.action)
      return
    }
    if (primary.operation) void submitCommand([primary.operation], primary.reason)
  }

  const nextClosed = !task || isClosedLifecycle(task.lifecycle)
  const nextLabel = task && !nextClosed && derivedNext?.label ? `下一步：${derivedNext.label}` : null
  const nextIsChip = Boolean(task && !nextClosed && derivedNext?.auto && derivedNext.stepId)
  const nextNeedsAdd = Boolean(task && !nextClosed && !derivedNext?.auto && !derivedNext?.label)
  const dueText = task ? dueLine(task, new Date()) : ''
  const dragStyle: CSSProperties = cardPosition && !mobile
    ? { position: 'fixed', left: cardPosition.x, top: cardPosition.y, right: 'auto', bottom: 'auto' }
    : {}

  const inspector = (
    <aside
      ref={inspectorRef}
      className={`task-inspector task-card${mobile ? ' is-mobile' : ''}${currentAction ? ' has-active-action' : ''}${sectionsExpanded ? ' is-expanded' : ''}${dragging ? ' is-dragging' : ''}`}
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
        <h2 className="task-card-title">{task ? title : '所选任务不可用'}</h2>
        {task && (descriptionDraft === null ? (
          task.description.trim() ? (
            <button
              type="button"
              className="task-card-desc task-card-desc-trigger"
              aria-label={`编辑描述：${task.description.trim()}`}
              title="点击编辑描述"
              onClick={beginDescriptionEdit}
            >{task.description.trim()}</button>
          ) : (
            <button
              type="button"
              className="task-card-desc task-card-desc-add"
              title="添加任务描述"
              onClick={beginDescriptionEdit}
            >＋ 添加描述</button>
          )
        ) : (
          <form className="task-card-desc-form inspector-action-form" ref={registerDescriptionForm} onSubmit={submitDescription}>
            <textarea
              aria-label="任务描述"
              autoFocus
              disabled={descriptionPending || submitting}
              value={descriptionDraft}
              onChange={(event) => setDescriptionDraft(event.target.value)}
            />
            <div className="task-card-desc-form-actions">
              <button type="submit" className="primary-button" disabled={descriptionPending || submitting}>保存描述</button>
              <button type="button" className="secondary-button" disabled={descriptionPending} onClick={cancelDescriptionEdit}>取消描述</button>
            </div>
          </form>
        ))}
        {task && (nextLabel || nextNeedsAdd || dueText) && (
          <div className="task-card-meta">
            {(nextLabel || nextNeedsAdd) && (
              <div className="task-card-next-row">
                {nextLabel && <span className="task-card-next">{nextLabel}</span>}
                {nextIsChip && (
                  <button
                    type="button"
                    className="task-card-next-chip"
                    title={`打开自动步骤：${derivedNext!.label}`}
                    onClick={() => onSelectTask(derivedNext!.stepId!)}
                  >
                    <span>打开步骤</span>
                    <span className="task-card-next-auto">自动取自步骤</span>
                  </button>
                )}
                {nextNeedsAdd && (
                  <button
                    type="button"
                    className="task-card-next-add"
                    onClick={() => changeAction('details')}
                  >＋ 添加下一行动</button>
                )}
              </div>
            )}
            {dueText && <span className="task-card-due">{dueText}</span>}
          </div>
        )}
      </header>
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
          <div className="task-card-actions">
            <button
              type="button"
              className="primary-button task-card-primary"
              data-inspector-action={primary?.action}
              aria-label={primary?.operation ? `主操作：${primary.label}` : undefined}
              aria-pressed={Boolean(primary?.action && currentAction === primary.action)}
              disabled={submitting && !primary?.action}
              onClick={runPrimary}
            >{primary?.label}</button>
            <button
              type="button"
              className="secondary-button task-card-more"
              aria-label="卡片更多操作"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((current) => !current)}
            >⋯</button>
          </div>
          {moreOpen && (
            <CardMenu
              task={task}
              submitting={submitting}
              submitCommand={submitCommand}
              relationsOpen={relationsOpen}
              onToggleRelations={() => setRelationsOpen((current) => !current)}
              onOpenFullEditor={() => changeAction('details')}
              onSelectAction={(action) => changeAction(action)}
              onResetPosition={resetCardPosition}
              onRequestDelete={onRequestDelete}
            />
          )}
          <div className="inspector-content">
            {currentAction && currentAction !== 'details' && (
              <QuickActions
                key={`${task.id}-${currentAction}`}
                task={task}
                action={currentAction}
                submitCommand={submitCommand}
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
                submitCommand={submitCommand}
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
              summary={summary}
              entries={entries}
              submitCommand={submitCommand}
              submitting={submitting}
              onSelectTask={onSelectTask}
              onShowHistory={onShowHistory}
              onDirtyChange={setSectionsDirty}
              onExpandedChange={reportSectionsExpanded}
              resetKey={discardNonce}
            />
            {moreOpen && relationsOpen && !currentAction && (
              <div className="task-card-relations-panel" id="card-relations-panel" role="region" aria-label="管理任务关系">
                <InspectorRelations
                  snapshot={snapshot}
                  task={task}
                  onSelectTask={onSelectTask}
                  onCreateRelated={onCreateRelated}
                  submitting={submitting}
                  onRemoveRelation={(dependencyId) => {
                    void submitCommand([{ type: 'dependency.remove', dependencyId }], '移除任务关系')
                  }}
                />
              </div>
            )}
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
                <InspectorOverview snapshot={snapshot} task={task} />
                <InspectorRelations
                  snapshot={snapshot}
                  task={task}
                  onSelectTask={onSelectTask}
                  readOnly
                />
                <InspectorMoreMenu
                  task={task}
                  snapshot={snapshot}
                  onSelectTask={onSelectTask}
                  onCreateRelated={onCreateRelated}
                  submitting={submitting}
                  onRemoveRelation={(dependencyId) => {
                    void submitCommand([{ type: 'dependency.remove', dependencyId }], '移除任务关系')
                  }}
                />
                {onRequestDelete && (
                  <LifecycleActions
                    key={task.id}
                    task={task}
                    submitting={submitting}
                    submitCommand={submitCommand}
                    onRequestDelete={onRequestDelete}
                    onDirtyChange={setLifecycleDirty}
                  />
                )}
              </div>
            )}
            <p className="task-card-relations">
              关系见左侧图 · 上游 {relations.upstream} · 下游 {relations.downstream}
              {relations.related > 0 && ` · 关联 ${relations.related}`}
            </p>
          </div>
        </>
      )}
    </aside>
  )

  return createPortal(inspector, portalHost)
}
