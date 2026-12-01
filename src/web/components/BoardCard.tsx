import { useDraggable } from '@dnd-kit/core'
import type { CSSProperties } from 'react'
import { getAvailability } from '../../shared/availability'
import { isClosedLifecycle, type Dependency, type Task, type WorkflowId, type WorkspaceSnapshot } from '../../shared/model'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import { getWorkflow } from '../../shared/workflows'
import {
  formatAvailabilityStatus,
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatTaskReference,
  formatTaskTitle,
} from '../view-models/task-display'
import type { GuidedRelationCreation } from './create/create-operations'

export type StageChange = (taskId: string, templateId: WorkflowId, stageId: string) => void
export type CreateRelatedTask = (kind: GuidedRelationCreation, sourceTaskId: string) => void

export interface BoardCardProps {
  task: Task
  snapshot: WorkspaceSnapshot
  submitting: boolean
  selected: boolean
  now: Date
  onStageChange: StageChange
  onEditTask?: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
}

function goalLabel(snapshot: WorkspaceSnapshot, task: Task): string | null {
  if (!task.parentId) return null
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

function dueLabel(task: Task): string | null {
  if (task.hardDue) return `硬截止：${task.hardDue}`
  if (task.softDue) return `软截止：${task.softDue}`
  if (task.plannedEnd) return `计划结束：${task.plannedEnd}`
  return null
}

function waitingDuration(task: Task, now: Date): string | null {
  if (!task.waitingFor) return null
  const parsed = Date.parse(`${task.waitingFor.since}T00:00:00.000Z`)
  const elapsed = now.getTime() - parsed
  if (!Number.isFinite(parsed) || elapsed < 0) return `等待时长：无法计算（自 ${task.waitingFor.since}）`
  return `等待时长：${Math.floor(elapsed / 86_400_000)} 天（自 ${task.waitingFor.since}）`
}

function relatedTaskId(dependency: Dependency, taskId: string): string {
  return dependency.predecessorId === taskId ? dependency.successorId : dependency.predecessorId
}

export function BoardCard({
  task,
  snapshot,
  submitting,
  selected,
  now,
  onStageChange,
  onEditTask,
  onCreateRelated,
}: BoardCardProps) {
  const title = formatTaskTitle(task)
  const workflow = getWorkflow(task.templateId)
  const inactive = isClosedLifecycle(task.lifecycle)
  const availability = getAvailability(snapshot, task.id)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const latestEvidence = summary.latestEvidence
  const waiting = waitingDuration(task, now)
  const evidenceLabel = latestEvidence
    ? `${latestEvidence.externalRef?.label.trim() || '未注明来源'} · ${formatEvidenceAge(latestEvidence.observedAt, now)}`
    : null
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
  const goal = goalLabel(snapshot, task)
  const nextAction = task.nextAction.trim()
  const evidenceDescription = latestEvidence ? formatLatestEvidence(latestEvidence, now) : null
  const relationships = snapshot.dependencies
    .filter((dependency) => dependency.predecessorId === task.id || dependency.successorId === task.id)
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)

  const relationshipLabel = (dependency: Dependency, related: Task): string => {
    if (dependency.kind === 'related') return `关联任务：${formatTaskTitle(related)}`
    if (dependency.source === 'ai-suggested') {
      return dependency.successorId === task.id
        ? `AI 建议前置任务：${formatTaskTitle(related)}（不阻塞）`
        : `AI 建议后续任务：${formatTaskTitle(related)}（不阻塞）`
    }
    return dependency.successorId === task.id
      ? `该任务依赖于：${formatTaskTitle(related)}`
      : `${formatTaskTitle(related)} 依赖于该任务`
  }

  const hasMore = summary.criteriaRequired > 0 || Boolean(latestEvidence)
    || relationships.length > 0 || task.checklist.length > 0 || Boolean(onCreateRelated)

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
          {goal && <p className="board-card-goal" title={goal}>{goal}</p>}
          <h5 title={title}>{title}</h5>
        </div>
        <button
          type="button"
          className="drag-handle"
          aria-label={`拖动任务：${title}`}
          disabled={submitting || inactive}
          {...listeners}
          {...attributes}
        >
          ⠿
        </button>
      </div>

      <div className="board-card-status-line">
        <span className={`board-card-dot ${availability.status}`} aria-hidden="true" />
        <span className={`availability-badge ${availability.status}`}>
          {formatAvailabilityStatus(availability.status)}
        </span>
        {task.lifecycle === 'done' && <span className="board-lifecycle">已完成</span>}
        {task.lifecycle === 'discarded' && <span className="board-lifecycle">已废弃</span>}
        {task.lifecycle === 'archived' && <span className="board-lifecycle">已归档</span>}
      </div>
      {nextAction && nextAction !== title && <p className="board-card-next" title={nextAction}>{nextAction}</p>}
      {!nextAction && onEditTask && (
        <button type="button" className="secondary-button board-card-plan" aria-label={`规划第一步：${title}`} onClick={() => onEditTask(task.id)}>
          规划第一步
        </button>
      )}
      {dueLabel(task) && <p className="board-card-facts">{dueLabel(task)}</p>}
      {latestEvidence?.conflict && <p className="board-card-alert">证据存在冲突，需人工核对</p>}
      {task.waitingFor && <p className="board-card-alert">等待对象：{task.waitingFor.person}；{waiting}</p>}
      {task.blockedPeople.length > 0 && (
        <p className="board-card-alert">阻塞人员：{task.blockedPeople.join('、')}</p>
      )}

      {hasMore && (
        <details className="board-card-more">
          <summary>更多</summary>
          {summary.criteriaRequired > 0 && <p className="board-card-facts">{formatCriteriaProgress(summary)}</p>}
          {latestEvidence && evidenceLabel && (
            <p className="board-card-evidence" title={evidenceDescription ?? undefined}>最近证据：{evidenceLabel}</p>
          )}
          {relationships.length > 0 && (
            <ul className="board-card-relations" aria-label={`任务关系：${title}`}>
              {relationships.map((dependency) => {
                const related = snapshot.tasks.find((candidate) => candidate.id === relatedTaskId(dependency, task.id))
                if (!related) return <li key={dependency.id}>关系任务不可用</li>
                const label = relationshipLabel(dependency, related)
                return (
                  <li key={dependency.id}>
                    {onEditTask ? (
                      <button type="button" className="board-card-relation-link" aria-label={label} onClick={() => onEditTask(related.id)}>{label}</button>
                    ) : label}
                  </li>
                )
              })}
            </ul>
          )}
          {task.checklist.length > 0 && (
            <details className="board-checklist">
              <summary>执行清单（{checklistDone}/{task.checklist.length} 项完成）</summary>
              <ul>
                {task.checklist.map((item) => (
                  <li key={item.id}>{item.done ? '已完成' : '未完成'}：{item.text}</li>
                ))}
              </ul>
            </details>
          )}
          {onCreateRelated && (
            <details className="board-card-add-relations">
              <summary>添加关系</summary>
              <div className="board-card-add-relation-actions">
                <button type="button" className="secondary-button" onClick={() => onCreateRelated('successor', task.id)}>新建后续任务</button>
                <button type="button" className="secondary-button" onClick={() => onCreateRelated('related', task.id)}>新建关联任务</button>
              </div>
            </details>
          )}
        </details>
      )}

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
          <button type="button" className="secondary-button" aria-label={`打开任务：${title}`} onClick={() => onEditTask(task.id)}>
            打开
          </button>
        )}
      </div>
    </article>
  )
}
