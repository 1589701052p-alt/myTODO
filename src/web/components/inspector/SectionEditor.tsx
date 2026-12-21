import { useRef, useState, type ChangeEvent, type FocusEvent } from 'react'
import type { Operation, TaskPatch } from '../../../shared/commands'
import type { Priority, ProgressMode, Task } from '../../../shared/model'
import { PROGRESS_VALUE_ERROR } from '../../../shared/progress-pair'
import type { AutoSaveItem, AutoSaveStatus } from '../../auto-save-queue'
import {
  PLANNED_RANGE_HINT,
  buildEditorFields,
  editorProgressValueError,
  makeEditorDraft,
  plannedRangeBroken,
  type ChecklistDraft,
  type CriterionDraft,
  type EditorDraft,
} from './inspector-operations'
import { useFieldAutoSave, usePagePointerDown, type FieldAutoSave } from './use-field-auto-save'

export interface SectionEditorProps {
  task: Task
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  autoSave: (item: AutoSaveItem) => void
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
  onCancel: () => void
}

const EDIT_REASON = '编辑任务'

/** Every field this editor can change; each one is its own undo step. */
const EDITOR_FIELDS = [
  'title', 'description', 'nextAction', 'priority', 'progressMode',
  'plannedStart', 'plannedEnd', 'hardDue', 'softDue',
  'estimateMinutes', 'remainingMinutes', 'progressCurrent', 'progressTotal',
  'blockedPeople',
] as const
type EditorField = (typeof EDITOR_FIELDS)[number]
type NumberField = 'estimateMinutes' | 'remainingMinutes' | 'progressCurrent' | 'progressTotal'

/** True for the queue key of any field this editor saves (`${taskId}:${field}:${step}`). */
export function isSectionEditorSaveKey(taskId: string, key: string): boolean {
  if (!taskId) return false
  return EDITOR_FIELDS.some((field) => key.startsWith(`${taskId}:${field}:`))
    || key.startsWith(`${taskId}:criterion:`)
    || key.startsWith(`${taskId}:checklist:`)
}

const WHOLE_NUMBER = /^\d+$/

function isWholeNumberText(value: string): boolean {
  return value === '' || WHOLE_NUMBER.test(value)
}

/** Text a number field holds that must not be saved. */
function numberFieldError(field: NumberField, draft: EditorDraft): string | null {
  if (field === 'progressCurrent' || field === 'progressTotal') return editorProgressValueError(draft)
  return isWholeNumberText(draft[field]) ? null : PROGRESS_VALUE_ERROR
}

/** The half-typed text of an IME composition is not an edit yet. */
function isComposing(event: ChangeEvent<HTMLElement>): boolean {
  return (event.nativeEvent as InputEvent).isComposing === true
}

/** Next to a field whose latest change has not been saved. */
function UnsavedMark({ status }: { status: FieldAutoSave['status'] }) {
  return status === 'failed' ? <span className="field-unsaved" role="status">未保存</span> : null
}

/** One saver per field: the loop runs over a constant, so the hook order never changes. */
function useEditorSavers(
  taskId: string,
  autoSave: (item: AutoSaveItem) => void,
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>,
): Record<EditorField, FieldAutoSave> {
  const savers = {} as Record<EditorField, FieldAutoSave>
  for (const field of EDITOR_FIELDS) {
    savers[field] = useFieldAutoSave(`${taskId}:${field}`, autoSave, autoSaveStatus)
  }
  return savers
}

interface RowProps {
  taskId: string
  autoSave: (item: AutoSaveItem) => void
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
}

interface CriterionRowProps extends RowProps {
  criterion: CriterionDraft
  index: number
  onChange: (next: CriterionDraft) => void
}

