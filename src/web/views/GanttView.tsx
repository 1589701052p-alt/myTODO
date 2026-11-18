import { buildGantt, type GanttProjection, type GanttRow } from '../../shared/gantt'
import type { Dependency, Task, WorkspaceSnapshot } from '../../shared/model'

export interface GanttViewProps {
  snapshot: WorkspaceSnapshot
  onEditTask?: (taskId: string) => void
}

const DAY_WIDTH = 48
const LABEL_WIDTH = 220
const ROW_HEIGHT = 52
const TIMELINE_TOP = 34
const DAY_MILLISECONDS = 24 * 60 * 60 * 1000

function displayTitle(task: Task): string {
  return task.title.trim() || '未命名任务'
}

function utcDay(value: string): number {
  return Date.parse(`${value}T00:00:00.000Z`) / DAY_MILLISECONDS
}

function formatUtcDay(value: number): string {
  return new Date(value * DAY_MILLISECONDS).toISOString().slice(0, 10)
}

interface TimelineProps {
  projection: GanttProjection
  dependencies: Dependency[]
}

function Timeline({ projection, dependencies }: TimelineProps) {
  const { rows } = projection
  const firstDay = Math.min(...rows.map((row) => utcDay(row.task.plannedStart ?? '')))
  const lastDay = Math.max(...rows.map((row) => utcDay(row.task.plannedEnd ?? '')))
  const spanDays = lastDay - firstDay + 1
  const chartWidth = Math.max(spanDays * DAY_WIDTH, DAY_WIDTH)
  const width = LABEL_WIDTH + chartWidth
  const height = TIMELINE_TOP + rows.length * ROW_HEIGHT + 12
  const rowIndexes = new Map(rows.map((row, index) => [row.task.id, index]))
  const rowById = new Map(rows.map((row) => [row.task.id, row]))
  const conflictingPairs = new Set(projection.conflicts
    .filter((conflict) => conflict.kind === 'dependency-order')
    .map((conflict) => JSON.stringify(conflict.taskIds)))
  const ticks = spanDays <= 62
    ? Array.from({ length: spanDays }, (_, index) => firstDay + index)
    : Array.from({ length: 8 }, (_, index) => Math.round(firstDay + (spanDays - 1) * index / 7))
      .filter((day, index, all) => all.indexOf(day) === index)
  const visibleDependencies = dependencies.filter((dependency) =>
    dependency.kind === 'finish-to-start'
    && rowIndexes.has(dependency.predecessorId)
    && rowIndexes.has(dependency.successorId))

  const barStart = (row: GanttRow) => LABEL_WIDTH + (utcDay(row.task.plannedStart ?? '') - firstDay) * DAY_WIDTH
  const barEnd = (row: GanttRow) => LABEL_WIDTH + (utcDay(row.task.plannedEnd ?? '') - firstDay + 1) * DAY_WIDTH
  const rowCenter = (taskId: string) => TIMELINE_TOP + (rowIndexes.get(taskId) ?? 0) * ROW_HEIGHT + 16

  return (
    <div className="gantt-timeline-scroll">
      <svg
        className="gantt-timeline"
        role="img"
        aria-label="甘特时间轴"
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
      >
        <title>按明确计划日期绘制的只读甘特时间轴</title>
        {ticks.map((day) => {
          const x = LABEL_WIDTH + (day - firstDay) * DAY_WIDTH
          return (
            <g key={day} className="gantt-axis-tick">
              <line x1={x} y1={TIMELINE_TOP - 8} x2={x} y2={height - 8} />
              <text x={x + 3} y={20}>{formatUtcDay(day)}</text>
            </g>
          )
        })}
        {rows.map((row, index) => {
          const title = displayTitle(row.task)
          const x = barStart(row)
          const y = TIMELINE_TOP + index * ROW_HEIGHT
          const width = row.durationDays * DAY_WIDTH
          return (
            <g key={row.task.id} className={row.critical ? 'gantt-bar-row critical' : 'gantt-bar-row'}>
              <text className="gantt-svg-task-label" x={8} y={y + 20}>{title}</text>
              <rect
                data-task-id={row.task.id}
                className={row.critical ? 'gantt-bar critical' : 'gantt-bar'}
                x={x}
                y={y + 4}
                width={width}
                height={24}
                rx={5}
                aria-label={`${title}：${row.task.plannedStart} 至 ${row.task.plannedEnd}，${row.durationDays} 天${row.critical ? '，关键路径' : ''}`}
              />
            </g>
          )
        })}
        {visibleDependencies.map((dependency) => {
          const predecessor = rowById.get(dependency.predecessorId)
          const successor = rowById.get(dependency.successorId)
          if (!predecessor || !successor) return null
          const suggested = dependency.source === 'ai-suggested'
          const conflict = conflictingPairs.has(JSON.stringify([dependency.predecessorId, dependency.successorId]))
          return (
            <line
              key={dependency.id}
              data-dependency-id={dependency.id}
              className={`gantt-dependency ${suggested ? 'suggested' : 'confirmed'}${conflict ? ' conflict' : ''}`}
              x1={barEnd(predecessor)}
              y1={rowCenter(predecessor.task.id)}
              x2={barStart(successor)}
              y2={rowCenter(successor.task.id)}
              strokeDasharray={suggested ? '6 4' : undefined}
            >
              <title>{suggested ? 'AI 建议依赖（不阻塞）' : '已确认依赖'}</title>
            </line>
          )
        })}
      </svg>
    </div>
  )
}

