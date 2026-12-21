import {
  useEffect, useId, useRef, useState,
  type ChangeEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react'
import type { Operation } from '../../../shared/commands'
import { getAvailability, type Availability } from '../../../shared/availability'
import { isClosedLifecycle, type ProgressEntry, type Task, type WorkspaceSnapshot } from '../../../shared/model'
import { formatShortDate, formatShortDateTime } from '../../../shared/date-display'
import { getSnapshotPerformanceSelectors } from '../../view-models/performance-selectors'
import { formatAvailabilityReasons, formatEvidenceAge, formatTaskStage, formatTaskTitle } from '../../view-models/task-display'
import { orderedSteps } from '../../view-models/next-action'
import { buildAppendGuidedStepsOperations, buildSequenceReorderOperations } from '../create/create-operations'
import type { GuidedCreateInput } from '../create/create-operations'
import {
  buildCriterionToggleOperation,
  buildEvidenceOperation,
  buildProgressOperation,
  buildRelationAdjustOperations,
  buildRelationOperation,
  buildTaskEditOperations,
  localDateInput,
  localDateTimeInput,
  makeEditorDraft,
} from './inspector-operations'
import type { AutoSaveItem, AutoSaveStatus } from '../../auto-save-queue'
import { useFieldAutoSave, usePagePointerDown } from './use-field-auto-save'
import { InspectorRelations } from './InspectorRelations'
import type { CreateRelatedTask } from './types'

export interface CardSectionsProps {
  task: Task
  snapshot: WorkspaceSnapshot
  entries: ProgressEntry[]
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  /** Edits of existing fields are queued here on every change; nothing is saved by a button. */
  autoSave: (item: AutoSaveItem) => void
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
  submitting: boolean
  onSelectTask: (taskId: string) => void
  /** Guided creation of related tasks from the always-visible 关系 section. */
  onCreateRelated?: CreateRelatedTask
  /** Reports multi-section growth so a dragged card re-clamps as bodies grow. */
  onExpandedChange?: (expanded: boolean) => void
  /** 最近动态 is folded behind ⋯: manually toggled, collapsed by default, never auto-opened. */
  dynamicsOpen: boolean
  dynamicsPanelId: string
}

const SECTION_IDS = ['steps', 'waiting', 'acceptance', 'relations'] as const
type SectionId = (typeof SECTION_IDS)[number]

/** jsdom has no implicit form submission; a single-line input commits on Enter. */
function submitOnEnter(event: ReactKeyboardEvent<HTMLFormElement>) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
  if (!(event.target instanceof HTMLInputElement)) return
  event.preventDefault()
  const form = event.currentTarget
  if (typeof form.requestSubmit === 'function') form.requestSubmit()
  else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

function orderedEntries(entries: ProgressEntry[]): ProgressEntry[] {
  return [...entries].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt)
    || right.observedAt.localeCompare(left.observedAt)
    || right.id.localeCompare(left.id))
}

/** One relative timestamp at a glance; the exact ISO stays in title/datetime and on expand. */
export function relativeTime(iso: string, now: Date): string {
  // Reuse the board's existing "N 天前" age formatter: a single, scannable relative time.
  return formatEvidenceAge(iso, now)
}

interface InlineTextEditorProps {
  id: string
  value: string
  label: string
  inputLabel: string
  /** The operations that save this text, or null when it must not be saved (an empty name). */
  onChange: (value: string) => Operation[] | null
  reason: string
  autoSave: (item: AutoSaveItem) => void
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
  className?: string
}

