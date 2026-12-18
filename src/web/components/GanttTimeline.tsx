import type { VirtualItem } from '@tanstack/react-virtual'
import type { GanttConflict } from '../../shared/gantt'
import type { Dependency } from '../../shared/model'
import { formatShortDate } from '../../shared/date-display'
import { formatTaskTitle } from '../view-models/task-display'
import {
  GANTT_HEADER_HEIGHT,
  GANTT_ROW_HEIGHT,
  type GanttLayout,
} from '../view-models/gantt-layout'
import type { GanttTaskEntry } from './GanttTaskList'

export interface GanttTimelineProps {
  entries: GanttTaskEntry[]
  layout: GanttLayout | null
  dependencies: Dependency[]
  conflicts: GanttConflict[]
  selectedTaskId?: string
  onOpenTask?: (taskId: string) => void
  virtualRows: VirtualItem[]
  totalSize: number
}

export function GanttTimeline({
  entries,
  layout,
  dependencies,
  conflicts,
  selectedTaskId,
  onOpenTask,
  virtualRows,
  totalSize,
}: GanttTimelineProps) {
  const timelineWidth = layout?.width ?? 360
  const bodyHeight = totalSize
  const bars = new Map(layout?.bars.map((bar) => [bar.taskId, bar]) ?? [])
  const entryIndexes = new Map(entries.map((entry, index) => [entry.task.id, index]))
  const conflictPairs = new Set(conflicts
    .filter((conflict) => conflict.kind === 'dependency-order')
    .map((conflict) => JSON.stringify(conflict.taskIds)))
  const conflictTaskIds = new Set(conflicts.flatMap((conflict) => conflict.taskIds))
  const visibleDependencies = dependencies.filter((dependency) =>
    dependency.kind === 'finish-to-start'
    && bars.has(dependency.predecessorId)
    && bars.has(dependency.successorId)
    && entryIndexes.has(dependency.predecessorId)
    && entryIndexes.has(dependency.successorId))

  return (
    <div
      className="gantt-timeline"
      role="group"
      aria-label="甘特时间轴"
      style={{ width: timelineWidth }}
    >
      <div className="gantt-timeline-header" style={{ height: GANTT_HEADER_HEIGHT }}>
        {layout === null ? <span className="gantt-no-scheduled-axis">暂无已排期日期</span> : layout.ticks.map((tick) => (
          <span
            className="gantt-axis-tick"
            key={tick.date}
            style={{ left: tick.x, width: tick.width }}
          >
            <span className="gantt-axis-label" style={{ width: tick.labelWidth }}>{tick.label}</span>
          </span>
        ))}
      </div>
      <div className="gantt-timeline-body" style={{ height: bodyHeight }}>
        {layout !== null && bodyHeight > 0 && (
          <svg
            className="gantt-relationship-layer"
            width={timelineWidth}
            height={bodyHeight}
            viewBox={`0 0 ${timelineWidth} ${bodyHeight}`}
            aria-hidden="true"
          >
            {layout.ticks.map((tick) => (
              <line
                className="gantt-grid-line"
                key={tick.date}
                x1={tick.x}
                y1={0}
                x2={tick.x}
                y2={bodyHeight}
              />
            ))}
            {visibleDependencies.map((dependency) => {
              const predecessor = bars.get(dependency.predecessorId)!
              const successor = bars.get(dependency.successorId)!
              const predecessorIndex = entryIndexes.get(dependency.predecessorId)!
              const successorIndex = entryIndexes.get(dependency.successorId)!
              const suggested = dependency.source === 'ai-suggested'
              const conflict = conflictPairs.has(JSON.stringify([dependency.predecessorId, dependency.successorId]))
              return (
                <line
                  key={dependency.id}
                  data-dependency-id={dependency.id}
                  className={`gantt-dependency ${suggested ? 'suggested' : 'confirmed'}${conflict ? ' conflict' : ''}`}
                  x1={predecessor.x + predecessor.width}
                  y1={predecessorIndex * GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2}
                  x2={successor.x}
                  y2={successorIndex * GANTT_ROW_HEIGHT + GANTT_ROW_HEIGHT / 2}
                  strokeDasharray={suggested ? '6 4' : undefined}
                >
                  <title>{suggested ? 'AI 建议依赖（不阻塞）' : '已确认依赖'}</title>
                </line>
              )
            })}
          </svg>
        )}
        {virtualRows.map((virtualRow) => {
          const entry = entries[virtualRow.index]
          const index = virtualRow.index
          const { task, scheduled } = entry
          const title = formatTaskTitle(task)
          const bar = bars.get(task.id)
          return (
            <div
              className="gantt-timeline-row"
              data-timeline-task-id={task.id}
              data-scheduled={scheduled !== null && bar !== undefined ? 'true' : 'false'}
              key={virtualRow.key}
              style={{ top: virtualRow.start, height: GANTT_ROW_HEIGHT }}
            >
              {scheduled !== null && bar !== undefined ? (
                <button
                  type="button"
                  data-bar-task-id={task.id}
                  data-primary-task={task.id}
                  className={`gantt-bar${scheduled.critical ? ' critical' : ''}${conflictTaskIds.has(task.id) ? ' has-conflict' : ''}${selectedTaskId === task.id ? ' is-selected' : ''}`}
                  style={{ left: bar.x, width: Math.max(44, bar.width) }}
                  aria-label={`打开任务条：${title}；${formatShortDate(task.plannedStart)} 至 ${formatShortDate(task.plannedEnd)}，${scheduled.durationDays} 天${scheduled.critical ? '，关键路径' : ''}`}
                  onClick={() => onOpenTask?.(task.id)}
                >
                  <span className="gantt-bar-visual" style={{ width: bar.width }}>
                    {bar.width >= 56 && <span>{scheduled.durationDays} 天</span>}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  className="gantt-unscheduled-open"
                  data-primary-task={task.id}
                  aria-label={`查看未排期任务：${title}`}
                  onClick={() => onOpenTask?.(task.id)}
                >
                  查看未排期任务：{title}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
