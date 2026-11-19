import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import {
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'

export interface ParentRollupProps {
  task: Task
  snapshot: WorkspaceSnapshot
  now: Date
  onEditTask?: (taskId: string) => void
}

function descendantsOf(snapshot: WorkspaceSnapshot, rootId: string): Task[] {
  const descendants: Task[] = []
  const visited = new Set<string>([rootId])
  const pending = snapshot.tasks.filter((task) => task.parentId === rootId)
  while (pending.length > 0) {
    const task = pending.pop()
    if (!task || visited.has(task.id)) continue
    visited.add(task.id)
    descendants.push(task)
    pending.push(...snapshot.tasks.filter((candidate) => candidate.parentId === task.id))
  }
  return descendants
}

export function ParentRollup({ task, snapshot, now, onEditTask }: ParentRollupProps) {
  const title = formatTaskTitle(task)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const descendants = descendantsOf(snapshot, task.id)
  const distribution = new Map<string, number>()
  for (const descendant of descendants) {
    const label = formatTaskStage(descendant)
    distribution.set(label, (distribution.get(label) ?? 0) + 1)
  }
  const archived = summary.total - summary.done - summary.ready - summary.waiting - summary.blocked
  const nextTask = summary.nextActionTaskId
    ? snapshot.tasks.find((candidate) => candidate.id === summary.nextActionTaskId) ?? null
    : null
  const evidence = summary.latestEvidence

  return (
    <section
      className="parent-rollup"
      aria-label={`目标汇总：${title}`}
      data-rollup-task-id={task.id}
    >
      <div className="parent-rollup-heading">
        <h4 title={title}>{title}</h4>
        {onEditTask && (
          <button type="button" className="secondary-button" aria-label={`查看目标：${title}`} onClick={() => onEditTask(task.id)}>
            查看目标
          </button>
        )}
      </div>
      <ul className="parent-rollup-stages" aria-label={`阶段分布：${title}`}>
        {[...distribution].map(([label, count]) => <li key={label}>{label}：{count}</li>)}
      </ul>
      <p className="parent-rollup-total">总计 {summary.total} 项 · 完成 {summary.done} 项 · 已归档 {archived} 项</p>
      <ul className="parent-rollup-availability">
        <li>可推进 {summary.ready}</li>
        <li>等待中 {summary.waiting}</li>
        <li>已阻塞 {summary.blocked}</li>
      </ul>
      <p>{formatCriteriaProgress(summary)}</p>
      <p className="parent-rollup-evidence">
        最近外部证据：{evidence ? `${evidence.externalRef?.label.trim() || '未注明来源'} · ${formatEvidenceAge(evidence.observedAt, now)}` : '暂无外部证据'}
      </p>
      {evidence?.conflict && <p className="board-card-alert">证据存在冲突，需人工核对</p>}
      {nextTask ? (
        <div className="parent-rollup-next">
          <p title={formatNextAction(nextTask)}>{formatNextAction(nextTask)}</p>
          <span>{formatTaskTitle(nextTask)}</span>
          {onEditTask && (
            <button type="button" className="secondary-button" aria-label={`打开下一行动：${formatTaskTitle(nextTask)}`} onClick={() => onEditTask(nextTask.id)}>
              打开下一行动
            </button>
          )}
        </div>
      ) : <p>下一行动：暂无可推进子任务</p>}
      <details className="parent-rollup-details">
        <summary>汇总详情</summary>
        <p>{formatLatestEvidence(evidence, now)}</p>
      </details>
    </section>
  )
}
