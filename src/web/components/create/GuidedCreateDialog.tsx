import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { isClosedLifecycle, type Task, type WorkflowId, type WorkspaceSnapshot } from '../../../shared/model'
import {
  PARENT_CONFLICT_MESSAGE,
  RELATION_CONFLICT_MESSAGE,
  createCreatesWaitCycle,
  createParentConflicts,
  createRelationConflicts,
  type CreateRelationSelection,
} from '../../view-models/relation-candidates'
import { formatTaskTitle } from '../../view-models/task-display'
import { taskOptions } from '../../view-models/task-options'
import { acquireScrollLock } from '../../workspace/scroll-lock'
import type { GuidedCreateInput, GuidedCreateRelations, GuidedCreateStep } from './create-operations'

export interface GuidedCreateDialogProps {
  snapshot: WorkspaceSnapshot
  templateId: WorkflowId
  preset?: Partial<GuidedCreateRelations>
  appendToParentId?: string
  onSubmit: (input: GuidedCreateInput) => Promise<boolean>
  onClose: () => void
  onRestoreFocus?: () => void
}

function initialRelations(preset?: Partial<GuidedCreateRelations>): GuidedCreateRelations {
  return {
    parentId: preset?.parentId ?? null,
    dependsOnIds: [...(preset?.dependsOnIds ?? [])],
    successorIds: [...(preset?.successorIds ?? [])],
    relatedIds: [...(preset?.relatedIds ?? [])],
  }
}

function stepId(): string {
  return `step-${crypto.randomUUID()}`
}

interface RelationPickerProps {
  label: string
  tasks: Task[]
  selectedIds: string[]
  /** Options that would close a wait-for cycle with the current draft. */
  conflicts: ReadonlySet<string>
  onChange: (ids: string[]) => void
}