/** Visible text is the edit target: clicking it swaps in place to a single inline input. */
function InlineTextEditor({
  id, value, label, inputLabel, onChange, reason, autoSave, autoSaveStatus, className = '',
}: InlineTextEditorProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const saver = useFieldAutoSave(id, autoSave, autoSaveStatus)
  const pagePointerDown = usePagePointerDown()
  useEffect(() => { if (!editing) setDraft(value) }, [value, editing])

  const send = (text: string) => {
    const operations = onChange(text)
    if (operations && operations.length > 0) saver.change(operations, reason)
  }

  /** Enter, Esc or leaving the field: end the step and settle the text. */
  const collapse = () => {
    // An edit that has not been saved yet keeps its editor open.
    if (saver.status === 'failed') return
    const current = draftRef.current
    const trimmed = current.trim()
    if (!trimmed) {
      // An empty name was never saved: the last saved one comes back.
      setDraft(value)
    } else if (trimmed !== current) {
      // Surrounding spaces are dropped inside the SAME step the typing made.
      setDraft(trimmed)
      send(trimmed)
    }
    saver.commit()
    setEditing(false)
  }

  if (!editing) {
    return (
      <button
        type="button"
        className={`card-inline-text ${className}`.trim()}
        aria-label={label}
        onClick={() => { setDraft(value); setEditing(true) }}
      >{value}</button>
    )
  }
  return (
    <>
      <input
        className={`card-inline-input ${className}`.trim()}
        autoFocus
        aria-label={inputLabel}
        value={draft}
        onChange={(event) => {
          const text = event.target.value
          setDraft(text)
          if (!isComposing(event)) send(text)
        }}
        onCompositionEnd={(event) => send(event.currentTarget.value)}
        onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' || event.key === 'Escape' || event.key === 'Esc') {
            event.preventDefault()
            collapse()
          }
        }}
        onBlur={(event) => {
          // Leaving the field closes the editor; the window losing focus does not.
          if (event.relatedTarget !== null || pagePointerDown.current) collapse()
        }}
      />
      {saver.status === 'failed' && <span className="field-unsaved" role="status">未保存</span>}
    </>
  )
}

interface SectionBodyProps {
  task: Task
  snapshot: WorkspaceSnapshot
  status: Availability
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  autoSave: (item: AutoSaveItem) => void
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
  submitting: boolean
  onSelectTask: (taskId: string) => void
}

function StepsBody({ task, snapshot, status, submitCommand, autoSave, autoSaveStatus, submitting, onSelectTask }: SectionBodyProps) {
  const steps = orderedSteps(snapshot, task.id)
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  const dragStepIdRef = useRef<string | null>(null)
  const firstUnfinishedId = status === 'ready'
    ? steps.find((step) => step.lifecycle !== 'done')?.id ?? null
    : null

  const reorder = (fromId: string | null, toId: string) => {
    dragStepIdRef.current = null
    if (!fromId || fromId === toId || submitting) return
    const ids = steps.map((step) => step.id)
    const from = ids.indexOf(fromId)
    const to = ids.indexOf(toId)
    if (from < 0 || to < 0) return
    ids.splice(from, 1)
    ids.splice(to, 0, fromId)
    void submitCommand(buildSequenceReorderOperations(snapshot, task.id, ids), '调整步骤顺序')
  }

  const nudge = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (submitting || target < 0 || target >= steps.length) return
    reorder(steps[index].id, steps[target].id)
  }

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const title = name.trim()
    if (!title || submitting || adding) return
    const input: GuidedCreateInput = {
      title, notes: '', templateId: task.templateId, steps: [], sequential: true,
      relations: { parentId: task.id, dependsOnIds: [], successorIds: [], relatedIds: [] },
    }
    const { operations } = buildAppendGuidedStepsOperations(
      snapshot, task.id, input, () => crypto.randomUUID(),
    )
    // Only a saved command may empty the composer: a failure keeps the typed name.
    setAdding(true)
    try {
      if (await submitCommand(operations, '添加步骤')) setName('')
    } finally {
      setAdding(false)
    }
  }

  return (
    <>
      {steps.length > 0 && (
        <ol className="card-steps-list" aria-label="步骤顺序">
          {steps.map((step, index) => {
            const hot = firstUnfinishedId === step.id
            return (
              <li
                key={step.id}
                data-step-id={step.id}
                data-highlight={hot ? 'ready' : undefined}
                className={`card-step-row${hot ? ' is-blocker' : ''}`}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => { event.preventDefault(); reorder(dragStepIdRef.current, step.id) }}
              >
                <button
                  type="button"
                  draggable
                  className="card-step-grip"
                  aria-label={`拖动排序：${formatTaskTitle(step)}`}
                  title="按住拖动排序，聚焦后可用 ↑↓ 微调"
                  disabled={submitting}
                  onDragStart={() => { dragStepIdRef.current = step.id }}
                  onDragEnd={() => { dragStepIdRef.current = null }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowUp') { event.preventDefault(); nudge(index, -1) }
                    if (event.key === 'ArrowDown') { event.preventDefault(); nudge(index, 1) }
                  }}
                >⋮⋮</button>
                <button
                  type="button"
                  className="card-step-mark"
                  data-affordance="link"
                  aria-label={`打开步骤以推进或完成：${formatTaskTitle(step)}`}
                  title={`打开步骤以推进或完成：${formatTaskTitle(step)}`}
                  onClick={() => onSelectTask(step.id)}
                >
                  <span className="card-step-status" aria-hidden="true">{step.lifecycle === 'done' ? '✓' : '○'}</span>
                  <span className="card-step-open" aria-hidden="true">↗</span>
                </button>
                <InlineTextEditor
                  id={`step-name-${step.id}`}
                  value={formatTaskTitle(step)}
                  label={`编辑步骤：${formatTaskTitle(step)}`}
                  inputLabel="步骤名称"
                  className="card-step-name"
                  reason="编辑步骤"
                  autoSave={autoSave}
                  autoSaveStatus={autoSaveStatus}
                  onChange={(text) => text.trim()
                    ? [{ type: 'task.update', taskId: step.id, patch: { title: text } }]
                    : null}
                />
                <time className="card-row-when" dateTime={step.updatedAt} title={formatShortDateTime(step.updatedAt)}>
                  {relativeTime(step.updatedAt, new Date())}
                </time>
              </li>
            )
          })}
        </ol>
      )}
      {steps.length > 0 && steps.every((step) => step.lifecycle === 'done') && (
        <p className="card-steps-awaiting">所有步骤已完成，待确认完成</p>
      )}
      <form className="card-composer card-add-form" noValidate onSubmit={add} onKeyDown={submitOnEnter}>
        <input
          aria-label="添加步骤"
          placeholder="＋ 添加步骤（回车）"
          disabled={submitting || adding}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="secondary-button" disabled={submitting || adding || !name.trim()}>添加步骤</button>
      </form>
    </>
  )
}

