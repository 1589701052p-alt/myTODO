import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import type { WorkspaceSnapshot } from '../../shared/model'
import { CompareTray } from './CompareTray'
import { VirtualTaskList, type VirtualTaskListHandle } from './VirtualTaskList'
import {
  buildExecutionRows,
  classifyExecutionRow,
  nestExecutionRows,
  sortExecutionRowsByAttention,
  type ExecutionRowData,
} from '../view-models/execution-row'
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
}: ConciseListProps) {
  const { state, preferences, setTaskFocused } = useWorkspace()
  const viewRef = useRef<HTMLElement>(null)
  const listRef = useRef<VirtualTaskListHandle | null>(null)
  const pendingFocusTaskId = useRef<string | null>(null)
  const pendingFocusApplicationSequence = useRef<number | undefined>(undefined)
  const focusSequence = useRef(0)
  const [chip, setChip] = useState<ChipKey>('all')
  const [wipLimit, setWipLimit] = useState(readWipLimit)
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
  const sortedRows = useMemo(
    () => sortExecutionRowsByAttention(rows, preferences.focusTaskIds),
    [rows, preferences.focusTaskIds],
  )
  const displayRows = useMemo(
    () => nestExecutionRows(sortedRows.filter((row) => matchesChip(row, chip)), preferences.focusTaskIds),
    [sortedRows, chip, preferences.focusTaskIds],
  )
  const logicalTaskIds = useMemo(
    () => displayRows.map((row) => row.item.task.id),
    [displayRows],
  )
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

  useLayoutEffect(() => {
    const taskId = pendingFocusTaskId.current
    if (!taskId) return
    pendingFocusTaskId.current = null
    const applicationSequence = pendingFocusApplicationSequence.current
    pendingFocusApplicationSequence.current = undefined
    const sequence = ++focusSequence.current
    const mountedRow = Array.from(viewRef.current?.querySelectorAll<HTMLElement>('.concise-row') ?? [])
      .find((candidate) => candidate.dataset.taskId === taskId)
    if (mountedRow) {
      mountedRow.querySelector<HTMLElement>('.focus-toggle')?.focus({ preventScroll: true })
      mountedRow.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      return
    }
    const isCurrent = () => sequence === focusSequence.current
      && (getNavigationSequence?.() ?? applicationSequence) === applicationSequence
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
          />
        )
        : <p className="concise-empty">当前范围内没有可显示的任务。</p>}
    </section>
  )
}
