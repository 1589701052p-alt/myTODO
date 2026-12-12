export interface TaskCreateButtonProps {
  onOpenPicker: () => void
  submitting?: boolean
}

/** The single workspace entry point; App renders the modal picker at top level. */
export function TaskCreateButton({ onOpenPicker, submitting = false }: TaskCreateButtonProps) {
  return (
    <div className="task-create-menu">
      <button
        type="button"
        className="primary-button"
        disabled={submitting}
        onClick={onOpenPicker}
      >新建任务</button>
    </div>
  )
}
