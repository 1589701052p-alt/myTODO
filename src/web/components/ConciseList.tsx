import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Operation } from '../../shared/commands'
import type { AutoSaveItem, AutoSaveStatus } from '../auto-save-queue'
import type { WorkspaceSnapshot } from '../../shared/model'
import { VirtualTaskList, type VirtualTaskListHandle } from './VirtualTaskList'
import {
  buildExecutionRows,
  classifyExecutionRow,
  nestExecutionRows,
  type ExecutionRowData,
} from '../view-models/execution-row'
import { buildListReorderOperations } from '../view-models/list-order'
import { foldExecutionRows, hiddenAncestors } from '../view-models/execution-fold'
import type { DependencyGraphTrace } from '../view-models/dependency-graph'
import { getSnapshotPerformanceSelectors } from '../view-models/performance-selectors'
import { afterVirtualMount, type RegisterTaskNavigation } from '../workspace/task-navigation'
import { useMediaQuery } from '../workspace/use-media-query'
import { useWorkspace } from '../workspace/WorkspaceContext'

const NO_COLLAPSED_IDS: readonly string[] = []

const CHIPS = [
  { key: 'all', label: '全部' },
  { key: 'attention', label: '需要处理' },
  { key: 'ready', label: '可推进' },
  { key: 'waiting', label: '等待' },
] as const

type ChipKey = typeof CHIPS[number]['key']

function matchesChip(row: ExecutionRowData, chip: ChipKey): boolean {
  if (chip === 'all') return true
  if (row.availability.status === 'inactive') return chip === 'waiting'
  const group = classifyExecutionRow(row)
  // Blocked tasks and overdue waiting/dates already set row.intervention;
  // a missing next action is only an optional field hint.
  if (chip === 'attention') return group === 'intervention'
  if (chip === 'ready') return group === 'ready'
  return group === 'waitingBlocked' || group === 'future'
}

export interface ConciseListProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  selectedTaskId?: string | null
  /** Notification after a row selects a task; Task 3 uses it for graph linkage. */
  onSelectTask?: (taskId: string) => void
  onRegisterTaskNavigation?: RegisterTaskNavigation
  /** Task 3 owns the neighborhood filter; this placeholder only exposes the toggle state. */
  relatedOnly?: boolean
  onRelatedOnlyChange?: (relatedOnly: boolean) => void
  /** Shared graph trace and goal-focus row highlighting. */
  trace?: DependencyGraphTrace
  highlightedTaskIds?: ReadonlySet<string>
  /** Existing command pipeline; drag/keyboard reorder submits task.move operations. */
  submitCommand?: (operations: Operation[], reason?: string) => Promise<boolean>
  /** The rows' inline progress numbers are queued here on every keystroke. */
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
  /** Tasks hidden in the dependency graph; their rows offer the way back. */
  hiddenInGraphTaskIds?: ReadonlySet<string>
  onUnhideInGraph?: (taskId: string) => void
  submitting?: boolean
}

