import type { Availability } from '../../shared/availability'
import { getAvailability } from '../../shared/availability'
import type { WorkspaceSnapshot } from '../../shared/model'
import { getTaskMap, type TaskMapBadge, type TaskMapNode } from '../../shared/task-map'

export interface TaskMapViewProps {
  snapshot: WorkspaceSnapshot
  onEditTask?: (taskId: string) => void
}

const badgeLabels: Record<TaskMapBadge, string> = {
  'missing-outcome': '缺少期望结果',
  'missing-next-action': '缺少下一行动',
  'missing-required-criteria': '缺少必需完成条件',
  'detached-origin': '脱离来源层级',
}

const availabilityLabels: Record<Availability, string> = {
  ready: '可推进',
  waiting: '等待中',
  blocked: '已阻塞',
  inactive: '已结束',
}

function displayTitle(title: string): string {
  return title.trim() || '未命名任务'
}

interface TaskMapItemProps extends TaskMapViewProps {
  node: TaskMapNode
}

function TaskMapItem({ node, snapshot, onEditTask }: TaskMapItemProps) {
  const { task } = node
  const title = displayTitle(task.title)
  const availability = getAvailability(snapshot, task.id)
  const taskTitle = (taskId: string) => displayTitle(
    snapshot.tasks.find((candidate) => candidate.id === taskId)?.title ?? `未知任务 ${taskId}`,
  )
  const dependencyTitle = (dependencyId: string) => {
    const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
    return dependency ? taskTitle(dependency.predecessorId) : `未知依赖 ${dependencyId}`
  }
  const blockers = availability.blockingDependencyIds.map(dependencyTitle)

  return (
    <li data-task-id={task.id} aria-label={`任务：${title}`}>
      <article className="map-node" aria-label={`地图节点：${title}`}>
        <div className="task-card-heading">
          <strong>{title}</strong>
          <span className={`availability-badge ${availability.status}`}>
            {availabilityLabels[availability.status]}
          </span>
          {onEditTask && (
            <button
              type="button"
              className="secondary-button"
              aria-label={`编辑任务：${title}`}
              onClick={() => onEditTask(task.id)}
            >
              编辑
            </button>
          )}
        </div>

        {node.badges.length > 0 && (
          <ul className="map-badges" aria-label={`待补全字段：${title}`}>
            {node.badges.map((badge) => <li key={badge}>{badgeLabels[badge]}</li>)}
          </ul>
        )}
        {node.confirmedDependencyIds.length > 0 && (
          <p>已确认依赖：{node.confirmedDependencyIds.map(taskTitle).join('、')}</p>
        )}
        {node.suggestedDependencyIds.length > 0 && (
          <p>AI 建议依赖：{node.suggestedDependencyIds.map(taskTitle).join('、')}</p>
        )}
        {blockers.length > 0 && <p>阻塞依赖：{blockers.join('、')}</p>}
        {task.waitingFor && <p>等待对象：{task.waitingFor.person}</p>}
        {task.blockedPeople.length > 0 && <p>阻塞人员：{task.blockedPeople.join('、')}</p>}
      </article>

      {node.children.length > 0 && (
        <ul className="task-map-children" aria-label={`子任务：${title}`}>
          {node.children.map((child) => (
            <TaskMapItem
              key={child.task.id}
              node={child}
              snapshot={snapshot}
              onEditTask={onEditTask}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

export function TaskMapView({ snapshot, onEditTask }: TaskMapViewProps) {
  const roots = getTaskMap(snapshot)

  return (
    <section className="view-panel task-map-view" aria-label="任务地图内容">
      <p className="view-description">按目标层级查看任务；依赖关系只作为摘要，不重复创建任务节点。</p>
      {roots.length === 0 ? <p>暂无任务，请先新建任务。</p> : (
        <ul className="task-map-tree" aria-label="目标层级">
          {roots.map((node) => (
            <TaskMapItem
              key={node.task.id}
              node={node}
              snapshot={snapshot}
              onEditTask={onEditTask}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
