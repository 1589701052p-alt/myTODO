import { useEffect, useId, useState, type FormEvent } from 'react'
import type { Operation, TaskCreateInput, TaskPatch } from '../../shared/commands'
import type {
  ChecklistItem,
  CompletionCriterion,
  Priority,
  ProgressMode,
  Task,
  WorkflowId,
} from '../../shared/model'
import { getWorkflow } from '../../shared/workflows'

export interface TaskEditorProps {
  task: Task | null
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  onSaved?: () => void
  onCancel?: () => void
}

interface EditorDraft {
  title: string
  templateId: WorkflowId
  description: string
  outcome: string
  nextAction: string
  priority: Priority
  plannedStart: string
  plannedEnd: string
  hardDue: string
  softDue: string
  estimateMinutes: string
  remainingMinutes: string
  progressMode: ProgressMode
  waitingPerson: string
  waitingSince: string
  waitingNextFollowUp: string
  waitingNote: string
  blockedPeople: string
}

type CriterionDraft = Pick<CompletionCriterion, 'id' | 'text' | 'required' | 'satisfied'>
type ChecklistDraft = ChecklistItem

function makeDraft(task: Task | null): EditorDraft {
  return {
    title: task?.title ?? '',
    templateId: task?.templateId ?? 'simple',
    description: task?.description ?? '',
    outcome: task?.outcome ?? '',
    nextAction: task?.nextAction ?? '',
    priority: task?.priority ?? 'normal',
    plannedStart: task?.plannedStart ?? '',
    plannedEnd: task?.plannedEnd ?? '',
    hardDue: task?.hardDue ?? '',
    softDue: task?.softDue ?? '',
    estimateMinutes: task?.estimateMinutes?.toString() ?? '',
    remainingMinutes: task?.remainingMinutes?.toString() ?? '',
    progressMode: task?.progressMode ?? 'human-report',
    waitingPerson: task?.waitingFor?.person ?? '',
    waitingSince: task?.waitingFor?.since ?? '',
    waitingNextFollowUp: task?.waitingFor?.nextFollowUp ?? '',
    waitingNote: task?.waitingFor?.note ?? '',
    blockedPeople: task?.blockedPeople.join('\n') ?? '',
  }
}

function nullableMinutes(value: string): number | null {
  return value === '' ? null : Number(value)
}

function hasWaitingInput(draft: EditorDraft): boolean {
  return draft.waitingPerson !== '' || draft.waitingSince !== ''
    || draft.waitingNextFollowUp !== '' || draft.waitingNote !== ''
}

function buildFields(draft: EditorDraft): TaskCreateInput {
  const hasWaiting = hasWaitingInput(draft)

  return {
    title: draft.title,
    templateId: draft.templateId,
    description: draft.description,
    outcome: draft.outcome,
    nextAction: draft.nextAction,
    priority: draft.priority,
    plannedStart: draft.plannedStart || null,
    plannedEnd: draft.plannedEnd || null,
    hardDue: draft.hardDue || null,
    softDue: draft.softDue || null,
    estimateMinutes: nullableMinutes(draft.estimateMinutes),
    remainingMinutes: nullableMinutes(draft.remainingMinutes),
    progressMode: draft.progressMode,
    waitingFor: hasWaiting ? {
      person: draft.waitingPerson,
      since: draft.waitingSince,
      nextFollowUp: draft.waitingNextFollowUp || null,
      note: draft.waitingNote,
    } : null,
    blockedPeople: draft.blockedPeople.split(/\r?\n/).map((person) => person.trim()).filter(Boolean),
  }
}

const editableKeys = [
  'title', 'description', 'outcome', 'nextAction', 'priority',
  'plannedStart', 'plannedEnd', 'hardDue', 'softDue',
  'estimateMinutes', 'remainingMinutes', 'progressMode', 'waitingFor', 'blockedPeople',
] as const

function createId(): string {
  return crypto.randomUUID()
}

