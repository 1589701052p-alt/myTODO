import { useState } from 'react'
import type { Operation } from '../../shared/commands'
import { TaskEditor } from './TaskEditor'

export interface TaskCreateButtonProps {
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  onCreated?: () => void
}

export function TaskCreateButton({
  submitCommand,
  submitting = false,
  onCreated,
}: TaskCreateButtonProps) {
  const [open, setOpen] = useState(false)

  if (open) {
    return (
      <TaskEditor
        task={null}
        submitCommand={submitCommand}
        submitting={submitting}
        onCancel={() => setOpen(false)}
        onSaved={() => {
          setOpen(false)
          onCreated?.()
        }}
      />
    )
  }

  return (
    <button type="button" className="primary-button" onClick={() => setOpen(true)}>
      新建任务
    </button>
  )
}
