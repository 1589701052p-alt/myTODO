import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppHeader } from './components/AppHeader'
import { FilterBar } from './components/FilterBar'
import { StatusMessage } from './components/StatusMessage'
import { TaskCreateButton } from './components/TaskCreateButton'
import { HistoryPanel } from './components/HistoryPanel'
import { CompareTray } from './components/CompareTray'
import { ComparisonView } from './components/ComparisonView'
import { TaskInspector } from './components/inspector/TaskInspector'
import { WORKSPACE_NAV_ITEMS, WorkspaceNav } from './components/WorkspaceNav'
import { useWorkbench } from './useWorkbench'
import { AgendaView } from './views/AgendaView'
import { BoardView } from './views/BoardView'
import { GanttView } from './views/GanttView'
import { TaskMapView } from './views/TaskMapView'
import { WorkspaceProvider, useWorkspace } from './workspace/WorkspaceContext'
import { applyTaskFilter } from './workspace/filter-tasks'
import { DEFAULT_FILTER_STATE, type WorkspaceView } from './workspace/types'
import {
  activePrimaryTaskTarget,
  focusPrimaryTask,
  getPrimaryTaskTargets,
  isNativeInteractiveTarget,
  resolveWorkspaceShortcut,
} from './workspace/keyboard'
import { afterVirtualMount, type LogicalTaskNavigation } from './workspace/task-navigation'
import { useMediaQuery } from './workspace/use-media-query'
import {
  captureViewScroll,
  loadScrollMemory,
  restoreViewScroll,
  saveScrollMemory,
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

function WorkspaceApp() {
  const workbench = useWorkbench()
  const {
    state,
    preferences,
    preferenceError,
    selectTask,
    closeInspector,
    clearFilters,
    updateState,
    setView,
    toggleCompareTask,
    registerSelectionGuard,
  } = useWorkspace()
  const online = useOnlineStatus()
  const [comparisonOpen, setComparisonOpen] = useState(false)
  const comparisonInvoker = useRef<HTMLElement | null>(null)
  const wasComparisonOpen = useRef(false)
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
  const activeView = WORKSPACE_NAV_ITEMS.find((view) => view.id === state.view) ?? WORKSPACE_NAV_ITEMS[0]
  const selectedTask = state.inspector && state.selectedTask && workbench.snapshot
    ? workbench.snapshot.tasks.find((task) => task.id === state.selectedTask) ?? null
    : null
  const inspectorOpen = Boolean(state.inspector && state.selectedTask && workbench.snapshot)
  const mobileViewport = useMediaQuery('(max-width: 800px)')
  const mobileInspectorOpen = inspectorOpen && mobileViewport
  const inspectorOpenRef = useRef(false)
  inspectorOpenRef.current = inspectorOpen
  const snapshotReady = workbench.snapshot !== null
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
  const focusRegisteredTask = useCallback(async (taskId: string, immediate = false, preserveScroll = false): Promise<HTMLElement | null> => {
    const navigation = taskNavigation.current
    if (!navigation || !navigation.taskIds.includes(taskId)) return null
    const sequence = ++navigationSequence.current
    keyboardTaskByView.current[stateViewRef.current] = taskId
    if (preserveScroll) {
      await afterVirtualMount()
      if (sequence !== navigationSequence.current || inspectorOpenRef.current) return null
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
    const restored = restoreViewScroll(memory, state.view)
    restoringScene.current = restored
    let frame: number | null = null
    const cancelPendingRestore = () => {
      restoringScene.current = false
      if (frame !== null && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
      frame = null
    }
    if (restored && typeof window.requestAnimationFrame === 'function') {
      frame = window.requestAnimationFrame(() => {
        frame = null
        restoreViewScroll(memory, state.view)
        restoringScene.current = false
      })
    } else {
      restoringScene.current = false
    }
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
      if (restoringScene.current) return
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
      }
    }
    if (!inspectorOpen && wasInspectorOpen.current) {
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
        if (typeof window.scrollTo === 'function' && (origin.scrollY !== 0 || window.scrollY !== 0)) {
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

  const visibleTasks = useMemo(() => {
    if (!workbench.snapshot) return []
    const now = new Date()
    return applyTaskFilter(workbench.snapshot, state, now)
  }, [workbench.snapshot, state.search, state.filter])

  const visibleTaskIds = useMemo(() => new Set(visibleTasks.map((task) => task.id)), [visibleTasks])
  const mapFilterActive = state.search.trim().length > 0
    || state.appliedFilterId !== null
    || JSON.stringify(state.filter) !== JSON.stringify(DEFAULT_FILTER_STATE)

  const openTask = useCallback((taskId: string) => {
    navigationSequence.current += 1
    pendingKeyboardReveal.current = null
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    capturedInspectorOrigin.current = { taskId, element: activeElement, scrollY: window.scrollY }
    selectTask(taskId, { inspector: true, action: 'details' })
  }, [selectTask])

  const openComparison = useCallback(() => {
    comparisonInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setComparisonOpen(true)
  }, [])

  const closeComparison = useCallback(() => setComparisonOpen(false), [])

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
      const command = resolveWorkspaceShortcut(event, {
        comparisonOpen,
        inspectorOpen: Boolean(state.inspector),
        activeAction: state.activeAction,
      })
      if (!command) return
      if (mobileInspectorOpen && ['switch-view', 'focus-search', 'move-focus', 'toggle-compare'].includes(command.type)) {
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
      if (command.type === 'close-comparison') {
        event.preventDefault()
        event.stopPropagation()
        closeComparison()
        return
      }
      if (command.type === 'inspector-escape') {
        if (event.target instanceof Element && event.target.closest('.task-inspector')) return
        const inspector = document.querySelector<HTMLElement>('.task-inspector')
        const control = state.activeAction
          ? inspector?.querySelector<HTMLButtonElement>('.inspector-quick-actions button[aria-pressed="true"]')
          : inspector?.querySelector<HTMLButtonElement>('.inspector-close')
        if (!control) return
        event.preventDefault()
        event.stopPropagation()
        control.click()
        return
      }
      if (command.type === 'save-section') {
        const form = document.querySelector<HTMLFormElement>('.task-inspector form.inspector-action-form')
        if (!form) return
        event.preventDefault()
        event.stopPropagation()
        if (event.repeat) return
        const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
        if (typeof form.requestSubmit === 'function') form.requestSubmit(submit ?? undefined)
        else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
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
      if (command.type !== 'toggle-compare' && command.type !== 'open-inspector') return
      if (command.type === 'open-inspector' && !pendingReveal && isNativeInteractiveTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      const runCommand = () => {
        if (command.type === 'toggle-compare') toggleCompareTask(taskId)
        else openTask(taskId)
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
  }, [changeView, closeComparison, comparisonOpen, focusRegisteredTask, mobileInspectorOpen, openTask, state.activeAction, state.inspector, state.selectedTask, state.view, toggleCompareTask])

  useLayoutEffect(() => {
    if (!workbench.snapshot || (inspectorOpen && !comparisonOpen) || (!comparisonOpen && wasComparisonOpen.current)) return
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const preserveScroll = !pendingKeyboardViewFocus.current
    const shouldRestoreFocus = pendingKeyboardViewFocus.current
      || !active
      || active === document.body
      || !active.isConnected
    if (!shouldRestoreFocus) return
    pendingKeyboardViewFocus.current = false
    if (comparisonOpen) {
      document.querySelector<HTMLElement>('.comparison-close')?.focus({ preventScroll: true })
      return
    }
    if (state.view === 'history') {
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
  }, [state.view, workbench.snapshot, comparisonOpen, inspectorOpen, state.selectedTask, focusRegisteredTask])

  useEffect(() => {
    if (comparisonOpen && (state.compareSet.length < 2 || state.compareSet.length > 4)) {
      setComparisonOpen(false)
    }
  }, [comparisonOpen, state.compareSet.length])

  useLayoutEffect(() => {
    if (comparisonOpen) {
      wasComparisonOpen.current = true
      return
    }
    if (!wasComparisonOpen.current) return
    wasComparisonOpen.current = false
    const invoker = comparisonInvoker.current
    comparisonInvoker.current = null
    focusWorkspaceDestination([
      invoker,
      document.querySelector<HTMLElement>('.comparison-open'),
      ...getPrimaryTaskTargets(),
      viewHeadingRef.current,
      ...navigationFocusTargets(),
    ])
  }, [comparisonOpen])

  const retry = () => { void workbench.refresh() }

  const renderView = () => {
    if (!workbench.snapshot) {
      return workbench.loading
        ? <StatusMessage kind="loading" />
        : <StatusMessage kind="load-error" detail={workbench.error ?? undefined} onRetry={retry} />
    }
    if (workbench.snapshot.tasks.length === 0) return <StatusMessage kind="empty" />
    if (state.view !== 'history' && visibleTasks.length === 0) {
      return <StatusMessage kind="no-results" onClearFilters={clearFilters} />
    }
    switch (state.view) {
      case 'board':
        return (
          <BoardView
            snapshot={workbench.snapshot}
            visibleTaskIds={visibleTaskIds}
            submitCommand={workbench.submitCommand}
            submitting={workbench.submitting}
            selectedTaskId={state.selectedTask ?? undefined}
            onEditTask={openTask}
          />
        )
      case 'map':
        return (
          <TaskMapView
            snapshot={workbench.snapshot}
            visibleTaskIds={visibleTaskIds}
            filterActive={mapFilterActive}
            selectedTaskId={state.selectedTask ?? undefined}
            currentGoalId={state.filter.goalId ?? undefined}
            focusedTaskIds={preferences.focusTaskIds}
            onEditTask={openTask}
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
      case 'execution':
        return <AgendaView snapshot={workbench.snapshot} visibleTaskIds={visibleTaskIds} showCompareTray={false} onRegisterTaskNavigation={registerTaskNavigation} getNavigationSequence={getNavigationSequence} />
    }
  }

  return (
    <div className={`app-shell${state.view === 'execution' ? ' execution-shell' : ''}${inspectorOpen ? ' inspector-open' : ''}`}>
      <div className="workspace-background" inert={comparisonOpen || mobileInspectorOpen ? true : undefined}>
        <AppHeader onRefresh={retry} />
        <div className="app-body">
        <WorkspaceNav onBeforeViewChange={captureCurrentViewScroll} />
        <main className="app-main">
          <div className={`workspace-layout${inspectorOpen ? ' has-inspector' : ''}`}>
            <div className="workspace-primary">
              <div className="view-heading">
                <div>
                  <p className="view-kicker">当前工作区</p>
                  <h2 ref={viewHeadingRef} tabIndex={-1}>{activeView.label}</h2>
                </div>
                {workbench.snapshot && (
                  <div className="view-actions">
                    <TaskCreateButton submitCommand={workbench.submitCommand} submitting={workbench.submitting} />
                  </div>
                )}
              </div>

              {workbench.snapshot && <FilterBar tasks={workbench.snapshot.tasks} />}
              {workbench.snapshot && (
                <CompareTray snapshot={workbench.snapshot} onOpenComparison={openComparison} comparisonOpen={comparisonOpen} />
              )}

              <div className="workspace-statuses">
                {workbench.submitting && <StatusMessage kind="saving" />}
                {workbench.error && workbench.errorKind === 'command' && !inspectorOpen && (
                  <StatusMessage kind="save-error" detail={workbench.error} />
                )}
                {preferenceError && <StatusMessage kind="preference-save-error" detail={preferenceError} />}
                {!online && <StatusMessage kind="offline" />}
                {workbench.error && workbench.errorKind === 'read' && workbench.snapshot && (
                  <StatusMessage kind="stale" detail={workbench.error} onRetry={retry} />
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
                submitting={workbench.submitting}
                commandError={workbench.errorKind === 'command' ? workbench.error : null}
                registerSelectionGuard={registerSelectionGuard}
                onActionChange={(action) => {
                  const expectedTaskId = state.selectedTask
                  const expectedAction = state.activeAction
                  updateState((current) => {
                    if (!current.inspector || current.selectedTask !== expectedTaskId
                      || current.activeAction !== expectedAction) return current
                    return { ...current, inspector: true, activeAction: action }
                  }, { replace: true })
                }}
                onClose={closeInspector}
                obscured={comparisonOpen}
                onSelectTask={(taskId) => selectTask(taskId, { inspector: true, action: null })}
                onShowHistory={() => {
                  captureCurrentViewScroll()
                  updateState((current) => ({
                    ...current, view: 'history', inspector: false, activeAction: null,
                  }), { guardSelection: true })
                }}
              />
            )}
          </div>
        </main>
        </div>
      </div>
      {comparisonOpen && workbench.snapshot && (
        <ComparisonView snapshot={workbench.snapshot} taskIds={state.compareSet} onClose={closeComparison} />
      )}
    </div>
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
