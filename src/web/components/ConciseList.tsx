import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import type { Operation } from '../../shared/commands'
import type { WorkspaceSnapshot } from '../../shared/model'
import { CompareTray } from './CompareTray'
import { VirtualTaskList, type VirtualTaskListHandle } from './VirtualTaskList'
import {
  buildExecutionRows,
  classifyExecutionRow,
  nestExecutionRows,
  type ExecutionRowData,
} from '../view-models/execution-row'
import { buildListReorderOperations } from '../view-models/list-order'
import type { DependencyGraphTrace } from '../view-models/dependency-graph'
import { getSnapshotPerformanceSelectors } from '../view-models/performance-selectors'
import { readWipLimit, validWipLimit, writeWipLimit } from '../view-models/wip-limit'
import { afterVirtualMount, type RegisterTaskNavigation } from '../workspace/task-navigation'
import { useWorkspace } from '../workspace/WorkspaceContext'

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
  const group = classifyExecutionRow(row, [])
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
  getNavigationSequence?: () => number
  onOpenComparison?: () => void
  comparisonOpen?: boolean
  showCompareTray?: boolean
  /** Task 3 owns the neighborhood filter; this placeholder only exposes the toggle state. */
  relatedOnly?: boolean
  onRelatedOnlyChange?: (relatedOnly: boolean) => void
  /** Shared graph trace and goal-focus row highlighting. */
  trace?: DependencyGraphTrace
  highlightedTaskIds?: ReadonlySet<string>
  /** Existing command pipeline; drag/keyboard reorder submits task.move operations. */
  submitCommand?: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
}

