import { useEffect, useState, type FormEvent } from 'react'
import type { Operation } from '../../../shared/commands'
import type { Priority, ProgressMode, Task, WorkflowId } from '../../../shared/model'
import {
  buildTaskEditOperations,
  hasWaitingInput,
  makeEditorDraft,
  validateWaitingDraft,
  type ChecklistDraft,
  type CriterionDraft,
  type EditorDraft,
} from './inspector-operations'
import { useInspectorSubmission } from './useInspectorSubmission'

export interface SectionEditorProps {
  task: Task
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onCancel: () => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
  registerForm: (form: HTMLFormElement | null) => void
}

export function SectionEditor({
  task,
  submitCommand,
  submitting,
  onCancel,
  onSaved,
  onDirtyChange,
  registerForm,
}: SectionEditorProps) {
  const [openingTask, setOpeningTask] = useState(() => structuredClone(task))
  const [draft, setDraft] = useState<EditorDraft>(() => makeEditorDraft(task))
  const [criteria, setCriteria] = useState<CriterionDraft[]>(() =>
    task.criteria.map(({ id, text, required, satisfied }) => ({ id, text, required, satisfied })))
  const [checklist, setChecklist] = useState<ChecklistDraft[]>(() =>
    task.checklist.map((item) => ({ ...item })))
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const operations = buildTaskEditOperations(openingTask, draft, criteria, checklist)
  const hasWaiting = hasWaitingInput(draft)
  const waitingIncomplete = hasWaiting && (!draft.waitingPerson.trim() || !draft.waitingSince)

  useEffect(() => {
    onDirtyChange(operations.length > 0)
  }, [operations.length, onDirtyChange])

  const updateDraft = <Key extends keyof EditorDraft>(key: Key, value: EditorDraft[Key]) => {
    setDraft((current) => ({ ...current, [key]: value }))
    setSaveError('')
    setNotice('')
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setSaveError('')
    setNotice('')
    const waitingError = validateWaitingDraft(draft)
    if (waitingError) {
      setSaveError(waitingError)
      return
    }
    if (operations.length === 0) {
      setNotice('没有需要保存的修改')
      return
    }
    if (await submit(operations, '编辑任务')) {
      const nextOpening = structuredClone(openingTask)
      for (const operation of operations) {
        if (operation.type === 'task.update') Object.assign(nextOpening, operation.patch)
      }
      nextOpening.criteria = structuredClone(criteria)
      nextOpening.checklist = structuredClone(checklist)
      setOpeningTask(nextOpening)
      setNotice('任务详情已保存。')
      onSaved()
    }
  }

  return (
    <section className="inspector-action-section section-editor" data-inspector-section="details" aria-label={`编辑任务：${task.title}`}>
      <h3 id="section-editor-heading">编辑任务详情</h3>
      <p className="inspector-field-help">仅保存相对打开时的本地修改；其他窗口更新的字段不会被顺带覆盖。</p>
      <form ref={registerForm} className="inspector-action-form" noValidate={waitingIncomplete} onSubmit={(event) => { void save(event) }}>
        <fieldset disabled={pending}>
          <legend>基本信息</legend>
          <label>任务标题<input required autoFocus value={draft.title} onChange={(event) => updateDraft('title', event.target.value)} /></label>
          <label>工作流<select value={draft.templateId} disabled onChange={(event) => updateDraft('templateId', event.target.value as WorkflowId)}>
            <option value="simple">简单流程</option><option value="development">开发流程</option>
          </select></label>
          <label>任务描述<textarea value={draft.description} onChange={(event) => updateDraft('description', event.target.value)} /></label>
          <label>期望结果<textarea value={draft.outcome} onChange={(event) => updateDraft('outcome', event.target.value)} /></label>
          <label>下一行动<textarea value={draft.nextAction} onChange={(event) => updateDraft('nextAction', event.target.value)} /></label>
          <label>优先级<select value={draft.priority} onChange={(event) => updateDraft('priority', event.target.value as Priority)}>
            <option value="low">低</option><option value="normal">普通</option><option value="high">高</option><option value="urgent">紧急</option>
          </select></label>
          <label>进度获取方式<select value={draft.progressMode} onChange={(event) => updateDraft('progressMode', event.target.value as ProgressMode)}>
            <option value="human-report">人工汇报</option><option value="ai-verify">AI 查验</option><option value="hybrid">混合方式</option>
          </select></label>
          <label className="inspector-checkbox-label"><input type="checkbox" checked={task.allowAiStageAdvance} disabled readOnly />允许 AI 自动推进中间阶段</label>
          <p className="inspector-field-help">AI 权限只能沿用既有所有者设置，不能在检查器中自我授权。</p>
        </fieldset>
        <fieldset disabled={pending}>
          <legend>日期与工作量</legend>
          <div className="inspector-form-grid">
            <label>计划开始<input type="date" value={draft.plannedStart} onChange={(event) => updateDraft('plannedStart', event.target.value)} /></label>
            <label>计划结束<input type="date" value={draft.plannedEnd} onChange={(event) => updateDraft('plannedEnd', event.target.value)} /></label>
            <label>硬截止<input type="date" value={draft.hardDue} onChange={(event) => updateDraft('hardDue', event.target.value)} /></label>
            <label>软提醒<input type="date" value={draft.softDue} onChange={(event) => updateDraft('softDue', event.target.value)} /></label>
            <label>预估分钟<input type="number" min="0" step="1" value={draft.estimateMinutes} onChange={(event) => updateDraft('estimateMinutes', event.target.value)} /></label>
            <label>剩余分钟<input type="number" min="0" step="1" value={draft.remainingMinutes} onChange={(event) => updateDraft('remainingMinutes', event.target.value)} /></label>
          </div>
        </fieldset>
        <fieldset disabled={pending}>
          <legend>等待与阻塞</legend>
          <label>等待对象<input required={hasWaiting} value={draft.waitingPerson} onChange={(event) => updateDraft('waitingPerson', event.target.value)} /></label>
          <label>等待开始<input type="date" required={hasWaiting} value={draft.waitingSince} onChange={(event) => updateDraft('waitingSince', event.target.value)} /></label>
          <label>下次跟进<input type="date" value={draft.waitingNextFollowUp} onChange={(event) => updateDraft('waitingNextFollowUp', event.target.value)} /></label>
          <label>等待说明<textarea value={draft.waitingNote} onChange={(event) => updateDraft('waitingNote', event.target.value)} /></label>
          <label>阻塞的人或工作（每行一项）<textarea value={draft.blockedPeople} onChange={(event) => updateDraft('blockedPeople', event.target.value)} /></label>
        </fieldset>
        <fieldset disabled={pending}>
          <legend>完成条件</legend>
          {criteria.map((criterion, index) => (
            <div className="editor-list-row" key={criterion.id}>
              <label className="editor-grow">
                {`完成条件 ${index + 1}`}
                <input
                  type="text"
                  value={criterion.text}
                  onChange={(event) => setCriteria((current) => current.map((item) =>
                    item.id === criterion.id ? { ...item, text: event.target.value } : item))}
                />
              </label>
              <label className="inspector-checkbox-label">
                <input
                  type="checkbox"
                  checked={criterion.required}
                  onChange={(event) => setCriteria((current) => current.map((item) =>
                    item.id === criterion.id ? { ...item, required: event.target.checked } : item))}
                />
                {`条件 ${index + 1} 为必需`}
              </label>
              <label className="inspector-checkbox-label">
                <input
                  type="checkbox"
                  checked={criterion.satisfied}
                  onChange={(event) => setCriteria((current) => current.map((item) =>
                    item.id === criterion.id ? { ...item, satisfied: event.target.checked } : item))}
                />
                {`条件 ${index + 1} 已满足`}
              </label>
            </div>
          ))}
          <button
            type="button"
            className="secondary-button"
            onClick={() => setCriteria((current) => [...current, {
              id: crypto.randomUUID(), text: '', required: true, satisfied: false,
            }])}
          >添加完成条件</button>
        </fieldset>
        <fieldset disabled={pending}>
          <legend>执行清单</legend>
          {checklist.map((item, index) => (
            <div className="editor-list-row" key={item.id}>
              <label className="editor-grow">
                {`清单项 ${index + 1}`}
                <input
                  type="text"
                  value={item.text}
                  onChange={(event) => setChecklist((current) => current.map((candidate) =>
                    candidate.id === item.id ? { ...candidate, text: event.target.value } : candidate))}
                />
              </label>
              <label className="inspector-checkbox-label">
                <input
                  type="checkbox"
                  checked={item.done}
                  onChange={(event) => setChecklist((current) => current.map((candidate) =>
                    candidate.id === item.id ? { ...candidate, done: event.target.checked } : candidate))}
                />
                {`清单项 ${index + 1} 已完成`}
              </label>
            </div>
          ))}
          <button
            type="button"
            className="secondary-button"
            onClick={() => setChecklist((current) => [...current, {
              id: crypto.randomUUID(), text: '', done: false,
            }])}
          >添加清单项</button>
        </fieldset>
        {saveError && <p className="field-error" role="alert">{saveError}</p>}
        {notice && <p className="inspector-notice" role="status">{notice}</p>}
        <div className="inspector-form-actions inspector-save-bar">
          <button type="submit" className="primary-button" disabled={submitting || pending}>{pending ? '正在保存…' : '保存修改'}</button>
          <button type="button" className="secondary-button" onClick={onCancel}>取消编辑</button>
          <span>Ctrl/Cmd+S 保存，Esc 取消</span>
        </div>
      </form>
    </section>
  )
}