export function ConciseList({
  snapshot,
  visibleTaskIds,
  selectedTaskId,
  onSelectTask,
  onRegisterTaskNavigation,
  relatedOnly = false,
  onRelatedOnlyChange,
  trace,
  highlightedTaskIds,
  submitCommand,
  autoSave,
  autoSaveStatus,
  hiddenInGraphTaskIds,
  onUnhideInGraph,
  submitting = false,
}: ConciseListProps) {
  const { state, preferences, setTaskCollapsed, setCollapsedTaskIds } = useWorkspace()
  const viewRef = useRef<HTMLElement>(null)
  const listRef = useRef<VirtualTaskListHandle | null>(null)
  const [chip, setChip] = useState<ChipKey>('all')
  const [reorderError, setReorderError] = useState<string | null>(null)
  const draggingTaskId = useRef<string | null>(null)
  const resolvedSelectedId = selectedTaskId !== undefined ? selectedTaskId : state.selectedTask
  const rowSelection = selectedTaskId === undefined
    ? undefined
    : resolvedSelectedId === null
      ? false
      : resolvedSelectedId

  const selectors = useMemo(() => getSnapshotPerformanceSelectors(snapshot), [snapshot])
  const rows = useMemo(() => {
    const now = new Date()
    return buildExecutionRows(snapshot, selectors, visibleTaskIds, now)
  }, [snapshot, selectors, visibleTaskIds])
  // Manual task.order is the primary root order; attention stays in band
  // badges, row highlights and the chips below, never in row positioning.
  const nestedRows = useMemo(
    () => nestExecutionRows(rows.filter((row) => matchesChip(row, chip))),
    [rows, chip],
  )
  // Phone / tablet widths show no fold controls (see styles.css), so nothing may
  // be folded there: rows hidden without a control to bring them back are lost.
  const compact = useMediaQuery('(max-width: 800px)')
  const collapsedTaskIds = compact ? NO_COLLAPSED_IDS : preferences.collapsedTaskIds
  /** Collapsed parents hide their displayed descendants; every other row is unchanged. */
  const displayRows = useMemo(
    () => foldExecutionRows(nestedRows, collapsedTaskIds),
    [collapsedTaskIds, nestedRows],
  )
  const logicalTaskIds = useMemo(
    () => displayRows.map((row) => row.item.task.id),
    [displayRows],
  )
  const logicalTaskIdsRef = useRef(logicalTaskIds)
  logicalTaskIdsRef.current = logicalTaskIds
  /** Every task that has children somewhere in the workspace, for 全部折叠. */
  const parentTaskIds = useMemo(() => {
    const ids = new Set<string>()
    for (const task of snapshot.tasks) if (task.parentId) ids.add(task.parentId)
    return [...ids]
  }, [snapshot.tasks])
  /** Visible siblings per domain parent: keyboard nudges follow displayRows. */
  const siblingIdsByParent = useMemo(() => {
    const groups = new Map<string | null, string[]>()
    for (const row of displayRows) {
      const parentId = row.item.task.parentId
      groups.set(parentId, [...(groups.get(parentId) ?? []), row.item.task.id])
    }
    return groups
  }, [displayRows])

  /** In the list but hidden under collapsed parents: expand them (remembered). */
  const expandTask = useCallback((taskId: string): boolean => {
    const hiding = hiddenAncestors(nestedRows, collapsedTaskIds, taskId)
    if (hiding === null) return false
    if (hiding.length > 0) {
      setCollapsedTaskIds(collapsedTaskIds.filter((id) => !hiding.includes(id)))
    }
    return true
  }, [collapsedTaskIds, nestedRows, setCollapsedTaskIds])

  const revealTask = useCallback(async (taskId: string, isCurrent: () => boolean = () => true): Promise<HTMLElement | null> => {
    if (!logicalTaskIdsRef.current.includes(taskId)) {
      if (!expandTask(taskId)) return null
      // The expanded rows arrive with the next render; the ref always holds the latest list.
      for (let attempt = 0; attempt < 3 && !logicalTaskIdsRef.current.includes(taskId); attempt += 1) {
        await afterVirtualMount()
      }
    }
    if (!logicalTaskIdsRef.current.includes(taskId) || !isCurrent()) return null
    listRef.current?.scrollToTask(taskId)
    await afterVirtualMount()
    if (!isCurrent()) return null
    const findTarget = () => Array.from(viewRef.current?.querySelectorAll<HTMLElement>('.concise-row[data-primary-task]') ?? [])
      .find((candidate) => candidate.dataset.primaryTask === taskId) ?? null
    let target = findTarget()
    let retries = 0
    while (!target && retries < 3) {
      retries += 1
      await afterVirtualMount()
      if (!isCurrent()) return null
      target = findTarget()
    }
    return isCurrent() ? target : null
  }, [expandTask])

  useLayoutEffect(() => {
    if (!onRegisterTaskNavigation) return
    onRegisterTaskNavigation({ taskIds: logicalTaskIds, revealTask, expandTask })
    return () => onRegisterTaskNavigation(null)
  }, [expandTask, logicalTaskIds, onRegisterTaskNavigation, revealTask])

  const toggleCollapse = useCallback((taskId: string, collapsed: boolean) => {
    setTaskCollapsed(taskId, collapsed)
  }, [setTaskCollapsed])

  /** Tasks that were not in the previous snapshot; a new task must not hide under a collapsed parent. */
  const seenTaskIds = useRef(new Set(snapshot.tasks.map((task) => task.id)))
  useEffect(() => {
    const previous = seenTaskIds.current
    const added = snapshot.tasks.filter((task) => !previous.has(task.id)).map((task) => task.id)
    if (added.length === 0) return
    seenTaskIds.current = new Set(snapshot.tasks.map((task) => task.id))
    const hiding = new Set<string>()
    for (const taskId of added) {
      for (const ancestorId of hiddenAncestors(nestedRows, collapsedTaskIds, taskId) ?? []) {
        hiding.add(ancestorId)
      }
    }
    if (hiding.size > 0) setCollapsedTaskIds(collapsedTaskIds.filter((id) => !hiding.has(id)))
  }, [collapsedTaskIds, nestedRows, setCollapsedTaskIds, snapshot.tasks])

  /** No optimistic reorder: only a saved snapshot refreshes the list. */
  const moveRow = useCallback((fromTaskId: string, toTaskId: string) => {
    if (!submitCommand || submitting || fromTaskId === toTaskId) return
    const from = snapshot.tasks.find((task) => task.id === fromTaskId)
    if (!from) return
    const operations = buildListReorderOperations(snapshot, from.parentId ?? null, fromTaskId, toTaskId)
    // An invalid target (cross-parent reparent, unknown sibling) is a no-op.
    if (operations.length === 0) return
    setReorderError(null)
    void submitCommand(operations, '调整清单顺序').then((saved) => {
      if (!saved) setReorderError('顺序未保存，当前清单顺序已保留。请重试。')
    })
  }, [snapshot, submitCommand, submitting])

  const dropOnRow = useCallback((toTaskId: string) => {
    const fromTaskId = draggingTaskId.current
    draggingTaskId.current = null
    if (fromTaskId) moveRow(fromTaskId, toTaskId)
  }, [moveRow])

  const nudgeRow = useCallback((taskId: string, direction: -1 | 1) => {
    if (submitting || !submitCommand) return
    const parentId = snapshot.tasks.find((task) => task.id === taskId)?.parentId ?? null
    const siblings = siblingIdsByParent.get(parentId) ?? []
    const index = siblings.indexOf(taskId)
    const toTaskId = siblings[index + direction]
    if (index < 0 || !toTaskId) return
    moveRow(taskId, toTaskId)
  }, [moveRow, siblingIdsByParent, snapshot.tasks, submitCommand, submitting])

  return (
    <section
      ref={viewRef}
      className="view-panel concise-list"
      aria-label="简洁清单"
      data-logical-count={displayRows.length}
    >
      <div className="concise-chips" role="group" aria-label="清单筛选">
        {CHIPS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            className="concise-chip"
            aria-pressed={chip === key}
            onClick={() => setChip(key)}
          >
            {label}
          </button>
        ))}
        {onRelatedOnlyChange && (
          <label className="concise-related-toggle">
            <input
              type="checkbox"
              checked={relatedOnly}
              disabled={!resolvedSelectedId}
              onChange={(event) => onRelatedOnlyChange(event.currentTarget.checked)}
            />
            <span>只看所选上下游</span>
          </label>
        )}
        <div className="concise-fold-actions" role="group" aria-label="清单折叠">
          <button type="button" className="concise-fold-action" onClick={() => setCollapsedTaskIds(parentTaskIds)}>全部折叠</button>
          <button type="button" className="concise-fold-action" onClick={() => setCollapsedTaskIds([])}>全部展开</button>
        </div>
      </div>
      {reorderError && <p className="concise-reorder-error" role="alert">{reorderError}</p>}
      {displayRows.length > 0
        ? (
          <VirtualTaskList
            ref={listRef}
            rows={displayRows}
            label="简洁清单"
            onSelectTask={onSelectTask}
            selectedTaskId={rowSelection}
            trace={trace}
            highlightedTaskIds={highlightedTaskIds}
            longScene={displayRows.length > 24}
            onDropTask={dropOnRow}
            onDragStartTask={(taskId) => { draggingTaskId.current = taskId }}
            onDragEndTask={() => { draggingTaskId.current = null }}
            onNudgeTask={nudgeRow}
            onToggleCollapse={toggleCollapse}
            hiddenInGraphTaskIds={hiddenInGraphTaskIds}
            onUnhideInGraph={onUnhideInGraph}
            submitCommand={submitCommand}
            autoSave={autoSave}
            autoSaveStatus={autoSaveStatus}
            submitting={submitting}
          />
        )
        : <p className="concise-empty">当前范围内没有可显示的任务。</p>}
    </section>
  )
}
