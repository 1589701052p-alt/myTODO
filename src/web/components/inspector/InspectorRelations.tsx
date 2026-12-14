import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { isClosedLifecycle, type Dependency, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatTaskReference, formatTaskTitle } from '../../view-models/task-display'
import { taskOptions } from '../../view-models/task-options'
import {
  PARENT_CONFLICT_MESSAGE,
  conflictingReparentIds,
  relatedTaskIds, relationOptions, type RelationOption, type RelationType,
} from '../../view-models/relation-candidates'
import { useComposerDirty } from './composer-dirty'
import type { CreateRelatedTask } from './types'

export interface InspectorRelationsProps {
  snapshot: WorkspaceSnapshot
  task: Task
  onSelectTask: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
  onRemoveRelation?: (dependencyId: string) => void
  onChangeParent?: (parentId: string | null, order: number) => Promise<boolean>
  onAddRelation?: (otherId: string, type: RelationType) => Promise<boolean>
  onAdjustRelation?: (dependencyId: string, type: RelationType) => Promise<boolean>
  submitting?: boolean
}

const RELATION_TYPE_LABELS: Record<RelationType, string> = {
  'depends-on': '依赖于',
  blocks: '被依赖',
  related: '关联（不阻塞）',
}

/** The task itself and every transitive descendant are dead targets for task.move. */
function excludedCandidateIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const excluded = new Set<string>([taskId])
  let grew = true
  while (grew) {
    grew = false
    for (const candidate of snapshot.tasks) {
      if (candidate.parentId && excluded.has(candidate.parentId) && !excluded.has(candidate.id)) {
        excluded.add(candidate.id)
        grew = true
      }
    }
  }
  return excluded
}

interface ParentChangeControlProps {
  snapshot: WorkspaceSnapshot
  task: Task
  submitting: boolean
  onChangeParent: (parentId: string | null, order: number) => Promise<boolean>
}

/** A quiet inline form that changes only the parent; dependencies are never touched. */
function ParentChangeControl({ snapshot, task, submitting, onChangeParent }: ParentChangeControlProps) {
  const currentParentId = task.parentId ?? ''
  const excluded = excludedCandidateIds(snapshot, task.id)
  // Tree order with levels, so a long list still shows who belongs to whom.
  const candidates = taskOptions(snapshot.tasks, excluded)
  const candidateIds = new Set(candidates.map((option) => option.task.id))
  // A vanished or dangling parent is never an option: the form starts at the root option.
  const cleanSelection = candidateIds.has(currentParentId) ? currentParentId : ''
  // Deletions leave order gaps; append after the last sibling, like server createTask.
  const nextOrder = (parentId: string | null) => snapshot.tasks.reduce(
    (order, sibling) => sibling.parentId === parentId ? Math.max(order, sibling.order + 1) : order,
    0,
  )
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState(cleanSelection)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const helpId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const restoreFocus = useRef(false)
  const disabled = submitting || saving
  // One shared precedence rule decides every parent candidate; memoised while
  // the form is open so background refreshes with an unchanged snapshot are free.
  const conflicting = useMemo(
    () => open ? conflictingReparentIds(snapshot, task.id) : new Set<string>(),
    [open, snapshot, task.id],
  )
  // A candidate can disappear while the form is open (delete / undo); never
  // display, report or submit that stale id.
  const normalized = selection === '' || candidateIds.has(selection) ? selection : cleanSelection

  useComposerDirty('relation:change-parent', open && normalized !== cleanSelection)
  useEffect(() => { if (open) selectRef.current?.focus({ preventScroll: true }) }, [open])
  useEffect(() => { if (!open) setSelection(cleanSelection) }, [cleanSelection, open])
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  const closeWithFocus = () => {
    setSelection(cleanSelection)
    setError('')
    restoreFocus.current = true
    setOpen(false)
  }
  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled) return
    if (normalized === cleanSelection) { closeWithFocus(); return }
    // The snapshot can change while the form is open; a conflict discovered
    // then must refuse the move in place rather than send task.move.
    if (normalized && conflicting.has(normalized)) {
      setError(PARENT_CONFLICT_MESSAGE)
      return
    }
    setError('')
    const parentId = normalized || null
    const order = nextOrder(parentId)
    setSaving(true)
    try {
      // Only a successful command closes the form: a rejected move keeps the selection.
      if (!await onChangeParent(parentId, order)) return
      closeWithFocus()
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        className="secondary-button inspector-parent-change"
        disabled={submitting}
        onClick={() => setOpen(true)}
      >更改上级</button>
    )
  }
  return (
    <form className="inspector-parent-form" noValidate onSubmit={(event) => { void confirm(event) }}>
      <select
        ref={selectRef}
        aria-label="上级任务"
        aria-describedby={helpId}
        value={normalized}
        disabled={disabled}
        onChange={(event) => { setSelection(event.target.value); setError('') }}
      >
        <option value="">不属于其他任务</option>
        {candidates.map(({ task: candidate, label }) => {
          const closed = isClosedLifecycle(candidate.lifecycle)
          const remedy = candidate.lifecycle === 'done' ? '（需先重开）' : closed ? '（需先恢复）' : ''
          const conflict = conflicting.has(candidate.id)
          const name = `${formatTaskTitle(candidate)}${remedy}${conflict ? '（与依赖关系冲突）' : ''}`
          return (
            <option key={candidate.id} value={candidate.id} disabled={closed || conflict} aria-label={name}>
              {label}{remedy}{conflict ? '（与依赖关系冲突）' : ''}
            </option>
          )
        })}
      </select>
      <button type="submit" className="secondary-button" disabled={disabled}>确认</button>
      <button type="button" className="secondary-button" disabled={disabled} onClick={closeWithFocus}>取消</button>
      {error && <p className="field-error" role="alert">{error}</p>}
      <p className="inspector-field-help inspector-parent-help" id={helpId}>只改归属，依赖关系不变</p>
    </form>
  )
}

