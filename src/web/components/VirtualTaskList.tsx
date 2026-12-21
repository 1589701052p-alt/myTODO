import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { defaultRangeExtractor, useWindowVirtualizer, windowScroll } from '@tanstack/react-virtual'
import type { Operation } from '../../shared/commands'
import type { AutoSaveItem, AutoSaveStatus } from '../auto-save-queue'
import type { DependencyGraphTrace } from '../view-models/dependency-graph'
import { ConciseRow, type ConciseTraceRole } from './ConciseRow'
import type { ExecutionRowData } from '../view-models/execution-row'
import type { FoldedRow } from '../view-models/execution-fold'

/** Rows may carry fold facts (hasChildren / collapsed / hiddenCount); plain rows behave as leaves. */
type ListRow = ExecutionRowData & Partial<Pick<FoldedRow, 'hasChildren' | 'collapsed' | 'hiddenCount'>>

export interface VirtualTaskListHandle {
  scrollToTask: (taskId: string) => boolean
}

export interface VirtualTaskListProps {
  rows: ListRow[]
  label: string
  longScene?: boolean
  /** Undefined uses the workspace context; null/false clears row highlighting explicitly. */
  selectedTaskId?: string | null | false
  onSelectTask?: (taskId: string) => void
  trace?: DependencyGraphTrace
  highlightedTaskIds?: ReadonlySet<string>
  /** ConciseList owns the single drag source and the task.move submission. */
  onDropTask?: (targetTaskId: string) => void
  onDragStartTask?: (taskId: string) => void
  onDragEndTask?: () => void
  onNudgeTask?: (taskId: string, direction: -1 | 1) => void
  /** Fold control of a row that has displayed children. */
  onToggleCollapse?: (taskId: string, collapsed: boolean) => void
  /** Tasks hidden in the dependency graph; their rows offer the way back. */
  hiddenInGraphTaskIds?: ReadonlySet<string>
  onUnhideInGraph?: (taskId: string) => void
  /** Command pipeline for the rows. */
  submitCommand?: (operations: Operation[], reason?: string) => Promise<boolean>
  /** The rows' inline progress numbers are queued here on every keystroke. */
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
  submitting?: boolean
}

function estimateRowHeight(): number {
  if (typeof window === 'undefined') return 44
  return window.innerWidth <= 800 ? 64 : 44
}

function traceRoleFor(trace: DependencyGraphTrace | undefined, taskId: string): ConciseTraceRole | undefined {
  if (!trace) return undefined
  if (trace.upstream.has(taskId)) return 'upstream'
  if (trace.downstream.has(taskId)) return 'downstream'
  if (trace.related.has(taskId)) return 'related'
  return undefined
}

export const VirtualTaskList = forwardRef<VirtualTaskListHandle, VirtualTaskListProps>(function VirtualTaskList({
  rows,
  label,
  longScene = false,
  selectedTaskId,
  onSelectTask,
  trace,
  highlightedTaskIds,
  onDropTask,
  onDragStartTask,
  onDragEndTask,
  onNudgeTask,
  onToggleCollapse,
  hiddenInGraphTaskIds,
  onUnhideInGraph,
  submitCommand,
  autoSave,
  autoSaveStatus,
  submitting,
}, forwardedRef) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const estimateSize = useCallback(() => estimateRowHeight(), [])
  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize,
    getItemKey: (index) => rows[index].item.task.id,
    overscan: 8,
    scrollMargin,
    initialRect: { width: 1440, height: 900 },
    scrollToFn: (offset, options, instance) => {
      const nextOffset = offset + (options.adjustments ?? 0)
      if (Math.abs(nextOffset - window.scrollY) < 1) return
      windowScroll(offset, options, instance)
    },
    rangeExtractor: (range) => !longScene && rows.length <= 24
      ? Array.from({ length: rows.length }, (_, index) => index)
      : defaultRangeExtractor(range),
  })

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const nextMargin = Math.max(0, list.getBoundingClientRect().top + window.scrollY)
    if (Math.abs(nextMargin - scrollMargin) > 0.5) setScrollMargin(nextMargin)
  })

  useImperativeHandle(forwardedRef, () => ({
    scrollToTask(taskId) {
      const index = rows.findIndex((row) => row.item.task.id === taskId)
      if (index < 0) return false
      virtualizer.scrollToIndex(index, { align: 'auto', behavior: 'auto' })
      return true
    },
  }), [rows, virtualizer])

  return (
    <div
      ref={listRef}
      className="execution-list virtual-task-list"
      role="list"
      aria-label={label}
      data-logical-count={rows.length}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((virtualRow) => {
        const row = rows[virtualRow.index]
        const taskId = row.item.task.id
        const selected = selectedTaskId === undefined
          ? undefined
          : selectedTaskId === null || selectedTaskId === false
            ? false
            : selectedTaskId === taskId
        return (
          <div
            key={virtualRow.key}
            ref={(node) => {
              if (node === null) {
                virtualizer.measureElement(null)
              } else if (node.getBoundingClientRect().height > 0) {
                virtualizer.measureElement(node)
              }
            }}
            data-index={virtualRow.index}
            className="virtual-task-item"
            role="listitem"
            aria-posinset={virtualRow.index + 1}
            aria-setsize={rows.length}
            style={{ transform: `translateY(${virtualRow.start - scrollMargin}px)` }}
          >
            <ConciseRow
              data={row}
              onSelectTask={onSelectTask}
              selected={selected}
              nested={row.nested}
              depth={row.nestedDepth ?? 0}
              parentTaskId={row.nestedUnder ?? null}
              traceRole={traceRoleFor(trace, taskId)}
              highlighted={highlightedTaskIds?.has(taskId) ?? false}
              hasChildren={row.hasChildren ?? false}
              collapsed={row.collapsed ?? false}
              hiddenCount={row.hiddenCount ?? 0}
              onToggleCollapse={onToggleCollapse}
              onDropTask={onDropTask}
              onDragStartTask={onDragStartTask}
              onDragEndTask={onDragEndTask}
              onNudgeTask={onNudgeTask}
              hiddenInGraph={hiddenInGraphTaskIds?.has(taskId) ?? false}
              onUnhideInGraph={onUnhideInGraph}
              submitCommand={submitCommand}
              autoSave={autoSave}
              autoSaveStatus={autoSaveStatus}
              submitting={submitting}
            />
          </div>
        )
      })}
    </div>
  )
})
