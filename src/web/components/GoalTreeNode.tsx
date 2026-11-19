import { useId } from 'react'
import { getAvailability } from '../../shared/availability'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import type { WorkspaceSnapshot } from '../../shared/model'
import type { TaskMapBadge, TaskMapNode } from '../../shared/task-map'
import {
  formatAvailabilityStatus,
  formatBlockingDependencyTitles,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'
import { GoalSummary } from './GoalSummary'

const badgeLabels: Record<TaskMapBadge, string> = {
  'missing-outcome': '缺少期望结果',
  'missing-next-action': '缺少下一行动',
  'missing-required-criteria': '缺少必需完成条件',
  'detached-origin': '脱离来源层级',
}

export interface GoalTreeNodeProps {
  node: TaskMapNode
  snapshot: WorkspaceSnapshot
  now: Date
  expandedIds: ReadonlySet<string>
  visibleNodeIds: ReadonlySet<string>
  eligibleTaskIds?: ReadonlySet<string>
  cycleTaskIds: ReadonlySet<string>
  selectedTaskId?: string
  onToggle: (taskId: string) => void
  onOpenTask?: (taskId: string) => void
}

interface DependencyLinksProps {
  label: string
  buttonPrefix: string
  predecessorIds: string[]
  snapshot: WorkspaceSnapshot
  onOpenTask?: (taskId: string) => void
}

function DependencyLinks({
  label,
  buttonPrefix,
  predecessorIds,
  snapshot,
  onOpenTask,
}: DependencyLinksProps) {
  if (predecessorIds.length === 0) return null
  return (
    <p className="map-dependency-group">
      <span>{label}：</span>
      {predecessorIds.map((predecessorId, index) => {
        const predecessor = snapshot.tasks.find((candidate) => candidate.id === predecessorId)
        const title = predecessor ? formatTaskTitle(predecessor) : '未知任务（已缺失）'
        return (
          <span key={predecessorId}>
            {index > 0 && '、'}
            {predecessor && onOpenTask ? (
              <button
                type="button"
                className="map-dependency-link"
                aria-label={`打开${buttonPrefix}：${title}`}
                title={`跳转至${buttonPrefix}：${title}`}
                onClick={() => onOpenTask(predecessorId)}
              >
                {title}
              </button>
            ) : title}
          </span>
        )
      })}
    </p>
  )
}

export function GoalTreeNode({
  node,
  snapshot,
  now,
  expandedIds,
  visibleNodeIds,
  eligibleTaskIds,
  cycleTaskIds,
  selectedTaskId,
  onToggle,
  onOpenTask,
}: GoalTreeNodeProps) {
  const instanceId = useId()
  const { task } = node
  const title = formatTaskTitle(task)
  const children = node.children.filter((child) => visibleNodeIds.has(child.task.id))
  const hasChildren = node.children.length > 0
  const expanded = children.length > 0 && expandedIds.has(task.id)
  const selected = selectedTaskId === task.id
  const filteredOut = eligibleTaskIds ? !eligibleTaskIds.has(task.id) : false
  const compactFilteredContext = filteredOut && expanded && hasChildren
  const orphan = task.parentId !== null && !snapshot.tasks.some((candidate) => candidate.id === task.parentId)
  const availability = getAvailability(snapshot, task.id)
  const blockers = formatBlockingDependencyTitles(snapshot, task.id)
  const latestEvidence = hasChildren ? null : summarizeTaskProgress(snapshot, task.id).latestEvidence
  const articleId = `goal-map-node-${instanceId}`
  const childrenId = `goal-map-children-${instanceId}`

  return (
    <li
      data-task-id={task.id}
      data-filtered-context={filteredOut ? 'true' : undefined}
      aria-label={`任务：${title}`}
    >
      <article
        id={articleId}
        className={`map-node${hasChildren ? ' is-goal' : ' is-leaf'}${selected ? ' is-selected' : ''}`}
        data-primary-task={filteredOut ? undefined : task.id}
        tabIndex={filteredOut ? undefined : 0}
        aria-label={`地图节点：${title}`}
      >
        <div className="map-node-heading">
          {children.length > 0 && (
            <button
              type="button"
              className="map-expansion"
              aria-label={`${expanded ? '折叠' : '展开'}目标：${title}`}
              aria-expanded={expanded}
              aria-controls={childrenId}
              onClick={() => onToggle(task.id)}
            >
              <span aria-hidden="true">{expanded ? '−' : '+'}</span>
            </button>
          )}
          <div className="map-title-group">
            {compactFilteredContext ? (
              <div className="map-context-compact" role="note" aria-label={`筛选上下文：${title}`}>
                <span className="map-stage-badge">{formatTaskStage(task)}</span>
                <span className={`availability-badge ${availability.status}`}>
                  {formatAvailabilityStatus(availability.status)}
                </span>
              </div>
            ) : <span className="map-node-kind">{hasChildren ? '目标' : '任务'}</span>}
            <strong title={title}>{title}</strong>
          </div>
          {onOpenTask && (
            <button
              type="button"
              className="secondary-button map-node-open"
              aria-label={`查看任务：${title}`}
              aria-current={selected ? 'true' : undefined}
              onClick={() => onOpenTask(task.id)}
            >
              查看
            </button>
          )}
        </div>

        {filteredOut && !compactFilteredContext && (
          <p className="map-context-label">
            {hasChildren ? '当前筛选外的目标上下文；汇总基于完整层级。' : '当前筛选外的导航目标。'}
          </p>
        )}
        {orphan && <p className="map-hierarchy-warning">层级提醒：原父级缺失，已作为独立目标显示。</p>}
        {cycleTaskIds.has(task.id) && (
          <p className="map-hierarchy-warning">层级提醒：检测到循环父子关系，已按单一可导航路径显示，未重复创建节点。</p>
        )}

        {hasChildren ? (
          !expanded && <GoalSummary task={task} snapshot={snapshot} now={now} onOpenTask={onOpenTask} />
        ) : (
          <div className="map-leaf-details">
            <div className="map-leaf-status">
              <span className="map-stage-badge">{formatTaskStage(task)}</span>
              <span className={`availability-badge ${availability.status}`}>
                {formatAvailabilityStatus(availability.status)}
              </span>
            </div>
            <p>{formatNextAction(task)}</p>
            {task.waitingFor && <p>等待对象：{task.waitingFor.person}</p>}
            {task.blockedPeople.length > 0 && <p>阻塞人员：{task.blockedPeople.join('、')}</p>}
            {blockers.length > 0 && <p>阻塞依赖：{blockers.join('、')}</p>}
            <p className="map-leaf-evidence" title={formatLatestEvidence(latestEvidence, now)}>
              最近外部证据：{latestEvidence
                ? `${latestEvidence.externalRef?.label.trim() || '未注明来源'} · ${formatEvidenceAge(latestEvidence.observedAt, now)}`
                : '暂无外部证据'}
            </p>
            {latestEvidence?.conflict && <p className="map-evidence-alert">证据存在冲突，需人工核对</p>}
          </div>
        )}

        {node.badges.length > 0 && !compactFilteredContext && (
          <ul className="map-badges" aria-label={`待补全字段：${title}`}>
            {node.badges.map((badge) => <li key={badge}>{badgeLabels[badge]}</li>)}
          </ul>
        )}
        <div className="map-dependencies">
          <DependencyLinks
            label="已确认依赖"
            buttonPrefix="已确认依赖"
            predecessorIds={node.confirmedDependencyIds}
            snapshot={snapshot}
            onOpenTask={onOpenTask}
          />
          <DependencyLinks
            label="AI 建议依赖"
            buttonPrefix=" AI 建议依赖"
            predecessorIds={node.suggestedDependencyIds}
            snapshot={snapshot}
            onOpenTask={onOpenTask}
          />
        </div>
      </article>

      {children.length > 0 && (
        <ul id={childrenId} className="task-map-children" aria-label={`子任务：${title}`} hidden={!expanded}>
          {children.map((child) => (
            <GoalTreeNode
              key={child.task.id}
              node={child}
              snapshot={snapshot}
              now={now}
              expandedIds={expandedIds}
              visibleNodeIds={visibleNodeIds}
              eligibleTaskIds={eligibleTaskIds}
              cycleTaskIds={cycleTaskIds}
              selectedTaskId={selectedTaskId}
              onToggle={onToggle}
              onOpenTask={onOpenTask}
            />
          ))}
        </ul>
      )}
    </li>
  )
}
