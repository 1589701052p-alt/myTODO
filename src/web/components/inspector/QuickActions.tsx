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
  localDateTimeInput,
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
}

interface ActionFormProps extends Omit<QuickActionsProps, 'action'> {
  headingId: string
  action: WorkspaceAction
}

/**
 * Typed but unsubmitted text of the three record forms, kept per task and form
 * for this page session: closing the card or switching away never loses it.
 * A successful submit or 「取消操作」 clears it.
 */
const recordDrafts = new Map<string, Record<string, unknown>>()

/** The store is module-level, so a test file must not leak drafts between its cases. */
export function clearRecordDrafts(): void {
  recordDrafts.clear()
}

function readDraft(key: string): Record<string, unknown> {
  return recordDrafts.get(key) ?? {}
}

function draftText(draft: Record<string, unknown>, field: string, fallback = ''): string {
  const value = draft[field]
  return typeof value === 'string' ? value : fallback
}

function draftFlag(draft: Record<string, unknown>, field: string, fallback: boolean): boolean {
  const value = draft[field]
  return typeof value === 'boolean' ? value : fallback
}

function isExternalKind(value: unknown): value is ExternalRef['kind'] {
  return value === 'ci' || value === 'merge-request' || value === 'repository' || value === 'other'
}

function StageOptions({ task }: { task: Task }) {
  return <>{getWorkflow(task.templateId).stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.label}</option>)}</>
}

function ProgressForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false, headingId } = props
  const draftKey = `${task.id}:progress`
  const draft = useRef(readDraft(draftKey)).current
  const [summary, setSummary] = useState(() => draftText(draft, 'summary'))
  const [stageId, setStageId] = useState(() => draftText(draft, 'stageId', task.stageId))
  const [stageTouched, setStageTouched] = useState(() => draftFlag(draft, 'stageTouched', false))
  const [moveToStage, setMoveToStage] = useState(() => draftFlag(draft, 'moveToStage', true))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending

  useEffect(() => {
    if (!stageTouched) setStageId(task.stageId)
  }, [task.stageId, stageTouched])

  // The typed text follows the form: kept while it is open or reopened, gone once it is back to empty.
  useEffect(() => {
    if (summary.length > 0 || stageTouched || !moveToStage) {
      recordDrafts.set(draftKey, { summary, stageId, stageTouched, moveToStage })
    } else {
      recordDrafts.delete(draftKey)
    }
  }, [draftKey, summary, stageId, stageTouched, moveToStage])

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
    <form className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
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
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={() => { recordDrafts.delete(draftKey); props.onCancel() }}>取消操作</button>
      </div>
      <span className="visually-hidden" id={headingId}>记录进展</span>
    </form>
  )
}

function EvidenceForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false } = props
  const draftKey = `${task.id}:evidence`
  const draft = useRef(readDraft(draftKey)).current
  const [summary, setSummary] = useState(() => draftText(draft, 'summary'))
  const [label, setLabel] = useState(() => draftText(draft, 'label'))
  const [kind, setKind] = useState<ExternalRef['kind']>(() => isExternalKind(draft.kind) ? draft.kind : 'ci')
  const [url, setUrl] = useState(() => draftText(draft, 'url'))
  const [externalId, setExternalId] = useState(() => draftText(draft, 'externalId'))
  const [observedAt, setObservedAt] = useState(() => draftText(draft, 'observedAt', localDateTimeInput(new Date())))
  const initialObservedAt = useRef(observedAt)
  const [stageId, setStageId] = useState(() => draftText(draft, 'stageId', task.stageId))
  const [stageTouched, setStageTouched] = useState(() => draftFlag(draft, 'stageTouched', false))
  const [moveToStage, setMoveToStage] = useState(() => draftFlag(draft, 'moveToStage', false))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending

  useEffect(() => {
    if (!stageTouched) setStageId(task.stageId)
  }, [task.stageId, stageTouched])

  // The typed text follows the form: kept while it is open or reopened, gone once it is back to empty.
  useEffect(() => {
    if (summary || label || url || externalId
      || observedAt !== initialObservedAt.current || kind !== 'ci' || stageTouched || moveToStage) {
      recordDrafts.set(draftKey, {
        summary, label, kind, url, externalId, observedAt, stageId, stageTouched, moveToStage,
      })
    } else {
      recordDrafts.delete(draftKey)
    }
  }, [draftKey, summary, label, kind, url, externalId, observedAt, stageId, stageTouched, moveToStage])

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
    <form className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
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
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={() => { recordDrafts.delete(draftKey); props.onCancel() }}>取消操作</button>
      </div>
    </form>
  )
}

function StageForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false, headingId } = props
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)

  /** Choosing a stage IS the action: it is applied at once, never staged behind a confirm button. */
  const apply = async (stageId: string) => {
    if (stageId === task.stageId || pending) return
    const rank = getStageRank(task.templateId, stageId)
    const currentRank = getStageRank(task.templateId, task.stageId)
    if (rank > currentRank && !confirmBlockedException('推进', blocked)) return
    const stage = getWorkflow(task.templateId).stages.find((candidate) => candidate.id === stageId)
    if (!stage) return
    // Choosing an earlier stage is a regression, not a forward push.
    const regressing = rank < currentRank
    if (await submit([{
      type: 'task.stage.change', taskId: task.id, stageId, source: 'human-report',
      summary: `${regressing ? '退回' : '推进'}至${stage.label}`,
    }], regressing ? '人工退回阶段' : '人工推进阶段')) {
      props.onSaved()
    }
  }

  return (
    <form className="inspector-action-form" noValidate onSubmit={(event) => { event.preventDefault() }}>
      <label>
        调整阶段
        <select autoFocus disabled={pending} value={task.stageId} onChange={(event) => { void apply(event.target.value) }}>
          <StageOptions task={task} />
        </select>
      </label>
      <div className="inspector-form-actions">
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={props.onCancel}>取消操作</button>
      </div>
      <span className="visually-hidden" id={headingId}>调整阶段</span>
    </form>
  )
}

function CompleteForm(props: ActionFormProps) {
  const { task, submitCommand, submitting, blocked = false } = props
  const draftKey = `${task.id}:complete`
  const [overrideReason, setOverrideReason] = useState(() => draftText(readDraft(draftKey), 'overrideReason'))
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { pending, submit } = useInspectorSubmission(submitCommand, submitting)
  const controlsDisabled = pending
  const needsOverride = task.criteria.some((criterion) => criterion.required && !criterion.satisfied)

  // The typed text follows the form: kept while it is open or reopened, gone once it is back to empty.
  useEffect(() => {
    if (overrideReason.length > 0) {
      recordDrafts.set(draftKey, { overrideReason })
    } else {
      recordDrafts.delete(draftKey)
    }
  }, [draftKey, overrideReason])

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
    <form className="inspector-action-form" noValidate onSubmit={(event) => { void save(event) }}>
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
        <button type="button" className="secondary-button" data-inspector-action={props.action} onClick={() => { recordDrafts.delete(draftKey); props.onCancel() }}>取消操作</button>
      </div>
    </form>
  )
}

const actionHeadings: Record<Exclude<WorkspaceAction, 'details'>, string> = {
  progress: '记录进展', evidence: '记进展（外部来源）', stage: '调整阶段', complete: '确认完成',
}

export function QuickActions(props: QuickActionsProps) {
  const headingId = useId()
  const heading = actionHeadings[props.action]
  return (
    <section className="inspector-action-section" data-inspector-section={props.action} aria-labelledby={headingId}>
      <h3 id={headingId}>{heading}</h3>
      {props.action === 'progress' && <ProgressForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'evidence' && <EvidenceForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'stage' && <StageForm {...props} headingId={`${headingId}-form`} />}
      {props.action === 'complete' && <CompleteForm {...props} headingId={`${headingId}-form`} />}
    </section>
  )
}