function CriterionRow({ taskId, criterion, index, autoSave, autoSaveStatus, onChange }: CriterionRowProps) {
  const saver = useFieldAutoSave(`${taskId}:criterion:${criterion.id}`, autoSave, autoSaveStatus)
  const saveText = (text: string) => {
    saver.change([{
      type: 'criterion.upsert', taskId,
      criterion: { id: criterion.id, text, required: criterion.required },
    }], EDIT_REASON)
  }
  return (
    <div className="editor-list-row">
      <label className="editor-grow">
        {`完成条件 ${index + 1}`}
        <input
          type="text"
          value={criterion.text}
          onChange={(event) => {
            onChange({ ...criterion, text: event.target.value })
            if (!isComposing(event)) saveText(event.target.value)
          }}
          onCompositionEnd={(event) => saveText(event.currentTarget.value)}
        />
      </label>
      <label className="inspector-checkbox-label">
        <input
          type="checkbox"
          checked={criterion.required}
          onChange={(event) => {
            const required = event.target.checked
            onChange({ ...criterion, required })
            saver.change([{
              type: 'criterion.upsert', taskId,
              criterion: { id: criterion.id, text: criterion.text, required },
            }], EDIT_REASON)
          }}
        />
        {`条件 ${index + 1} 为必需`}
      </label>
      <label className="inspector-checkbox-label">
        <input
          type="checkbox"
          checked={criterion.satisfied}
          onChange={(event) => {
            const satisfied = event.target.checked
            onChange({ ...criterion, satisfied })
            // `criterion.upsert` carries text and required only; satisfaction has its own command.
            // Marking is not idempotent: a lost response must not make it land twice.
            saver.change([{
              type: 'criterion.mark', taskId, criterionId: criterion.id, satisfied, source: 'human-report',
            }], EDIT_REASON, { retryable: false })
          }}
        />
        {`条件 ${index + 1} 已满足`}
      </label>
      <UnsavedMark status={saver.status} />
    </div>
  )
}

interface ChecklistRowProps extends RowProps {
  item: ChecklistDraft
  index: number
  onChange: (next: ChecklistDraft) => void
}

function ChecklistRow({ taskId, item, index, autoSave, autoSaveStatus, onChange }: ChecklistRowProps) {
  const saver = useFieldAutoSave(`${taskId}:checklist:${item.id}`, autoSave, autoSaveStatus)
  const save = (next: ChecklistDraft) => {
    saver.change([{
      type: 'checklist.upsert', taskId, item: { id: next.id, text: next.text, done: next.done },
    }], EDIT_REASON)
  }
  return (
    <div className="editor-list-row">
      <label className="editor-grow">
        {`清单项 ${index + 1}`}
        <input
          type="text"
          value={item.text}
          onChange={(event) => {
            const next = { ...item, text: event.target.value }
            onChange(next)
            if (!isComposing(event)) save(next)
          }}
          onCompositionEnd={(event) => save({ ...item, text: event.currentTarget.value })}
        />
      </label>
      <label className="inspector-checkbox-label">
        <input
          type="checkbox"
          checked={item.done}
          onChange={(event) => {
            const next = { ...item, done: event.target.checked }
            onChange(next)
            save(next)
          }}
        />
        {`清单项 ${index + 1} 已完成`}
      </label>
      <UnsavedMark status={saver.status} />
    </div>
  )
}