export function TaskEditor({
  task,
  submitCommand,
  submitting = false,
  onSaved,
  onCancel,
}: TaskEditorProps) {
  const [openingTask] = useState<Task | null>(() => structuredClone(task))
  const [draft, setDraft] = useState<EditorDraft>(() => makeDraft(task))
  const [criteria, setCriteria] = useState<CriterionDraft[]>(() =>
    task?.criteria.map(({ id, text, required, satisfied }) => ({ id, text, required, satisfied })) ?? [])
  const [checklist, setChecklist] = useState<ChecklistDraft[]>(() =>
    task?.checklist.map((item) => ({ ...item })) ?? [])
  const [reportStage, setReportStage] = useState(task?.stageId ?? '')
  const [reportStageTouched, setReportStageTouched] = useState(false)
  const [reportSummary, setReportSummary] = useState('')
  const [moveToStage, setMoveToStage] = useState(true)
  const [overrideReason, setOverrideReason] = useState('')
  const [completionError, setCompletionError] = useState('')
  const [saveError, setSaveError] = useState('')
  const aiDescriptionId = useId()

  useEffect(() => {
    if (!reportStageTouched) setReportStage(task?.stageId ?? '')
  }, [task?.stageId, reportStageTouched])

  const updateDraft = <Key extends keyof EditorDraft>(key: Key, value: EditorDraft[Key]) => {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setSaveError('')
    if (hasWaitingInput(draft) && !draft.waitingPerson.trim()) {
      setSaveError('等待对象不能为空，请填写等待对象或清空所有等待字段。')
      return
    }
    if (hasWaitingInput(draft) && !draft.waitingSince) {
      setSaveError('等待开始日期无效，请填写有效的 YYYY-MM-DD 日期。')
      return
    }
    const fields = buildFields(draft)
    const operations: Operation[] = []

    if (!openingTask) {
      operations.push({ type: 'task.create', input: fields })
    } else {
      const patch: TaskPatch = {}
      for (const key of editableKeys) {
        if (JSON.stringify(fields[key]) !== JSON.stringify(openingTask[key])) {
          Object.assign(patch, { [key]: fields[key] })
        }
      }
      if (Object.keys(patch).length > 0) {
        operations.push({ type: 'task.update', taskId: openingTask.id, patch })
      }

      for (const criterion of criteria) {
        const original = openingTask.criteria.find((candidate) => candidate.id === criterion.id)
        if (!original || original.text !== criterion.text || original.required !== criterion.required) {
          operations.push({
            type: 'criterion.upsert',
            taskId: openingTask.id,
            criterion: {
              id: criterion.id,
              text: criterion.text,
              required: criterion.required,
            },
          })
        }
        const satisfactionChanged = original
          ? original.satisfied !== criterion.satisfied
          : criterion.satisfied
        if (satisfactionChanged) {
          operations.push({
            type: 'criterion.mark',
            taskId: openingTask.id,
            criterionId: criterion.id,
            satisfied: criterion.satisfied,
            source: 'human-report',
          })
        }
      }

      for (const item of checklist) {
        const original = openingTask.checklist.find((candidate) => candidate.id === item.id)
        if (!original || original.text !== item.text || original.done !== item.done) {
          operations.push({
            type: 'checklist.upsert',
            taskId: openingTask.id,
            item: { id: item.id, text: item.text, done: item.done },
          })
        }
      }
    }

    if (operations.length === 0) return
    if (await submitCommand(operations, task ? '编辑任务' : '创建任务')) onSaved?.()
  }

  const submitReport = async (event: FormEvent) => {
    event.preventDefault()
    if (!task) return
    const succeeded = await submitCommand([{
      type: 'progress.add',
      taskId: task.id,
      moveToStage,
      entry: {
        kind: 'human-report',
        summary: reportSummary,
        observedStageId: reportStage,
      },
    }], '提交人工阶段汇报')
    if (succeeded) setReportSummary('')
  }

  const needsOverride = task?.criteria.some((criterion) => criterion.required && !criterion.satisfied) ?? false
  const complete = async () => {
    if (!task) return
    if (needsOverride && !overrideReason.trim()) {
      setCompletionError('必需完成条件尚未全部满足，请填写完成覆盖原因。')
      return
    }
    setCompletionError('')
    const operation: Operation = {
      type: 'task.complete',
      taskId: task.id,
      ...(needsOverride ? { overrideReason: overrideReason.trim() } : {}),
    }
    if (await submitCommand([operation], '确认任务完成')) onSaved?.()
  }

  const workflow = getWorkflow(draft.templateId)
  const hasWaiting = hasWaitingInput(draft)
  const waitingIncomplete = hasWaiting && (!draft.waitingPerson.trim() || !draft.waitingSince)

  return (
    <section className="task-editor" aria-label={task ? `编辑任务：${task.title}` : '新建任务编辑器'}>
      <div className="editor-heading">
        <h3>{task ? '编辑任务' : '新建任务'}</h3>
        {onCancel && <button type="button" className="secondary-button" onClick={onCancel}>取消编辑</button>}
      </div>

      <form noValidate={waitingIncomplete} onSubmit={(event) => { void save(event) }}>
        <div className="editor-grid">
          <label>
            任务标题
            <input
              type="text"
              required
              value={draft.title}
              onChange={(event) => updateDraft('title', event.target.value)}
            />
          </label>
          <label>
            工作流
            <select
              value={draft.templateId}
              disabled={Boolean(task)}
              onChange={(event) => updateDraft('templateId', event.target.value as WorkflowId)}
            >
              <option value="simple">简单流程</option>
              <option value="development">开发流程</option>
            </select>
          </label>
          <label className="editor-wide">
            任务描述
            <textarea value={draft.description} onChange={(event) => updateDraft('description', event.target.value)} />
          </label>
          <label className="editor-wide">
            期望结果
            <textarea value={draft.outcome} onChange={(event) => updateDraft('outcome', event.target.value)} />
          </label>
          <label className="editor-wide">
            下一行动
            <textarea value={draft.nextAction} onChange={(event) => updateDraft('nextAction', event.target.value)} />
          </label>
          <label>
            优先级
            <select value={draft.priority} onChange={(event) => updateDraft('priority', event.target.value as Priority)}>
              <option value="low">低</option>
              <option value="normal">普通</option>
              <option value="high">高</option>
              <option value="urgent">紧急</option>
            </select>
          </label>
          <label>
            进度获取方式
            <select
              value={draft.progressMode}
              onChange={(event) => updateDraft('progressMode', event.target.value as ProgressMode)}
            >
              <option value="human-report">人工汇报</option>
              <option value="ai-verify">AI 查验</option>
              <option value="hybrid">混合方式</option>
            </select>
          </label>
          <label>
            计划开始
            <input type="date" value={draft.plannedStart} onChange={(event) => updateDraft('plannedStart', event.target.value)} />
          </label>
          <label>
            计划结束
            <input type="date" value={draft.plannedEnd} onChange={(event) => updateDraft('plannedEnd', event.target.value)} />
          </label>
          <label>
            硬截止
            <input type="date" value={draft.hardDue} onChange={(event) => updateDraft('hardDue', event.target.value)} />
          </label>
          <label>
            软提醒
            <input type="date" value={draft.softDue} onChange={(event) => updateDraft('softDue', event.target.value)} />
          </label>
          <label>
            预估分钟
            <input type="number" min="0" step="1" value={draft.estimateMinutes} onChange={(event) => updateDraft('estimateMinutes', event.target.value)} />
          </label>
          <label>
            剩余分钟
            <input type="number" min="0" step="1" value={draft.remainingMinutes} onChange={(event) => updateDraft('remainingMinutes', event.target.value)} />
          </label>
        </div>

        <div className="ai-boundary">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={task?.allowAiStageAdvance ?? false}
              disabled
              aria-describedby={aiDescriptionId}
              readOnly
            />
            允许 AI 自动推进中间阶段
          </label>
          <p id={aiDescriptionId}>外部 AI 查验将在后续版本接入</p>
        </div>

        <fieldset>
          <legend>外部等待</legend>
          <div className="editor-grid">
            <label>
              等待对象
              <input
                type="text"
                required={hasWaiting}
                value={draft.waitingPerson}
                onChange={(event) => updateDraft('waitingPerson', event.target.value)}
              />
            </label>
            <label>
              等待开始
              <input
                type="date"
                required={hasWaiting}
                value={draft.waitingSince}
                onChange={(event) => updateDraft('waitingSince', event.target.value)}
              />
            </label>
            <label>
              下次跟进
              <input type="date" value={draft.waitingNextFollowUp} onChange={(event) => updateDraft('waitingNextFollowUp', event.target.value)} />
            </label>
            <label className="editor-wide">
              等待说明
              <textarea value={draft.waitingNote} onChange={(event) => updateDraft('waitingNote', event.target.value)} />
            </label>
            <label className="editor-wide">
              阻塞的人或工作（每行一项）
              <textarea value={draft.blockedPeople} onChange={(event) => updateDraft('blockedPeople', event.target.value)} />
            </label>
          </div>
        </fieldset>

        {task && (
          <>
            <fieldset>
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
                  <label className="checkbox-label">
                    <input
                      type="checkbox"
                      checked={criterion.required}
                      onChange={(event) => setCriteria((current) => current.map((item) =>
                        item.id === criterion.id ? { ...item, required: event.target.checked } : item))}
                    />
                    {`条件 ${index + 1} 为必需`}
                  </label>
                  <label className="checkbox-label">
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
                  id: createId(), text: '', required: true, satisfied: false,
                }])}
              >
                添加完成条件
              </button>
            </fieldset>

            <fieldset>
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
                  <label className="checkbox-label">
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
                  id: createId(), text: '', done: false,
                }])}
              >
                添加清单项
              </button>
            </fieldset>
          </>
        )}

        {saveError && <p className="field-error" role="alert">{saveError}</p>}
        <button type="submit" className="primary-button" disabled={submitting}>保存修改</button>
      </form>

      {task && (
        <form className="stage-report" onSubmit={(event) => { void submitReport(event) }}>
          <h4>人工阶段汇报</h4>
          <div className="editor-grid">
            <label>
              汇报所达阶段
              <select
                value={reportStage}
                onChange={(event) => {
                  setReportStageTouched(true)
                  setReportStage(event.target.value)
                }}
              >
                {workflow.stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.label}</option>)}
              </select>
            </label>
            <label className="editor-wide">
              汇报说明
              <textarea required value={reportSummary} onChange={(event) => setReportSummary(event.target.value)} />
            </label>
            <label className="checkbox-label editor-wide">
              <input type="checkbox" checked={moveToStage} onChange={(event) => setMoveToStage(event.target.checked)} />
              按汇报更新任务阶段
            </label>
          </div>
          <button type="submit" className="secondary-button" disabled={submitting}>提交人工汇报</button>
        </form>
      )}

      {task?.stageId === 'acceptance' && task.lifecycle !== 'done' && (
        <section className="completion-panel" aria-label="所有者验收">
          <h4>所有者验收</h4>
          {needsOverride && (
            <label>
              完成覆盖原因
              <textarea
                value={overrideReason}
                onChange={(event) => setOverrideReason(event.target.value)}
              />
            </label>
          )}
          {completionError && <p className="field-error" role="alert">{completionError}</p>}
          <button type="button" className="primary-button" disabled={submitting} onClick={() => { void complete() }}>
            确认完成
          </button>
        </section>
      )}
    </section>
  )
}
