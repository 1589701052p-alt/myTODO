import { summarizeTaskProgress } from '../../shared/progress-summary'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import {
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'

export interface GoalSummaryProps {
  task: Task
  snapshot: WorkspaceSnapshot
  now: Date
  onOpenTask?: (taskId: string) => void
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

export function GoalSummary({ task, snapshot, now, onOpenTask }: GoalSummaryProps) {
  const title = formatTaskTitle(task)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const descendants = descendantsOf(snapshot, task.id)
  const evidence = summary.latestEvidence
  const nextTask = summary.nextActionTaskId
    ? snapshot.tasks.find((candidate) => candidate.id === summary.nextActionTaskId) ?? null
    : null

  return (
    <section className="goal-summary" aria-label={`目标汇总：${title}`} data-rollup-task-id={task.id}>
      <ul className="goal-summary-stages" aria-label={`阶段分布：${title}`}>
        {Object.entries(summary.stageCounts).map(([stageId, count]) => {
          const stageTask = descendants.find((candidate) => candidate.stageId === stageId)
          return <li key={stageId}>{stageTask ? formatTaskStage(stageTask) : '未知阶段'}：{count}</li>
        })}
      </ul>
      <p className="goal-summary-total">总计 {summary.total} 项 · 完成 {summary.done} 项</p>
      <ul className="goal-summary-availability" aria-label={`可执行状态汇总：${title}`}>
        <li>可推进 {summary.ready}</li>
        <li>等待中 {summary.waiting}</li>
        <li>已阻塞 {summary.blocked}</li>
      </ul>
      <p>{formatCriteriaProgress(summary)}</p>
      <p className="goal-summary-evidence" title={formatLatestEvidence(evidence, now)}>
        最近外部证据：{evidence
          ? `${evidence.externalRef?.label.trim() || '未注明来源'} · ${formatEvidenceAge(evidence.observedAt, now)}`
          : '暂无外部证据'}
      </p>
      {evidence?.conflict && <p className="map-evidence-alert">证据存在冲突，需人工核对</p>}
      {nextTask ? (
        <div className="goal-summary-next">
          <p title={formatNextAction(nextTask)}>{formatNextAction(nextTask)}</p>
          <span>{formatTaskTitle(nextTask)}</span>
          {onOpenTask && (
            <button
              type="button"
              className="secondary-button"
              aria-label={`打开下一行动：${formatTaskTitle(nextTask)}`}
              onClick={() => onOpenTask(nextTask.id)}
            >
              打开下一行动
            </button>
          )}
        </div>
      ) : <p>下一行动：暂无可推进子任务</p>}
    </section>
  )
}
