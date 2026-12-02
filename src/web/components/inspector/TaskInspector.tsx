import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Operation } from '../../../shared/commands'
import { getAvailability } from '../../../shared/availability'
import { isClosedLifecycle, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { summarizeTaskProgress } from '../../../shared/progress-summary'
import { formatTaskTitle } from '../../view-models/task-display'
import type { WorkspaceAction } from '../../workspace/types'
import type { WorkspaceSelectionGuard } from '../../workspace/WorkspaceContext'
import { acquireScrollLock } from '../../workspace/scroll-lock'
import { useMediaQuery } from '../../workspace/use-media-query'
import type { CreateRelatedTask } from '../BoardCard'
import { InspectorActivity } from './InspectorActivity'
import { GoalChildren } from './GoalChildren'
import { InspectorMoreMenu } from './InspectorMoreMenu'
import { InspectorOverview } from './InspectorOverview'
import { InspectorProgress } from './InspectorProgress'
import { InspectorRelations } from './InspectorRelations'
import { LifecycleActions } from './LifecycleActions'
import { QuickActions } from './QuickActions'
import { SectionEditor } from './SectionEditor'

export interface TaskInspectorProps {
  task: Task | null
  snapshot: WorkspaceSnapshot
  activeAction: WorkspaceAction | null
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  commandError?: string | null
  onActionChange: (action: WorkspaceAction | null) => void
  onClose: () => void
  obscured?: boolean
  onSelectTask: (taskId: string) => void
  onShowHistory: () => void
  onCreateRelated?: CreateRelatedTask
  registerSelectionGuard?: (guard: WorkspaceSelectionGuard) => () => void
  onRequestDelete?: (taskId: string) => void
}

const quickActions: Array<{ action: Exclude<WorkspaceAction, 'details'>; label: string }> = [
  { action: 'progress', label: '记录进展' },
  { action: 'evidence', label: '添加证据' },
  { action: 'waiting', label: '设置等待' },
]

export function TaskInspector({
  task,
  snapshot,
  activeAction,
  submitCommand,
  submitting = false,
  commandError = null,
  onActionChange,
  onClose,
  obscured = false,
  onSelectTask,
  onShowHistory,
  onCreateRelated,
  registerSelectionGuard,
  onRequestDelete,
}: TaskInspectorProps) {
  const [dirty, setDirty] = useState(false)
  const [lifecycleDirty, setLifecycleDirty] = useState(false)
  const mobile = useMediaQuery('(max-width: 800px)')
  const [portalHost] = useState(() => document.createElement('div'))
  const [visualViewportStyle, setVisualViewportStyle] = useState<CSSProperties>({})
  const desktopDockRef = useRef<HTMLDivElement | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const inspectorRef = useRef<HTMLElement | null>(null)
  const dirtyRef = useRef(dirty)
  const mountedRef = useRef(false)
  const identityRef = useRef<{ taskId: string | null; action: WorkspaceAction | null }>({
    taskId: null, action: null,
  })
  const previousActionRef = useRef<WorkspaceAction | null>(activeAction)
  dirtyRef.current = dirty || lifecycleDirty
  identityRef.current = { taskId: task?.id ?? null, action: activeAction }
  const title = task ? formatTaskTitle(task) : '任务检查器'
  const summary = useMemo(() => task ? summarizeTaskProgress(snapshot, task.id) : null, [snapshot, task])
  const entries = useMemo(() => task
    ? snapshot.progressEntries.filter((entry) => entry.taskId === task.id)
    : [], [snapshot.progressEntries, task])

  const registerForm = useCallback((form: HTMLFormElement | null) => {
    formRef.current = form
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useLayoutEffect(() => {
    portalHost.className = 'task-inspector-portal-host'
    const parent = mobile ? document.body : desktopDockRef.current
    parent?.appendChild(portalHost)
  }, [mobile, portalHost])

  useLayoutEffect(() => () => {
    portalHost.remove()
  }, [portalHost])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!mobile || !viewport || window.innerWidth <= 800) {
      setVisualViewportStyle({})
      return
    }
    const update = () => {
      if (viewport.scale <= 1) {
        setVisualViewportStyle({})
        return
      }
      setVisualViewportStyle({
        position: 'fixed',
        left: viewport.offsetLeft,
        top: viewport.offsetTop,
        right: 'auto',
        bottom: 'auto',
        width: viewport.width,
        height: viewport.height,
        maxHeight: 'none',
      })
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [mobile])

  useEffect(() => registerSelectionGuard?.(() => {
    return !dirtyRef.current || window.confirm('当前操作有未保存修改，确定放弃吗？')
  }), [registerSelectionGuard])

  useEffect(() => {
    setDirty(false)
    setLifecycleDirty(false)
  }, [activeAction, task?.id])

  useLayoutEffect(() => {
    if (obscured) return
    const dialog = inspectorRef.current
    if (!dialog || dialog.contains(document.activeElement)) return
    const target = activeAction
      ? dialog.querySelector<HTMLElement>('.inspector-action-form input, .inspector-action-form textarea, .inspector-action-form select')
      : dialog.querySelector<HTMLElement>('.inspector-close')
    target?.focus({ preventScroll: true })
  }, [activeAction, mobile, obscured, task?.id])

  useLayoutEffect(() => {
    const previousAction = previousActionRef.current
    previousActionRef.current = activeAction
    if (!previousAction || activeAction) return
    inspectorRef.current?.querySelector<HTMLElement>(`[data-inspector-action="${previousAction}"]`)?.focus({ preventScroll: true })
  }, [activeAction])

  useEffect(() => {
    if (!mobile) return
    return acquireScrollLock()
  }, [mobile])

  const confirmDiscard = () => !(dirty || lifecycleDirty) || window.confirm('当前操作有未保存修改，确定放弃吗？')

  const changeAction = (action: WorkspaceAction | null) => {
    if (action === activeAction) return
    if (!confirmDiscard()) return
    setDirty(false)
    setLifecycleDirty(false)
    onActionChange(action)
  }

  const close = () => {
    if (!confirmDiscard()) return
    setDirty(false)
    setLifecycleDirty(false)
    onClose()
  }

  const handleSaved = (taskId: string, action: WorkspaceAction) => {
    const current = identityRef.current
    if (!mountedRef.current || current.taskId !== taskId || current.action !== action) return
    setDirty(false)
    onActionChange(null)
  }

  const trapMobileFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (!mobile || event.key !== 'Tab') return
    const dialog = inspectorRef.current
    if (!dialog) return
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]'))
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first || !last) {
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    trapMobileFocus(event)
    if (event.defaultPrevented) return
    if (event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && activeAction) {
      event.preventDefault()
      const form = formRef.current
      if (!form) return
      if (typeof form.requestSubmit === 'function') form.requestSubmit()
      else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      return
    }
    if (event.key !== 'Escape' && event.key !== 'Esc') return
    event.preventDefault()
    event.stopPropagation()
    if (activeAction) changeAction(null)
    else close()
  }

  const inspector = (
    <aside
      ref={inspectorRef}
      className={`task-inspector${mobile ? ' is-mobile' : ''}${activeAction ? ' has-active-action' : ''}`}
      role={mobile ? 'dialog' : undefined}
      aria-modal={mobile ? 'true' : undefined}
      inert={obscured ? true : undefined}
      aria-label={task ? `任务检查器：${title}` : '任务检查器'}
      tabIndex={-1}
      style={visualViewportStyle}
      onKeyDown={handleKeyDown}
    >
      <header className="inspector-header">
        <div>
          <p className="inspector-kicker">任务检查器</p>
          <h2>{task ? title : '所选任务不可用'}</h2>
        </div>
        <button type="button" className="secondary-button inspector-close" autoFocus={!activeAction} aria-label="关闭任务检查器" onClick={close}>
          关闭
        </button>
      </header>
      {commandError && <div className="inspector-command-error" role="alert"><strong>保存失败</strong><p>{commandError}</p><p>草稿和当前数据已保留，请根据提示重试。</p></div>}
      {!task || !summary ? (
        <section className="inspector-missing" role="status">
          <h3>未找到所选任务</h3>
          <p>可能已被移除或当前数据尚未同步。请关闭检查器后重新选择，或同步工作台数据。</p>
        </section>
      ) : (
        <>
          <nav className="inspector-quick-actions" aria-label="任务快速行动">
            {quickActions.map(({ action, label }) => (
              <button
                type="button"
                key={action}
                data-inspector-action={action}
                aria-pressed={activeAction === action}
                onClick={() => changeAction(action)}
              >{label}</button>
            ))}
            {!isClosedLifecycle(task.lifecycle) && (
              <button type="button" data-inspector-action="stage" aria-pressed={activeAction === 'stage'} onClick={() => changeAction('stage')}>推进阶段</button>
            )}
            {task.stageId === 'acceptance' && !isClosedLifecycle(task.lifecycle) && (
              <button type="button" data-inspector-action="complete" aria-pressed={activeAction === 'complete'} onClick={() => changeAction('complete')}>确认完成</button>
            )}
            <button type="button" data-inspector-action="details" aria-pressed={activeAction === 'details'} onClick={() => changeAction('details')}>编辑详情</button>
          </nav>
          <div className="inspector-content">
            {activeAction && activeAction !== 'details' && (
              <QuickActions
                key={`${task.id}-${activeAction}`}
                task={task}
                action={activeAction}
                submitCommand={submitCommand}
                submitting={submitting}
                blocked={getAvailability(snapshot, task.id).status === 'blocked'}
                onCancel={() => changeAction(null)}
                onSaved={() => handleSaved(task.id, activeAction)}
                onDirtyChange={setDirty}
                registerForm={registerForm}
              />
            )}
            {activeAction === 'details' && (
              <SectionEditor
                key={task.id}
                task={task}
                submitCommand={submitCommand}
                submitting={submitting}
                onCancel={() => changeAction(null)}
                onSaved={() => handleSaved(task.id, activeAction)}
                onDirtyChange={setDirty}
                registerForm={registerForm}
              />
            )}
            <InspectorOverview snapshot={snapshot} task={task} />
            {!activeAction && (
              <>
                <InspectorProgress task={task} summary={summary} />
                <GoalChildren
                  task={task}
                  snapshot={snapshot}
                  submitCommand={submitCommand}
                  submitting={submitting}
                  onSelectTask={onSelectTask}
                />
                <InspectorRelations
                  snapshot={snapshot}
                  task={task}
                  onSelectTask={onSelectTask}
                  readOnly
                />
                <InspectorActivity task={task} entries={entries} onShowHistory={onShowHistory} />
                <InspectorMoreMenu
                  task={task}
                  snapshot={snapshot}
                  onSelectTask={onSelectTask}
                  onCreateRelated={onCreateRelated}
                  submitting={submitting}
                  onRemoveRelation={(dependencyId) => {
                    void submitCommand([{ type: 'dependency.remove', dependencyId }], '移除任务关系')
                  }}
                />
                {onRequestDelete && (
                  <LifecycleActions
                    key={task.id}
                    task={task}
                    submitting={submitting}
                    submitCommand={submitCommand}
                    onRequestDelete={onRequestDelete}
                    onDirtyChange={setLifecycleDirty}
                  />
                )}
              </>
            )}
          </div>
        </>
      )}
    </aside>
  )

  return (
    <>
      <div ref={desktopDockRef} className="task-inspector-desktop-dock" />
      {createPortal(inspector, portalHost)}
    </>
  )
}
