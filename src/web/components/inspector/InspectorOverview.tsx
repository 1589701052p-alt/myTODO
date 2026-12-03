import { getAvailability } from '../../../shared/availability'
import type { Task, WorkspaceSnapshot } from '../../../shared/model'
import { isClosedLifecycle } from '../../../shared/model'
import { summarizeTaskProgress } from '../../../shared/progress-summary'
import {
  formatAvailabilityReasons,
  formatAvailabilityStatus,
  formatCriteriaProgress,
  formatNextAction,
  formatTaskStage,
} from '../../view-models/task-display'
import { deriveNextAction } from '../../view-models/next-action'

const priorityLabels: Record<Task['priority'], string> = {
  low: '低', normal: '普通', high: '高', urgent: '紧急',
}

const lifecycleLabels: Record<Task['lifecycle'], string> = {
  inbox: '收集箱', active: '进行中', done: '已完成', archived: '已归档', discarded: '已废弃',
}

function dateValue(value: string | null): string {
  return value ?? '未设置'
}

export function InspectorOverview({ snapshot, task }: { snapshot: WorkspaceSnapshot; task: Task }) {
  const availability = getAvailability(snapshot, task.id)
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const hasChildren = snapshot.tasks.some((candidate) => candidate.parentId === task.id)
  const derivedNext = deriveNextAction(snapshot, task)
  const plainNextAction = isClosedLifecycle(task.lifecycle)
    ? ''
    : formatNextAction({ nextAction: derivedNext.label })
  const nextActionLine = plainNextAction && derivedNext.auto
    ? `${plainNextAction}（自动取自步骤）`
    : plainNextAction

  return (
    <section className="inspector-section inspector-overview" aria-labelledby="inspector-overview-heading">
      <h3 id="inspector-overview-heading">概览与下一行动</h3>
      <div className="inspector-status-line">
        <span className={`availability-badge ${availability.status}`}>{formatAvailabilityStatus(availability.status)}</span>
        <span>{lifecycleLabels[task.lifecycle]}</span>
        <span>{formatTaskStage(task)}</span>
      </div>
      {reasons.length > 0 && <p className="inspector-availability-reasons">{reasons.join('；')}</p>}
      {nextActionLine && <p className="inspector-next-action">{nextActionLine}</p>}
      {task.description.trim() && <p>{task.description}</p>}
      <dl className="inspector-facts">
        <div><dt>优先级</dt><dd>{priorityLabels[task.priority]}</dd></div>
        {task.plannedStart && <div><dt>计划开始</dt><dd>{task.plannedStart}</dd></div>}
        {task.plannedEnd && <div><dt>计划结束</dt><dd>{task.plannedEnd}</dd></div>}
        {task.hardDue && <div><dt>硬截止</dt><dd>{task.hardDue}</dd></div>}
        {task.softDue && <div><dt>软提醒</dt><dd>{task.softDue}</dd></div>}
        {task.estimateMinutes !== null && <div><dt>预估工作量</dt><dd>{task.estimateMinutes} 分钟</dd></div>}
        {task.remainingMinutes !== null && <div><dt>剩余工作量</dt><dd>剩余 {task.remainingMinutes} 分钟</dd></div>}
        <div><dt>必需验收</dt><dd>{formatCriteriaProgress({
          criteriaRequired: task.criteria.filter((criterion) => criterion.required).length,
          criteriaSatisfied: task.criteria.filter((criterion) => criterion.required && criterion.satisfied).length,
        })}</dd></div>
      </dl>
      {task.outcome.trim() && <p className="inspector-muted"><strong>期望结果（旧）：</strong>{task.outcome}</p>}
      {hasChildren && (
        <p className="inspector-child-summary">
          子项实际进展：{summary.done}/{summary.total} 项完成；{summary.ready} 项可推进，{summary.waiting} 项等待，{summary.blocked} 项阻塞。
        </p>
      )}
      {task.waitingFor && (
        <p className="inspector-waiting-fact">
          等待 {task.waitingFor.person}，开始于 {task.waitingFor.since}；下次跟进：{dateValue(task.waitingFor.nextFollowUp)}
          {task.waitingFor.note ? `；${task.waitingFor.note}` : ''}
        </p>
      )}
      {task.blockedPeople.length > 0 && <p>阻塞的人或工作：{task.blockedPeople.join('、')}</p>}
      <p className="inspector-record-time">任务记录更新时间：<time dateTime={task.updatedAt}>{task.updatedAt}</time></p>
    </section>
  )
}
