import { useDraggable } from '@dnd-kit/core'
import type { CSSProperties } from 'react'
import { getAvailability } from '../../shared/availability'
import type { Task, WorkflowId, WorkspaceSnapshot } from '../../shared/model'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import { getWorkflow } from '../../shared/workflows'
import {
  formatAvailabilityReasons,
  formatAvailabilityStatus,
  formatBlockingDependencyTitles,
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskReference,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'

export type StageChange = (taskId: string, templateId: WorkflowId, stageId: string) => void

export interface BoardCardProps {
  task: Task
  snapshot: WorkspaceSnapshot
  submitting: boolean
  selected: boolean
  now: Date
  onStageChange: StageChange
  onEditTask?: (taskId: string) => void
}

function goalLabel(snapshot: WorkspaceSnapshot, task: Task): string {
  if (!task.parentId) return '目标：独立任务'
  const visited = new Set<string>([task.id])
  let current = task
  while (current.parentId) {
    if (visited.has(current.parentId)) return '目标：祖先关系循环（无法确定目标）'
    const parent = snapshot.tasks.find((candidate) => candidate.id === current.parentId)
    if (!parent) return '目标：父任务缺失（已脱离目标）'
    visited.add(parent.id)
    current = parent
  }
  return `目标：${formatTaskReference(snapshot, current.id)}`
}

function dueLabel(task: Task): string {
  if (task.hardDue) return `硬截止：${task.hardDue}`
  if (task.softDue) return `软截止：${task.softDue}`
  if (task.plannedEnd) return `计划结束：${task.plannedEnd}`
  return '截止：未设置'
}

function waitingDuration(task: Task, now: Date): string | null {
  if (!task.waitingFor) return null
  const parsed = Date.parse(`${task.waitingFor.since}T00:00:00.000Z`)
  const elapsed = now.getTime() - parsed
  if (!Number.isFinite(parsed) || elapsed < 0) return `等待时长：无法计算（自 ${task.waitingFor.since}）`
  return `等待时长：${Math.floor(elapsed / 86_400_000)} 天（自 ${task.waitingFor.since}）`
}

export function BoardCard({
  task,
  snapshot,
  submitting,
  selected,
  now,
  onStageChange,
  onEditTask,
}: BoardCardProps) {
  const title = formatTaskTitle(task)
  const workflow = getWorkflow(task.templateId)
  const inactive = task.lifecycle === 'done' || task.lifecycle === 'archived'
  const availability = getAvailability(snapshot, task.id)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const latestEvidence = summary.latestEvidence
  const blockers = formatBlockingDependencyTitles(snapshot, task.id)
  const availabilityReasons = formatAvailabilityReasons(snapshot, task.id)
  const waiting = waitingDuration(task, now)
  const evidenceLabel = latestEvidence
    ? `${latestEvidence.externalRef?.label.trim() || '未注明来源'} · ${formatEvidenceAge(latestEvidence.observedAt, now)}`
    : '暂无外部证据'
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    data: { taskId: task.id, templateId: task.templateId },
    disabled: submitting || inactive,
  })
  const style: CSSProperties = {
    transform: transform
      ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
      : undefined,
  }
  const checklistDone = task.checklist.filter((item) => item.done).length
  const classes = ['board-card', isDragging ? 'dragging' : '', selected ? 'is-selected' : '']
    .filter(Boolean).join(' ')
  const fullTitle = `完整标题：${title}`
  const goal = goalLabel(snapshot, task)
  const nextAction = formatNextAction(task)
  const evidenceDescription = formatLatestEvidence(latestEvidence, now)

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={classes}
      aria-label={`任务卡片：${title}`}
      aria-current={selected ? 'true' : undefined}
      data-task-id={task.id}
      data-primary-task={task.id}
      tabIndex={0}
      data-selected={selected ? 'true' : undefined}
    >
      <div className="board-card-heading">
        <div className="board-card-title-group">
          <p className="board-card-goal" title={goal}>{goal}</p>
          <h5 title={title}>{title}</h5>
        </div>
        <span className="board-stage-badge">{formatTaskStage(task)}</span>
        <button
          type="button"
          className="drag-handle"
          aria-label={`拖动任务：${title}`}
          disabled={submitting || inactive}
          {...listeners}
          {...attributes}
        >
          拖动
        </button>
      </div>

      <div className="board-card-status-line">
        <span className={`availability-badge ${availability.status}`}>
          执行状态：{formatAvailabilityStatus(availability.status)}
        </span>
        {task.lifecycle === 'done' && <span className="board-lifecycle">已完成</span>}
        {task.lifecycle === 'archived' && <span className="board-lifecycle">已归档</span>}
      </div>
      <p className="board-card-next" title={nextAction}>{nextAction}</p>
      <p className="board-card-facts">{formatCriteriaProgress(summary)} · {dueLabel(task)}</p>
      <p className="board-card-evidence" title={evidenceDescription}>最近证据：{evidenceLabel}</p>
      {latestEvidence?.conflict && <p className="board-card-alert">证据存在冲突，需人工核对</p>}
      {task.waitingFor && <p className="board-card-alert">等待对象：{task.waitingFor.person}；{waiting}</p>}
      {blockers.length > 0 && (
        <p className="board-card-alert" title={blockers.join('、')}>阻塞依赖：{blockers.join('、')}</p>
      )}
      {task.blockedPeople.length > 0 && (
        <p className="board-card-alert">阻塞人员：{task.blockedPeople.join('、')}</p>
      )}

      <details className="board-card-details">
        <summary>完整信息</summary>
        <dl>
          <div><dt>标题</dt><dd>{fullTitle}</dd></div>
          <div><dt>目标</dt><dd>{goal}</dd></div>
          <div><dt>下一行动</dt><dd>{nextAction}</dd></div>
          <div><dt>执行状态</dt><dd>{formatAvailabilityStatus(availability.status)}</dd></div>
          {availabilityReasons.length > 0 && <div><dt>状态原因</dt><dd>{availabilityReasons.join('；')}</dd></div>}
          {task.waitingFor && <div><dt>等待</dt><dd>等待对象：{task.waitingFor.person}；{waiting}；{task.waitingFor.note || '无等待说明'}</dd></div>}
          {blockers.length > 0 && <div><dt>阻塞依赖</dt><dd>{blockers.join('、')}</dd></div>}
          <div><dt>最近证据</dt><dd>{evidenceDescription}</dd></div>
          <div><dt>完成条件</dt><dd>{formatCriteriaProgress(summary)}</dd></div>
          <div><dt>截止</dt><dd>{dueLabel(task)}</dd></div>
          <div><dt>外部引用</dt><dd>{task.externalRefs.length > 0 ? task.externalRefs.map((reference) => reference.label).join('、') : '暂无外部引用'}</dd></div>
        </dl>
      </details>

      <details className="board-checklist">
        <summary>执行清单（{checklistDone}/{task.checklist.length} 项完成）</summary>
        {task.checklist.length > 0 && (
          <ul>
            {task.checklist.map((item) => (
              <li key={item.id}>{item.done ? '已完成' : '未完成'}：{item.text}</li>
            ))}
          </ul>
        )}
      </details>

      <div className="board-card-actions">
        <label>
          <span className="visually-hidden">调整阶段：{title}</span>
          <select
            aria-label={`调整阶段：${title}`}
            value={task.stageId}
            disabled={submitting || inactive}
            onChange={(event) => onStageChange(task.id, task.templateId, event.target.value)}
          >
            {workflow.stages.map((stage) => (
              <option key={stage.id} value={stage.id}>{stage.label}</option>
            ))}
          </select>
        </label>
        {onEditTask && (
          <button
            type="button"
            className="secondary-button"
            aria-label={`打开任务：${title}`}
            onClick={() => onEditTask(task.id)}
          >
            打开
          </button>
        )}
      </div>
    </article>
  )
}
