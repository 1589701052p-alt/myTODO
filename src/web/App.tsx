import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppHeader } from './components/AppHeader'
import { FilterBar } from './components/FilterBar'
import { StatusMessage } from './components/StatusMessage'
import { TaskCreateButton } from './components/TaskCreateButton'
import { TaskEditor } from './components/TaskEditor'
import { HistoryPanel } from './components/HistoryPanel'
import { WORKSPACE_NAV_ITEMS, WorkspaceNav } from './components/WorkspaceNav'
import { useWorkbench } from './useWorkbench'
import { AgendaView } from './views/AgendaView'
import { BoardView } from './views/BoardView'
import { GanttView } from './views/GanttView'
import { TaskMapView } from './views/TaskMapView'
import { WorkspaceProvider, useWorkspace } from './workspace/WorkspaceContext'
import { applyTaskFilter } from './workspace/filter-tasks'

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

function WorkspaceApp() {
  const workbench = useWorkbench()
  const {
    state,
    preferenceError,
    selectTask,
    closeInspector,
    clearFilters,
  } = useWorkspace()
  const online = useOnlineStatus()
  const scrollPositions = useRef<Partial<Record<string, number>>>({})
  const activeView = WORKSPACE_NAV_ITEMS.find((view) => view.id === state.view) ?? WORKSPACE_NAV_ITEMS[0]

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

  const openTask = useCallback((taskId: string) => {
    selectTask(taskId, { inspector: true, action: 'details' })
  }, [selectTask])

  const editingTask = state.inspector && state.selectedTask
    ? workbench.snapshot?.tasks.find((task) => task.id === state.selectedTask) ?? null
    : null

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
            snapshot={visibleSnapshot}
            submitCommand={workbench.submitCommand}
            submitting={workbench.submitting}
            onEditTask={openTask}
          />
        )
      case 'map':
        return <TaskMapView snapshot={visibleSnapshot} onEditTask={openTask} />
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
    <div className={`app-shell${state.view === 'execution' ? ' execution-shell' : ''}`}>
      <AppHeader onRefresh={retry} />
      <div className="app-body">
        <WorkspaceNav />
        <main className="app-main">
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
            {workbench.error && workbench.errorKind === 'command' && (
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

          {editingTask && (
            <TaskEditor
              key={editingTask.id}
              task={editingTask}
              submitCommand={workbench.submitCommand}
              submitting={workbench.submitting}
              onSaved={closeInspector}
              onCancel={closeInspector}
            />
          )}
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
