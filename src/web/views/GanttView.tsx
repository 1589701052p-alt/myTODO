import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { defaultRangeExtractor, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import { buildGantt, type GanttConflict } from '../../shared/gantt'
import type { Dependency, Task, WorkspaceSnapshot } from '../../shared/model'
import { GanttTaskList, type GanttTaskEntry } from '../components/GanttTaskList'
import { GanttTimeline } from '../components/GanttTimeline'
import { computeGanttLayout, GANTT_ROW_HEIGHT, type GanttZoom } from '../view-models/gantt-layout'
import { ganttLevels, scopeSnapshotToLevel } from '../view-models/gantt-level'
import { levelLabel } from '../view-models/task-level'
import { formatTaskTitle } from '../view-models/task-display'
import { afterVirtualMount, type RegisterTaskNavigation } from '../workspace/task-navigation'

export interface GanttViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  selectedTaskId?: string
  onEditTask?: (taskId: string) => void
  onRegisterTaskNavigation?: RegisterTaskNavigation
}

interface TaskLinkProps {
  task: Task | undefined
  kind: '前置' | '后续' | '冲突' | '关联'
  onOpenTask?: (taskId: string) => void
}

function TaskLink({ task, kind, onOpenTask }: TaskLinkProps) {
  if (!task) return <span>未知任务</span>
  const title = formatTaskTitle(task)
  return (
    <button
      type="button"
      className="gantt-reference-link"
      aria-label={`打开${kind === '冲突' ? '冲突任务' : `${kind}任务`}：${title}`}
      onClick={() => onOpenTask?.(task.id)}
    >
      {kind === '冲突' ? '打开冲突任务' : `打开${kind}任务`}：{title}
    </button>
  )
}

function conflictMessage(conflict: GanttConflict, tasks: Task[]): string {
  const replacements = tasks
    .filter((task) => conflict.message.includes(task.id))
    .sort((left, right) => right.id.length - left.id.length)
  const tokens = replacements.map((_, index) => `\u0000${index}\u0000`)
  let message = conflict.message
  replacements.forEach((task, index) => {
    message = message.replaceAll(task.id, tokens[index])
  })
  replacements.forEach((task, index) => {
    message = message.replaceAll(tokens[index], () => formatTaskTitle(task))
  })
  return message
}

interface RelationshipNavigatorProps {
  snapshot: WorkspaceSnapshot
  conflicts: GanttConflict[]
  onOpenTask?: (taskId: string) => void
}

