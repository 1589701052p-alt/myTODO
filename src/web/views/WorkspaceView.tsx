import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Operation } from '../../shared/commands'
import type { AutoSaveItem, AutoSaveStatus } from '../auto-save-queue'
import type { WorkspaceSnapshot } from '../../shared/model'
import { ConciseList } from '../components/ConciseList'
import { DependencyGraph, type DependencyGraphTraceMode } from '../components/board/DependencyGraph'
import { useGraphHidden } from '../components/board/use-graph-hidden'
import {
  buildDependencyGraph,
  traceDependencyGraph,
  type DependencyGraphModel,
  type DependencyGraphTrace,
} from '../view-models/dependency-graph'
import {
  afterVirtualMount,
  type LogicalTaskNavigation,
  type RegisterTaskNavigation,
} from '../workspace/task-navigation'
import { useWorkspace } from '../workspace/WorkspaceContext'

const EMPTY_TRACE: DependencyGraphTrace = {
  upstream: new Set<string>(),
  downstream: new Set<string>(),
  related: new Set<string>(),
}

export interface WorkspaceViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  selectedTaskId?: string | null
  onSelectTask?: (taskId: string) => void
  onEditTask?: (taskId: string) => void
  /** Explicit 详情 request from the graph; plain node/row selections stay cold. */
  onOpenDetails?: (taskId: string) => void
  onClearFilters?: () => void
  revealRequest?: { taskId: string; nonce: number }
  onRevealComplete?: () => void
  onRegisterTaskNavigation?: RegisterTaskNavigation
  getNavigationSequence?: () => number
  submitCommand?: (operations: Operation[], reason?: string) => Promise<boolean>
  /** The rows' inline progress numbers are queued here on every keystroke. */
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
  submitting?: boolean
}

function isParentTask(snapshot: WorkspaceSnapshot, taskId: string): boolean {
  return snapshot.tasks.some((task) => task.parentId === taskId)
}

function descendantIds(snapshot: WorkspaceSnapshot, parentId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const task of snapshot.tasks) {
    if (!task.parentId) continue
    childrenByParent.set(task.parentId, [...(childrenByParent.get(task.parentId) ?? []), task.id])
  }
  const all = new Set<string>()
  const pending = [...(childrenByParent.get(parentId) ?? [])]
  while (pending.length > 0) {
    const taskId = pending.pop()!
    if (all.has(taskId)) continue
    all.add(taskId)
    pending.push(...(childrenByParent.get(taskId) ?? []))
  }
  return all
}

function descendantLeafIds(snapshot: WorkspaceSnapshot, parentId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>()
  for (const task of snapshot.tasks) {
    if (!task.parentId) continue
    childrenByParent.set(task.parentId, [...(childrenByParent.get(task.parentId) ?? []), task.id])
  }
  const leaves = new Set<string>()
  const visited = new Set<string>()
  const pending = [...(childrenByParent.get(parentId) ?? [])]
  while (pending.length > 0) {
    const taskId = pending.pop()!
    if (visited.has(taskId)) continue
    visited.add(taskId)
    const children = childrenByParent.get(taskId) ?? []
    if (children.length === 0) leaves.add(taskId)
    else pending.push(...children)
  }
  return leaves
}

function intersectTaskIds(left: ReadonlySet<string>, right: ReadonlySet<string>): Set<string> {
  const result = new Set<string>()
  for (const taskId of left) {
    if (right.has(taskId)) result.add(taskId)
  }
  return result
}

function directTraceModel(model: DependencyGraphModel, selectedTaskId: string): DependencyGraphModel {
  return {
    ...model,
    edges: model.edges.filter((edge) => {
      const touchesSelected = edge.fromTaskId === selectedTaskId || edge.toTaskId === selectedTaskId
      if (!touchesSelected) return false
      return edge.kind === 'related' || edge.source === 'human-report'
    }),
  }
}

