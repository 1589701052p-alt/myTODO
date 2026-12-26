import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppHeader } from './components/AppHeader'
import { ArchivePanel } from './components/ArchivePanel'
import { DailyPanel } from './components/DailyPanel'
import { FilterBar } from './components/FilterBar'
import { StatusMessage } from './components/StatusMessage'
import { TaskCreateButton } from './components/TaskCreateButton'
import { TemplatePickerDialog } from './components/TemplatePickerDialog'
import { GuidedCreateDialog } from './components/create/GuidedCreateDialog'
import {
  buildGuidedCreateOperations,
  buildAppendGuidedStepsOperations,
  type GuidedCreateInput,
  type GuidedCreateRelations,
  type GuidedCreateResult,
  type GuidedRelationCreation,
} from './components/create/create-operations'
import { HistoryPanel } from './components/HistoryPanel'
import { saveDependencyGraphScene } from './components/board/dependency-graph-storage'
import { TaskInspector } from './components/inspector/TaskInspector'
import { DeleteTaskDialog } from './components/inspector/DeleteTaskDialog'
import { WORKSPACE_NAV_ITEMS, WorkspaceNav } from './components/WorkspaceNav'
import { useWorkbench } from './useWorkbench'
import { isClosedLifecycle, type WorkflowId } from '../shared/model'
import { getTaskDeletionImpact } from '../shared/task-deletion'
import { GanttView } from './views/GanttView'
import { WorkspaceView as WorkspacePane } from './views/WorkspaceView'
import { WorkspaceProvider, useWorkspace } from './workspace/WorkspaceContext'
import { applyTaskFilter } from './workspace/filter-tasks'
import { DEFAULT_FILTER_STATE, type WorkspaceView } from './workspace/types'
import {
  activePrimaryTaskTarget,
  focusPrimaryTask,
  getPrimaryTaskTargets,
  isEditedTarget,
  isMenuTarget,
  isNativeInteractiveTarget,
  resolveWorkspaceShortcut,
} from './workspace/keyboard'
import { afterVirtualMount, type LogicalTaskNavigation } from './workspace/task-navigation'
import { useMediaQuery } from './workspace/use-media-query'
import { blurTextBoxOnOutsidePress } from './workspace/blur-text-box-on-outside-press'
import { RelationPickProvider } from './workspace/relation-pick'
import {
  captureViewScroll,
  loadScrollMemory,
  restoreViewScroll,
  retryScrollRestore,
  saveScrollMemory,
  viewScrollReachable,
  type WorkspaceScrollMemory,
} from './workspace/scroll-memory'

function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])
  return online
}

interface InspectorOrigin {
  taskId: string
  element: HTMLElement | null
  scrollY: number
  /** The view the card was opened from; closing it restores scroll only in that same view. */
  view?: WorkspaceView
}

function isOperableFocusTarget(element: HTMLElement | null): element is HTMLElement {
  if (!element?.isConnected || element === document.body || element.matches(':disabled')) return false
  if (element.getAttribute('aria-disabled') === 'true') return false
  return !element.closest('[inert], [hidden], [aria-hidden="true"]')
}

function focusWorkspaceDestination(candidates: Array<HTMLElement | null>): HTMLElement | null {
  for (const candidate of candidates) {
    if (!isOperableFocusTarget(candidate)) continue
    candidate.focus({ preventScroll: true })
    return candidate
  }
  return null
}

function navigationFocusTargets(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.app-nav .nav-button'))
}

interface CreateRequest {
  templateId: WorkflowId
  preset?: Partial<GuidedCreateRelations>
  appendToParentId?: string
}

interface CreationNotice {
  result: GuidedCreateResult
  title: string
  hidden: boolean
}

