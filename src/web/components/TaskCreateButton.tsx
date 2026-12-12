import { useRef, useState } from 'react'
import type { WorkflowId } from '../../shared/model'
import { TemplatePickerDialog } from './TemplatePickerDialog'

export interface TaskCreateButtonProps {
  onCreate: (templateId: WorkflowId) => void
  submitting?: boolean
}

export function TaskCreateButton({ onCreate, submitting = false }: TaskCreateButtonProps) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const cancel = () => {
    setPickerOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  return (
    <div className="task-create-menu">
      <button
        ref={triggerRef}
        type="button"
        className="primary-button"
        disabled={submitting}
        onClick={() => setPickerOpen(true)}
      >新建任务</button>
      {pickerOpen && (
        <TemplatePickerDialog
          onCancel={cancel}
          onPick={(templateId) => {
            setPickerOpen(false)
            onCreate(templateId)
          }}
        />
      )}
    </div>
  )
}
