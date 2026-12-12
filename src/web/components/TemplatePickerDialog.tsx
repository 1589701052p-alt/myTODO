import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import type { WorkflowId } from '../../shared/model'
import { WORKFLOWS } from '../../shared/workflows'
import { acquireScrollLock } from '../workspace/scroll-lock'

const STORAGE_KEY = 'workbench:create-template'
const templates = Object.values(WORKFLOWS)

function isWorkflowId(value: unknown): value is WorkflowId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(WORKFLOWS, value)
}

function lastUsedTemplate(): WorkflowId {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (isWorkflowId(stored)) return stored
  } catch {
    // Private mode, disabled storage or a throwing Storage implementation.
  }
  return 'development'
}

function rememberTemplate(templateId: WorkflowId): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, templateId)
  } catch {
    // Remembering the choice is a convenience, never a prerequisite.
  }
}

export interface TemplatePickerDialogProps {
  onPick: (templateId: WorkflowId) => void
  onCancel: () => void
  onRestoreFocus?: () => void
}

export function TemplatePickerDialog({ onPick, onCancel, onRestoreFocus }: TemplatePickerDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const pickedRef = useRef(false)
  const backdropPressRef = useRef(false)
  const restoreFocusRef = useRef(onRestoreFocus)
  restoreFocusRef.current = onRestoreFocus
  const [previousFocus] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const [selected, setSelected] = useState<WorkflowId>(lastUsedTemplate)

  useEffect(() => {
    // A click on the non-interactive header would otherwise leave focus on
    // body, where neither this dialog's nor App's Escape handler sees the key.
    const dialog = dialogRef.current
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const release = acquireScrollLock({ documentElement: true })
    return () => {
      release()
      // On a pick the create dialog takes over focus; only a cancel returns it
      // to the 「新建任务」 trigger. Cleanup runs after the inert attribute on
      // .workspace-background was removed for this commit.
      if (pickedRef.current) return
      const operable = previousFocus?.isConnected && !previousFocus.matches(':disabled')
        && !previousFocus.closest('[inert], [hidden], [aria-hidden="true"]')
      if (operable) previousFocus.focus({ preventScroll: true })
      else restoreFocusRef.current?.()
    }
  }, [previousFocus])

  const pick = () => {
    pickedRef.current = true
    rememberTemplate(selected)
    onPick(selected)
  }

  const handleKeyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
      return
    }
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'radio') {
      event.preventDefault()
      pick()
      return
    }
    if (event.key !== 'Tab') return
    const dialog = dialogRef.current
    if (!dialog) return
    // Browsers tab only the CHECKED radio of a group; the trap must use the
    // actually tabbable set or Shift+Tab from it escapes the aria-modal dialog.
    const tabbable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]'))
      .filter((element) => !(element instanceof HTMLInputElement && element.type === 'radio' && !element.checked))
    const first = tabbable[0]
    const last = tabbable[tabbable.length - 1]
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    pick()
  }

  return (
    <div
      className="template-picker-backdrop"
      onMouseDown={(event) => {
        // Remember the press origin; cancelling on press removes the backdrop
        // before mouseup and leaks the click to whatever is underneath.
        backdropPressRef.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        const pressStartedOnBackdrop = backdropPressRef.current
        backdropPressRef.current = false
        if (!pressStartedOnBackdrop) return
        // The dialog is a child of the backdrop: only a click landing on the
        // backdrop itself is a backdrop click (a press inside the dialog that
        // is released over the backdrop dispatches click on the backdrop too).
        if (event.target !== event.currentTarget) return
        onCancel()
      }}
    >
      <section
        ref={dialogRef}
        className="template-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="选择流程模板"
        tabIndex={-1}
        onKeyDown={handleKeyboard}
      >
        <header className="template-picker-heading">
          <p className="view-kicker">先选流程，再记录任务</p>
          <h2>选择流程模板</h2>
        </header>
        <form onSubmit={submit}>
          <fieldset className="template-picker-options">
            <legend>流程模板</legend>
            {templates.map((workflow) => (
              <label
                key={workflow.id}
                className={`template-picker-card${selected === workflow.id ? ' is-selected' : ''}`}
              >
                <input
                  type="radio"
                  name="workflow-template"
                  aria-label={workflow.label}
                  value={workflow.id}
                  checked={selected === workflow.id}
                  autoFocus={selected === workflow.id}
                  onChange={() => setSelected(workflow.id)}
                />
                <span className="template-picker-card-title">{workflow.label}</span>
                <span className="template-picker-stage-count">{workflow.stages.length} 个阶段</span>
                <span className="template-picker-stage-chain">
                  {workflow.stages.map((stage) => stage.label).join(' → ')}
                </span>
              </label>
            ))}
          </fieldset>
          <footer className="template-picker-footer">
            <button type="button" className="secondary-button" onClick={onCancel}>取消</button>
            <button type="submit" className="primary-button">下一步</button>
          </footer>
        </form>
      </section>
    </div>
  )
}