interface EditButtonProps {
  task: Task
  onEditTask?: (taskId: string) => void
}

function EditButton({ task, onEditTask }: EditButtonProps) {
  if (!onEditTask) return null
  const title = displayTitle(task)
  return (
    <button
      type="button"
      className="secondary-button"
      aria-label={`编辑任务：${title}`}
      onClick={() => onEditTask(task.id)}
    >
      编辑
    </button>
  )
}

export function GanttView({ snapshot, onEditTask }: GanttViewProps) {
  const projection = buildGantt(snapshot)
  const taskById = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const criticalTitles = projection.criticalPathTaskIds.map((taskId) => {
    const task = taskById.get(taskId)
    return task ? displayTitle(task) : taskId
  })

  return (
    <section className="view-panel gantt-view" aria-label="甘特图内容">
      <p className="view-description">
        仅使用明确的 YYYY-MM-DD 计划日期，按 UTC 日历日计算包含首尾日的时长；预估工作量不会生成或改写日期。
      </p>
      <div className="gantt-critical-summary">
        关键路径任务：{criticalTitles.length > 0 ? (
          <ul aria-label="关键路径任务">
            {criticalTitles.map((title, index) => (
              <li key={projection.criticalPathTaskIds[index]}>{title}</li>
            ))}
          </ul>
        ) : '暂无可计算的已排期无环路径'}
      </div>

      <section className="gantt-section" aria-label="已排期">
        <h3>已排期（{projection.rows.length}）</h3>
        {projection.rows.length === 0 ? <p>暂无具有完整有效计划日期的任务。</p> : (
          <>
            <div className="gantt-row-list">
              {projection.rows.map((row) => {
                const title = displayTitle(row.task)
                return (
                  <article className="gantt-task-row" data-task-id={row.task.id} aria-label={`已排期任务：${title}`} key={row.task.id}>
                    <div>
                      <div className="task-card-heading">
                        <h4>{title}</h4>
                        {row.critical && <span className="gantt-critical-badge">关键路径</span>}
                        <EditButton task={row.task} onEditTask={onEditTask} />
                      </div>
                      <p>{row.task.plannedStart} → {row.task.plannedEnd}（{row.durationDays} 天）</p>
                      <p>{row.task.estimateMinutes === null ? '未填写预估工作量' : `预估：${row.task.estimateMinutes} 分钟`}；不影响计划日期</p>
                    </div>
                  </article>
                )
              })}
            </div>
            <Timeline projection={projection} dependencies={snapshot.dependencies} />
            <div className="gantt-legend" aria-label="甘特图图例">
              <span>实线：已确认依赖</span>
              <span>虚线：AI 建议依赖（不阻塞）</span>
            </div>
          </>
        )}
      </section>

      <section className="gantt-section gantt-unscheduled" aria-label="未排期">
        <h3>未排期（{projection.unscheduled.length}）</h3>
        {projection.unscheduled.length === 0 ? <p>暂无未排期任务。</p> : (
          <div className="gantt-row-list">
            {projection.unscheduled.map(({ task, reasons }) => {
              const title = displayTitle(task)
              return (
                <article className="gantt-task-row" data-task-id={task.id} aria-label={`未排期任务：${title}`} key={task.id}>
                  <div className="task-card-heading">
                    <h4>{title}</h4>
                    <EditButton task={task} onEditTask={onEditTask} />
                  </div>
                  <ul className="gantt-reasons" aria-label={`未排期原因：${title}`}>
                    {reasons.map((reason) => <li key={reason}>{reason}</li>)}
                  </ul>
                  {task.estimateMinutes !== null && <p>预估：{task.estimateMinutes} 分钟（不自动生成日期）</p>}
                </article>
              )
            })}
          </div>
        )}
      </section>

      {projection.conflicts.length > 0 && (
        <section className="gantt-section gantt-conflicts" aria-label="排期冲突">
          <h3>排期冲突（{projection.conflicts.length}）</h3>
          <div className="gantt-row-list">
            {projection.conflicts.map((conflict, index) => (
              <article
                className="gantt-conflict"
                data-kind={conflict.kind}
                aria-label={`排期冲突：${conflict.taskIds.join('、')}`}
                key={`${conflict.kind}-${conflict.taskIds.join('-')}-${index}`}
              >
                <strong>{conflict.taskIds.map((taskId) => {
                  const task = taskById.get(taskId)
                  return task ? displayTitle(task) : `未知任务 ${taskId}`
                }).join(' → ')}</strong>
                <p>{conflict.message}</p>
              </article>
            ))}
          </div>
        </section>
      )}
    </section>
  )
}