interface WaitingFields {
  person: string
  since: string
  followUp: string
  note: string
}

const WAITING_REASON = '更新等待与跟进'

function waitingFields(task: Task): WaitingFields {
  return {
    person: task.waitingFor?.person ?? '',
    since: task.waitingFor?.since ?? '',
    followUp: task.waitingFor?.nextFollowUp ?? '',
    note: task.waitingFor?.note ?? '',
  }
}

/** The half-typed text of an IME composition is not an edit yet. */
function isComposing(event: ChangeEvent<HTMLElement>): boolean {
  return (event.nativeEvent as InputEvent).isComposing === true
}

/** Canonical text of a wait, to tell this section's own saves from someone else's. */
function waitKey(wait: Task['waitingFor'] | null | undefined): string {
  return JSON.stringify([wait?.person ?? '', wait?.since ?? '', wait?.nextFollowUp ?? null, wait?.note ?? ''])
}

function sameFields(left: WaitingFields, right: WaitingFields): boolean {
  return left.person === right.person && left.since === right.since
    && left.followUp === right.followUp && left.note === right.note
}

function WaitingBody({ task, snapshot, status, submitCommand, submitting, autoSave, autoSaveStatus }: SectionBodyProps) {
  const [fields, setFields] = useState<WaitingFields>(() => waitingFields(task))
  const fieldsRef = useRef(fields)
  const [clearing, setClearing] = useState(false)
  // The waits this section queued (newest last) and the wait the task last showed.
  const queuedKeysRef = useRef<string[]>([])
  const shownKeyRef = useRef(waitKey(task.waitingFor))
  const saver = useFieldAutoSave(`${task.id}:waiting`, autoSave, autoSaveStatus)
  const personRef = useRef<HTMLInputElement | null>(null)
  const reasons = formatAvailabilityReasons(snapshot, task.id)

  const replace = (next: WaitingFields) => {
    fieldsRef.current = next
    setFields(next)
  }

  const rememberQueued = (key: string) => {
    const keys = queuedKeysRef.current
    if (keys[keys.length - 1] !== key) keys.push(key)
    if (keys.length > 40) keys.shift()
  }

  // Another task's waiting facts replace this draft.
  useEffect(() => {
    queuedKeysRef.current = []
    shownKeyRef.current = waitKey(task.waitingFor)
    replace(waitingFields(task))
  }, [task.id])

  // Someone else's change to this task's wait (an undo, another window, the
  // hero's 跟进 editor) replaces the fields. This section's own saves landing do
  // not, so text still being typed is never rolled back to an older echo.
  useEffect(() => {
    const key = waitKey(task.waitingFor)
    if (key === shownKeyRef.current) return
    shownKeyRef.current = key
    if (queuedKeysRef.current.includes(key)) return
    queuedKeysRef.current = []
    const next = waitingFields(task)
    if (!sameFields(next, fieldsRef.current)) replace(next)
  }, [task.waitingFor])

  /** One edit of any waiting field: the whole wait is queued as it is now. */
  const change = (field: keyof WaitingFields, value: string, composing = false) => {
    const next = { ...fieldsRef.current, [field]: value }
    // A wait without a person is not a wait yet: nothing is saved until there is one.
    if (composing || !next.person.trim()) {
      replace(next)
      return
    }
    // A wait always has a start date: clearing it starts the wait again today, and the field says so.
    const since = next.since || localDateInput(new Date())
    replace(next.since ? next : { ...next, since })
    const draft = makeEditorDraft(task)
    draft.waitingPerson = next.person
    draft.waitingSince = since
    draft.waitingNextFollowUp = next.followUp
    draft.waitingNote = next.note
    const operations = buildTaskEditOperations(task, draft, task.criteria, task.checklist, ['waitingFor'])
    if (operations.length === 0) return
    rememberQueued(waitKey({
      person: next.person, since: draft.waitingSince, nextFollowUp: next.followUp || null, note: next.note,
    }))
    saver.change(operations, WAITING_REASON)
  }

  const clear = async () => {
    if (clearing || submitting) return
    setClearing(true)
    const before = fieldsRef.current
    rememberQueued(waitKey(null))
    try {
      // Removing the wait is an action, not an edit: it is an explicit command.
      if (await submitCommand([{ type: 'task.update', taskId: task.id, patch: { waitingFor: null } }], WAITING_REASON)
        && fieldsRef.current === before) {
        replace({ person: '', since: '', followUp: '', note: '' })
      }
    } finally {
      setClearing(false)
    }
  }

  const highlight = status === 'waiting' ? 'waiting' : status === 'blocked' ? 'blocked' : null
  const waiting = task.waitingFor
  const blockerText = waiting?.person ?? reasons[0] ?? ''
  const hasBlocker = Boolean(waiting) || reasons.length > 0 || status === 'blocked'

  return (
    <>
      {hasBlocker && (
        <div
          className={`card-wait-row${highlight ? ' is-blocker' : ''}`}
          data-highlight={highlight ?? undefined}
        >
          <span className="card-wait-label">卡在：</span>
          {waiting ? (
            <button
              type="button"
              className="card-inline-text"
              aria-label={`编辑等待：${waiting.person}`}
              onClick={() => personRef.current?.focus()}
            >{waiting.person}</button>
          ) : <span className="card-inline-text card-inline-static">{blockerText}</span>}
          {waiting?.nextFollowUp && (
            <time className="card-row-when" dateTime={waiting.nextFollowUp}>
              {formatShortDate(waiting.nextFollowUp)}
            </time>
          )}
        </div>
      )}
      <div className="card-composer">
        <div className="card-composer-row">
          <input
            ref={personRef}
            aria-label="等待谁（人名）"
            placeholder="＋ 等待谁 / 前置任务"
            value={fields.person}
            onChange={(event) => change('person', event.target.value, isComposing(event))}
            onCompositionEnd={(event) => change('person', event.currentTarget.value)}
          />
          <input
            type="date"
            aria-label="等待开始"
            value={fields.since}
            onChange={(event) => change('since', event.target.value)}
          />
          <input
            type="date"
            aria-label="跟进日期"
            value={fields.followUp}
            onChange={(event) => change('followUp', event.target.value)}
          />
        </div>
        <textarea
          aria-label="等待说明"
          placeholder="等待说明（可选）"
          value={fields.note}
          onChange={(event) => change('note', event.target.value, isComposing(event))}
          onCompositionEnd={(event) => change('note', event.currentTarget.value)}
        />
        {saver.status === 'failed' && <span className="field-unsaved" role="status">未保存</span>}
        {waiting || fields.person.trim() ? (
          <div className="card-composer-actions">
            <button type="button" className="secondary-button" disabled={clearing || submitting} onClick={() => { void clear() }}>解除等待</button>
          </div>
        ) : null}
      </div>
    </>
  )
}

