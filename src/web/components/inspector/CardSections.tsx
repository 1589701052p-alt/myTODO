import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react'
import type { Operation } from '../../../shared/commands'
import { getAvailability } from '../../../shared/availability'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../../../shared/model'
import type { ProgressSummary } from '../../../shared/progress-summary'
import { formatAvailabilityReasons } from '../../view-models/task-display'
import { orderedSteps } from '../../view-models/next-action'
import { GoalChildren } from './GoalChildren'
import { InspectorActivity } from './InspectorActivity'
import { InspectorProgress } from './InspectorProgress'
import {
  buildEvidenceOperation,
  buildProgressOperation,
  buildTaskEditOperations,
  localDateInput,
  localDateTimeInput,
  makeEditorDraft,
} from './inspector-operations'

export interface CardSectionsProps {
  task: Task
  snapshot: WorkspaceSnapshot
  summary: ProgressSummary
  entries: ProgressEntry[]
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onSelectTask: (taskId: string) => void
  onShowHistory: () => void
  /** Aggregate dirty state of the inline forms; the card's close guard owns the confirm. */
  onDirtyChange?: (dirty: boolean) => void
  /** Incremented by the card after a confirmed discard so inline drafts are dropped. */
  resetKey?: number
}

interface InlineFormProps {
  task: Task
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onDirtyChange: (dirty: boolean) => void
}

function ProgressComposer({ task, submitCommand, submitting, onDirtyChange }: InlineFormProps) {
  const [note, setNote] = useState('')
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const dirty = note.length > 0 || link.length > 0

  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setNotice('')
    const summary = note.trim()
    if (!summary) {
      setError('进展说明不能为空。')
      return
    }
    let operation: Operation
    if (link.trim()) {
      try {
        operation = buildEvidenceOperation(task.id, {
          summary,
          stageId: task.stageId,
          moveToStage: false,
          label: link.trim(),
          kind: 'other',
          url: link.trim(),
          externalId: '',
          observedAt: localDateTimeInput(new Date()),
        })
      } catch {
        setError('进展记录时间无效，请重试。')
        return
      }
    } else {
      operation = buildProgressOperation(task.id, {
        summary, stageId: task.stageId, moveToStage: false,
      })
    }
    setPending(true)
    const saved = await submitCommand([operation], '记进展')
    setPending(false)
    if (!saved) return
    setNote('')
    setLink('')
    setNotice('进展已记录。')
  }

  return (
    <form className="card-composer" noValidate onSubmit={(event) => { void save(event) }}>
      <label className="card-composer-label" htmlFor="card-progress-note">记进展</label>
      <textarea
        id="card-progress-note"
        aria-label="记一条进展"
        placeholder="做了什么、结果如何…"
        disabled={pending || submitting}
        value={note}
        onChange={(event) => { setNote(event.target.value); setError(''); setNotice('') }}
      />
      <input
        type="url"
        aria-label="进展链接（可选）"
        placeholder="链接（可选）：CI / MR / 截图"
        disabled={pending || submitting}
        value={link}
        onChange={(event) => { setLink(event.target.value); setError(''); setNotice('') }}
      />
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="card-composer-actions">
        <button type="submit" className="primary-button" disabled={pending || submitting}>
          {pending ? '正在提交…' : '提交进展'}
        </button>
      </div>
    </form>
  )
}

function WaitingEditor({ task, submitCommand, submitting, onDirtyChange }: InlineFormProps) {
  const [baseline, setBaseline] = useState(() => ({
    person: task.waitingFor?.person ?? '',
    followUp: task.waitingFor?.nextFollowUp ?? '',
  }))
  const [person, setPerson] = useState(baseline.person)
  const [followUp, setFollowUp] = useState(baseline.followUp)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const dirty = person !== baseline.person || followUp !== baseline.followUp

  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  const submit = async (operations: Operation[], next: { person: string; followUp: string }) => {
    setPending(true)
    const saved = await submitCommand(operations, '更新等待与跟进')
    setPending(false)
    if (!saved) return
    setPerson(next.person)
    setFollowUp(next.followUp)
    setBaseline(next)
    setError('')
    setNotice(next.person ? '等待与跟进已更新。' : '等待已解除。')
  }

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!person.trim()) {
      setError('等待对象不能为空，请填写等待对象或解除等待。')
      return
    }
    const draft = makeEditorDraft(task)
    draft.waitingPerson = person
    draft.waitingSince = task.waitingFor?.since || localDateInput(new Date())
    draft.waitingNextFollowUp = followUp
    draft.waitingNote = task.waitingFor?.note ?? ''
    const operations = buildTaskEditOperations(task, draft, task.criteria, task.checklist, ['waitingFor'])
    if (operations.length === 0) {
      setNotice('没有需要保存的修改')
      return
    }
    void submit(operations, { person, followUp })
  }

  const clear = () => {
    if (pending || submitting) return
    setError('')
    setNotice('')
    void submit(
      [{ type: 'task.update', taskId: task.id, patch: { waitingFor: null } }],
      { person: '', followUp: '' },
    )
  }

  return (
    <form className="card-composer" noValidate onSubmit={save}>
      <div className="card-composer-row">
        <input
          aria-label="等待谁（人名）"
          placeholder="等待谁（人名）"
          disabled={pending || submitting}
          value={person}
          onChange={(event) => { setPerson(event.target.value); setError(''); setNotice('') }}
        />
        <input
          type="date"
          aria-label="跟进日期"
          placeholder="下次跟进日期"
          disabled={pending || submitting}
          value={followUp}
          onChange={(event) => { setFollowUp(event.target.value); setError(''); setNotice('') }}
        />
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
      <div className="card-composer-actions">
        <button type="submit" className="primary-button" disabled={pending || submitting}>保存等待</button>
        <button type="button" className="secondary-button" disabled={pending || submitting} onClick={clear}>解除等待</button>
      </div>
    </form>
  )
}