export function SectionEditor({ task, submitCommand, autoSave, autoSaveStatus, onCancel }: SectionEditorProps) {
  const [draft, setDraft] = useState<EditorDraft>(() => makeEditorDraft(task))
  const draftRef = useRef(draft)
  const [criteria, setCriteria] = useState<CriterionDraft[]>(() =>
    task.criteria.map(({ id, text, required, satisfied }) => ({ id, text, required, satisfied })))
  const [checklist, setChecklist] = useState<ChecklistDraft[]>(() =>
    task.checklist.map((item) => ({ ...item })))
  // Number inputs whose text the browser cannot parse (a typed "3e"): value reads as empty.
  const [badInputs, setBadInputs] = useState<Partial<Record<NumberField, boolean>>>({})
  const savers = useEditorSavers(task.id, autoSave, autoSaveStatus)
  const pagePointerDown = usePagePointerDown()

  const replaceDraft = (next: EditorDraft) => {
    draftRef.current = next
    setDraft(next)
  }

  const saveField = (field: EditorField, next: EditorDraft) => {
    savers[field].change(
      [{ type: 'task.update', taskId: task.id, patch: { [field]: buildEditorFields(next)[field] } as TaskPatch }],
      EDIT_REASON,
    )
  }

  /** One edit of a text, select or date field: saved as it is made. */
  const updateField = <Key extends EditorField>(key: Key, value: EditorDraft[Key], composing = false) => {
    const next = { ...draftRef.current, [key]: value }
    replaceDraft(next)
    if (composing) return
    // An empty title is never saved: the last saved one stays.
    if (key === 'title' && !next.title.trim()) return
    if (key === 'plannedStart' || key === 'plannedEnd') {
      // The server refuses a start after the end: the pair is held until it is valid again.
      if (plannedRangeBroken(next.plannedStart, next.plannedEnd)) return
      const partner = key === 'plannedStart' ? 'plannedEnd' : 'plannedStart'
      if (next[partner] !== (task[partner] ?? '')) {
        // The other date was held back too: it goes out with this one.
        const fields = buildEditorFields(next)
        savers[key].change([{
          type: 'task.update', taskId: task.id,
          patch: { [key]: fields[key], [partner]: fields[partner] } as TaskPatch,
        }], EDIT_REASON)
        return
      }
    }
    saveField(key, next)
  }

  const updateNumberField = (field: NumberField, value: string, badInput: boolean) => {
    const next = { ...draftRef.current, [field]: value }
    replaceDraft(next)
    setBadInputs((current) => (Boolean(current[field]) === badInput ? current : { ...current, [field]: badInput }))
    if (badInput || numberFieldError(field, next)) return
    saveField(field, next)
  }

  /** Focus left the whole form: end every field's undo step and settle the title. */
  const leaveForm = () => {
    const current = draftRef.current
    const trimmed = current.title.trim()
    if (!trimmed) {
      // The empty title was never saved: the last saved one comes back.
      replaceDraft({ ...current, title: task.title })
    } else if (trimmed !== current.title) {
      const next = { ...current, title: trimmed }
      replaceDraft(next)
      savers.title.change([{ type: 'task.update', taskId: task.id, patch: { title: trimmed } }], EDIT_REASON)
    }
    for (const field of EDITOR_FIELDS) savers[field].commit()
  }

  const handleFormBlur = (event: FocusEvent<HTMLFormElement>) => {
    const next = event.relatedTarget as Node | null
    if (next !== null) {
      if (!event.currentTarget.contains(next)) leaveForm()
      return
    }
    // Focus went nowhere: only a press outside the form leaves it (not a press
    // on the form's own text, and not the window losing focus).
    const pressed = pagePointerDown.current
    if (pressed && !event.currentTarget.contains(pressed)) leaveForm()
  }

  const addCriterion = async () => {
    const criterion = { id: crypto.randomUUID(), text: '', required: true }
    // Adding a record is an explicit command; typing its text afterwards is auto-saved.
    if (await submitCommand([{ type: 'criterion.upsert', taskId: task.id, criterion }], EDIT_REASON)) {
      setCriteria((current) => [...current, { ...criterion, satisfied: false }])
    }
  }

  const addChecklistItem = async () => {
    const item = { id: crypto.randomUUID(), text: '', done: false }
    if (await submitCommand([{ type: 'checklist.upsert', taskId: task.id, item }], EDIT_REASON)) {
      setChecklist((current) => [...current, item])
    }
  }

  const minutesHint = !isWholeNumberText(draft.estimateMinutes) || !isWholeNumberText(draft.remainingMinutes)
    || Boolean(badInputs.estimateMinutes) || Boolean(badInputs.remainingMinutes)
  const progressHint = editorProgressValueError(draft) !== null
    || Boolean(badInputs.progressCurrent) || Boolean(badInputs.progressTotal)
  const numberInput = (field: NumberField) => (event: ChangeEvent<HTMLInputElement>) => {
    updateNumberField(field, event.target.value, event.currentTarget.validity.badInput)
  }

  return (
    <section className="inspector-action-section section-editor" data-inspector-section="details" aria-label={`编辑任务：${task.title}`}>
      <h3 id="section-editor-heading">编辑任务详情</h3>
      {/* Our own messages replace the browser's native validation bubbles. */}
      <form
        className="inspector-action-form"
        noValidate
        onSubmit={(event) => { event.preventDefault() }}
        onBlur={handleFormBlur}
      >
        <fieldset>
          <legend>基本信息</legend>
          <div className="editor-field"><label>任务标题<input required autoFocus value={draft.title} onChange={(event) => updateField('title', event.target.value, isComposing(event))} onCompositionEnd={(event) => updateField('title', event.currentTarget.value)} /></label><UnsavedMark status={savers.title.status} /></div>
          <label>工作流<select value={draft.templateId} disabled>
            <option value="simple">简单流程</option><option value="development">开发流程</option>
          </select></label>
          <div className="editor-field"><label>补充说明（可选）<textarea value={draft.description} onChange={(event) => updateField('description', event.target.value, isComposing(event))} onCompositionEnd={(event) => updateField('description', event.currentTarget.value)} /></label><UnsavedMark status={savers.description.status} /></div>
          <div className="editor-field"><label>下一行动<textarea value={draft.nextAction} onChange={(event) => updateField('nextAction', event.target.value, isComposing(event))} onCompositionEnd={(event) => updateField('nextAction', event.currentTarget.value)} /></label><UnsavedMark status={savers.nextAction.status} /></div>
          <div className="editor-field"><label>优先级<select value={draft.priority} onChange={(event) => updateField('priority', event.target.value as Priority)}>
            <option value="low">低</option><option value="normal">普通</option><option value="high">高</option><option value="urgent">紧急</option>
          </select></label><UnsavedMark status={savers.priority.status} /></div>
          <div className="editor-field"><label>进度获取方式<select value={draft.progressMode} onChange={(event) => updateField('progressMode', event.target.value as ProgressMode)}>
            <option value="human-report">人工汇报</option><option value="ai-verify">AI 查验</option><option value="hybrid">混合方式</option>
          </select></label><UnsavedMark status={savers.progressMode.status} /></div>
          <label className="inspector-checkbox-label"><input type="checkbox" checked={task.allowAiStageAdvance} disabled readOnly />允许 AI 自动推进中间阶段</label>
        </fieldset>
        <fieldset>
          <legend>日期与工作量</legend>
          <div className="inspector-form-grid">
            <div className="editor-field"><label>计划开始<input type="date" value={draft.plannedStart} onChange={(event) => updateField('plannedStart', event.target.value)} /></label><UnsavedMark status={savers.plannedStart.status} /></div>
            <div className="editor-field"><label>计划结束<input type="date" value={draft.plannedEnd} onChange={(event) => updateField('plannedEnd', event.target.value)} /></label><UnsavedMark status={savers.plannedEnd.status} /></div>
            <div className="editor-field"><label>截止<input type="date" value={draft.hardDue} onChange={(event) => updateField('hardDue', event.target.value)} /></label><UnsavedMark status={savers.hardDue.status} /></div>
            <div className="editor-field"><label>软提醒<input type="date" value={draft.softDue} onChange={(event) => updateField('softDue', event.target.value)} /></label><UnsavedMark status={savers.softDue.status} /></div>
            <div className="editor-field"><label>预估分钟<input type="number" min="0" step="1" value={draft.estimateMinutes} onChange={numberInput('estimateMinutes')} /></label><UnsavedMark status={savers.estimateMinutes.status} /></div>
            <div className="editor-field"><label>剩余分钟<input type="number" min="0" step="1" value={draft.remainingMinutes} onChange={numberInput('remainingMinutes')} /></label><UnsavedMark status={savers.remainingMinutes.status} /></div>
          </div>
          {minutesHint && <p className="field-error" role="alert">{PROGRESS_VALUE_ERROR}</p>}
          {plannedRangeBroken(draft.plannedStart, draft.plannedEnd) && (
            <p className="field-error" role="alert">{PLANNED_RANGE_HINT}</p>
          )}
        </fieldset>
        <fieldset>
          <legend>进度</legend>
          <div className="inspector-form-grid">
            <div className="editor-field"><label>进度当前值<input type="number" min="0" step="1" value={draft.progressCurrent} onChange={numberInput('progressCurrent')} /></label><UnsavedMark status={savers.progressCurrent.status} /></div>
            <div className="editor-field"><label>进度总数<input type="number" min="1" step="1" value={draft.progressTotal} onChange={numberInput('progressTotal')} /></label><UnsavedMark status={savers.progressTotal.status} /></div>
          </div>
          {progressHint && <p className="field-error" role="alert">{PROGRESS_VALUE_ERROR}</p>}
        </fieldset>
        <fieldset>
          <legend>其他阻塞（可选）</legend>
          <div className="editor-field"><label>阻塞的人或工作（每行一项）<textarea value={draft.blockedPeople} onChange={(event) => updateField('blockedPeople', event.target.value, isComposing(event))} onCompositionEnd={(event) => updateField('blockedPeople', event.currentTarget.value)} /></label><UnsavedMark status={savers.blockedPeople.status} /></div>
        </fieldset>
        <fieldset>
          <legend>完成条件</legend>
          {criteria.map((criterion, index) => (
            <CriterionRow
              key={criterion.id}
              taskId={task.id}
              criterion={criterion}
              index={index}
              autoSave={autoSave}
              autoSaveStatus={autoSaveStatus}
              onChange={(next) => setCriteria((current) => current.map((item) => item.id === next.id ? next : item))}
            />
          ))}
          <button type="button" className="secondary-button" onClick={() => { void addCriterion() }}>添加完成条件</button>
        </fieldset>
        <fieldset>
          <legend>执行清单</legend>
          {checklist.map((item, index) => (
            <ChecklistRow
              key={item.id}
              taskId={task.id}
              item={item}
              index={index}
              autoSave={autoSave}
              autoSaveStatus={autoSaveStatus}
              onChange={(next) => setChecklist((current) => current.map((candidate) => candidate.id === next.id ? next : candidate))}
            />
          ))}
          <button type="button" className="secondary-button" onClick={() => { void addChecklistItem() }}>添加清单项</button>
        </fieldset>
        <div className="inspector-form-actions inspector-save-bar">
          <button type="button" className="secondary-button" data-inspector-action="details" onClick={onCancel}>关闭编辑器</button>
        </div>
      </form>
    </section>
  )
}