function AcceptanceBody({ task, submitCommand, autoSave, autoSaveStatus, submitting }: SectionBodyProps) {
  const [name, setName] = useState('')
  const [adding, setAdding] = useState(false)
  const satisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const total = task.criteria.length
  const percent = total > 0 ? Math.round((satisfied / total) * 100) : 0

  const toggle = (criterionId: string, next: boolean) => {
    if (submitting) return
    void submitCommand([buildCriterionToggleOperation(task.id, criterionId, next)], '更新验收条件')
  }

  const remove = (criterionId: string) => {
    if (submitting) return
    // No optimistic removal: the saved snapshot alone refreshes rows and the badge.
    void submitCommand([{ type: 'criterion.remove', taskId: task.id, criterionId }], '删除验收条件')
  }

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = name.trim()
    if (!text || submitting || adding) return
    setAdding(true)
    try {
      const saved = await submitCommand([{
        type: 'criterion.upsert', taskId: task.id,
        criterion: { id: crypto.randomUUID(), text, required: true },
      }], '添加验收条件')
      if (saved) setName('')
    } finally {
      setAdding(false)
    }
  }

  return (
    <>
      <p className="card-accept-progress">验收 {satisfied}/{total} 满足</p>
      <div className="card-accept-bar" aria-hidden="true" data-value={percent}>
        <i style={{ width: `${percent}%` }} />
      </div>
      {total > 0 && (
        <ul className="card-criteria-list" aria-label="验收条件">
          {task.criteria.map((criterion) => (
            <li key={criterion.id} className="card-criterion-row" data-criterion-id={criterion.id}>
              <input
                type="checkbox"
                aria-label={`验收条件：${criterion.text}`}
                checked={criterion.satisfied}
                disabled={submitting}
                onChange={() => toggle(criterion.id, !criterion.satisfied)}
              />
              <InlineTextEditor
                id={`criterion-name-${criterion.id}`}
                value={criterion.text}
                label={`编辑验收条件：${criterion.text}`}
                inputLabel="验收条件名称"
                className="card-criterion-name"
                reason="更新验收条件"
                autoSave={autoSave}
                autoSaveStatus={autoSaveStatus}
                onChange={(text) => text.trim()
                  ? [{
                      type: 'criterion.upsert', taskId: task.id,
                      criterion: { id: criterion.id, text, required: criterion.required },
                    }]
                  : null}
              />
              {criterion.required && <span className="card-criterion-required">必需</span>}
              <button
                type="button"
                className="card-criterion-delete"
                aria-label={`删除验收条件：${criterion.text}`}
                title="删除"
                disabled={submitting}
                onClick={() => remove(criterion.id)}
              >删除</button>
            </li>
          ))}
        </ul>
      )}
      <form className="card-composer card-add-form" noValidate onSubmit={add} onKeyDown={submitOnEnter}>
        <input
          aria-label="添加验收条件"
          placeholder="＋ 添加验收条件（回车）"
          disabled={submitting || adding}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="secondary-button" disabled={submitting || adding || !name.trim()}>添加验收条件</button>
      </form>
    </>
  )
}