interface RelationAddControlProps {
  snapshot: WorkspaceSnapshot
  task: Task
  submitting: boolean
  onAddRelation: (otherId: string, type: RelationType) => Promise<boolean>
}

/** A quiet inline form that links an EXISTING task; unsafe types are greyed out with a reason. */
function RelationAddControl({ snapshot, task, submitting, onAddRelation }: RelationAddControlProps) {
  const excluded = relatedTaskIds(snapshot, task.id)
  excluded.add(task.id)
  // Tree order with levels: all tasks except the task itself and tasks already linked to it.
  const candidates = taskOptions(snapshot.tasks, excluded)
  const candidateIds = new Set(candidates.map((option) => option.task.id))
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState('')
  const [type, setType] = useState<RelationType>('depends-on')
  /** Explicitly chosen type for the currently selected task. */
  const [chosen, setChosen] = useState<{ taskId: string; type: RelationType } | null>(null)
  const [saving, setSaving] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const restoreFocus = useRef(false)
  const disabled = submitting || saving
  // A selected task can disappear while the form is open (delete / undo); never
  // display, report or submit that stale id.
  const normalized = candidateIds.has(selection) ? selection : ''
  const options: RelationOption[] | null = normalized
    ? relationOptions(snapshot, task.id, normalized)
    : null
  const firstEnabled = options?.find((option) => !option.disabled)?.type ?? 'depends-on'
  // Switching tasks falls back to the first available type when the old one is unsafe.
  const cleanType = options?.some((option) => option.type === type && !option.disabled)
    ? type : firstEnabled
  // A snapshot change can make an EXPLICITLY chosen type unavailable. Only the
  // user switching tasks resets that choice; the form must never submit a
  // substitute type on its own.
  const staleOption = chosen?.taskId === normalized
    ? options?.find((option) => option.type === chosen.type)
    : undefined
  const needsTypeChoice = Boolean(staleOption?.disabled)

  useComposerDirty('relation:add', open && Boolean(normalized))
  useEffect(() => { if (open) selectRef.current?.focus({ preventScroll: true }) }, [open])
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  const closeWithFocus = () => {
    setSelection('')
    setType('depends-on')
    setChosen(null)
    restoreFocus.current = true
    setOpen(false)
  }
  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled || !normalized || !options || needsTypeChoice) return
    const chosen = options.find((option) => option.type === cleanType)
    if (!chosen || chosen.disabled) return
    setSaving(true)
    try {
      // Only a successful command closes the form: a rejected link keeps the selection.
      if (!await onAddRelation(normalized, cleanType)) return
      closeWithFocus()
    } finally {
      setSaving(false)
    }
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        className="secondary-button inspector-relation-add-trigger"
        disabled={submitting}
        onClick={() => setOpen(true)}
      >＋ 添加关系</button>
    )
  }
  return (
    <form className="inspector-relation-add-form" noValidate onSubmit={(event) => { void confirm(event) }}>
      <select
        ref={selectRef}
        aria-label="选择任务"
        value={normalized}
        disabled={disabled}
        onChange={(event) => { setSelection(event.target.value); setChosen(null) }}
      >
        <option value="">选择任务…</option>
        {candidates.map(({ task: candidate, label }) => (
          <option key={candidate.id} value={candidate.id} aria-label={formatTaskTitle(candidate)}>{label}</option>
        ))}
      </select>
      <select
        aria-label="关系类型"
        value={needsTypeChoice ? '' : cleanType}
        disabled={disabled || !normalized}
        onChange={(event) => {
          const picked = event.target.value as RelationType
          if (!picked) return
          setType(picked)
          setChosen({ taskId: normalized, type: picked })
        }}
      >
        {/* While stale nothing is preselected, so ONE pick of the wanted type fires change. */}
        {needsTypeChoice && <option value="" disabled>请重新选择…</option>}
        {(Object.keys(RELATION_TYPE_LABELS) as RelationType[]).map((candidate) => {
          const reason = options?.find((option) => option.type === candidate)?.reason ?? ''
          return (
            <option key={candidate} value={candidate} disabled={reason !== ''}>
              {RELATION_TYPE_LABELS[candidate]}{reason ? `（${reason}）` : ''}
            </option>
          )
        })}
      </select>
      <button type="submit" className="secondary-button" disabled={disabled || !normalized || needsTypeChoice}>确认</button>
      <button type="button" className="secondary-button" disabled={disabled} onClick={closeWithFocus}>取消</button>
      {needsTypeChoice && (
        <p className="field-error" role="alert">
          {`之前选择的「${RELATION_TYPE_LABELS[chosen!.type]}」已不可用（${staleOption!.reason}），请重新选择关系类型。`}
        </p>
      )}
    </form>
  )
}

