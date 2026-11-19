import type { GanttRow } from '../../shared/gantt'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { getAvailability } from '../../shared/availability'
import {
  formatAvailabilityReasons,
  formatAvailabilityStatus,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'
import { GANTT_HEADER_HEIGHT, GANTT_ROW_HEIGHT } from '../view-models/gantt-layout'

export interface GanttTaskEntry {
  task: Task
  scheduled: GanttRow | null
  reasons: string[]
}

export interface GanttTaskListProps {
  entries: GanttTaskEntry[]
  snapshot: WorkspaceSnapshot
  conflictCounts: ReadonlyMap<string, number>
  selectedTaskId?: string
  onOpenTask?: (taskId: string) => void
}

export function GanttTaskList({
  entries,
  snapshot,
  conflictCounts,
  selectedTaskId,
  onOpenTask,
}: GanttTaskListProps) {
  return (
    <div className="gantt-task-list">
      <div className="gantt-task-header" style={{ height: GANTT_HEADER_HEIGHT }}>
        任务 / 阶段 / 执行状态 / 计划
      </div>
      {entries.length === 0 ? <p className="gantt-empty">暂无任务可显示。</p> : (
        <div className="gantt-task-list-body" role="list" aria-label="甘特任务列表">
          {entries.map((entry) => {
            const { task, scheduled, reasons } = entry
            const title = formatTaskTitle(task)
            const availability = getAvailability(snapshot, task.id)
            const availabilityReasons = formatAvailabilityReasons(snapshot, task.id)
            const conflictCount = conflictCounts.get(task.id) ?? 0
            const dateText = scheduled
              ? `${task.plannedStart} → ${task.plannedEnd}（${scheduled.durationDays} 天）`
              : `未排期：${reasons.join('；')}`
            const statusText = [
              formatTaskStage(task),
              formatAvailabilityStatus(availability.status),
              scheduled?.critical ? '关键路径' : null,
              conflictCount > 0 ? `${conflictCount} 项排期冲突` : null,
            ].filter(Boolean).join(' · ')
            const estimateText = task.estimateMinutes === null
              ? '未填写预估工作量；不影响计划日期'
              : `预估：${task.estimateMinutes} 分钟；不影响计划日期`
            return (
              <div
                className={`gantt-task-list-row${selectedTaskId === task.id ? ' is-selected' : ''}`}
                data-task-id={task.id}
                role="listitem"
                aria-label={`甘特任务：${title}`}
                key={task.id}
                style={{ height: GANTT_ROW_HEIGHT }}
              >
                <button
                  type="button"
                  className="gantt-task-open"
                  data-primary-task={task.id}
                  aria-label={`打开任务：${title}；${statusText}；${dateText}；${estimateText}`}
                  aria-current={selectedTaskId === task.id ? 'true' : undefined}
                  onClick={() => onOpenTask?.(task.id)}
                >
                  <span className="gantt-task-title">{title}</span>
                  <span className={`gantt-task-status ${availability.status}`} title={availabilityReasons.join('；') || undefined}>
                    {statusText}
                  </span>
                  <span className="gantt-task-dates" title={dateText}>{dateText}</span>
                  <span className="visually-hidden">{estimateText}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
