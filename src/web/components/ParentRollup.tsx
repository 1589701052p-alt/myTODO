import type { Operation } from '../../shared/commands'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../shared/model'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import {
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'
import type { CreateRelatedTask } from './BoardCard'
import { buildSequenceReorderOperations } from './create/create-operations'

export interface ParentRollupProps {
  task: Task
  snapshot: WorkspaceSnapshot
  now: Date
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  onEditTask?: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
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

export function ParentRollup({
  task,
  snapshot,
  now,
  submitCommand,
  submitting = false,
  onEditTask,
  onCreateRelated,
}: ParentRollupProps) {
  const title = formatTaskTitle(task)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const descendants = descendantsOf(snapshot, task.id)
  const children = snapshot.tasks
    .filter((candidate) => candidate.parentId === task.id)
    .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  const distribution = new Map<string, number>()
  for (const descendant of descendants) {
    const label = formatTaskStage(descendant)
    distribution.set(label, (distribution.get(label) ?? 0) + 1)
  }
  const nextTask = summary.nextActionTaskId
    ? snapshot.tasks.find((candidate) => candidate.id === summary.nextActionTaskId) ?? null
    : null
  const evidence = summary.latestEvidence
  const leafSteps = descendants.filter((descendant) =>
    !snapshot.tasks.some((candidate) => candidate.parentId === descendant.id))
  const awaitingAcceptance = !isClosedLifecycle(task.lifecycle)
    && leafSteps.length > 0 && leafSteps.every((leaf) => leaf.lifecycle === 'done')
  const parentInactive = isClosedLifecycle(task.lifecycle)

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (submitting || target < 0 || target >= children.length) return
    const ordered = [...children]
    ;[ordered[index], ordered[target]] = [ordered[target], ordered[index]]
    void submitCommand(
      buildSequenceReorderOperations(snapshot, task.id, ordered.map((child) => child.id)),
      '调整步骤顺序',
    )
  }

  return (
    <section
      className="parent-rollup"
      aria-label={`目标汇总：${title}`}
      data-rollup-task-id={task.id}
      data-primary-task={task.id}
      tabIndex={0}
    >
      <div className="parent-rollup-heading">
        <h4 title={title}>{title}</h4>
        <div className="parent-rollup-heading-actions">
          {onCreateRelated && (
            <button
              type="button"
              className="secondary-button"
              disabled={submitting || parentInactive}
              title={parentInactive ? '父任务已完成、已废弃或已归档，请先明确重开或恢复' : undefined}
              onClick={() => onCreateRelated('child', task.id)}
            >新建子任务</button>
          )}
          {onEditTask && (
            <button type="button" className="secondary-button" aria-label={`查看目标：${title}`} onClick={() => onEditTask(task.id)}>
              查看目标
            </button>
          )}
        </div>
      </div>
      <p className="parent-rollup-progress">{summary.done}/{summary.total} 完成 · {summary.ready} 可推进</p>
      <details className="parent-rollup-more">
        <summary>明细</summary>
        <ul className="parent-rollup-stages" aria-label={`阶段分布：${title}`}>
          {[...distribution].map(([label, count]) => <li key={label}>{label}：{count}</li>)}
        </ul>
        <p className="parent-rollup-total">总计 {summary.total} 项 · 完成 {summary.done} 项 · 已废弃 {summary.discarded} 项 · 已归档 {summary.archived} 项</p>
        <ul className="parent-rollup-availability">
          <li>可推进 {summary.ready}</li>
          <li>等待中 {summary.waiting}</li>
          <li>已阻塞 {summary.blocked}</li>
        </ul>
        {summary.criteriaRequired > 0 && <p>{formatCriteriaProgress(summary)}</p>}
        {evidence && (
          <p className="parent-rollup-evidence">
            最近外部证据：{evidence.externalRef?.label.trim() || '未注明来源'} · {formatEvidenceAge(evidence.observedAt, now)}
          </p>
        )}
      </details>
      {evidence?.conflict && <p className="board-card-alert">证据存在冲突，需人工核对</p>}
      {children.length > 0 && (
        <details className="parent-rollup-step-order">
          <summary>步骤顺序（{children.length} 项）</summary>
          <ol className="parent-rollup-steps" aria-label={`步骤顺序：${title}`}>
          {children.map((child, index) => (
            <li key={child.id}>
              {onEditTask ? (
                <button type="button" className="parent-rollup-step-link" onClick={() => onEditTask(child.id)}>{formatTaskTitle(child)}</button>
              ) : <span>{formatTaskTitle(child)}</span>}
              <div className="parent-rollup-step-actions">
                <button type="button" className="secondary-button" aria-label={`上移步骤：${formatTaskTitle(child)}`} disabled={submitting || index === 0} onClick={() => moveStep(index, -1)}>上移</button>
                <button type="button" className="secondary-button" aria-label={`下移步骤：${formatTaskTitle(child)}`} disabled={submitting || index === children.length - 1} onClick={() => moveStep(index, 1)}>下移</button>
              </div>
            </li>
          ))}
          </ol>
        </details>
      )}
      {nextTask ? (
        <div className="parent-rollup-next">
          {formatNextAction(nextTask) !== `下一行动：${formatTaskTitle(nextTask)}` && <p title={formatNextAction(nextTask)}>{formatNextAction(nextTask)}</p>}
          <span>{formatTaskTitle(nextTask)}</span>
          {onEditTask && (
            <button type="button" className="secondary-button" aria-label={`打开下一行动：${formatTaskTitle(nextTask)}`} onClick={() => onEditTask(nextTask.id)}>
              打开下一行动
            </button>
          )}
        </div>
      ) : awaitingAcceptance ? (
        <p className="parent-rollup-awaiting">所有步骤已完成，待确认完成</p>
      ) : <p>下一行动：暂无可推进子任务</p>}
      {evidence && (
        <details className="parent-rollup-details">
          <summary>证据详情</summary>
          <p>{formatLatestEvidence(evidence, now)}</p>
        </details>
      )}
    </section>
  )
}