interface RelationRowProps {
  snapshot: WorkspaceSnapshot
  task: Task
  dependency: Dependency
  otherId: string
  kind: 'upstream' | 'downstream' | 'related'
  onSelectTask: (taskId: string) => void
  onRemoveRelation?: (dependencyId: string) => void
  onAdjustRelation?: (dependencyId: string, type: RelationType) => Promise<boolean>
  submitting: boolean
  /** The parent owns which row is open so only one form can exist at a time. */
  editing: boolean
  triggerDisabled: boolean
  onBeginEdit: () => void
  onEndEdit: () => void
  /** A saved adjustment can move the row to another group; focus that row's 调整. */
  onAdjusted: (otherId: string, type: RelationType) => void
  onBeginAdjust: () => void
}

/** A relation row that swaps its link for an inline type picker, in place. */
function RelationRow({
  snapshot, task, dependency, otherId, kind, onSelectTask,
  onRemoveRelation, onAdjustRelation, submitting, editing, triggerDisabled,
  onBeginEdit, onEndEdit, onAdjusted, onBeginAdjust,
}: RelationRowProps) {
  const currentType: RelationType = kind === 'upstream'
    ? 'depends-on' : kind === 'downstream' ? 'blocks' : 'related'
  // Ignoring the row's own edge is what makes a direction flip possible; the
  // current type stays selectable even when historical edges make it unsafe.
  const options = relationOptions(snapshot, task.id, otherId, dependency.id)
    .map((option) => option.type === currentType
      ? { type: currentType, disabled: false, reason: '' } : option)
  const [selected, setSelected] = useState<RelationType>(currentType)
  const [saving, setSaving] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const restoreFocus = useRef(false)
  const disabled = submitting || saving
  const enabledTypes = options.filter((option) => !option.disabled).map((option) => option.type)
  // A type that became unsafe while the form was open falls back to the current one.
  const cleanType = enabledTypes.includes(selected) ? selected : currentType
  const chosen = options.find((option) => option.type === cleanType)
  const hasAlternative = options.some((option) => option.type !== currentType && !option.disabled)

  useComposerDirty(`relation:adjust:${dependency.id}`, editing && cleanType !== currentType)
  useEffect(() => { if (editing) selectRef.current?.focus({ preventScroll: true }) }, [editing])
  useLayoutEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false
      triggerRef.current?.focus({ preventScroll: true })
    }
  }, [editing])

  const begin = () => {
    onBeginAdjust()
    setSelected(currentType)
    onBeginEdit()
  }
  const closeWithFocus = () => {
    setSelected(currentType)
    restoreFocus.current = true
    // The parent state survives the row unmounting on a successful adjustment.
    onEndEdit()
  }
  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled || !onAdjustRelation || !chosen || chosen.disabled) return
    if (cleanType === currentType) { closeWithFocus(); return }
    setSaving(true)
    try {
      // Only a successful command closes the form: a rejected change keeps the selection.
      if (!await onAdjustRelation(dependency.id, cleanType)) return
      onAdjusted(otherId, cleanType)
      closeWithFocus()
    } finally {
      setSaving(false)
    }
  }

  const relatedTask = snapshot.tasks.find((candidate) => candidate.id === otherId)
  if (!relatedTask) return <li className="inspector-relation-row">关系任务不存在</li>
  const title = formatTaskTitle(relatedTask)
  const label = kind === 'upstream'
    ? `依赖于：${title}`
    : kind === 'downstream' ? `被依赖：${title}` : `关联任务：${title}`
  const relationText = kind === 'upstream'
    ? `依赖于${title}`
    : kind === 'downstream' ? `被依赖${title}` : `关联${title}`
  const removeLabel = `移除关系：${relationText}`
  const adjustLabel = `调整关系：${relationText}`
  const aiSuggested = dependency.source === 'ai-suggested'

  if (editing) {
    return (
      <li className="inspector-relation-row">
        <form className="inspector-relation-adjust-form" noValidate onSubmit={(event) => { void confirm(event) }}>
          <select
            ref={selectRef}
            aria-label="调整关系类型"
            value={cleanType}
            disabled={disabled}
            onChange={(event) => setSelected(event.target.value as RelationType)}
          >
            {options.map((option) => (
              <option key={option.type} value={option.type} disabled={option.disabled}>
                {RELATION_TYPE_LABELS[option.type]}{option.reason ? `（${option.reason}）` : ''}
              </option>
            ))}
          </select>
          <button type="submit" className="secondary-button" disabled={disabled || !hasAlternative}>确认</button>
          <button type="button" className="secondary-button" disabled={disabled} onClick={closeWithFocus}>取消</button>
        </form>
        {aiSuggested && <span className="inspector-muted">AI 建议</span>}
      </li>
    )
  }
  return (
    <li className="inspector-relation-row">
      <button type="button" className="inspector-relation-link" aria-label={label} onClick={() => onSelectTask(relatedTask.id)}>
        {label}
      </button>
      {aiSuggested && <span className="inspector-muted">AI 建议</span>}
      {onAdjustRelation && (
        <button
          ref={triggerRef}
          type="button"
          className="secondary-button inspector-relation-adjust"
          aria-label={adjustLabel}
          data-relation-adjust-other={otherId}
          data-relation-adjust-type={currentType}
          disabled={submitting || triggerDisabled}
          onClick={begin}
        >调整</button>
      )}
      {onRemoveRelation && (
        <button
          type="button"
          className="secondary-button inspector-relation-remove"
          aria-label={removeLabel}
          disabled={submitting}
          onClick={() => onRemoveRelation(dependency.id)}
        >移除</button>
      )}
    </li>
  )
}