export function ConciseList({
  snapshot,
  visibleTaskIds,
  selectedTaskId,
  onSelectTask,
  onRegisterTaskNavigation,
  getNavigationSequence,
  onOpenComparison,
  comparisonOpen = false,
  showCompareTray = true,
  relatedOnly = false,
  onRelatedOnlyChange,
  trace,
  highlightedTaskIds,
  submitCommand,
  submitting = false,
}: ConciseListProps) {
  const { state, preferences, setTaskFocused } = useWorkspace()
  const viewRef = useRef<HTMLElement>(null)
  const listRef = useRef<VirtualTaskListHandle | null>(null)
  const pendingFocusTaskId = useRef<string | null>(null)
  const pendingFocusApplicationSequence = useRef<number | undefined>(undefined)
  const focusSequence = useRef(0)
  const [chip, setChip] = useState<ChipKey>('all')
  const [wipLimit, setWipLimit] = useState(readWipLimit)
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
  const displayRows = useMemo(
    () => nestExecutionRows(rows.filter((row) => matchesChip(row, chip)), preferences.focusTaskIds),
    [rows, chip, preferences.focusTaskIds],
  )
  const logicalTaskIds = useMemo(
    () => displayRows.map((row) => row.item.task.id),
    [displayRows],
  )
  /** Visible siblings per domain parent: keyboard nudges follow displayRows. */
  const siblingIdsByParent = useMemo(() => {
    const groups = new Map<string | null, string[]>()
    for (const row of displayRows) {
      const parentId = row.item.task.parentId
      groups.set(parentId, [...(groups.get(parentId) ?? []), row.item.task.id])
    }
    return groups
  }, [displayRows])
  const focusCount = useMemo(
    () => rows.filter((row) => preferences.focusTaskIds.includes(row.item.task.id)).length,
    [rows, preferences.focusTaskIds],
  )

  const revealTask = useCallback(async (taskId: string, isCurrent: () => boolean = () => true): Promise<HTMLElement | null> => {
    if (!logicalTaskIds.includes(taskId) || !isCurrent()) return null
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
  }, [logicalTaskIds])

  useLayoutEffect(() => {
    if (!onRegisterTaskNavigation) return
    onRegisterTaskNavigation({ taskIds: logicalTaskIds, revealTask })
    return () => onRegisterTaskNavigation(null)
  }, [logicalTaskIds, onRegisterTaskNavigation, revealTask])

  useLayoutEffect(() => () => {
    focusSequence.current += 1
  }, [])

  const toggleFocus = (taskId: string, focused: boolean) => {
    pendingFocusTaskId.current = taskId
    pendingFocusApplicationSequence.current = getNavigationSequence?.()
    setTaskFocused(taskId, focused)
  }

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

  useLayoutEffect(() => {
    const taskId = pendingFocusTaskId.current
    if (!taskId) return
    pendingFocusTaskId.current = null
    const applicationSequence = pendingFocusApplicationSequence.current
    pendingFocusApplicationSequence.current = undefined
    const sequence = ++focusSequence.current
    const isCurrent = () => sequence === focusSequence.current
      && (getNavigationSequence?.() ?? applicationSequence) === applicationSequence
    const mountedRow = Array.from(viewRef.current?.querySelectorAll<HTMLElement>('.concise-row') ?? [])
      .find((candidate) => candidate.dataset.taskId === taskId)
    if (mountedRow) {
      if (!isCurrent()) return
      const active = document.activeElement
      // Manual order keeps the row mounted, so do not steal a newer explicit
      // focus (search, another control, keyboard reveal). Only the row's own
      // focus toggle or an idle body may be restored to the toggle.
      const mayRestore = !(active instanceof HTMLElement) || !active.isConnected
        || active === document.body
        || (active.classList.contains('focus-toggle') && mountedRow.contains(active))
      if (!mayRestore) return
      mountedRow.querySelector<HTMLElement>('.focus-toggle')?.focus({ preventScroll: true })
      mountedRow.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      return
    }
    void revealTask(taskId, isCurrent).then((row) => {
      if (!isCurrent() || !row?.isConnected || !logicalTaskIds.includes(taskId)) return
      const active = document.activeElement
      if (active instanceof HTMLElement && active.isConnected && active !== document.body) return
      row.querySelector<HTMLElement>('.focus-toggle')?.focus({ preventScroll: true })
      row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    })
  }, [preferences.focusTaskIds, revealTask, logicalTaskIds, getNavigationSequence])

  const changeWipLimit = (event: ChangeEvent<HTMLInputElement>) => {
    const nextLimit = event.currentTarget.valueAsNumber
    if (!validWipLimit(nextLimit)) return
    setWipLimit(nextLimit)
    writeWipLimit(nextLimit)
  }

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
      </div>
      <div className="concise-list-wip">
        <span className="concise-focus-count">当前聚焦 {focusCount} 项</span>
        <label className="concise-wip-limit">
          <span>WIP 上限</span>
          <input
            type="number"
            min="1"
            step="1"
            value={wipLimit}
            onChange={changeWipLimit}
          />
        </label>
        {focusCount > wipLimit && (
          <p className="concise-wip-warning" role="alert">
            当前聚焦为 {focusCount} 项，超过 WIP 上限 {wipLimit} 项；请减少并行，其他工作仍保留在清单中。
          </p>
        )}
      </div>
      {showCompareTray && (
        <CompareTray snapshot={snapshot} onOpenComparison={onOpenComparison} comparisonOpen={comparisonOpen} />
      )}
      {reorderError && <p className="concise-reorder-error" role="alert">{reorderError}</p>}
      {displayRows.length > 0
        ? (
          <VirtualTaskList
            ref={listRef}
            rows={displayRows}
            label="简洁清单"
            onToggleFocus={toggleFocus}
            onSelectTask={onSelectTask}
            selectedTaskId={rowSelection}
            trace={trace}
            highlightedTaskIds={highlightedTaskIds}
            longScene={displayRows.length > 24}
            onDropTask={dropOnRow}
            onDragStartTask={(taskId) => { draggingTaskId.current = taskId }}
            onDragEndTask={() => { draggingTaskId.current = null }}
            onNudgeTask={nudgeRow}
            submitting={submitting}
          />
        )
        : <p className="concise-empty">当前范围内没有可显示的任务。</p>}
    </section>
  )
}