interface DynamicsBodyProps extends SectionBodyProps {
  entries: ProgressEntry[]
}

function DynamicsBody({ task, entries, submitCommand, submitting }: DynamicsBodyProps) {
  const [note, setNote] = useState('')
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [exact, setExact] = useState(false)
  const records = orderedEntries(entries)

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    const summary = note.trim()
    if (!summary) { setError('进展说明不能为空。'); return }
    let operation: Operation
    if (link.trim()) {
      try {
        operation = buildEvidenceOperation(task.id, {
          summary, stageId: task.stageId, moveToStage: false,
          label: link.trim(), kind: 'other', url: link.trim(), externalId: '',
          observedAt: localDateTimeInput(new Date()),
        })
      } catch { setError('进展记录时间无效，请重试。'); return }
    } else {
      operation = buildProgressOperation(task.id, { summary, stageId: task.stageId, moveToStage: false })
    }
    setPending(true)
    const saved = await submitCommand([operation], '记进展')
    setPending(false)
    if (!saved) return
    setNote('')
    setLink('')
  }

  return (
    <>
      {records.length > 0 ? (
        <>
          <button
            type="button"
            className="card-dyn-exact-toggle"
            aria-expanded={exact}
            onClick={() => setExact((current) => !current)}
          >{exact ? '隐藏精确时间' : '显示精确时间'}</button>
          <ol className="card-dyn-list" aria-label="最近动态">
            {records.map((record) => (
              <li className="card-dyn-row" key={record.id} data-entry-id={record.id}>
                <span className="card-dyn-summary">{record.summary}</span>
                {record.externalRef?.label.trim() && (
                  <span className="card-dyn-source">来源：{record.externalRef.label}</span>
                )}
                {record.conflict && <span className="card-dyn-conflict">进展记录存在冲突，需人工核对</span>}
                {exact && record.observedStageId && (
                  <span className="card-dyn-stage">观察阶段：{formatTaskStage({ ...task, stageId: record.observedStageId })}</span>
                )}
                <time
                  className="card-dyn-time"
                  dateTime={record.observedAt}
                  title={formatShortDateTime(record.observedAt)}
                >{exact ? formatShortDateTime(record.observedAt) : relativeTime(record.observedAt, new Date())}</time>
                {exact && <span className="card-dyn-exact">记录于 {formatShortDateTime(record.createdAt)}</span>}
              </li>
            ))}
          </ol>
        </>
      ) : <p className="card-empty">当前没有进展记录。</p>}
      <form className="card-composer card-add-form" noValidate onSubmit={(event) => { void save(event) }} onKeyDown={submitOnEnter}>
        <input
          aria-label="记进展"
          placeholder="＋ 记一条进展（回车）"
          disabled={pending || submitting}
          value={note}
          onChange={(event) => { setNote(event.target.value); setError('') }}
        />
        <input
          type="url"
          aria-label="进展链接（可选）"
          placeholder="链接（可选）：CI / MR / 截图"
          disabled={pending || submitting}
          value={link}
          onChange={(event) => { setLink(event.target.value); setError('') }}
        />
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="card-composer-actions">
          <button type="submit" className="primary-button" disabled={pending || submitting}>提交进展</button>
        </div>
      </form>
    </>
  )
}

