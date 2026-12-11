import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { Operation } from '../../../shared/commands'
import type { ExternalRef, Task } from '../../../shared/model'
import { getStageRank, getWorkflow } from '../../../shared/workflows'
import type { WorkspaceAction } from '../../workspace/types'
import { confirmBlockedException } from '../../confirm-blocked-action'
import {
  buildCompletionOperation,
  buildEvidenceOperation,
  buildProgressOperation,
  buildTaskEditOperations,
  hasWaitingInput,
  localDateInput,
  localDateTimeInput,
  makeEditorDraft,
  validateWaitingDraft,
  type EditorDraft,
} from './inspector-operations'
import { useInspectorSubmission } from './useInspectorSubmission'

export interface QuickActionsProps {
  task: Task
  action: Exclude<WorkspaceAction, 'details'>
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  blocked?: boolean
  onCancel: () => void
  onSaved: () => void
  onDirtyChange: (dirty: boolean) => void
  registerForm: (form: HTMLFormElement | null) => void
}

interface ActionFormProps extends Omit<QuickActionsProps, 'action'> {
  headingId: string
  action: WorkspaceAction
}

function StageOptions({ task }: { task: Task }) {
  return <>{getWorkflow(task.templateId).stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.label}</option>)}</>
}

function ProgressForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false, onDirtyChange, registerForm, headingId } = props
  const [summary, setSummary] = useState('')
  const [stageId, setStageId] = useState(task.stageId)
  const [stageTouched, setStageTouched] = useState(false)
  const [moveToStage, setMoveToStage] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending

  useEffect(() => {
    if (!stageTouched) setStageId(task.stageId)
  }, [task.stageId, stageTouched])

  useEffect(() => {
    onDirtyChange(summary.length > 0 || stageTouched || !moveToStage)
  }, [summary, stageTouched, moveToStage, onDirtyChange])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!summary.trim()) {
      setError('汇报说明不能为空。')
      return
    }
    if (moveToStage
      && getStageRank(task.templateId, stageId) > getStageRank(task.templateId, task.stageId)
      && !confirmBlockedException('推进', blocked)) return
    const operation = buildProgressOperation(task.id, { summary, stageId, moveToStage })
    if (await submit([operation], '提交人工阶段汇报')) {
      setSummary('')
      setStageTouched(false)
      setMoveToStage(true)
      setNotice('人工汇报已提交，任务数据将按最新快照更新。')
    }
  }

  return (
    <form ref={registerForm} className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
      <label>
        汇报所达阶段
        <select value={stageId} disabled={controlsDisabled} onChange={(event) => {
          setStageTouched(true)
          setStageId(event.target.value)
          setNotice('')
        }}><StageOptions task={task} /></select>
      </label>
      <label>
        汇报说明
        <textarea required autoFocus disabled={controlsDisabled} value={summary} onChange={(event) => {
          setSummary(event.target.value)
          setError('')
          setNotice('')
        }} />
      </label>
      <label className="inspector-checkbox-label">
        <input type="checkbox" checked={moveToStage} disabled={controlsDisabled} onChange={(event) => setMoveToStage(event.target.checked)} />
        按汇报更新任务阶段
      </label>
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="inspector-form-actions">
        <button type="submit" className="primary-button" disabled={submitting || pending}>{pending ? '正在提交…' : '提交人工汇报'}</button>
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={props.onCancel}>取消操作</button>
      </div>
      <span className="visually-hidden" id={headingId}>记录进展</span>
    </form>
  )
}

function EvidenceForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false, onDirtyChange, registerForm } = props
  const [summary, setSummary] = useState('')
  const [label, setLabel] = useState('')
  const [kind, setKind] = useState<ExternalRef['kind']>('ci')
  const [url, setUrl] = useState('')
  const [externalId, setExternalId] = useState('')
  const [observedAt, setObservedAt] = useState(() => localDateTimeInput(new Date()))
  const initialObservedAt = useRef(observedAt)
  const [stageId, setStageId] = useState(task.stageId)
  const [stageTouched, setStageTouched] = useState(false)
  const [moveToStage, setMoveToStage] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending

  useEffect(() => {
    if (!stageTouched) setStageId(task.stageId)
  }, [task.stageId, stageTouched])

  useEffect(() => {
    onDirtyChange(
      Boolean(summary || label || url || externalId)
      || observedAt !== initialObservedAt.current
      || kind !== 'ci'
      || stageTouched
      || moveToStage,
    )
  }, [summary, label, url, externalId, observedAt, kind, stageTouched, moveToStage, onDirtyChange])

  const clearMessages = () => {
    setError('')
    setNotice('')
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    clearMessages()
    if (!summary.trim() || !label.trim()) {
      setError('进展说明和进展来源不能为空。')
      return
    }
    let operation: Operation
    try {
      operation = buildEvidenceOperation(task.id, {
        summary, stageId, moveToStage, label, kind, url, externalId, observedAt,
      })
    } catch {
      setError('进展记录时间无效，请填写有效时间。')
      return
    }
    if (moveToStage
      && getStageRank(task.templateId, stageId) > getStageRank(task.templateId, task.stageId)
      && !confirmBlockedException('推进', blocked)) return
    if (await submit([operation], '提交进展记录')) {
      setSummary('')
      setLabel('')
      setKind('ci')
      setUrl('')
      setExternalId('')
      const nextObservedAt = localDateTimeInput(new Date())
      initialObservedAt.current = nextObservedAt
      setObservedAt(nextObservedAt)
      setStageTouched(false)
      setMoveToStage(false)
      setNotice('进展记录已提交，来源与时间已保存。')
    }
  }

  return (
    <form ref={registerForm} className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
      <label>进展说明<textarea required autoFocus disabled={controlsDisabled} value={summary} onChange={(event) => { setSummary(event.target.value); clearMessages() }} /></label>
      <label>进展来源<input required disabled={controlsDisabled} value={label} onChange={(event) => { setLabel(event.target.value); clearMessages() }} placeholder="例如：CI 构建 #99" /></label>
      <label>来源类型<select value={kind} disabled={controlsDisabled} onChange={(event) => setKind(event.target.value as ExternalRef['kind'])}>
        <option value="ci">CI / 流水线</option><option value="merge-request">合并请求</option>
        <option value="repository">代码仓库</option><option value="other">其他来源</option>
      </select></label>
      <label>外部链接<input type="url" disabled={controlsDisabled} value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://…" /></label>
      <label>外部编号<input disabled={controlsDisabled} value={externalId} onChange={(event) => setExternalId(event.target.value)} /></label>
      <label>进展记录时间<input type="datetime-local" required disabled={controlsDisabled} value={observedAt} onChange={(event) => setObservedAt(event.target.value)} /></label>
      <label>进展所达阶段<select value={stageId} disabled={controlsDisabled} onChange={(event) => { setStageTouched(true); setStageId(event.target.value) }}><StageOptions task={task} /></select></label>
      <label className="inspector-checkbox-label"><input type="checkbox" checked={moveToStage} disabled={controlsDisabled} onChange={(event) => setMoveToStage(event.target.checked)} />按进展更新任务阶段</label>
      <p className="inspector-field-help">观察时间按当前浏览器时区转换并保存为带时区的 ISO 时间。</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="inspector-form-actions">
        <button type="submit" className="primary-button" disabled={submitting || pending}>{pending ? '正在提交…' : '提交进展记录'}</button>
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={props.onCancel}>取消操作</button>
      </div>
    </form>
  )
}

function WaitingForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, onDirtyChange, registerForm } = props
  const [openingTask, setOpeningTask] = useState(() => structuredClone(task))
  const [draft, setDraft] = useState<EditorDraft>(() => {
    const initial = makeEditorDraft(task)
    if (!task.waitingFor) initial.waitingSince = localDateInput(new Date())
    return initial
  })
  const initialDraft = useRef(structuredClone(draft))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending
  const operations = buildTaskEditOperations(openingTask, draft, openingTask.criteria, openingTask.checklist, ['waitingFor'])
  const hasWaiting = hasWaitingInput(draft)

  useEffect(() => {
    onDirtyChange(JSON.stringify(draft) !== JSON.stringify(initialDraft.current))
  }, [draft, onDirtyChange])

  const update = (key: keyof Pick<EditorDraft, 'waitingPerson' | 'waitingSince' | 'waitingNextFollowUp' | 'waitingNote'>, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }))
    setError('')
    setNotice('')
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setNotice('')
    const waitingError = validateWaitingDraft(draft)
    if (waitingError) {
      setError(waitingError)
      return
    }
    if (operations.length === 0) {
      setNotice('没有需要保存的修改')
      return
    }
    if (await submit(operations, '更新等待与跟进')) {
      const nextOpening = structuredClone(openingTask)
      const update = operations.find((operation) => operation.type === 'task.update')
      if (update?.type === 'task.update') Object.assign(nextOpening, update.patch)
      setOpeningTask(nextOpening)
      initialDraft.current = structuredClone(draft)
      onDirtyChange(false)
      setNotice('等待与跟进已更新。')
      props.onSaved()
    }
  }

  return (
    <form ref={registerForm} className="inspector-action-form" noValidate={hasWaiting} onSubmit={(event) => { void save(event) }}>
      <p className="inspector-field-help">只用于等待系统外的人或事，例如等待客户回复或物品送达；系统内任务请建立依赖。</p>
      <label>等待对象<input required={hasWaiting} autoFocus disabled={controlsDisabled} value={draft.waitingPerson} onChange={(event) => update('waitingPerson', event.target.value)} placeholder="等待谁或什么" /></label>
      <label>等待开始<input type="date" required={hasWaiting} disabled={controlsDisabled} value={draft.waitingSince} onChange={(event) => update('waitingSince', event.target.value)} /></label>
      <label>下次跟进<input type="date" disabled={controlsDisabled} value={draft.waitingNextFollowUp} onChange={(event) => update('waitingNextFollowUp', event.target.value)} /></label>
      <p className="inspector-field-help">下次跟进用于提醒你再次确认，不会自动完成任务。</p>
      <label>等待说明（可选）<textarea aria-label="等待说明" disabled={controlsDisabled} value={draft.waitingNote} onChange={(event) => update('waitingNote', event.target.value)} /></label>
      <p className="inspector-field-help">清空全部等待字段后保存，即可解除外部等待。</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="inspector-form-actions">
        <button type="submit" className="primary-button" disabled={submitting || pending}>{pending ? '正在保存…' : '保存等待设置'}</button>
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={props.onCancel}>取消操作</button>
      </div>
    </form>
  )
}

function StageForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false, onDirtyChange, registerForm, headingId } = props
  const [stageId, setStageId] = useState(task.stageId)
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending
  // The form is direction-aware: choosing an earlier stage is a regression, not
  // a forward push. Keep the forward wording and its one-confirm gate untouched.
  const regressing = getStageRank(task.templateId, stageId) < getStageRank(task.templateId, task.stageId)

  useEffect(() => {
    onDirtyChange(stageId !== task.stageId)
  }, [stageId, task.stageId, onDirtyChange])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setNotice('')
    if (stageId === task.stageId) {
      setNotice('阶段未变化，无需推进。')
      return
    }
    if (getStageRank(task.templateId, stageId) > getStageRank(task.templateId, task.stageId)
      && !confirmBlockedException('推进', blocked)) return
    const stage = getWorkflow(task.templateId).stages.find((candidate) => candidate.id === stageId)
    if (!stage) return
    if (await submit([{
      type: 'task.stage.change', taskId: task.id, stageId, source: 'human-report',
      summary: `${regressing ? '退回' : '推进'}至${stage.label}`,
    }], regressing ? '人工退回阶段' : '人工推进阶段')) {
      setNotice(regressing ? '任务阶段已退回。' : '任务阶段已推进。')
    }
  }

  return (
    <form ref={registerForm} className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
      <label>
        调整阶段
        <select autoFocus disabled={controlsDisabled} value={stageId} onChange={(event) => { setStageId(event.target.value); setNotice('') }}>
          <StageOptions task={task} />
        </select>
      </label>
      <p className="inspector-field-help">推进到更高阶段会记录一次人工阶段变更；被阻塞时推进需确认异常。完成验收请用「完成」。选择更早的阶段会记录一次退回。</p>
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="inspector-form-actions">
        <button type="submit" className="primary-button" disabled={submitting || pending}>{pending ? '正在提交…' : regressing ? '确认退回' : '确认推进'}</button>
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={props.onCancel}>取消操作</button>
      </div>
      <span className="visually-hidden" id={headingId}>调整阶段</span>
    </form>
  )
}

function CompleteForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false, onDirtyChange, registerForm } = props
  const [overrideReason, setOverrideReason] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending
  const needsOverride = task.criteria.some((criterion) => criterion.required && !criterion.satisfied)

  useEffect(() => {
    onDirtyChange(overrideReason.length > 0)
  }, [overrideReason, onDirtyChange])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    setError('')
    setNotice('')
    if (needsOverride && !overrideReason.trim()) {
      setError('必需完成条件尚未全部满足，请填写完成覆盖原因。')
      return
    }
    if (!confirmBlockedException('完成', blocked)) return
    if (await submit([buildCompletionOperation(task.id, needsOverride, overrideReason)], '确认任务完成')) {
      setOverrideReason('')
      setNotice('任务已由所有者确认完成')
    }
  }

  return (
    <form ref={registerForm} className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
      <p className="inspector-field-help">完成只能由本地所有者确认；必需完成条件未满足时须填写覆盖原因。</p>
      {needsOverride && (
        <label>
          完成覆盖原因
          <textarea autoFocus disabled={controlsDisabled} value={overrideReason} onChange={(event) => { setOverrideReason(event.target.value); setError(''); setNotice('') }} />
        </label>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="inspector-form-actions">
        <button type="submit" className="primary-button" disabled={submitting || pending}>{pending ? '正在提交…' : '确认完成任务'}</button>
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={props.onCancel}>取消操作</button>
      </div>
    </form>
  )
}

const actionHeadings: Record<Exclude<WorkspaceAction, 'details'>, string> = {
  progress: '记录进展', evidence: '记进展（外部来源）', waiting: '设置等待与跟进', stage: '调整阶段', complete: '确认完成',
}

export function QuickActions(props: QuickActionsProps) {
  const headingId = useId()
  const heading = actionHeadings[props.action]
  return (
    <section className="inspector-action-section" data-inspector-section={props.action} aria-labelledby={headingId}>
      <h3 id={headingId}>{heading}</h3>
      {props.action === 'progress' && <ProgressForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'evidence' && <EvidenceForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'waiting' && <WaitingForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'stage' && <StageForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'complete' && <CompleteForm {...props} headingId={`${headingId}-form`} />}
    </section>
  )
}
