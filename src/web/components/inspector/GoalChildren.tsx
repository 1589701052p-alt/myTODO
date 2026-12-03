import type { Operation } from '../../../shared/commands'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatTaskTitle } from '../../view-models/task-display'
import { buildSequenceReorderOperations } from '../create/create-operations'
import { orderedSteps } from '../../view-models/next-action'

export interface GoalChildrenProps {
  task: Task
  snapshot: WorkspaceSnapshot
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onSelectTask: (taskId: string) => void
  readOnly?: boolean
}

export interface StepReorderComposerProps {
  task: Task
  snapshot: WorkspaceSnapshot
  steps: Task[]
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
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

export function StepReorderComposer({ task, snapshot, steps, submitCommand, submitting }: StepReorderComposerProps) {
  if (steps.length === 0) return null

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (submitting || target < 0 || target >= steps.length) return
    const ordered = [...steps]
    ;[ordered[index], ordered[target]] = [ordered[target], ordered[index]]
    void submitCommand(
      buildSequenceReorderOperations(snapshot, task.id, ordered.map((child) => child.id)),
      '调整步骤顺序',
    )
  }

  return (
    <div className="card-composer card-step-reorder">
      <h4>调整顺序</h4>
      <div className="card-step-reorder-list">
        {steps.map((child, index) => (
          <div className="card-step-reorder-row" key={child.id}>
            <span>{formatTaskTitle(child)}</span>
            <div className="goal-children-actions">
              <button type="button" className="secondary-button goal-children-move" aria-label={`上移步骤：${formatTaskTitle(child)}`} disabled={submitting || index === 0} onClick={() => moveStep(index, -1)}>↑</button>
              <button type="button" className="secondary-button goal-children-move" aria-label={`下移步骤：${formatTaskTitle(child)}`} disabled={submitting || index === steps.length - 1} onClick={() => moveStep(index, 1)}>↓</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function GoalChildren({ task, snapshot, submitCommand, submitting, onSelectTask, readOnly = false }: GoalChildrenProps) {
  const children = orderedSteps(snapshot, task.id)
  if (children.length === 0) return null
  const leafSteps = leafStepsOf(snapshot, task.id)
  const awaitingAcceptance = !isClosedLifecycle(task.lifecycle)
    && leafSteps.length > 0 && leafSteps.every((leaf) => leaf.lifecycle === 'done')

  return (
    <section className="inspector-section goal-children card-facts" aria-labelledby="goal-children-heading">
      <h3 id="goal-children-heading">步骤顺序（{children.length} 项）</h3>
      <ol className="goal-children-list card-fact-list" aria-label={`步骤顺序：${formatTaskTitle(task)}`}>
        {children.map((child) => (
          <li key={child.id}>
            <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(child.id)}>
              {formatTaskTitle(child)}
            </button>
          </li>
        ))}
      </ol>
      {awaitingAcceptance && <p className="goal-children-awaiting">所有步骤已完成，待确认完成</p>}
      {!readOnly && (
        <StepReorderComposer
          task={task}
          snapshot={snapshot}
          steps={children}
          submitCommand={submitCommand}
          submitting={submitting}
        />
      )}
    </section>
  )
}