function RelationshipNavigator({ snapshot, conflicts, onOpenTask }: RelationshipNavigatorProps) {
  const taskById = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const dependencies = snapshot.dependencies.filter((dependency) => dependency.kind === 'finish-to-start')
  const related = snapshot.dependencies.filter((dependency) => dependency.kind === 'related')
  return (
    <details className="gantt-relationship-navigator">
      <summary>依赖与冲突导航（{dependencies.length} 条依赖，{related.length} 条关联，{conflicts.length} 项冲突）</summary>
      <div className="gantt-relationship-content">
        <section className="gantt-dependency-references" aria-label="依赖关系">
          <h3>依赖关系（{dependencies.length}）</h3>
          {dependencies.length === 0 ? <p>暂无依赖关系。</p> : (
            <ul>
              {dependencies.map((dependency: Dependency) => (
                <li key={dependency.id} data-dependency-reference={dependency.id}>
                  <span className="gantt-dependency-source">
                    {dependency.source === 'ai-suggested' ? 'AI 建议依赖（不阻塞）' : '已确认依赖'}
                  </span>
                  <TaskLink task={taskById.get(dependency.predecessorId)} kind="前置" onOpenTask={onOpenTask} />
                  <span aria-hidden="true">→</span>
                  <TaskLink task={taskById.get(dependency.successorId)} kind="后续" onOpenTask={onOpenTask} />
                </li>
              ))}
            </ul>
          )}
        </section>
        {related.length > 0 && (
          <section className="gantt-related-references" aria-label="关联关系">
            <h3>关联关系（{related.length}）</h3>
            <ul>
              {related.map((dependency) => (
                <li key={dependency.id} data-related-reference={dependency.id}>
                  <span className="gantt-dependency-source">关联（不阻塞）</span>
                  <TaskLink task={taskById.get(dependency.predecessorId)} kind="关联" onOpenTask={onOpenTask} />
                  <span aria-hidden="true">↔</span>
                  <TaskLink task={taskById.get(dependency.successorId)} kind="关联" onOpenTask={onOpenTask} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {conflicts.length > 0 && (
          <section className="gantt-conflicts" aria-label="排期冲突">
            <h3>排期冲突（{conflicts.length}）</h3>
            <div className="gantt-conflict-list">
              {conflicts.map((conflict, index) => {
                const titles = conflict.taskIds.map((taskId) => {
                  const task = taskById.get(taskId)
                  return task ? formatTaskTitle(task) : '未知任务'
                })
                return (
                  <article
                    className="gantt-conflict"
                    data-kind={conflict.kind}
                    aria-label={`排期冲突：${titles.join('、')}`}
                    key={`${conflict.kind}-${conflict.taskIds.join('-')}-${index}`}
                  >
                    <p>{conflictMessage(conflict, snapshot.tasks)}</p>
                    <div className="gantt-conflict-links">
                      {conflict.taskIds.map((taskId) => (
                        <TaskLink key={taskId} task={taskById.get(taskId)} kind="冲突" onOpenTask={onOpenTask} />
                      ))}
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        )}
      </div>
    </details>
  )
}

const ZOOM_OPTIONS: ReadonlyArray<{ id: GanttZoom; label: string }> = [
  { id: 'day', label: '按日显示' },
  { id: 'week', label: '按周显示' },
  { id: 'month', label: '按月显示' },
]

const GANTT_ZOOM_STORAGE_KEY = 'local-workbench.gantt-zoom.v1'

function loadZoom(): GanttZoom {
  if (typeof window === 'undefined') return 'day'
  try {
    const raw = window.sessionStorage.getItem(GANTT_ZOOM_STORAGE_KEY)
    if (!raw) return 'day'
    const value = JSON.parse(raw) as { version?: unknown; zoom?: unknown }
    return value.version === 1 && ZOOM_OPTIONS.some((option) => option.id === value.zoom)
      ? value.zoom as GanttZoom
      : 'day'
  } catch {
    return 'day'
  }
}

export function GanttView({ snapshot, visibleTaskIds, selectedTaskId, onEditTask, onRegisterTaskNavigation }: GanttViewProps) {
  const planningScrollRef = useRef<HTMLDivElement | null>(null)
  const [zoom, setZoom] = useState<GanttZoom>(loadZoom)
  const [selectedLevel, setSelectedLevel] = useState<number | null>(null)
  useEffect(() => {
    try {
      window.sessionStorage.setItem(GANTT_ZOOM_STORAGE_KEY, JSON.stringify({ version: 1, zoom }))
    } catch {
      // Zoom remains usable for this mounted view when session storage is unavailable.
    }
  }, [zoom])
  const levels = useMemo(() => ganttLevels(snapshot, visibleTaskIds), [snapshot, visibleTaskIds])
  // Default to the lowest level that has tasks (一级 whenever a root is visible);
  // a selected level that no longer has tasks falls back the same way.
  const level = selectedLevel !== null && levels.includes(selectedLevel) ? selectedLevel : (levels[0] ?? 1)
  const scoped = useMemo(
    () => scopeSnapshotToLevel(snapshot, level, visibleTaskIds),
    [snapshot, level, visibleTaskIds],
  )
  const projection = useMemo(() => buildGantt(scoped), [scoped])
  const layout = useMemo(() => computeGanttLayout(projection.rows, zoom), [projection, zoom])
  const entries = useMemo<GanttTaskEntry[]>(() => [
    ...projection.rows.map((scheduled) => ({
      task: scheduled.task,
      scheduled,
      reasons: [],
    })),
    ...projection.unscheduled.map((entry) => ({
      task: entry.task,
      scheduled: null,
      reasons: entry.reasons,
    })),
  ], [projection])
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => planningScrollRef.current,
    estimateSize: () => GANTT_ROW_HEIGHT,
    getItemKey: (index) => entries[index].task.id,
    overscan: 8,
    initialRect: { width: 1000, height: 558 },
    observeElementRect: (instance, callback) => observeElementRect(instance, (rect) => {
      callback(rect.width === 0 && rect.height === 0 ? { width: 1000, height: 558 } : rect)
    }),
    rangeExtractor: (range) => entries.length <= 24
      ? Array.from({ length: entries.length }, (_, index) => index)
      : defaultRangeExtractor(range),
  })
  const virtualRows = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()
  const revealTask = useCallback(async (taskId: string): Promise<HTMLElement | null> => {
    const index = entries.findIndex((entry) => entry.task.id === taskId)
    if (index < 0) return null
    virtualizer.scrollToIndex(index, { align: 'auto', behavior: 'auto' })
    await afterVirtualMount()
    return Array.from(planningScrollRef.current?.querySelectorAll<HTMLElement>('.gantt-task-open') ?? [])
      .find((candidate) => candidate.dataset.primaryTask === taskId) ?? null
  }, [entries, virtualizer])
  useLayoutEffect(() => {
    if (!onRegisterTaskNavigation) return
    onRegisterTaskNavigation({ taskIds: entries.map((entry) => entry.task.id), revealTask })
    return () => onRegisterTaskNavigation(null)
  }, [entries, onRegisterTaskNavigation, revealTask])
  const conflictCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const conflict of projection.conflicts) {
      for (const taskId of conflict.taskIds) counts.set(taskId, (counts.get(taskId) ?? 0) + 1)
    }
    return counts
  }, [projection])
  const taskById = new Map(scoped.tasks.map((task) => [task.id, task]))
  const criticalTitles = projection.criticalPathTaskIds.map((taskId) => {
    const task = taskById.get(taskId)
    return task ? formatTaskTitle(task) : '未知任务'
  })
  const scheduledCount = entries.filter((entry) => entry.scheduled !== null).length
  const timelineWidth = layout?.width ?? 360
  const gridStyle = {
    '--gantt-timeline-column': `${timelineWidth}px`,
  } as CSSProperties

  return (
    <section className={`view-panel gantt-view${criticalTitles.length > 3 ? ' has-large-critical-report' : ''}`} aria-label="甘特图内容">
      <p className="visually-hidden">
        仅使用明确的 YYYY-MM-DD 计划日期，按 UTC 日历日计算包含首尾日的时长；预估工作量不会生成或改写日期。阶段与执行状态不代表最终验收。
      </p>
      <div className="gantt-toolbar">
        <div className="gantt-zoom-controls" role="group" aria-label="时间轴缩放">
          {ZOOM_OPTIONS.map((option) => (
            <button
              type="button"
              key={option.id}
              aria-pressed={zoom === option.id}
              onClick={() => setZoom(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {levels.length > 0 && (
          <div className="gantt-level-controls" role="group" aria-label="任务层级">
            {levels.map((candidate) => (
              <button
                type="button"
                key={candidate}
                aria-pressed={level === candidate}
                onClick={() => setSelectedLevel(candidate)}
              >
                {levelLabel(candidate)}
              </button>
            ))}
          </div>
        )}
        <div className="gantt-planning-summary" aria-label="排期摘要">
          <span>已排期 {scheduledCount}</span>
          <span>未排期 {entries.length - scheduledCount}</span>
          <span>本级冲突 {projection.conflicts.length}</span>
        </div>
      </div>
      {criticalTitles.length > 3 ? (
        <details className="gantt-critical-summary gantt-critical-disclosure">
          <summary>关键路径任务（{criticalTitles.length}）</summary>
          <div className="gantt-critical-content" tabIndex={0}>
            <ul aria-label="关键路径任务">
              {criticalTitles.map((title, index) => (
                <li key={projection.criticalPathTaskIds[index]}>{title}</li>
              ))}
            </ul>
          </div>
        </details>
      ) : (
        <div className="gantt-critical-summary">
          关键路径任务：{criticalTitles.length > 0 ? (
            <ul aria-label="关键路径任务">
              {criticalTitles.map((title, index) => (
                <li key={projection.criticalPathTaskIds[index]}>{title}</li>
              ))}
            </ul>
          ) : '暂无可计算的已排期无环路径'}
        </div>
      )}

      <div
        ref={planningScrollRef}
        className="gantt-planning-scroll"
        role="region"
        aria-label="可滚动甘特规划区"
        data-workspace-scroller="gantt-planning"
        tabIndex={0}
      >
        <div className="gantt-planning-grid" style={gridStyle}>
          <GanttTaskList
            entries={entries}
            snapshot={snapshot}
            conflictCounts={conflictCounts}
            selectedTaskId={selectedTaskId}
            onOpenTask={onEditTask}
            virtualRows={virtualRows}
            totalSize={totalSize}
          />
          <GanttTimeline
            entries={entries}
            layout={layout}
            dependencies={scoped.dependencies}
            conflicts={projection.conflicts}
            selectedTaskId={selectedTaskId}
            onOpenTask={onEditTask}
            virtualRows={virtualRows}
            totalSize={totalSize}
          />
        </div>
      </div>
      <div className="gantt-legend" aria-label="甘特图图例">
        <span>实线：已确认依赖</span>
        <span>虚线：AI 建议依赖（不阻塞）</span>
        <span>红色描边：排期冲突；未排期不生成任务条</span>
      </div>
      <RelationshipNavigator snapshot={scoped} conflicts={projection.conflicts} onOpenTask={onEditTask} />
    </section>
  )
}