export function WorkspaceView({
  snapshot,
  visibleTaskIds,
  selectedTaskId,
  onSelectTask,
  onEditTask,
  onOpenDetails,
  onClearFilters,
  revealRequest,
  onRevealComplete,
  onRegisterTaskNavigation,
  getNavigationSequence,
  submitCommand,
  autoSave,
  autoSaveStatus,
  submitting,
}: WorkspaceViewProps) {
  const { state, selectTask } = useWorkspace()
  const selectedId = selectedTaskId !== undefined ? selectedTaskId : state.selectedTask
  const graphHidden = useGraphHidden(snapshot.tasks)
  const [relatedOnly, setRelatedOnly] = useState(false)
  const [traceMode, setTraceMode] = useState<DependencyGraphTraceMode>('all')
  const [goalTaskId, setGoalTaskId] = useState<string | null>(null)
  const navigationRef = useRef<LogicalTaskNavigation | null>(null)

  const baseTaskIds = useMemo(
    () => visibleTaskIds
      ? new Set(visibleTaskIds)
      : new Set(snapshot.tasks.map((task) => task.id)),
    [snapshot.tasks, visibleTaskIds],
  )
  const model = useMemo(
    () => buildDependencyGraph(snapshot, baseTaskIds, graphHidden.excluded),
    [baseTaskIds, graphHidden.excluded, snapshot],
  )
  const traceModel = useMemo(
    () => traceMode === 'all' || !selectedId ? model : directTraceModel(model, selectedId),
    [model, selectedId, traceMode],
  )
  const trace = useMemo(
    () => selectedId ? traceDependencyGraph(traceModel, selectedId) : EMPTY_TRACE,
    [selectedId, traceModel],
  )
  // Goal focus follows the shared selection so external navigation cannot leave a stale scope.
  const effectiveGoalTaskId = goalTaskId && goalTaskId === selectedId ? goalTaskId : null
  const goalLeafIds = useMemo(
    () => effectiveGoalTaskId ? descendantLeafIds(snapshot, effectiveGoalTaskId) : null,
    [effectiveGoalTaskId, snapshot],
  )
  // Goal focus keeps the parent goal itself in the list so its steps can nest
  // beneath it; leaf-only highlighting still marks the executable work items.
  const goalScopeIds = useMemo(
    () => effectiveGoalTaskId
      ? new Set([effectiveGoalTaskId, ...descendantIds(snapshot, effectiveGoalTaskId)])
      : null,
    [effectiveGoalTaskId, snapshot],
  )
  const neighborhoodIds = useMemo(() => {
    if (!selectedId) return null
    return new Set([
      selectedId,
      ...trace.upstream,
      ...trace.downstream,
      ...trace.related,
    ])
  }, [selectedId, trace])
  const listTaskIds = useMemo(() => {
    if (goalScopeIds) return intersectTaskIds(baseTaskIds, goalScopeIds)
    if (relatedOnly && neighborhoodIds) return intersectTaskIds(baseTaskIds, neighborhoodIds)
    return baseTaskIds
  }, [baseTaskIds, goalScopeIds, neighborhoodIds, relatedOnly])

  const registerNavigation = useCallback((navigation: LogicalTaskNavigation | null) => {
    navigationRef.current = navigation
    onRegisterTaskNavigation?.(navigation)
  }, [onRegisterTaskNavigation])

  const revealListRow = useCallback((taskId: string) => {
    const navigation = navigationRef.current
    // A row hidden under collapsed parents is expanded right away: a later focus
    // move (the task card opening) must not cancel the expansion.
    if (navigation && !navigation.taskIds.includes(taskId)) navigation.expandTask?.(taskId)
    const sequence = getNavigationSequence?.()
    void afterVirtualMount().then(async () => {
      if (sequence !== getNavigationSequence?.()) return
      const current = navigationRef.current
      if (!current?.taskIds.includes(taskId)) return
      const row = await current.revealTask(taskId)
      if (sequence !== getNavigationSequence?.() || !row?.isConnected) return
      row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    })
  }, [getNavigationSequence])

  const deselectNode = useCallback(() => selectTask(null), [selectTask])

  const selectNode = useCallback((taskId: string) => {
    if (onSelectTask) onSelectTask(taskId)
    else selectTask(taskId, { inspector: true, action: null })
  }, [onSelectTask, selectTask])

  const openNode = useCallback((taskId: string) => {
    if (onEditTask) onEditTask(taskId)
    else selectTask(taskId, { inspector: true, action: null })
  }, [onEditTask, selectTask])

  /** Only the explicit 详情 affordance selects with action: 'details'. */
  const openDetails = useCallback((taskId: string) => {
    if (onOpenDetails) onOpenDetails(taskId)
    else if (onEditTask) onEditTask(taskId)
    else selectTask(taskId, { inspector: true, action: 'details' })
  }, [onOpenDetails, onEditTask, selectTask])

  const handleGraphSelect = useCallback((taskId: string) => {
    if (isParentTask(snapshot, taskId)) {
      setGoalTaskId(taskId)
      selectNode(taskId)
      openNode(taskId)
      return
    }
    setGoalTaskId(null)
    selectNode(taskId)
    revealListRow(taskId)
  }, [openNode, revealListRow, selectNode, snapshot])

  const handleListSelect = useCallback(() => setGoalTaskId(null), [])
  const handleRelatedOnlyChange = useCallback((next: boolean) => setRelatedOnly(next), [])
  const handleTraceModeChange = useCallback((next: DependencyGraphTraceMode) => setTraceMode(next), [])

  // A reveal request for a hidden task unhides it first; the graph re-reveals
  // it once the rebuilt model contains it.
  const { hiddenKind, unhide } = graphHidden
  useEffect(() => {
    const taskId = revealRequest?.taskId
    if (taskId && hiddenKind(taskId)) unhide(taskId)
  }, [hiddenKind, revealRequest, unhide])

  const graphHiddenProps = useMemo(() => ({
    hideCompleted: graphHidden.hideCompleted,
    selectedHidden: selectedId ? graphHidden.hiddenKind(selectedId) : null,
    onHideTask: graphHidden.hide,
    onUnhideTask: graphHidden.unhide,
    onHideCompletedChange: graphHidden.setHideCompleted,
  }), [graphHidden, selectedId])

  return (
    <section className="workspace-view-layout" aria-label="任务工作台">
      <section className="workspace-graph view-panel" aria-label="工作台依赖图">
        <DependencyGraph
          model={model}
          tasks={snapshot.tasks}
          selectedTaskId={selectedId}
          onSelectTask={handleGraphSelect}
          onDeselectTask={deselectNode}
          onEditTask={openNode}
          onOpenDetails={openDetails}
          onClearFilters={onClearFilters}
          revealRequest={revealRequest}
          onRevealComplete={onRevealComplete}
          traceMode={traceMode}
          onTraceModeChange={handleTraceModeChange}
          hidden={graphHiddenProps}
        />
      </section>
      <section
        className={`workspace-list view-panel${effectiveGoalTaskId ? ' is-goal-focused' : ''}`}
        aria-label="工作台清单"
        data-goal-task-id={effectiveGoalTaskId ?? undefined}
      >
        <ConciseList
          snapshot={snapshot}
          visibleTaskIds={listTaskIds}
          selectedTaskId={selectedId}
          onSelectTask={handleListSelect}
          relatedOnly={relatedOnly}
          onRelatedOnlyChange={handleRelatedOnlyChange}
          onRegisterTaskNavigation={registerNavigation}
          trace={trace}
          highlightedTaskIds={goalLeafIds ?? undefined}
          hiddenInGraphTaskIds={graphHidden.explicit}
          onUnhideInGraph={graphHidden.unhide}
          submitCommand={submitCommand}
          autoSave={autoSave}
          autoSaveStatus={autoSaveStatus}
          submitting={submitting}
        />
      </section>
    </section>
  )
}
