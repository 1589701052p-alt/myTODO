import type { Task, WorkspaceSnapshot } from '../../../shared/model'
import { formatTaskReference, formatTaskTitle } from '../../view-models/task-display'

export interface InspectorRelationsProps {
  snapshot: WorkspaceSnapshot
  task: Task
  onSelectTask: (taskId: string) => void
}

export function InspectorRelations({ snapshot, task, onSelectTask }: InspectorRelationsProps) {
  const parent = task.parentId ? snapshot.tasks.find((candidate) => candidate.id === task.parentId) : undefined
  const children = snapshot.tasks.filter((candidate) => candidate.parentId === task.id)
  const dependencies = snapshot.dependencies.filter((dependency) =>
    dependency.predecessorId === task.id || dependency.successorId === task.id)

  const dependencyButton = (relatedId: string, direction: '前置' | '后续') => {
    const related = snapshot.tasks.find((candidate) => candidate.id === relatedId)
    if (!related) return <li key={`${direction}-${relatedId}`}>相关任务不存在</li>
    return (
      <li key={`${direction}-${related.id}`}>
        <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(related.id)}>
          {direction}任务：{formatTaskTitle(related)}
        </button>
      </li>
    )
  }

  const renderDependencyGroup = (source: 'human-report' | 'ai-suggested', label: string) => {
    const entries = dependencies.filter((dependency) => dependency.source === source)
    if (entries.length === 0) return null
    return (
      <div className="inspector-dependency-group">
        <h4>{label}</h4>
        <ul>
          {entries.map((dependency) => dependency.successorId === task.id
            ? dependencyButton(dependency.predecessorId, '前置')
            : dependencyButton(dependency.successorId, '后续'))}
        </ul>
      </div>
    )
  }

  return (
    <section className="inspector-section inspector-relations" aria-labelledby="inspector-relations-heading">
      <h3 id="inspector-relations-heading">父子、依赖与外部引用</h3>
      <div>
        <h4>上级任务</h4>
        {task.parentId === null ? <p>暂无上级任务</p> : parent ? (
          <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(parent.id)}>
            上级任务：{formatTaskTitle(parent)}
          </button>
        ) : <p>上级任务信息不可用：{formatTaskReference(snapshot, task.parentId)}</p>}
      </div>
      <div>
        <h4>子任务</h4>
        {children.length === 0 ? <p>暂无子任务</p> : (
          <ul>
            {children.map((child) => (
              <li key={child.id}>
                <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(child.id)}>
                  子任务：{formatTaskTitle(child)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4>依赖关系</h4>
        {dependencies.length === 0 && <p>暂无依赖关系</p>}
        {renderDependencyGroup('human-report', '已确认依赖')}
        {renderDependencyGroup('ai-suggested', 'AI 建议依赖')}
      </div>
      <div>
        <h4>外部引用</h4>
        {task.externalRefs.length === 0 ? <p>暂无外部引用</p> : (
          <ul>
            {task.externalRefs.map((reference, index) => (
              <li key={`${reference.kind}-${reference.label}-${index}`}>
                {reference.url ? (
                  <a href={reference.url} target="_blank" rel="noreferrer">{reference.label || '未命名外部引用'}</a>
                ) : reference.label || '未命名外部引用'}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
