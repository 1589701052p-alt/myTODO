import { useState } from 'react'
import type { Task, WorkspaceSnapshot } from '../../../shared/model'
import type { CreateRelatedTask } from '../BoardCard'
import { InspectorRelations } from './InspectorRelations'

export interface InspectorMoreMenuProps {
  task: Task
  snapshot: WorkspaceSnapshot
  onSelectTask: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
  onRemoveRelation?: (dependencyId: string) => void
  submitting: boolean
}

export function InspectorMoreMenu({
  task,
  snapshot,
  onSelectTask,
  onCreateRelated,
  onRemoveRelation,
  submitting,
}: InspectorMoreMenuProps) {
  const [open, setOpen] = useState(false)
  if (!onCreateRelated && !onRemoveRelation) return null
  return (
    <div className="inspector-more-menu">
      <button
        type="button"
        className="secondary-button inspector-more-toggle"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >更多任务操作</button>
      {open && (
        <div className="inspector-more-menu-body">
          <InspectorRelations
            snapshot={snapshot}
            task={task}
            onSelectTask={onSelectTask}
            onCreateRelated={onCreateRelated}
            onRemoveRelation={onRemoveRelation}
            submitting={submitting}
          />
        </div>
      )}
    </div>
  )
}