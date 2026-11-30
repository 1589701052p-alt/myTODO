import { useDroppable } from '@dnd-kit/core'
import type { Task, WorkflowId, WorkspaceSnapshot } from '../../shared/model'
import { getWorkflow } from '../../shared/workflows'
import { BoardCard, type CreateRelatedTask, type StageChange } from './BoardCard'

export interface BoardColumnProps {
  workflowId: WorkflowId
  stageId: string
  label: string
  tasks: Task[]
  snapshot: WorkspaceSnapshot
  submitting: boolean
  selectedTaskId?: string
  now: Date
  onStageChange: StageChange
  onEditTask?: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
}

export function BoardColumn({
  workflowId,
  stageId,
  label,
  tasks,
  snapshot,
  submitting,
  selectedTaskId,
  now,
  onStageChange,
  onEditTask,
  onCreateRelated,
}: BoardColumnProps) {
  const workflow = getWorkflow(workflowId)
  const wip = tasks.filter((task) =>
    task.lifecycle !== 'done' && task.lifecycle !== 'discarded' && task.lifecycle !== 'archived').length
  const { setNodeRef, isOver } = useDroppable({
    id: `${workflowId}:${stageId}`,
    data: { templateId: workflowId, stageId },
    disabled: submitting,
  })

  return (
    <section
      ref={setNodeRef}
      className={isOver ? 'board-column drag-over' : 'board-column'}
      aria-label={`${workflow.label}：${label}`}
      data-leaf-count={tasks.length}
      data-wip-count={wip}
    >
      <div className="board-column-heading">
        <h4>{label}</h4>
        <p><span>{tasks.length} 项</span><span>WIP {wip}</span></p>
      </div>
      <div className="board-column-cards" data-workspace-scroller={`board-column:${workflowId}:${stageId}`}>
        {tasks.length === 0 ? <p className="empty-column">暂无叶子任务</p> : tasks.map((task) => (
          <BoardCard
            key={task.id}
            task={task}
            snapshot={snapshot}
            submitting={submitting}
            selected={selectedTaskId === task.id}
            now={now}
            onStageChange={onStageChange}
            onEditTask={onEditTask}
            onCreateRelated={onCreateRelated}
          />
        ))}
      </div>
    </section>
  )
}
