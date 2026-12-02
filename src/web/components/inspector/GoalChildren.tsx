import type { Operation } from '../../../shared/commands'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatTaskTitle } from '../../view-models/task-display'
import { buildSequenceReorderOperations } from '../create/create-operations'

export interface GoalChildrenProps {
  task: Task
  snapshot: WorkspaceSnapshot
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onSelectTask: (taskId: string) => void
}

function leafStepsOf(snapshot: WorkspaceSnapshot, rootId: string): Task[] {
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
  return descendants.filter((descendant) => !snapshot.tasks.some((candidate) => candidate.parentId === descendant.id))
}

export function GoalChildren({ task, snapshot, submitCommand, submitting, onSelectTask }: GoalChildrenProps) {
  const children = snapshot.tasks
    .filter((candidate) => candidate.parentId === task.id)
    .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  if (children.length === 0) return null
  const leafSteps = leafStepsOf(snapshot, task.id)
  const awaitingAcceptance = !isClosedLifecycle(task.lifecycle)
    && leafSteps.length > 0 && leafSteps.every((leaf) => leaf.lifecycle === 'done')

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
    <section className="inspector-section goal-children" aria-labelledby="goal-children-heading">
      <h3 id="goal-children-heading">步骤顺序（{children.length} 项）</h3>
      <ol className="goal-children-list" aria-label={`步骤顺序：${formatTaskTitle(task)}`}>
        {children.map((child, index) => (
          <li key={child.id}>
            <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(child.id)}>
              {formatTaskTitle(child)}
            </button>
            <div className="goal-children-actions">
              <button type="button" className="secondary-button" aria-label={`上移步骤：${formatTaskTitle(child)}`} disabled={submitting || index === 0} onClick={() => moveStep(index, -1)}>上移</button>
              <button type="button" className="secondary-button" aria-label={`下移步骤：${formatTaskTitle(child)}`} disabled={submitting || index === children.length - 1} onClick={() => moveStep(index, 1)}>下移</button>
            </div>
          </li>
        ))}
      </ol>
      {awaitingAcceptance && <p className="goal-children-awaiting">所有步骤已完成，待确认完成</p>}
    </section>
  )
}