function RelationPicker({ label, tasks, selectedIds, conflicts, onChange }: RelationPickerProps) {
  const selected = selectedIds.map((id) => tasks.find((task) => task.id === id)).filter((task): task is Task => Boolean(task))
  // Tree order with levels; already chosen tasks drop out, their children keep their level.
  const options = taskOptions(tasks, new Set(selectedIds))
  return (
    <div className="relation-picker">
      <label>
        {label}
        <select
          aria-label={label}
          value=""
          onChange={(event) => {
            const id = event.target.value
            if (id && !selectedIds.includes(id)) onChange([...selectedIds, id])
          }}
        >
          <option value="">选择任务…</option>
          {options.map(({ task, label: text }) => {
            const name = `${formatTaskTitle(task)}${conflicts.has(task.id) ? '（会形成循环）' : ''}`
            return (
              <option key={task.id} value={task.id} disabled={conflicts.has(task.id)} aria-label={name}>
                {text}{conflicts.has(task.id) ? '（会形成循环）' : ''}
              </option>
            )
          })}
        </select>
      </label>
      {selected.length > 0 && (
        <ul className="relation-chip-list" aria-label={`${label}已选任务`}>
          {selected.map((task) => (
            <li key={task.id}>
              <span>{formatTaskTitle(task)}</span>
              <button
                type="button"
                className="relation-chip-remove"
                aria-label={`移除${label}：${formatTaskTitle(task)}`}
                onClick={() => onChange(selectedIds.filter((id) => id !== task.id))}
              >移除</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function GuidedCreateDialog({
  snapshot,
  templateId,
  preset,
  appendToParentId,
  onSubmit,
  onClose,
  onRestoreFocus,
}: GuidedCreateDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null)
  const backdropPressRef = useRef(false)
  const [previousFocus] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const restoreFocusRef = useRef(onRestoreFocus)
  restoreFocusRef.current = onRestoreFocus
  const initialDirtySnapshot = useRef(JSON.stringify(initialRelations(preset)))
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [steps, setSteps] = useState<GuidedCreateStep[]>([])
  const [showSteps, setShowSteps] = useState(false)
  const [showRelations, setShowRelations] = useState(Boolean(preset) && !appendToParentId)
  const [sequential, setSequential] = useState(true)
  const [relations, setRelations] = useState<GuidedCreateRelations>(() => initialRelations(preset))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const selectedParent = snapshot.tasks.find((task) => task.id === relations.parentId)
  const appendParent = snapshot.tasks.find((task) => task.id === appendToParentId)
  const effectiveTemplateId = selectedParent?.templateId ?? templateId
  // The parent dropdown lists every task in tree order with its level.
  const parentOptions = useMemo(() => taskOptions(snapshot.tasks), [snapshot.tasks])
  // The precedence sets are computed only while the relations form is open and
  // only when the snapshot or a relation selection changes (not on every keystroke).
  const { parentId, dependsOnIds, successorIds } = relations
  const selection: CreateRelationSelection = { parentId, dependsOnIds, successorIds }
  const conflicting = useMemo(
    () => showRelations
      ? createParentConflicts(snapshot, { parentId, dependsOnIds, successorIds })
      : new Set<string>(),
    [showRelations, snapshot, parentId, dependsOnIds, successorIds],
  )
  const dependsOnConflicts = useMemo(
    () => showRelations
      ? createRelationConflicts(snapshot, { parentId, dependsOnIds, successorIds }, 'dependsOnIds')
      : new Set<string>(),
    [showRelations, snapshot, parentId, dependsOnIds, successorIds],
  )
  const successorConflicts = useMemo(
    () => showRelations
      ? createRelationConflicts(snapshot, { parentId, dependsOnIds, successorIds }, 'successorIds')
      : new Set<string>(),
    [showRelations, snapshot, parentId, dependsOnIds, successorIds],
  )
  const development = effectiveTemplateId === 'development'
  const titleLabel = appendParent ? `继续拆解：${formatTaskTitle(appendParent)}` : development ? '新建开发任务' : '新建任务'

  useEffect(() => {
    const release = acquireScrollLock({ documentElement: true })
    return () => {
      release()
      const operable = previousFocus?.isConnected && !previousFocus.matches(':disabled')
        && !previousFocus.closest('[inert], [hidden], [aria-hidden="true"]')
      if (operable) previousFocus.focus({ preventScroll: true })
      else restoreFocusRef.current?.()
    }
  }, [previousFocus])

  const dirty = title.length > 0 || notes.length > 0 || steps.some((step) => step.title.length > 0)
    || JSON.stringify(relations) !== initialDirtySnapshot.current

  const requestClose = () => {
    if (saving) return
    if (dirty && !window.confirm('放弃未保存的新任务内容吗？')) return
    onClose()
  }

  const handleKeyboard = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      requestClose()
      return
    }
    if (event.key !== 'Tab') return
    const dialog = dialogRef.current
    if (!dialog) return
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]'))
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first || !last) return
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const updateStep = (id: string, value: string) => {
    setSteps((current) => current.map((step) => step.id === id ? { ...step, title: value } : step))
  }
  const moveStep = (index: number, direction: -1 | 1) => {
    setSteps((current) => {
      const target = index + direction
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }
  const updateRelations = (key: keyof Omit<GuidedCreateRelations, 'parentId'>, ids: string[]) => {
    setRelations((current) => ({ ...current, [key]: ids }))
    // A fixed draft must not keep a stale conflict alert above it.
    setError('')
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    if (createCreatesWaitCycle(snapshot, { ...selection, parentId: null })) {
      setError(RELATION_CONFLICT_MESSAGE)
      return
    }
    if (createCreatesWaitCycle(snapshot, selection)) {
      setError(PARENT_CONFLICT_MESSAGE)
      return
    }
    if (!title.trim()) {
      setError(appendToParentId ? '请输入要追加的步骤' : '请输入要完成的事情')
      return
    }
    const emptyStep = steps.findIndex((step) => !step.title.trim())
    if (emptyStep >= 0) {
      setError(`第 ${emptyStep + 1} 步需要填写内容`)
      return
    }
    setSaving(true)
    setError('')
    try {
      const succeeded = await onSubmit({ title, notes, templateId: effectiveTemplateId, steps, sequential, relations })
      if (succeeded) onClose()
      else setError('创建失败，已保留当前内容。请检查反馈后重试。')
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '创建失败，已保留当前内容。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="guided-create-backdrop"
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
        requestClose()
      }}
    >
      <section
        ref={dialogRef}
        className="guided-create-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={titleLabel}
        tabIndex={-1}
        onKeyDown={handleKeyboard}
      >
        <header className="guided-create-heading">
          <div>
            <p className="view-kicker">{appendParent ? '在现有任务末尾追加同级步骤' : '先记录，再按需补充'}</p>
            <h2>{titleLabel}</h2>
          </div>
          <button type="button" className="secondary-button" aria-label="关闭新建任务" onClick={requestClose}>关闭</button>
        </header>
        {development && !appendParent && <p className="guided-workflow-note">使用开发工作流，从“明确目标与拆分”开始；子任务继承同一工作流。</p>}
        <form onSubmit={(event) => { void submit(event) }}>
          <fieldset className="guided-create-fields" disabled={saving}>
          <div className="guided-create-basic">
            <label>
              <span>要做什么？</span>
              <input
                autoFocus
                required
                aria-label="要做什么？"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="例如：准备周末露营"
              />
            </label>
            <label>
              <span>补充说明（可选）</span>
              <textarea
                aria-label="补充说明（可选）"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="只记录必要背景、约束或注意事项"
              />
            </label>
          </div>

          {appendParent && <p className="guided-help">“要做什么”是第一个新步骤；它和其他新步骤都直接属于“{formatTaskTitle(appendParent)}”，不会新建嵌套分组。</p>}

          <div className="guided-create-disclosures">
            {!showSteps && (
              <button type="button" className="secondary-button" onClick={() => {
                setShowSteps(true)
                if (steps.length === 0) setSteps([{ id: stepId(), title: '' }])
              }}>{appendParent ? '再添加后续步骤' : '拆解这个任务'}</button>
            )}
            {!appendParent && !showRelations && <button type="button" className="secondary-button" onClick={() => setShowRelations(true)}>连接其他任务</button>}
          </div>

          {showSteps && (
            <fieldset className="guided-create-section">
              <legend>{appendParent ? '继续添加后续步骤（可选）' : '把它拆成可以分别完成的步骤'}</legend>
              <p className="guided-help">{appendParent
                ? '新步骤会接在现有步骤之后依次执行。'
                : '每一步只写一件可以完成的事；步骤名称就是它的初始行动。'}</p>
              <ol className="guided-step-list">
                {steps.map((step, index) => (
                  <li key={step.id}>
                    <span className="guided-step-number" aria-hidden="true">{index + 1}</span>
                    <input
                      aria-label={`第 ${index + 1} 步内容`}
                      value={step.title}
                      onChange={(event) => updateStep(step.id, event.target.value)}
                    />
                    <div className="guided-step-actions">
                      <button type="button" className="secondary-button" aria-label={`上移第 ${index + 1} 步`} disabled={index === 0} onClick={() => moveStep(index, -1)}>上移</button>
                      <button type="button" className="secondary-button" aria-label={`下移第 ${index + 1} 步`} disabled={index === steps.length - 1} onClick={() => moveStep(index, 1)}>下移</button>
                      <button type="button" className="secondary-button" aria-label={`删除第 ${index + 1} 步`} onClick={() => setSteps((current) => current.filter((candidate) => candidate.id !== step.id))}>删除</button>
                    </div>
                  </li>
                ))}
              </ol>
              <button type="button" className="secondary-button" onClick={() => setSteps((current) => [...current, { id: stepId(), title: '' }])}>添加一步</button>
              {!appendParent && steps.length > 1 && (
                <fieldset className="guided-sequence-choice">
                  <legend>这些步骤如何执行？</legend>
                  <label><input type="radio" name="sequence" checked={sequential} onChange={() => setSequential(true)} />按顺序执行</label>
                  <label><input type="radio" name="sequence" checked={!sequential} onChange={() => setSequential(false)} />可以并行</label>
                </fieldset>
              )}
            </fieldset>
          )}

          {showRelations && (
            <fieldset className="guided-create-section">
              <legend>连接其他任务（可选）</legend>
              <label className="guided-parent-picker">
                属于某个上级任务
                <select
                  aria-label="属于某个上级任务"
                  value={relations.parentId ?? ''}
                  onChange={(event) => {
                    setRelations((current) => ({ ...current, parentId: event.target.value || null }))
                    setError('')
                  }}
                >
                  <option value="">不属于其他任务</option>
                  {parentOptions.map(({ task, label }) => {
                    const closed = isClosedLifecycle(task.lifecycle)
                    const remedy = task.lifecycle === 'done' ? '（需先重开）' : closed ? '（需先恢复）' : ''
                    const conflict = conflicting.has(task.id)
                    const name = `${formatTaskTitle(task)}${remedy}${conflict ? '（与依赖关系冲突）' : ''}`
                    return (
                      <option
                        key={task.id}
                        value={task.id}
                        disabled={closed || conflict}
                        aria-label={name}
                      >{label}{remedy}{conflict ? '（与依赖关系冲突）' : ''}</option>
                    )
                  })}
                </select>
              </label>
              <RelationPicker label="依赖于" tasks={snapshot.tasks} selectedIds={relations.dependsOnIds}
                conflicts={dependsOnConflicts} onChange={(ids) => updateRelations('dependsOnIds', ids)} />
              <RelationPicker label="被依赖" tasks={snapshot.tasks} selectedIds={relations.successorIds}
                conflicts={successorConflicts} onChange={(ids) => updateRelations('successorIds', ids)} />
              <RelationPicker label="关联任务" tasks={snapshot.tasks} selectedIds={relations.relatedIds}
                conflicts={new Set()} onChange={(ids) => updateRelations('relatedIds', ids)} />
              <p className="guided-help">依赖有先后方向；关联任务只用于互相参考，不会阻塞。</p>
            </fieldset>
          )}
          </fieldset>

          {error && <p className="field-error guided-create-error" role="alert">{error}</p>}
          <footer className="guided-create-footer">
            <button type="button" className="secondary-button" disabled={saving} onClick={requestClose}>取消</button>
            <button type="submit" className="primary-button" disabled={saving}>{saving ? '正在创建…' : appendParent ? '追加步骤' : '创建并查看'}</button>
          </footer>
        </form>
      </section>
    </div>
  )
}