export function InspectorRelations({
  snapshot,
  task,
  onSelectTask,
  onCreateRelated,
  onRemoveRelation,
  onChangeParent,
  onAddRelation,
  onAdjustRelation,
  submitting = false,
}: InspectorRelationsProps) {
  const headingId = useId()
  const sectionRef = useRef<HTMLElement>(null)
  // A successful adjustment may replace the row in another group (direction flip).
  // Focus is a STATE, not a ref: submitCommand refreshes the snapshot before it
  // resolves, so the editing row has already unmounted when confirm resumes and
  // only a parent state update can re-render the still-mounted section.
  const [adjustFocus, setAdjustFocus] = useState<
    { taskId: string; otherId: string; type: RelationType } | null
  >(null)
  const [editing, setEditing] = useState<{ taskId: string; dependencyId: string } | null>(null)
  useLayoutEffect(() => {
    if (!adjustFocus) return
    if (adjustFocus.taskId === task.id) {
      const triggers = sectionRef.current?.querySelectorAll<HTMLButtonElement>('[data-relation-adjust-other]') ?? []
      for (const button of triggers) {
        if (button.dataset.relationAdjustOther === adjustFocus.otherId
          && button.dataset.relationAdjustType === adjustFocus.type) {
          button.focus({ preventScroll: true })
          break
        }
      }
    }
    // Always clear: a lingering request must never steal focus on a later render.
    setAdjustFocus(null)
  }, [adjustFocus, snapshot, task.id])
  const requestAdjustFocus = (otherId: string, type: RelationType) => {
    setAdjustFocus({ taskId: task.id, otherId, type })
  }
  const clearAdjustFocus = () => { setAdjustFocus(null) }
  useEffect(() => {
    setAdjustFocus(null)
    setEditing(null)
  }, [task.id])
  const parent = task.parentId ? snapshot.tasks.find((candidate) => candidate.id === task.parentId) : undefined
  const children = snapshot.tasks.filter((candidate) => candidate.parentId === task.id)
  const dependencies = snapshot.dependencies
    .filter((dependency) => dependency.predecessorId === task.id || dependency.successorId === task.id)
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  const upstream = dependencies.filter((dependency) => dependency.kind === 'finish-to-start' && dependency.successorId === task.id)
  const downstream = dependencies.filter((dependency) => dependency.kind === 'finish-to-start' && dependency.predecessorId === task.id)
  const related = dependencies.filter((dependency) => dependency.kind === 'related')
  // Derive synchronously: the row belongs to the task that opened it AND its
  // edge must still exist. A task switch can never render a stray adjust form.
  const editingId = editing?.taskId === task.id && dependencies.some((entry) => entry.id === editing.dependencyId)
    ? editing.dependencyId : null

  const otherIdFor = (dependency: Dependency, kind: 'upstream' | 'downstream' | 'related') =>
    kind === 'upstream' ? dependency.predecessorId : kind === 'downstream' ? dependency.successorId
      : dependency.predecessorId === task.id ? dependency.successorId : dependency.predecessorId

  const renderGroup = (entries: Dependency[], label: string, kind: 'upstream' | 'downstream' | 'related') => {
    if (entries.length === 0) return null
    return (
      <div className="inspector-dependency-group">
        <h4>{label}</h4>
        <ul>
          {entries.map((dependency) => (
            <RelationRow
              key={`${task.id}:${dependency.id}`}
              snapshot={snapshot}
              task={task}
              dependency={dependency}
              otherId={otherIdFor(dependency, kind)}
              kind={kind}
              onSelectTask={onSelectTask}
              onRemoveRelation={onRemoveRelation}
              onAdjustRelation={onAdjustRelation}
              submitting={submitting}
              editing={editingId === dependency.id}
              triggerDisabled={editingId !== null && editingId !== dependency.id}
              onBeginEdit={() => setEditing({ taskId: task.id, dependencyId: dependency.id })}
              onEndEdit={() => setEditing(null)}
              onAdjusted={requestAdjustFocus}
              onBeginAdjust={clearAdjustFocus}
            />
          ))}
        </ul>
      </div>
    )
  }

  return (
    <section ref={sectionRef} className="inspector-section inspector-relations" aria-labelledby={headingId}>
      <h3 id={headingId}>任务关系与外部引用</h3>
      {onCreateRelated && (
        <div className="inspector-relation-actions" aria-label="新建相关任务">
          <button
            type="button"
            className="secondary-button"
            disabled={submitting || isClosedLifecycle(task.lifecycle)}
            title={isClosedLifecycle(task.lifecycle) ? '父任务已完成、已废弃或已归档，请先明确重开或恢复' : undefined}
            onClick={() => onCreateRelated('child', task.id)}
          >新建子任务</button>
          <button type="button" className="secondary-button" disabled={submitting} onClick={() => onCreateRelated('predecessor', task.id)}>新建前置任务</button>
          <button type="button" className="secondary-button" disabled={submitting} onClick={() => onCreateRelated('successor', task.id)}>新建后续任务</button>
          <button type="button" className="secondary-button" disabled={submitting} onClick={() => onCreateRelated('related', task.id)}>新建关联任务</button>
        </div>
      )}
      <p className="inspector-field-help">依赖表示完成先后；关联任务只用于互相跳转和参考，不会阻塞。</p>
      <div>
        <h4>上级任务</h4>
        <div className="inspector-parent-row">
          {task.parentId === null ? <p>暂无上级任务</p> : parent ? (
            <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(parent.id)}>
              上级任务：{formatTaskTitle(parent)}
            </button>
          ) : <p>上级任务信息不可用：{formatTaskReference(snapshot, task.parentId)}</p>}
          {onChangeParent && (
            <ParentChangeControl
              key={task.id}
              snapshot={snapshot}
              task={task}
              submitting={submitting}
              onChangeParent={onChangeParent}
            />
          )}
        </div>
      </div>
      <div>
        <h4>子任务</h4>
        {children.length === 0 ? <p>暂无子任务</p> : (
          <ul>
            {children.map((child) => (
              <li key={child.id}>
                <button type="button" className="inspector-relation-link" onClick={() => onSelectTask(child.id)}>
                  子任务：{formatTaskTitle(child)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="inspector-relation-group">
        <div className="inspector-relation-heading">
          <h4>依赖与关联</h4>
          {onAddRelation && (
            <RelationAddControl
              key={task.id}
              snapshot={snapshot}
              task={task}
              submitting={submitting}
              onAddRelation={onAddRelation}
            />
          )}
        </div>
        {dependencies.length === 0 && <p>暂无依赖关系</p>}
        {renderGroup(upstream, '依赖于', 'upstream')}
        {renderGroup(downstream, '被依赖', 'downstream')}
        {renderGroup(related, '关联任务（不阻塞）', 'related')}
      </div>
      <div>
        <h4>外部引用</h4>
        {task.externalRefs.length === 0 ? <p>暂无外部引用</p> : (
          <ul>
            {task.externalRefs.map((reference, index) => (
              <li key={`${reference.kind}-${reference.label}-${index}`}>
                {reference.url ? (
                  <a href={reference.url} target="_blank" rel="noreferrer">{reference.label || '未命名外部引用'}</a>
                ) : reference.label || '未命名外部引用'}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
