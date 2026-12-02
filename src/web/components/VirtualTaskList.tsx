import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { defaultRangeExtractor, useWindowVirtualizer, windowScroll } from '@tanstack/react-virtual'
import type { DependencyGraphTrace } from '../view-models/dependency-graph'
import { ConciseRow, type ConciseTraceRole } from './ConciseRow'
import { TaskRow, type ExecutionRowData } from './TaskRow'

export interface VirtualTaskListHandle {
  scrollToTask: (taskId: string) => boolean
}

export type TaskRowVariant = 'dense' | 'concise'

export interface VirtualTaskListProps {
  rows: ExecutionRowData[]
  label: string
  onToggleFocus: (taskId: string, focused: boolean) => void
  longScene?: boolean
  rowVariant?: TaskRowVariant
  /** Undefined uses the workspace context; null/false clears row highlighting explicitly. */
  selectedTaskId?: string | null | false
  onSelectTask?: (taskId: string) => void
  trace?: DependencyGraphTrace
  highlightedTaskIds?: ReadonlySet<string>
}

function estimateDenseRowHeight(): number {
  if (typeof window === 'undefined') return 42
  if (window.innerWidth <= 800) return 360
  if (window.innerWidth <= 1280) return 260
  return 42
}

function estimateConciseRowHeight(): number {
  if (typeof window === 'undefined') return 44
  return window.innerWidth <= 800 ? 64 : 44
}

function estimateRowHeight(variant: TaskRowVariant): number {
  return variant === 'concise' ? estimateConciseRowHeight() : estimateDenseRowHeight()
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
  onToggleFocus,
  longScene = false,
  rowVariant = 'dense',
  selectedTaskId,
  onSelectTask,
  trace,
  highlightedTaskIds,
}, forwardedRef) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const estimateSize = useCallback(() => estimateRowHeight(rowVariant), [rowVariant])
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
            {rowVariant === 'concise'
              ? <ConciseRow
                data={row}
                onToggleFocus={onToggleFocus}
                onSelectTask={onSelectTask}
                selected={selected}
                traceRole={traceRoleFor(trace, taskId)}
                highlighted={highlightedTaskIds?.has(taskId) ?? false}
              />
              : <TaskRow data={row} onToggleFocus={onToggleFocus} />}
          </div>
        )
      })}
    </div>
  )
})
