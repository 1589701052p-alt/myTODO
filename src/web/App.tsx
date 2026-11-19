import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppHeader } from './components/AppHeader'
import { FilterBar } from './components/FilterBar'
import { StatusMessage } from './components/StatusMessage'
import { TaskCreateButton } from './components/TaskCreateButton'
import { HistoryPanel } from './components/HistoryPanel'
import { TaskInspector } from './components/inspector/TaskInspector'
import { WORKSPACE_NAV_ITEMS, WorkspaceNav } from './components/WorkspaceNav'
import { useWorkbench } from './useWorkbench'
import { AgendaView } from './views/AgendaView'
import { BoardView } from './views/BoardView'
import { GanttView } from './views/GanttView'
import { TaskMapView } from './views/TaskMapView'
import { WorkspaceProvider, useWorkspace } from './workspace/WorkspaceContext'
import { applyTaskFilter } from './workspace/filter-tasks'
import { DEFAULT_FILTER_STATE } from './workspace/types'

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
    registerSelectionGuard,
  } = useWorkspace()
  const online = useOnlineStatus()
  const scrollPositions = useRef<Partial<Record<string, number>>>({})
  const inspectorOrigin = useRef<InspectorOrigin | null>(null)
  const capturedInspectorOrigin = useRef<InspectorOrigin | null>(null)
  const wasInspectorOpen = useRef(false)
  const activeView = WORKSPACE_NAV_ITEMS.find((view) => view.id === state.view) ?? WORKSPACE_NAV_ITEMS[0]
  const selectedTask = state.inspector && state.selectedTask && workbench.snapshot
    ? workbench.snapshot.tasks.find((task) => task.id === state.selectedTask) ?? null
    : null
  const inspectorOpen = Boolean(state.inspector && state.selectedTask && workbench.snapshot)

  useEffect(() => {
    const captureOrigin = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return
      const row = event.target.closest<HTMLElement>('.execution-row')
      if (!row?.dataset.taskId) return
      capturedInspectorOrigin.current = {
        taskId: row.dataset.taskId,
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
    const savedPosition = scrollPositions.current[state.view] ?? 0
    if (savedPosition > 0 && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: savedPosition, behavior: 'auto' })
    } else {
      document.documentElement.scrollTop = 0
      document.body.scrollTop = 0
    }
    return () => {
      scrollPositions.current[state.view] = window.scrollY
    }
  }, [state.view])

  useLayoutEffect(() => {
    if (inspectorOpen && !wasInspectorOpen.current) {
      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const captured = capturedInspectorOrigin.current?.taskId === state.selectedTask
        ? capturedInspectorOrigin.current
        : null
      capturedInspectorOrigin.current = null
      inspectorOrigin.current = {
        taskId: state.selectedTask ?? '',
        element: captured?.element ?? (activeElement?.closest('.execution-row') ? activeElement : null),
        scrollY: captured?.scrollY ?? window.scrollY,
      }
    }
    if (!inspectorOpen && wasInspectorOpen.current) {
      const origin = inspectorOrigin.current
      inspectorOrigin.current = null
      if (origin) {
        const connectedElement = origin.element?.isConnected ? origin.element : null
        const row = connectedElement?.closest<HTMLElement>('.execution-row')
          ?? Array.from(document.querySelectorAll<HTMLElement>('.execution-row'))
            .find((candidate) => candidate.dataset.taskId === origin.taskId)
          ?? null
        const disclosure = row?.closest<HTMLDetailsElement>('details')
        if (disclosure && !disclosure.open) disclosure.open = true
        if (typeof window.scrollTo === 'function') {
          window.scrollTo({ top: origin.scrollY, behavior: 'auto' })
        }
        if (connectedElement) connectedElement.focus({ preventScroll: true })
        else if (row) {
          row.focus({ preventScroll: true })
          if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
      }
    }
    wasInspectorOpen.current = inspectorOpen
  }, [inspectorOpen, state.selectedTask])

  const visibleTasks = useMemo(() => {
    if (!workbench.snapshot) return []
    const now = new Date()
    return applyTaskFilter(workbench.snapshot, state, now)
  }, [workbench.snapshot, state.search, state.filter])

  const visibleSnapshot = useMemo(() => {
    if (!workbench.snapshot) return null
    return { ...workbench.snapshot, tasks: visibleTasks }
  }, [workbench.snapshot, visibleTasks])

  const visibleTaskIds = useMemo(() => new Set(visibleTasks.map((task) => task.id)), [visibleTasks])
  const mapFilterActive = state.search.trim().length > 0
    || state.appliedFilterId !== null
    || JSON.stringify(state.filter) !== JSON.stringify(DEFAULT_FILTER_STATE)

  const openTask = useCallback((taskId: string) => {
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    capturedInspectorOrigin.current = { taskId, element: activeElement, scrollY: window.scrollY }
    selectTask(taskId, { inspector: true, action: 'details' })
  }, [selectTask])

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
    if (!visibleSnapshot) return null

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
        return <GanttView snapshot={visibleSnapshot} onEditTask={openTask} />
      case 'history':
        return (
          <HistoryPanel
            submitCommand={workbench.submitCommand}
            submitting={workbench.submitting}
            workspaceRevision={workbench.snapshot.revision}
          />
        )
      case 'execution':
        return <AgendaView snapshot={workbench.snapshot} visibleTaskIds={visibleTaskIds} />
    }
  }

  return (
    <div className={`app-shell${state.view === 'execution' ? ' execution-shell' : ''}${inspectorOpen ? ' inspector-open' : ''}`}>
      <AppHeader onRefresh={retry} />
      <div className="app-body">
        <WorkspaceNav />
        <main className="app-main">
          <div className={`workspace-layout${inspectorOpen ? ' has-inspector' : ''}`}>
            <div className="workspace-primary">
              <div className="view-heading">
                <div>
                  <p className="view-kicker">当前工作区</p>
                  <h2>{activeView.label}</h2>
                </div>
                {workbench.snapshot && (
                  <div className="view-actions">
                    <TaskCreateButton submitCommand={workbench.submitCommand} submitting={workbench.submitting} />
                  </div>
                )}
              </div>

              {workbench.snapshot && <FilterBar tasks={workbench.snapshot.tasks} />}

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

              <div className="workspace-view">{renderView()}</div>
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
                onSelectTask={(taskId) => selectTask(taskId, { inspector: true, action: null })}
                onShowHistory={() => updateState((current) => ({
                  ...current, view: 'history', inspector: false, activeAction: null,
                }), { guardSelection: true })}
              />
            )}
          </div>
        </main>
      </div>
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