interface CardSection {
  id: SectionId
  name: string
  badge: string | null
  body: ReactNode
  /** Read-only relation facts are only mounted when expanded (空字段不占位). */
  lazy?: boolean
}

export function CardSections({
  task,
  snapshot,
  entries,
  submitCommand,
  autoSave,
  autoSaveStatus,
  submitting,
  onSelectTask,
  onCreateRelated,
  onExpandedChange,
  dynamicsOpen,
  dynamicsPanelId,
}: CardSectionsProps) {
  const baseId = useId().replace(/:/g, '')
  const status = getAvailability(snapshot, task.id).status
  const autoSection: SectionId = status === 'ready' ? 'steps'
    : status === 'waiting' || status === 'blocked' ? 'waiting'
      : 'steps'
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set([autoSection]))
  const manualRef = useRef(false)

  useEffect(() => {
    manualRef.current = false
    setOpenSections(new Set([autoSection]))
  }, [task.id])

  // A task that becomes ready/waiting/blocked/closed re-targets the auto-open section
  // until the user has made a manual choice; manual toggles win afterwards.
  useEffect(() => {
    if (manualRef.current) return
    setOpenSections(new Set([autoSection]))
  }, [autoSection])

  // Width is constant; report multi-section growth so the card re-clamps as bodies expand.
  // The folded dynamics panel grows the card just like a second stack section.
  useEffect(() => onExpandedChange?.(openSections.size > 1 || (dynamicsOpen && openSections.size > 0)),
    [openSections, dynamicsOpen, onExpandedChange])

  const steps = orderedSteps(snapshot, task.id)
  const doneSteps = steps.filter((step) => step.lifecycle === 'done').length
  const criteriaSatisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const waiting = task.waitingFor
  const upstreamCount = snapshot.dependencies.filter((dependency) =>
    dependency.kind === 'finish-to-start' && dependency.successorId === task.id).length
  const downstreamCount = snapshot.dependencies.filter((dependency) =>
    dependency.kind === 'finish-to-start' && dependency.predecessorId === task.id).length
  const relatedCount = snapshot.dependencies.filter((dependency) =>
    dependency.kind === 'related' && (dependency.successorId === task.id || dependency.predecessorId === task.id)).length
  // Derived, read-only information: read the ONE agenda projection through the
  // snapshot-cached selectors. Never recompute inheritance/unlock rules here.
  const unlockCount = isClosedLifecycle(task.lifecycle)
    ? 0
    : getSnapshotPerformanceSelectors(snapshot).agenda.unlockCountById.get(task.id) ?? 0

  const sections: CardSection[] = [
    {
      id: 'steps',
      name: '步骤',
      badge: `${doneSteps}/${steps.length} 完成`,
      body: <StepsBody task={task} snapshot={snapshot} status={status} submitCommand={submitCommand} autoSave={autoSave} autoSaveStatus={autoSaveStatus} submitting={submitting} onSelectTask={onSelectTask} />,
    },
    {
      id: 'waiting',
      name: '等待与阻塞',
      badge: waiting
        ? `等待 ${waiting.person}${waiting.nextFollowUp ? ` · 跟进 ${formatShortDate(waiting.nextFollowUp)}` : ''}`
        : reasons.length > 0 ? reasons[0] : '＋ 添加',
      body: <WaitingBody task={task} snapshot={snapshot} status={status} submitCommand={submitCommand} autoSave={autoSave} autoSaveStatus={autoSaveStatus} submitting={submitting} onSelectTask={onSelectTask} />,
    },
    {
      id: 'acceptance',
      name: '验收',
      badge: `${criteriaSatisfied}/${task.criteria.length} 满足`,
      body: <AcceptanceBody task={task} snapshot={snapshot} status={status} submitCommand={submitCommand} autoSave={autoSave} autoSaveStatus={autoSaveStatus} submitting={submitting} onSelectTask={onSelectTask} />,
    },
    {
      id: 'relations',
      name: '关系',
      badge: `上游 ${upstreamCount} · 下游 ${downstreamCount} · 关联 ${relatedCount}`,
      lazy: true,
      body: (
        <>
          {unlockCount > 0 && (
            <p className="inspector-field-help" data-unlock-count={unlockCount}>
              {`完成/验收后可解锁 ${unlockCount} 项下游`}
            </p>
          )}
          <InspectorRelations
            snapshot={snapshot}
            task={task}
            onSelectTask={onSelectTask}
            onCreateRelated={onCreateRelated}
            submitting={submitting}
            onRemoveRelation={(dependencyId) => {
              void submitCommand([{ type: 'dependency.remove', dependencyId }], '移除任务关系')
            }}
            onChangeParent={(parentId, order) => submitCommand(
              [{ type: 'task.move', taskId: task.id, parentId, order }], '更改上级任务',
            )}
            onAddRelation={(otherId, type) => submitCommand(
              [buildRelationOperation(task.id, otherId, type)], '添加任务关系',
            )}
            onAdjustRelation={(dependencyId, type) => {
              const operations = buildRelationAdjustOperations(snapshot, task.id, dependencyId, type)
              if (operations.length === 0) return Promise.resolve(false)
              return submitCommand(operations, '调整任务关系')
            }}
          />
        </>
      ),
    },
  ]

  const toggle = (id: SectionId) => {
    manualRef.current = true
    const next = new Set(openSections)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setOpenSections(next)
    // Report with the click so a dragged card re-clamps in the same render as the section body.
    onExpandedChange?.(next.size > 1)
  }

  return (
    <>
      <div className="task-card-sections">
        {sections.map((item) => {
          const isOpen = openSections.has(item.id)
          const bodyId = `${baseId}-${item.id}-body`
          return (
            <section className="task-card-section" data-section-id={item.id} key={item.id}>
              <button
                type="button"
                className="task-card-section-head"
                aria-expanded={isOpen}
                aria-controls={bodyId}
                onClick={() => toggle(item.id)}
              >
                <span className="task-card-section-caret" aria-hidden="true">▶</span>
                <span className="task-card-section-name">{item.name}</span>
                {item.badge && <span className="task-card-section-badge" title={item.badge}>{item.badge}</span>}
              </button>
              <div id={bodyId} className="task-card-section-body" hidden={!isOpen}>
                {item.lazy && !isOpen ? null : item.body}
              </div>
            </section>
          )
        })}
      </div>
      {/* Low-importance dynamics live below the four-section stack, behind ⋯. */}
      <section
        className="task-card-section task-card-dynamics-panel"
        data-section-id="dynamics"
        id={dynamicsPanelId}
        aria-labelledby={`${baseId}-dynamics-heading`}
        hidden={!dynamicsOpen}
      >
        <div className="task-card-section-body" id={`${baseId}-dynamics-body`}>
          <h3 className="task-card-dynamics-heading" id={`${baseId}-dynamics-heading`}>最近动态</h3>
          <DynamicsBody
            task={task} snapshot={snapshot} status={status}
            entries={entries} submitCommand={submitCommand} autoSave={autoSave} autoSaveStatus={autoSaveStatus}
            submitting={submitting} onSelectTask={onSelectTask}
          />
        </div>
      </section>
    </>
  )
}