function WaitingFacts({ snapshot, task, headingId }: { snapshot: WorkspaceSnapshot; task: Task; headingId: string }) {
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const waiting = task.waitingFor
  return (
    <section className="inspector-section card-waiting-facts" aria-labelledby={headingId}>
      <h3 id={headingId}>等待与阻塞事实</h3>
      {getAvailability(snapshot, task.id).status === 'blocked' && (
        <p>当前状态：被未完成的前置任务阻塞</p>
      )}
      {reasons.length > 0
        ? reasons.map((reason) => <p key={reason}>原因：{reason}</p>)
        : <p>暂无等待或阻塞原因</p>}
      {waiting && (
        <p>
          等待对象：{waiting.person} · 开始于 {waiting.since} · 下次跟进：{waiting.nextFollowUp ?? '未设置'}
          {waiting.note ? ` · ${waiting.note}` : ''}
        </p>
      )}
      {task.blockedPeople.length > 0 && <p>受阻的人或工作：{task.blockedPeople.join('、')}</p>}
    </section>
  )
}

export function CardSections({
  task,
  snapshot,
  summary,
  entries,
  submitCommand,
  submitting,
  onSelectTask,
  onShowHistory,
  onDirtyChange,
  resetKey = 0,
}: CardSectionsProps) {
  const baseId = useId().replace(/:/g, '')
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set())
  const [dirtyForms, setDirtyForms] = useState<Record<string, boolean>>({})
  useEffect(() => setOpenSections(new Set()), [task.id])
  useEffect(() => setDirtyForms({}), [resetKey])

  const reportProgress = useCallback((dirty: boolean) => setDirtyForms((current) =>
    current.progress === dirty ? current : { ...current, progress: dirty }), [])
  const reportWaiting = useCallback((dirty: boolean) => setDirtyForms((current) =>
    current.waiting === dirty ? current : { ...current, waiting: dirty }), [])
  const sectionsDirty = Object.values(dirtyForms).some(Boolean)
  useEffect(() => onDirtyChange?.(sectionsDirty), [sectionsDirty, onDirtyChange])

  const steps = orderedSteps(snapshot, task.id)
  const criteriaSatisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const checklistDone = task.checklist.filter((item) => item.done).length
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const progressBadge = task.criteria.length > 0
    ? `${criteriaSatisfied}/${task.criteria.length} 条件`
    : task.checklist.length > 0
      ? `${checklistDone}/${task.checklist.length} 清单`
      : '暂无记录'
  const waitingBadge = task.waitingFor
    ? `等待 ${task.waitingFor.person}`
    : reasons.length > 0 ? `阻塞 ${reasons.length}` : '无'
  const activityBadge = entries.length > 3
    ? `最近3条/共${entries.length}条`
    : entries.length > 0 ? `共${entries.length}条` : '暂无记录'
  const sections: Array<{
    id: string
    name: string
    badge: string
    content: ReactNode
  }> = [
    {
      id: 'progress',
      name: '进展与验收',
      badge: progressBadge,
      content: (
        <>
          <InspectorProgress task={task} summary={summary} />
          <ProgressComposer
            key={`progress-${task.id}-${resetKey}`}
            task={task}
            submitCommand={submitCommand}
            submitting={submitting}
            onDirtyChange={reportProgress}
          />
        </>
      ),
    },
    {
      id: 'waiting',
      name: '等待与阻塞',
      badge: waitingBadge,
      content: (
        <>
          <WaitingFacts snapshot={snapshot} task={task} headingId={`${baseId}-waiting-heading`} />
          <WaitingEditor
            key={`waiting-${task.id}-${resetKey}`}
            task={task}
            submitCommand={submitCommand}
            submitting={submitting}
            onDirtyChange={reportWaiting}
          />
        </>
      ),
    },
    {
      id: 'steps',
      name: '步骤（目标）',
      badge: `${steps.filter((step) => step.lifecycle === 'done').length}/${steps.length} 完成`,
      content: (
        <GoalChildren
          task={task}
          snapshot={snapshot}
          submitCommand={submitCommand}
          submitting={submitting}
          onSelectTask={onSelectTask}
        />
      ),
    },
    {
      id: 'activity',
      name: '修改历史',
      badge: activityBadge,
      content: <InspectorActivity task={task} entries={entries} onShowHistory={onShowHistory} />,
    },
  ].filter((section) => section.id !== 'steps' || steps.length > 0)

  const toggle = (id: string) => {
    setOpenSections((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="task-card-sections">
      {sections.map((section) => {
        const isOpen = openSections.has(section.id)
        const bodyId = `${baseId}-${section.id}-body`
        return (
          <section className="task-card-section" key={section.id}>
            <button
              type="button"
              className="task-card-section-head"
              aria-expanded={isOpen}
              aria-controls={bodyId}
              onClick={() => toggle(section.id)}
            >
              <span className="task-card-section-caret" aria-hidden="true">▶</span>
              <span className="task-card-section-name">{section.name}</span>
              <span className="task-card-section-badge">{section.badge}</span>
            </button>
            <div id={bodyId} className="task-card-section-body" hidden={!isOpen}>
              {section.content}
            </div>
          </section>
        )
      })}
    </div>
  )
}