function WorkspaceApp() {
  const workbench = useWorkbench()
  const {
    state,
    preferenceError,
    selectTask,
    clearFilters,
    updateState,
    setView,
    removeDeletedTasksFromWorkspace,
  } = useWorkspace()
  const online = useOnlineStatus()
  // A press outside any text box leaves the focused text box, before any drag handler runs.
  useEffect(() => blurTextBoxOnOutsidePress(), [])
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false)
  const [createRequest, setCreateRequest] = useState<CreateRequest | null>(null)
  const [pendingCreated, setPendingCreated] = useState<GuidedCreateResult | null>(null)
  const [creationNotice, setCreationNotice] = useState<CreationNotice | null>(null)
  const [deleteTaskId, setDeleteTaskId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deletionNotice, setDeletionNotice] = useState<string | null>(null)
  const [graphReveal, setGraphReveal] = useState<{ taskId: string; nonce: number } | null>(null)
  /**
   * Every reveal request gets its own number for the whole session. A request
   * is cleared once the graph has revealed it, so counting from the current
   * request would hand the next one a number the graph has already handled:
   * that task would never be revealed, and the request left pending keeps
   * un-hiding it every time the user hides it.
   */
  const graphRevealNonce = useRef(0)
  const requestGraphReveal = useCallback((taskId: string) => {
    graphRevealNonce.current += 1
    setGraphReveal({ taskId, nonce: graphRevealNonce.current })
  }, [])
  const creationFocusTaskId = useRef<string | null>(null)
  /** True while the create dialog was opened by the template picker. */
  const creationFromPicker = useRef(false)
  const creationRevealTaskId = useRef<string | null>(null)
  /** Only the 创建并查看 submit promises a card; 追加步骤 keeps its selection-only reveal. */
  const creationOpensCardRef = useRef(false)
  const deletedFocusTaskIds = useRef<ReadonlySet<string>>(new Set())
  const deletionInvoker = useRef<HTMLElement | null>(null)
  const deletionAttempt = useRef(0)
  const appMounted = useRef(false)
  const keyboardTaskByView = useRef<Partial<Record<string, string>>>({})
  const taskNavigation = useRef<LogicalTaskNavigation | null>(null)
  const navigationSequence = useRef(0)
  const pendingKeyboardReveal = useRef<{
    view: WorkspaceView
    taskId: string
    sequence: number
    promise: Promise<HTMLElement | null>
  } | null>(null)
  const pendingKeyboardViewFocus = useRef(false)
  const viewHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const scrollMemory = useRef<WorkspaceScrollMemory | null>(null)
  const restoringScene = useRef(false)
  const stateViewRef = useRef(state.view)
  stateViewRef.current = state.view
  if (scrollMemory.current === null) scrollMemory.current = loadScrollMemory()
  const inspectorOrigin = useRef<InspectorOrigin | null>(null)
  const capturedInspectorOrigin = useRef<InspectorOrigin | null>(null)
  const wasInspectorOpen = useRef(false)
  const skipInspectorFocusRestore = useRef(false)
  const activeView = WORKSPACE_NAV_ITEMS.find((view) => view.id === state.view) ?? WORKSPACE_NAV_ITEMS[0]
  const selectedTask = state.inspector && state.selectedTask && workbench.snapshot
    ? workbench.snapshot.tasks.find((task) => task.id === state.selectedTask) ?? null
    : null
  const deleteImpact = useMemo(() => deleteTaskId && workbench.snapshot
    ? getTaskDeletionImpact(workbench.snapshot, deleteTaskId)
    : null, [deleteTaskId, workbench.snapshot])
  const deleteDialogOpen = deleteImpact !== null
  const inspectorOpen = Boolean(state.inspector && state.selectedTask && workbench.snapshot)
  const mobileViewport = useMediaQuery('(max-width: 800px)')
  const mobileInspectorOpen = inspectorOpen && mobileViewport
  const inspectorOpenRef = useRef(false)
  inspectorOpenRef.current = inspectorOpen
  const snapshotReady = workbench.snapshot !== null
  const snapshotReadyRef = useRef(false)
  snapshotReadyRef.current = snapshotReady
  const captureCurrentViewScroll = useCallback(() => {
    const memory = scrollMemory.current
    if (!memory) return
    memory.views[stateViewRef.current] = captureViewScroll()
    saveScrollMemory(memory)
  }, [])
  const changeView = useCallback((view: WorkspaceView) => {
    navigationSequence.current += 1
    pendingKeyboardReveal.current = null
    captureCurrentViewScroll()
    setView(view)
  }, [captureCurrentViewScroll, setView])
  const registerTaskNavigation = useCallback((navigation: LogicalTaskNavigation | null) => {
    taskNavigation.current = navigation
  }, [])
  const getNavigationSequence = useCallback(() => navigationSequence.current, [])
  const focusRegisteredTask = useCallback(async (
    taskId: string,
    immediate = false,
    preserveScroll = false,
    revealUnmounted = false,
  ): Promise<HTMLElement | null> => {
    const navigation = taskNavigation.current
    if (!navigation) return null
    // A row hidden under collapsed parents is expanded first, then revealed.
    if (!navigation.taskIds.includes(taskId) && navigation.expandTask?.(taskId) !== true) return null
    const sequence = ++navigationSequence.current
    keyboardTaskByView.current[stateViewRef.current] = taskId
    if (preserveScroll) {
      await afterVirtualMount()
      if (sequence !== navigationSequence.current || (inspectorOpenRef.current && !revealUnmounted)) return null
      // Creation remediation must scroll a logical row that lies beyond the
      // virtual overscan. This path reveals without stealing focus from the card.
      if (revealUnmounted) {
        const revealed = await navigation.revealTask(taskId)
        if (sequence !== navigationSequence.current || !revealed?.isConnected) return null
        return revealed
      }
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      if (active && active !== document.body && active.isConnected) return null
      const targets = getPrimaryTaskTargets()
      const target = targets.find((candidate) => candidate.dataset.primaryTask === taskId) ?? targets[0] ?? null
      target?.focus({ preventScroll: true })
      return target
    }
    const mountedTarget = immediate
      ? getPrimaryTaskTargets().find((candidate) => candidate.dataset.primaryTask === taskId)
      : null
    if (mountedTarget) {
      if (inspectorOpenRef.current) return null
      mountedTarget.focus({ preventScroll: true })
      mountedTarget.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      return mountedTarget
    }
    const target = await navigation.revealTask(taskId)
    if (sequence !== navigationSequence.current || inspectorOpenRef.current || !target?.isConnected) return null
    if (taskNavigation.current !== navigation || !navigation.taskIds.includes(taskId)) return null
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    return target
  }, [])

  useEffect(() => {
    appMounted.current = true
    return () => {
      appMounted.current = false
      deletionAttempt.current += 1
    }
  }, [])

  useEffect(() => {
    if (deleteTaskId === null || deleteImpact !== null || !workbench.snapshot || workbench.submitting) return
    deletionAttempt.current += 1
    setDeletionNotice('该任务已在其他窗口被删除，删除确认已关闭')
    setDeleteTaskId(null)
    setDeleteError(null)
  }, [deleteImpact, deleteTaskId, workbench.snapshot, workbench.submitting])

  useEffect(() => () => {
    navigationSequence.current += 1
    pendingKeyboardReveal.current = null
    taskNavigation.current = null
  }, [])

  useEffect(() => {
    const captureOrigin = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return
      const row = event.target.closest<HTMLElement>('[data-primary-task]')
      if (!row?.dataset.primaryTask) return
      if (event.type === 'pointerdown' || !['j', 'k', 'Enter', 'x'].includes((event as KeyboardEvent).key)) {
        navigationSequence.current += 1
        pendingKeyboardReveal.current = null
      }
      capturedInspectorOrigin.current = {
        taskId: row.dataset.primaryTask,
        element: event.target,
        scrollY: window.scrollY,
        view: stateViewRef.current,
      }
    }
    document.addEventListener('pointerdown', captureOrigin, true)
    document.addEventListener('keydown', captureOrigin, true)
    return () => {
      document.removeEventListener('pointerdown', captureOrigin, true)
      document.removeEventListener('keydown', captureOrigin, true)
    }
  }, [])

  useLayoutEffect(() => {
    const memory = scrollMemory.current
    if (!snapshotReady || !memory) return
    // Explicit creation navigation reveals the new graph node instead of restoring
    // a stale workspace offset immediately or in the deferred restoration frame.
    if (state.view === 'workspace' && creationRevealTaskId.current !== null
      && state.selectedTask === creationRevealTaskId.current) {
      restoringScene.current = false
      return
    }
    const restored = restoreViewScroll(memory, state.view)
    restoringScene.current = restored
    // Content that is still laying out clamps the scroll: keep re-applying the
    // saved scene for a bounded number of frames until the offsets are reachable.
    const cancelRetry = restored && typeof window.requestAnimationFrame === 'function'
      ? retryScrollRestore({
          apply: () => { restoreViewScroll(memory, state.view) },
          reachable: () => viewScrollReachable(memory, state.view),
          requestFrame: (callback) => window.requestAnimationFrame(callback),
          cancelFrame: (handle) => window.cancelAnimationFrame(handle),
          onSettled: () => { restoringScene.current = false },
        })
      : () => {}
    const cancelPendingRestore = () => {
      restoringScene.current = false
      cancelRetry()
    }
    if (!restored) restoringScene.current = false
    window.addEventListener('wheel', cancelPendingRestore, { passive: true })
    window.addEventListener('touchmove', cancelPendingRestore, { passive: true })
    window.addEventListener('pointerdown', cancelPendingRestore, { passive: true })
    window.addEventListener('keydown', cancelPendingRestore, true)
    return () => {
      cancelPendingRestore()
      window.removeEventListener('wheel', cancelPendingRestore)
      window.removeEventListener('touchmove', cancelPendingRestore)
      window.removeEventListener('pointerdown', cancelPendingRestore)
      window.removeEventListener('keydown', cancelPendingRestore, true)
    }
  }, [state.view, snapshotReady])

  useEffect(() => {
    const capture = () => {
      // Before the first snapshot the page is still laying out: the browser's own
      // reload restoration clamps to a short document, and saving that clamped
      // offset would overwrite the scene the restore effect is about to apply.
      if (restoringScene.current || !snapshotReadyRef.current) return
      captureCurrentViewScroll()
    }
    window.addEventListener('scroll', capture, true)
    window.addEventListener('pagehide', captureCurrentViewScroll)
    window.addEventListener('popstate', captureCurrentViewScroll)
    return () => {
      window.removeEventListener('scroll', capture, true)
      window.removeEventListener('pagehide', captureCurrentViewScroll)
      window.removeEventListener('popstate', captureCurrentViewScroll)
    }
  }, [captureCurrentViewScroll])

  useLayoutEffect(() => {
    if (inspectorOpen && !wasInspectorOpen.current) {
      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const captured = capturedInspectorOrigin.current?.taskId === state.selectedTask
        ? capturedInspectorOrigin.current
        : null
      capturedInspectorOrigin.current = null
      inspectorOrigin.current = {
        taskId: state.selectedTask ?? '',
        element: captured?.element ?? (activeElement?.closest('[data-primary-task]') ? activeElement : null),
        scrollY: captured?.scrollY ?? window.scrollY,
        view: captured?.view ?? stateViewRef.current,
      }
    }
    if (!inspectorOpen && wasInspectorOpen.current) {
      const skipFocusRestore = skipInspectorFocusRestore.current
      skipInspectorFocusRestore.current = false
      if (skipFocusRestore) {
        wasInspectorOpen.current = inspectorOpen
        return
      }
      const origin = inspectorOrigin.current
      inspectorOrigin.current = null
      if (origin) {
        const connectedElement = origin.element?.isConnected ? origin.element : null
        const row = connectedElement?.closest<HTMLElement>('[data-primary-task]')
          ?? Array.from(document.querySelectorAll<HTMLElement>('[data-primary-task]'))
            .find((candidate) => candidate.dataset.primaryTask === origin.taskId)
          ?? null
        const disclosure = row?.closest<HTMLDetailsElement>('details')
        if (disclosure && !disclosure.open) disclosure.open = true
        // A card opened from another view (每日完成情况) must not drag this view's
        // scroll back to that view's offset when it closes.
        const sameView = origin.view === undefined || origin.view === stateViewRef.current
        if (sameView && typeof window.scrollTo === 'function' && (origin.scrollY !== 0 || window.scrollY !== 0)) {
          window.scrollTo({ top: origin.scrollY, behavior: 'auto' })
        }
        if (!row && taskNavigation.current?.taskIds.includes(origin.taskId)) {
          const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
          if (active && active !== document.body && active.isConnected) {
            wasInspectorOpen.current = inspectorOpen
            return
          }
          wasInspectorOpen.current = inspectorOpen
          const returnView = stateViewRef.current
          const returnReveal = focusRegisteredTask(origin.taskId)
          const returnSequence = navigationSequence.current
          void returnReveal.then((target) => {
            if (returnSequence !== navigationSequence.current || returnView !== stateViewRef.current || inspectorOpenRef.current) return
            if (target) return
            const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
            if (active && active !== document.body && active.isConnected) return
            if (returnSequence !== navigationSequence.current || returnView !== stateViewRef.current || inspectorOpenRef.current) return
            focusWorkspaceDestination([
              ...getPrimaryTaskTargets(),
              viewHeadingRef.current,
              ...navigationFocusTargets(),
            ])
          })
          return
        }
        const focused = focusWorkspaceDestination([
          connectedElement,
          row,
          ...getPrimaryTaskTargets(),
          viewHeadingRef.current,
          ...navigationFocusTargets(),
        ])
        if (row && focused === row && focused !== connectedElement && typeof row.scrollIntoView === 'function') {
          row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      }
    }
    wasInspectorOpen.current = inspectorOpen
  }, [inspectorOpen, state.selectedTask, focusRegisteredTask])

  useLayoutEffect(() => {
    const rootTaskId = creationRevealTaskId.current
    if (!rootTaskId) return
    // The earlier scene-restoration effect and this effect share one commit;
    // consume the intent so later ordinary navigation cannot replay the reveal.
    creationRevealTaskId.current = null
    if (createRequest) return
    if (state.view !== 'workspace' || state.selectedTask !== rootTaskId) return
    const createdRow = getPrimaryTaskTargets()
      .find((candidate) => candidate.dataset.primaryTask === rootTaskId) ?? null
    const createdTarget = createdRow
      ?? Array.from(document.querySelectorAll<HTMLElement>('[data-graph-target]'))
        .find((candidate) => candidate.getAttribute('data-graph-target') === rootTaskId)
      ?? null
    if (createdRow) {
      // Already mounted: the nearest-edge scroll is enough and keeps the exact
      // window offset the creation journey pinned. Do not replay the virtualizer.
      createdRow.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    }
    const revealUnmountedRow = async (): Promise<HTMLElement | null> => {
      if (createdRow) return createdRow
      // A mounted-DOM lookup cannot see a created row beyond the virtual
      // overscan. Route the explicit reveal through navigation.revealTask; the
      // preserveScroll focus path now supports that without stealing card focus.
      let row = await focusRegisteredTask(rootTaskId, false, true, true)
      if (!row) {
        // Child layout effects register navigation in the same commit; allow
        // one virtual-mount frame before giving up on a just-mounted list.
        await afterVirtualMount()
        row = await focusRegisteredTask(rootTaskId, false, true, true)
      }
      return row
    }
    void revealUnmountedRow().then((row) => {
      const target = row ?? createdTarget
      if (row && !createdRow) row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      if (inspectorOpen || !target) return
      const active = document.activeElement
      if (!(active instanceof HTMLElement) || !active.isConnected || active === document.body) {
        focusWorkspaceDestination([target])
      }
    })
  }, [createRequest, inspectorOpen, state.selectedTask, state.view, focusRegisteredTask])

  const visibleTasks = useMemo(() => {
    if (!workbench.snapshot) return []
    const now = new Date()
    return applyTaskFilter(workbench.snapshot, state, now)
  }, [workbench.snapshot, state.search, state.filter])

  const visibleTaskIds = useMemo(() => new Set(visibleTasks.map((task) => task.id)), [visibleTasks])
  const restoreCreationFocus = () => {
    const taskId = creationFocusTaskId.current
    creationFocusTaskId.current = null
    queueMicrotask(() => {
      const taskTarget = taskId
        ? getPrimaryTaskTargets().find((candidate) => candidate.dataset.primaryTask === taskId) ?? null
        : null
      focusWorkspaceDestination([
        taskTarget,
        document.querySelector<HTMLElement>('.creation-feedback-actions button'),
        document.querySelector<HTMLElement>('.task-create-menu > .primary-button'),
        viewHeadingRef.current,
      ])
    })
  }

  /**
   * The picker's invoker (新建任务) is always present, so a picker-originated
   * create dialog must never fall through to restoreCreationFocus: that would
   * focus the new ROW or a feedback button and steal focus from the clean card
   * that 创建并查看 opens. The card's own layout effect owns focus on success.
   */
  const restorePickerCreationFocus = () => {
    queueMicrotask(() => {
      if (document.querySelector('.task-inspector')) return
      document.querySelector<HTMLElement>('.task-create-menu > .primary-button')?.focus({ preventScroll: true })
    })
  }

  const requestTaskDeletion = (taskId: string) => {
    deletionAttempt.current += 1
    deletionInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    deletedFocusTaskIds.current = new Set()
    setDeleteTaskId(taskId)
    setDeleteError(null)
    setDeletionNotice(null)
  }

  const closeTaskDeletion = () => {
    deletionAttempt.current += 1
    setDeleteTaskId(null)
    setDeleteError(null)
  }

  const restoreDeletionFocus = () => {
    const deletedIds = deletedFocusTaskIds.current
    queueMicrotask(() => {
      if (!appMounted.current) return
      const survivor = getPrimaryTaskTargets().find((candidate) => {
        const taskId = candidate.dataset.primaryTask
        return Boolean(taskId && !deletedIds.has(taskId))
      }) ?? null
      focusWorkspaceDestination([
        deletionInvoker.current,
        survivor,
        viewHeadingRef.current,
        ...navigationFocusTargets(),
      ])
    })
  }

  const submitTaskDelete = async (confirmation: '永久删除'): Promise<boolean> => {
    const impact = deleteImpact
    if (!impact || confirmation !== '永久删除') return false
    const attempt = ++deletionAttempt.current
    setDeleteError(null)
    try {
      const succeeded = await workbench.submitCommand([{
        type: 'task.delete', taskId: impact.rootTaskId, confirmation: '永久删除',
      }], '永久删除任务', { throwOnError: true })
      if (!appMounted.current || deletionAttempt.current !== attempt) return succeeded
      if (!succeeded) {
        setDeleteError('删除失败，已保留当前确认内容。请检查反馈后重试。')
        return false
      }

      const deletedIds = new Set(impact.tasks.map((task) => task.id))
      deletedFocusTaskIds.current = deletedIds
      removeDeletedTasksFromWorkspace(impact.tasks.map((task) => task.id))
      setCreationNotice((current) => current && deletedIds.has(current.result.rootTaskId) ? null : current)
      setPendingCreated((current) => current && deletedIds.has(current.rootTaskId) ? null : current)
      setGraphReveal((current) => current && deletedIds.has(current.taskId) ? null : current)
      if (creationFocusTaskId.current && deletedIds.has(creationFocusTaskId.current)) creationFocusTaskId.current = null
      if (creationRevealTaskId.current && deletedIds.has(creationRevealTaskId.current)) creationRevealTaskId.current = null
      setDeletionNotice(`已永久删除 ${impact.tasks.length} 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步`)
      setDeleteTaskId(null)
      setDeleteError(null)
      return true
    } catch (commandError) {
      if (appMounted.current && deletionAttempt.current === attempt) {
        setDeleteError(commandError instanceof Error ? commandError.message : '删除失败，已保留当前确认内容。')
      }
      return false
    }
  }

  const submitGuidedCreate = async (input: GuidedCreateInput): Promise<boolean> => {
    const snapshot = workbench.snapshot
    if (!snapshot) return false
    const appendToParentId = createRequest?.appendToParentId
    const { operations, result } = appendToParentId
      ? buildAppendGuidedStepsOperations(snapshot, appendToParentId, input, () => `task-${crypto.randomUUID()}`)
      : buildGuidedCreateOperations(input, () => `task-${crypto.randomUUID()}`)
    const succeeded = await workbench.submitCommand(operations, appendToParentId ? '继续拆解任务' : '引导创建任务', { throwOnError: true })
    if (succeeded) {
      creationFocusTaskId.current = result.rootTaskId
      creationOpensCardRef.current = appendToParentId === undefined
      setCreationNotice(null)
      setPendingCreated(result)
    }
    return succeeded
  }

  const createRelatedTask = (kind: GuidedRelationCreation, sourceTaskId: string) => {
    const source = workbench.snapshot?.tasks.find((task) => task.id === sourceTaskId)
    if (!source) return
    creationFromPicker.current = false
    creationFocusTaskId.current = sourceTaskId
    const parent = source.parentId ? workbench.snapshot?.tasks.find((task) => task.id === source.parentId) : undefined
    const sameParentId = parent && !isClosedLifecycle(parent.lifecycle) ? parent.id : null
    const preset: Partial<GuidedCreateRelations> = kind === 'child'
      ? { parentId: sourceTaskId }
      : kind === 'predecessor'
        ? { parentId: sameParentId, successorIds: [sourceTaskId] }
        : kind === 'successor'
          ? { parentId: sameParentId, dependsOnIds: [sourceTaskId] }
          : { relatedIds: [sourceTaskId] }
    setCreationNotice(null)
    setCreateRequest({ templateId: source.templateId, preset })
  }

  useEffect(() => {
    const pending = pendingCreated
    const snapshot = workbench.snapshot
    if (!pending || !snapshot) return
    const root = snapshot.tasks.find((task) => task.id === pending.rootTaskId)
    if (!root) return
    const title = root.title.trim() || '未命名任务'
    const visible = applyTaskFilter(snapshot, state, new Date()).some((task) => task.id === root.id)
    setCreationNotice({ result: pending, title, hidden: !visible })
    setPendingCreated(null)
    creationRevealTaskId.current = visible ? root.id : null
    if (visible) {
      saveDependencyGraphScene({ mode: 'dependencies' })
      requestGraphReveal(root.id)
      // 创建并查看 must actually open the CLEAN card, not just set a selection:
      // a selection-only success made the next selected-node click toggle OFF.
      // This is the same guarded selection path as a graph-node/row open, so a
      // dirty draft on another task still gets exactly one broker confirm.
      updateState((current) => ({
        ...current,
        view: 'workspace',
        selectedTask: root.id,
        inspector: creationOpensCardRef.current,
        activeAction: null,
      }), { guardSelection: true })
    }
  }, [pendingCreated, requestGraphReveal, workbench.snapshot, state, updateState])

  const openTask = useCallback((taskId: string) => {
    setCreationNotice(null)
    navigationSequence.current += 1
    pendingKeyboardReveal.current = null
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    capturedInspectorOrigin.current = { taskId, element: activeElement, scrollY: window.scrollY, view: stateViewRef.current }
    // Cold selection opens the clean card. Full-editor details are an explicit
    // ⋯ action or the graph's 详情 affordance, never a plain node/row open.
    selectTask(taskId, { inspector: true, action: null })
  }, [selectTask])

  /** The graph's explicit 详情 request (打开所选任务详情). */
  const openTaskDetails = useCallback((taskId: string) => {
    setCreationNotice(null)
    navigationSequence.current += 1
    pendingKeyboardReveal.current = null
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    capturedInspectorOrigin.current = { taskId, element: activeElement, scrollY: window.scrollY, view: stateViewRef.current }
    selectTask(taskId, { inspector: true, action: 'details' })
  }, [selectTask])

  // A successful session undo can invalidate earlier 已创建/已删除 workspace
  // notices; keep the status area truthful instead of stacking stale claims.
  useEffect(() => {
    if (workbench.undoStatus?.kind !== 'success') return
    setCreationNotice(null)
    setDeletionNotice(null)
  }, [workbench.undoStatus])

  // Undoing a creation removes the selected task from the snapshot. Close the
  // now-empty inspector and clear ?selected= so no dead card or stale URL stays.
  useEffect(() => {
    if (workbench.undoStatus?.kind !== 'success') return
    const snapshot = workbench.snapshot
    if (!state.inspector || !state.selectedTask || !snapshot) return
    if (snapshot.tasks.some((task) => task.id === state.selectedTask)) return
    updateState((current) => ({
      ...current, selectedTask: null, inspector: false, activeAction: null,
    }), { replace: true })
  }, [state.inspector, state.selectedTask, updateState, workbench.snapshot, workbench.undoStatus])

  // Ctrl/Cmd+Z (no shift) undoes the most recent session changeset. Native text
  // undo always wins inside editable controls; no dirty-draft guard is needed.
  useEffect(() => {
    const handleUndoShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey
        || event.key.toLowerCase() !== 'z' || event.repeat || event.isComposing) return
      if (createRequest || deleteDialogOpen || templatePickerOpen) return
      if (!workbench.lastUndoable || isEditedTarget(event.target) || isMenuTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      void workbench.undoLast()
    }
    document.addEventListener('keydown', handleUndoShortcut, true)
    return () => document.removeEventListener('keydown', handleUndoShortcut, true)
  }, [createRequest, deleteDialogOpen, templatePickerOpen, workbench.lastUndoable, workbench.undoLast])

  // Ctrl/Cmd+Y (no shift, no Ctrl+Shift+Z alias) redoes the most recent undo.
  // Native text redo always wins inside editable controls.
  useEffect(() => {
    const handleRedoShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey
        || event.key.toLowerCase() !== 'y' || event.repeat || event.isComposing) return
      if (createRequest || deleteDialogOpen || templatePickerOpen) return
      if (!workbench.redoTarget || isEditedTarget(event.target) || isMenuTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      void workbench.redoLast()
    }
    document.addEventListener('keydown', handleRedoShortcut, true)
    return () => document.removeEventListener('keydown', handleRedoShortcut, true)
  }, [createRequest, deleteDialogOpen, templatePickerOpen, workbench.redoTarget, workbench.redoLast])

  useEffect(() => {
    const trackPrimaryFocus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return
      const target = event.target.closest<HTMLElement>('[data-primary-task]')
      const taskId = target?.dataset.primaryTask
      if (taskId) {
        keyboardTaskByView.current[state.view] = taskId
        if (pendingKeyboardReveal.current?.taskId !== taskId) {
          navigationSequence.current += 1
          pendingKeyboardReveal.current = null
        }
      } else {
        navigationSequence.current += 1
        pendingKeyboardReveal.current = null
      }
    }
    document.addEventListener('focusin', trackPrimaryFocus)
    return () => document.removeEventListener('focusin', trackPrimaryFocus)
  }, [state.view])

  useEffect(() => {
    const handleKeyboard = (event: KeyboardEvent) => {
      // The template picker is a modal in front of the workspace; global
      // shortcuts (including inspector-escape) must not see its keys.
      if (createRequest || deleteDialogOpen || templatePickerOpen) return
      // An open task menu owns Esc and the arrow keys; Esc closes the menu only.
      if (isMenuTarget(event.target)) return
      const command = resolveWorkspaceShortcut(event, {
        inspectorOpen: Boolean(state.inspector),
        activeAction: state.activeAction,
      })
      if (!command) return
      if (mobileInspectorOpen && ['switch-view', 'focus-search', 'move-focus'].includes(command.type)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (command.type === 'switch-view') {
        event.preventDefault()
        event.stopPropagation()
        if (command.view === state.view) {
          pendingKeyboardViewFocus.current = false
          return
        }
        pendingKeyboardViewFocus.current = true
        changeView(command.view)
        return
      }
      if (command.type === 'inspector-escape') {
        if (event.target instanceof Element && event.target.closest('.task-inspector')) return
        // Escape closes the innermost thing first: the inline progress editor
        // cancels itself, so the card behind it stays open.
        if (event.target instanceof Element && event.target.closest('.concise-progress-editor')) return
        const inspector = document.querySelector<HTMLElement>('.task-inspector')
        // An active action is dismissed by its OWN cancel control, not by any
        // entry button that carries the same action marker (the stage chip in
        // the card header can match too and would reopen/no-op the action).
        const control = state.activeAction
          ? inspector?.querySelector<HTMLButtonElement>(
            `.inspector-action-form .inspector-form-actions [data-inspector-action="${state.activeAction}"]`,
          )
          : inspector?.querySelector<HTMLButtonElement>('.inspector-close')
        if (!control) return
        event.preventDefault()
        event.stopPropagation()
        control.click()
        return
      }
      if (command.type === 'save-section') {
        // Ctrl+S sends what is still waiting; with nothing waiting it does nothing.
        event.preventDefault()
        event.stopPropagation()
        void workbench.flushAutoSave()
        return
      }
      if (command.type === 'focus-search') {
        const search = document.querySelector<HTMLInputElement>('.workspace-search input[type="search"]')
        if (!search) return
        event.preventDefault()
        event.stopPropagation()
        search.focus()
        search.select()
        return
      }
      if (command.type === 'move-focus') {
        const navigation = taskNavigation.current
        if (navigation && navigation.taskIds.length > 0) {
          const activeTaskId = activePrimaryTaskTarget()?.dataset.primaryTask
          const currentTaskId = keyboardTaskByView.current[state.view]
            ?? activeTaskId
            ?? state.selectedTask
          const currentIndex = currentTaskId ? navigation.taskIds.indexOf(currentTaskId) : -1
          const nextIndex = currentIndex >= 0
            ? activeTaskId
              ? command.direction === 'next'
                ? Math.min(navigation.taskIds.length - 1, currentIndex + 1)
                : Math.max(0, currentIndex - 1)
              : currentIndex
            : command.direction === 'next' ? 0 : navigation.taskIds.length - 1
          const taskId = navigation.taskIds[nextIndex]
          keyboardTaskByView.current[state.view] = taskId
          event.preventDefault()
          event.stopPropagation()
          const promise = focusRegisteredTask(taskId, true)
          pendingKeyboardReveal.current = {
            view: state.view,
            taskId,
            sequence: navigationSequence.current,
            promise,
          }
          void promise.then(() => {
            if (pendingKeyboardReveal.current?.promise === promise) pendingKeyboardReveal.current = null
          })
          return
        }
        const target = focusPrimaryTask(command.direction, {
          selectedTaskId: state.selectedTask,
          currentTaskId: keyboardTaskByView.current[state.view],
        })
        if (!target) return
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const pendingReveal = pendingKeyboardReveal.current?.view === state.view
        ? pendingKeyboardReveal.current
        : null
      const target = activePrimaryTaskTarget()
      const taskId = pendingReveal?.taskId ?? target?.dataset.primaryTask
      if (!taskId) return
      if (command.type !== 'open-inspector') return
      if (!pendingReveal && isNativeInteractiveTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      const runCommand = () => {
        openTask(taskId)
      }
      if (!pendingReveal) {
        runCommand()
        return
      }
      const { sequence, view, promise } = pendingReveal
      void promise.then((revealedTarget) => {
        if (!revealedTarget || sequence !== navigationSequence.current || stateViewRef.current !== view) return
        if (inspectorOpenRef.current || !taskNavigation.current?.taskIds.includes(taskId)) return
        runCommand()
      })
    }
    document.addEventListener('keydown', handleKeyboard, true)
    return () => document.removeEventListener('keydown', handleKeyboard, true)
  }, [changeView, createRequest, deleteDialogOpen, focusRegisteredTask, mobileInspectorOpen, openTask, state.activeAction, state.inspector, state.selectedTask, state.view, templatePickerOpen, workbench.flushAutoSave])

  useLayoutEffect(() => {
    if (createRequest || deleteDialogOpen || !workbench.snapshot || inspectorOpen) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const preserveScroll = !pendingKeyboardViewFocus.current
    const shouldRestoreFocus = pendingKeyboardViewFocus.current
      || !active
      || active === document.body
      || !active.isConnected
    if (!shouldRestoreFocus) return
    pendingKeyboardViewFocus.current = false
    if (state.view === 'history' || state.view === 'archive' || state.view === 'daily') {
      viewHeadingRef.current?.focus({ preventScroll: true })
      return
    }
    const navigation = taskNavigation.current
    if (navigation && navigation.taskIds.length > 0) {
      const currentTaskId = keyboardTaskByView.current[state.view] ?? state.selectedTask
      const taskId = currentTaskId && navigation.taskIds.includes(currentTaskId)
        ? currentTaskId
        : navigation.taskIds[0]
      void focusRegisteredTask(taskId, false, preserveScroll)
      return
    }
    focusPrimaryTask('next', {
      selectedTaskId: state.selectedTask,
      currentTaskId: keyboardTaskByView.current[state.view],
    })
  }, [state.view, workbench.snapshot, createRequest, deleteDialogOpen, inspectorOpen, state.selectedTask, focusRegisteredTask])

  const retry = () => { void workbench.refresh() }

  const renderView = () => {
    if (!workbench.snapshot) {
      return workbench.loading
        ? <StatusMessage kind="loading" />
        : <StatusMessage kind="load-error" detail={workbench.error ?? undefined} onRetry={retry} />
    }
    if (workbench.snapshot.tasks.length === 0) return <StatusMessage kind="empty" />
    if (state.view !== 'history' && state.view !== 'archive' && state.view !== 'daily' && visibleTasks.length === 0) {
      return <StatusMessage kind="no-results" onClearFilters={clearFilters} />
    }
    switch (state.view) {
      case 'workspace':
        return (
          <WorkspacePane
            snapshot={workbench.snapshot}
            visibleTaskIds={visibleTaskIds}
            selectedTaskId={state.selectedTask}
            onSelectTask={(taskId) => {
              if (taskId === state.selectedTask) selectTask(null)
              else selectTask(taskId, { inspector: true, action: null })
            }}
            onEditTask={openTask}
            onOpenDetails={openTaskDetails}
            onClearFilters={clearFilters}
            revealRequest={graphReveal ?? undefined}
            onRevealComplete={() => setGraphReveal(null)}
            onRegisterTaskNavigation={registerTaskNavigation}
            getNavigationSequence={getNavigationSequence}
            submitCommand={workbench.submitCommand}
            autoSave={workbench.autoSave}
            autoSaveStatus={workbench.autoSaveStatus}
            submitting={workbench.submitting}
          />
        )
      case 'gantt':
        return (
          <GanttView
            snapshot={workbench.snapshot}
            visibleTaskIds={visibleTaskIds}
            selectedTaskId={state.selectedTask ?? undefined}
            onEditTask={openTask}
            onRegisterTaskNavigation={registerTaskNavigation}
          />
        )
      case 'history':
        return (
          <HistoryPanel
            submitCommand={workbench.submitCommand}
            submitting={workbench.submitting}
            workspaceRevision={workbench.snapshot.revision}
          />
        )
      case 'archive':
        return (
          <ArchivePanel
            snapshot={workbench.snapshot}
            submitCommand={workbench.submitCommand}
            submitting={workbench.submitting}
          />
        )
      case 'daily':
        return (
          <DailyPanel
            snapshot={workbench.snapshot}
            workspaceRevision={workbench.snapshot.revision}
            onOpenTask={(taskId) => {
              changeView('workspace')
              openTask(taskId)
            }}
          />
        )
    }
  }

  return (
    <RelationPickProvider snapshot={workbench.snapshot}>
    <div className={`app-shell${inspectorOpen ? ' inspector-open' : ''}`}>
      <div className="workspace-background" inert={createRequest !== null || templatePickerOpen || mobileInspectorOpen || deleteDialogOpen ? true : undefined}>
        <AppHeader onRefresh={retry} />
        <div className="app-body">
        <WorkspaceNav onBeforeViewChange={captureCurrentViewScroll} />
        <main className="app-main">
          <div className="workspace-layout">
            <div className="workspace-primary">
              <div className="view-heading">
                <div>
                  <p className="view-kicker">当前工作区</p>
                  <h2 ref={viewHeadingRef} tabIndex={-1}>{activeView.label}</h2>
                </div>
                {workbench.snapshot && (
                  <div className="view-actions">
                    <TaskCreateButton
                      submitting={workbench.submitting}
                      onOpenPicker={() => setTemplatePickerOpen(true)}
                    />
                  </div>
                )}
              </div>

              {workbench.snapshot && <FilterBar tasks={workbench.snapshot.tasks} />}

              <div className="workspace-statuses">
                {(workbench.submitting || workbench.autoSaveSlow) && <StatusMessage kind="saving" />}
                {workbench.error && workbench.errorKind === 'command' && !inspectorOpen && (
                  <StatusMessage kind="save-error" detail={workbench.error} />
                )}
                {preferenceError && <StatusMessage kind="preference-save-error" detail={preferenceError} />}
                {!online && <StatusMessage kind="offline" />}
                {workbench.error && workbench.errorKind === 'read' && workbench.snapshot && (
                  <StatusMessage kind="stale" detail={workbench.error} onRetry={retry} />
                )}
                {deletionNotice && (
                  <div className="deletion-feedback" role="status">
                    <p>{deletionNotice}</p>
                    <button type="button" className="secondary-button" aria-label="关闭删除提示" onClick={() => setDeletionNotice(null)}>关闭</button>
                  </div>
                )}
                {workbench.undoStatus && !inspectorOpen && (
                  <div className={`undo-feedback undo-toast${workbench.undoStatus.kind === 'error' ? ' is-error' : ''}`} role={workbench.undoStatus.kind === 'error' ? 'alert' : 'status'}>
                    <p>{workbench.undoStatus.message}</p>
                    <button type="button" className="secondary-button" aria-label="关闭撤销提示" onClick={workbench.clearUndoStatus}>关闭</button>
                  </div>
                )}
                {creationNotice && (
                  <div className="creation-feedback" role="status">
                    <p>{creationNotice.hidden
                      ? '已创建，但当前搜索或筛选隐藏了它'
                      : `已创建“${creationNotice.title}”，已在任务工作台中定位`}</p>
                    <div className="creation-feedback-actions">
                      {creationNotice.hidden ? (
                        <>
                          <button type="button" className="secondary-button" onClick={() => {
                            const result = creationNotice.result
                            saveDependencyGraphScene({ mode: 'dependencies' })
                            requestGraphReveal(result.rootTaskId)
                            // Manual task.order no longer pulls a newly created
                            // root to the top. Remediation must still reveal and
                            // scroll to the real row when the filter is cleared.
                            creationRevealTaskId.current = result.rootTaskId
                            updateState((current) => ({
                              ...current,
                              search: '',
                              filter: { ...DEFAULT_FILTER_STATE },
                              appliedFilterId: null,
                              view: 'workspace',
                              selectedTask: result.rootTaskId,
                              // 清除筛选并查看 is the deferred 查看 half of
                              // 创建并查看: honor the same card promise (the ref
                              // is valid while this notice shows; a new submit
                              // clears the notice, and 追加步骤 keeps it false).
                              inspector: creationOpensCardRef.current,
                              activeAction: null,
                            }))
                            setCreationNotice(null)
                          }}>清除筛选并查看</button>
                          <button type="button" className="secondary-button" onClick={() => setCreationNotice(null)}>保留当前现场</button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="secondary-button" onClick={() => {
                            saveDependencyGraphScene({ mode: 'dependencies' })
                            const rootTaskId = creationNotice.result.rootTaskId
                            requestGraphReveal(rootTaskId)
                            updateState((current) => ({
                              ...current,
                              view: 'workspace',
                              selectedTask: creationNotice.result.rootTaskId,
                              inspector: false,
                              activeAction: null,
                            }))
                            setCreationNotice(null)
                          }}>在依赖总览中查看</button>
                          <button type="button" className="secondary-button" onClick={() => {
                            const root = workbench.snapshot?.tasks.find((task) => task.id === creationNotice.result.rootTaskId)
                            creationFromPicker.current = false
                            creationFocusTaskId.current = creationNotice.result.rootTaskId
                            setCreateRequest({
                              templateId: root?.templateId ?? 'simple',
                              preset: { parentId: creationNotice.result.rootTaskId },
                              appendToParentId: creationNotice.result.rootTaskId,
                            })
                            setCreationNotice(null)
                          }}>继续拆解</button>
                          <button type="button" className="secondary-button" onClick={() => {
                            updateState((current) => ({
                              ...current,
                              selectedTask: creationNotice.result.rootTaskId,
                              inspector: true,
                              activeAction: null,
                            }))
                            setCreationNotice(null)
                          }}>查看任务</button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="workspace-view" data-result-count={visibleTasks.length}>{renderView()}</div>
              <p className="snapshot-summary">
                当前快照版本：{workbench.snapshot?.revision ?? '无'}，共 {workbench.snapshot?.tasks.length ?? 0} 项任务
              </p>
            </div>
            {inspectorOpen && workbench.snapshot && state.selectedTask && (
              <TaskInspector
                key={state.selectedTask}
                task={selectedTask}
                snapshot={workbench.snapshot}
                activeAction={state.activeAction}
                submitCommand={workbench.submitCommand}
                autoSave={workbench.autoSave}
                autoSaveStatus={workbench.autoSaveStatus}
                submitting={workbench.submitting}
                commandError={workbench.errorKind === 'command' ? workbench.error : null}
                lastUndoable={workbench.lastUndoable}
                undoStatus={workbench.undoStatus}
                onUndo={() => { void workbench.undoLast() }}
                onActionChange={(action) => {
                  const expectedTaskId = state.selectedTask
                  const expectedAction = state.activeAction
                  updateState((current) => {
                    if (!current.inspector || current.selectedTask !== expectedTaskId
                      || current.activeAction !== expectedAction) return current
                    return { ...current, inspector: true, activeAction: action }
                  }, { replace: true })
                }}
                onClose={(reason) => {
                  skipInspectorFocusRestore.current = reason === 'click-away'
                  selectTask(null)
                }}
                obscured={createRequest !== null || deleteDialogOpen || templatePickerOpen}
                onSelectTask={(taskId) => selectTask(taskId, { inspector: true, action: null })}
                onRequestDelete={requestTaskDeletion}
                onShowHistory={() => {
                  captureCurrentViewScroll()
                  updateState((current) => ({
                    ...current, view: 'history', inspector: false, activeAction: null,
                  }), { guardSelection: true })
                }}
                onCreateRelated={createRelatedTask}
              />
            )}
          </div>
        </main>
        </div>
      </div>
      {deleteImpact && workbench.snapshot && (
        <DeleteTaskDialog
          key={`${deleteImpact.rootTaskId}:${workbench.snapshot.revision}`}
          impact={deleteImpact}
          workspaceRevision={workbench.snapshot.revision}
          submitting={workbench.submitting}
          error={deleteError}
          onConfirm={submitTaskDelete}
          onClose={closeTaskDeletion}
          onRestoreFocus={restoreDeletionFocus}
        />
      )}
      {templatePickerOpen && (
        <TemplatePickerDialog
          onCancel={() => setTemplatePickerOpen(false)}
          onRestoreFocus={restoreCreationFocus}
          onPick={(templateId) => {
            creationFromPicker.current = true
            setTemplatePickerOpen(false)
            creationFocusTaskId.current = null
            setCreationNotice(null)
            setCreateRequest({ templateId })
          }}
        />
      )}
      {createRequest && workbench.snapshot && (
        <GuidedCreateDialog
          snapshot={workbench.snapshot}
          templateId={createRequest.templateId}
          preset={createRequest.preset}
          appendToParentId={createRequest.appendToParentId}
          onSubmit={submitGuidedCreate}
          onClose={() => {
            creationFromPicker.current = false
            setCreateRequest(null)
          }}
          onRestoreFocus={creationFromPicker.current ? restorePickerCreationFocus : restoreCreationFocus}
        />
      )}
    </div>
    </RelationPickProvider>
  )
}

export interface AppProps {
  storage?: Storage | null
}

export default function App({ storage }: AppProps = {}) {
  return (
    <WorkspaceProvider storage={storage}>
      <WorkspaceApp />
    </WorkspaceProvider>
  )
}
