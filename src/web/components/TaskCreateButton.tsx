import { useState } from 'react'
import type { WorkflowId } from '../../shared/model'

export interface TaskCreateButtonProps {
  onCreate: (templateId: WorkflowId) => void
  submitting?: boolean
}

export function TaskCreateButton({ onCreate, submitting = false }: TaskCreateButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <div className="task-create-menu">
      <button type="button" className="primary-button" disabled={submitting} onClick={() => onCreate('simple')}>
        新建任务
      </button>
      <button
        type="button"
        className="secondary-button task-create-menu-toggle"
        aria-label="更多：选择新建任务类型"
        aria-expanded={menuOpen}
        disabled={submitting}
        onClick={() => setMenuOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setMenuOpen(false)
        }}
      >更多</button>
      {menuOpen && (
        <div className="task-create-menu-popover" role="menu" aria-label="任务创建类型">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false)
              onCreate('development')
            }}
          >新建开发任务</button>
        </div>
      )}
    </div>
  )
}
