import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { isClosedLifecycle, type Dependency, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatTaskReference, formatTaskTitle } from '../../view-models/task-display'
import {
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
  submitting?: boolean
}

const RELATION_TYPE_LABELS: Record<RelationType, string> = {
  'depends-on': '该任务依赖于它',
  blocks: '它依赖于该任务',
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
  const candidates = snapshot.tasks.filter((candidate) => !excluded.has(candidate.id))
  const candidateIds = new Set(candidates.map((candidate) => candidate.id))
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
  const helpId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const selectRef = useRef<HTMLSelectElement>(null)
  const restoreFocus = useRef(false)
  const disabled = submitting || saving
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
    restoreFocus.current = true
    setOpen(false)
  }
  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled) return
    if (normalized === cleanSelection) { closeWithFocus(); return }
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
        onChange={(event) => setSelection(event.target.value)}
      >
        <option value="">不属于其他任务</option>
        {candidates.map((candidate) => {
          const closed = isClosedLifecycle(candidate.lifecycle)
          const remedy = candidate.lifecycle === 'done' ? '（需先重开）' : closed ? '（需先恢复）' : ''
          return (
            <option key={candidate.id} value={candidate.id} disabled={closed}>
              {formatTaskTitle(candidate)}{remedy}
            </option>
          )
        })}
      </select>
      <button type="submit" className="secondary-button" disabled={disabled}>确认</button>
      <button type="button" className="secondary-button" disabled={disabled} onClick={closeWithFocus}>取消</button>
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
  // Static picker: all tasks except the task itself and tasks already linked to it.
  const candidates = snapshot.tasks.filter((candidate) => !excluded.has(candidate.id))
  const candidateIds = new Set(candidates.map((candidate) => candidate.id))
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState('')
  const [type, setType] = useState<RelationType>('depends-on')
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
    restoreFocus.current = true
    setOpen(false)
  }
  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (disabled || !normalized || !options) return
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
        onChange={(event) => setSelection(event.target.value)}
      >
        <option value="">选择任务…</option>
        {candidates.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>{formatTaskTitle(candidate)}</option>
        ))}
      </select>
      <select
        aria-label="关系类型"
        value={cleanType}
        disabled={disabled || !normalized}
        onChange={(event) => setType(event.target.value as RelationType)}
      >
        {(Object.keys(RELATION_TYPE_LABELS) as RelationType[]).map((candidate) => {
          const reason = options?.find((option) => option.type === candidate)?.reason ?? ''
          return (
            <option key={candidate} value={candidate} disabled={reason !== ''}>
              {RELATION_TYPE_LABELS[candidate]}{reason ? `（${reason}）` : ''}
            </option>
          )
        })}
      </select>
      <button type="submit" className="secondary-button" disabled={disabled || !normalized}>确认</button>
      <button type="button" className="secondary-button" disabled={disabled} onClick={closeWithFocus}>取消</button>
    </form>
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
  submitting = false,
}: InspectorRelationsProps) {
  const headingId = useId()
  const parent = task.parentId ? snapshot.tasks.find((candidate) => candidate.id === task.parentId) : undefined
  const children = snapshot.tasks.filter((candidate) => candidate.parentId === task.id)
  const dependencies = snapshot.dependencies
    .filter((dependency) => dependency.predecessorId === task.id || dependency.successorId === task.id)
    .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  const upstream = dependencies.filter((dependency) => dependency.kind === 'finish-to-start' && dependency.successorId === task.id)
  const downstream = dependencies.filter((dependency) => dependency.kind === 'finish-to-start' && dependency.predecessorId === task.id)
  const related = dependencies.filter((dependency) => dependency.kind === 'related')

  const relationButton = (dependency: Dependency, relatedId: string, kind: 'upstream' | 'downstream' | 'related') => {
    const relatedTask = snapshot.tasks.find((candidate) => candidate.id === relatedId)
    if (!relatedTask) return <li key={dependency.id}>关系任务不存在</li>
    const title = formatTaskTitle(relatedTask)
    const label = kind === 'upstream'
      ? `该任务依赖于：${title}`
      : kind === 'downstream' ? `${title} 依赖于该任务` : `关联任务：${title}`
    const removeLabel = kind === 'upstream'
      ? `移除关系：该任务依赖于${title}`
      : kind === 'downstream' ? `移除关系：${title}依赖于该任务` : `移除关系：关联${title}`
    return (
      <li key={dependency.id} className="inspector-relation-row">
        <button type="button" className="inspector-relation-link" aria-label={label} onClick={() => onSelectTask(relatedTask.id)}>
          {label}
        </button>
        {dependency.source === 'ai-suggested' && <span className="inspector-muted">AI 建议</span>}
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

  const renderGroup = (entries: Dependency[], label: string, kind: 'upstream' | 'downstream' | 'related') => {
    if (entries.length === 0) return null
    return (
      <div className="inspector-dependency-group">
        <h4>{label}</h4>
        <ul>
          {entries.map((dependency) => relationButton(
            dependency,
            kind === 'upstream' ? dependency.predecessorId : kind === 'downstream' ? dependency.successorId
              : dependency.predecessorId === task.id ? dependency.successorId : dependency.predecessorId,
            kind,
          ))}
        </ul>
      </div>
    )
  }

  return (
    <section className="inspector-section inspector-relations" aria-labelledby={headingId}>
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
        {renderGroup(upstream, '该任务依赖于', 'upstream')}
        {renderGroup(downstream, '依赖于该任务', 'downstream')}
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
