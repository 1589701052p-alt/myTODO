import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { Operation } from '../../../shared/commands'
import { getAvailability } from '../../../shared/availability'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../../../shared/model'
import type { ProgressSummary } from '../../../shared/progress-summary'
import { formatAvailabilityReasons, formatLatestEvidence, formatTaskStage } from '../../view-models/task-display'
import { orderedSteps } from '../../view-models/next-action'
import { GoalChildren, StepReorderComposer } from './GoalChildren'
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
  /** Reports whether any read-first section is expanded so the card can widen. */
  onExpandedChange?: (expanded: boolean) => void
  /** Incremented by the card after a confirmed discard so inline drafts are dropped. */
  resetKey?: number
}

interface InlineFormProps {
  task: Task
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onDirtyChange: (dirty: boolean) => void
  hidden?: boolean
}

const progressKindLabels: Record<ProgressEntry['kind'], string> = {
  'human-report': '人工汇报',
  'ai-note': 'AI 记录',
  'external-evidence': '外部进展',
}

function orderedEntries(entries: ProgressEntry[]): ProgressEntry[] {
  return [...entries].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt)
    || right.observedAt.localeCompare(left.observedAt)
    || right.id.localeCompare(left.id))
}

function progressEntries(entries: ProgressEntry[], latestEvidence: ProgressEntry | null): ProgressEntry[] {
  const combined = [...entries]
  if (latestEvidence && !combined.some((entry) => entry.id === latestEvidence.id)) combined.push(latestEvidence)
  return orderedEntries(combined)
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="card-fact">
      <b>{label}</b>
      <span>{value}</span>
    </div>
  )
}

function ProgressComposer({ task, submitCommand, submitting, onDirtyChange, hidden }: InlineFormProps) {
  const noteId = useId().replace(/:/g, '')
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
    <form className="card-composer" noValidate hidden={hidden} data-composer-dirty={dirty || undefined} onSubmit={(event) => { void save(event) }}>
      <label className="card-composer-label" htmlFor={noteId}>记进展</label>
      <textarea
        id={noteId}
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

function waitingBaseline(task: Task): { person: string; followUp: string } {
  return {
    person: task.waitingFor?.person ?? '',
    followUp: task.waitingFor?.nextFollowUp ?? '',
  }
}

function WaitingEditor({ task, submitCommand, submitting, onDirtyChange, hidden }: InlineFormProps) {
  const initial = waitingBaseline(task)
  const externalIdentity = JSON.stringify(task.waitingFor)
  const lastExternalIdentityRef = useRef(externalIdentity)
  const [baseline, setBaseline] = useState(initial)
  const [person, setPerson] = useState(initial.person)
  const [followUp, setFollowUp] = useState(initial.followUp)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const dirty = person !== baseline.person || followUp !== baseline.followUp

  // A clean composer always follows the latest task snapshot; a dirty draft keeps the user's edits.
  useEffect(() => {
    if (dirty || lastExternalIdentityRef.current === externalIdentity) return
    lastExternalIdentityRef.current = externalIdentity
    const next = waitingBaseline(task)
    setBaseline(next)
    setPerson(next.person)
    setFollowUp(next.followUp)
    setError('')
    setNotice('')
  }, [dirty, externalIdentity, task])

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
    lastExternalIdentityRef.current = externalIdentity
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
    <form className="card-composer" noValidate hidden={hidden} data-composer-dirty={dirty || undefined} onSubmit={save}>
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

function ProgressFacts({
  task,
  summary,
  entries,
  headingId,
}: {
  task: Task
  summary: ProgressSummary
  entries: ProgressEntry[]
  headingId: string
}) {
  const records = progressEntries(entries, summary.latestEvidence)
  const evidence = summary.latestEvidence ?? records.find((record) => record.kind === 'external-evidence') ?? null
  const checklistDone = task.checklist.filter((item) => item.done).length
  const criteriaSatisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const hasFacts = records.length > 0 || task.checklist.length > 0 || task.criteria.length > 0

  return (
    <section className="inspector-section card-facts inspector-progress" aria-labelledby={headingId}>
      <h3 id={headingId}>真实进展与验收</h3>
      {hasFacts ? (
        <>
          {evidence && (
            <p className="card-fact-line inspector-latest-evidence">
              {formatLatestEvidence(evidence, new Date())}
            </p>
          )}
          {records.length > 0 && (
            <ol className="card-fact-list">
              {records.map((record) => (
                <li className="card-fact-entry" key={record.id}>
                  <strong>{progressKindLabels[record.kind]}</strong>
                  <span>{record.summary}</span>
                  {record.externalRef?.label.trim() && <span>来源：{record.externalRef.label}</span>}
                  <time dateTime={record.observedAt}>观察时间：{record.observedAt}</time>
                  {record.conflict && <span className="inspector-conflict">进展记录存在冲突，需人工核对</span>}
                </li>
              ))}
            </ol>
          )}
          {task.checklist.length > 0 && (
            <p className="card-fact-line inspector-progress-line">执行清单：{checklistDone}/{task.checklist.length} 已完成</p>
          )}
          {task.criteria.length > 0 && (
            <p className="card-fact-line inspector-progress-line">完成条件：{criteriaSatisfied}/{task.criteria.length} 已满足</p>
          )}
        </>
      ) : <p className="card-empty">当前没有可阅读的进展记录。</p>}
    </section>
  )
}

function WaitingFacts({ snapshot, task, headingId }: { snapshot: WorkspaceSnapshot; task: Task; headingId: string }) {
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const waiting = task.waitingFor
  const blocked = getAvailability(snapshot, task.id).status === 'blocked'
  const hasFacts = blocked || reasons.length > 0 || waiting !== null || task.blockedPeople.length > 0

  return (
    <section className="inspector-section card-facts" aria-labelledby={headingId}>
      <h3 id={headingId}>等待与阻塞事实</h3>
      {hasFacts ? (
        <div className="card-fact-grid">
          {blocked && <Fact label="当前状态" value="被未完成的前置任务阻塞" />}
          {waiting && <Fact label="等待对象" value={`${waiting.person} · 开始于 ${waiting.since}`} />}
          {waiting?.nextFollowUp && <Fact label="下次跟进" value={waiting.nextFollowUp} />}
          {waiting?.note && <Fact label="说明" value={waiting.note} />}
          {reasons.map((reason) => <Fact label="事实" value={reason} key={reason} />)}
          {task.blockedPeople.length > 0 && (
            <p className="card-fact-line">受阻的人或工作：{task.blockedPeople.join('、')}</p>
          )}
        </div>
      ) : <p className="card-empty">当前没有等待或阻塞事实。</p>}
    </section>
  )
}

function ActivityFacts({
  task,
  entries,
  onShowHistory,
  headingId,
}: {
  task: Task
  entries: ProgressEntry[]
  onShowHistory: () => void
  headingId: string
}) {
  const ordered = orderedEntries(entries)
  return (
    <section className="inspector-section card-facts inspector-activity" aria-labelledby={headingId}>
      <div className="inspector-section-heading">
        <h3 id={headingId}>实际任务活动</h3>
        <button type="button" className="secondary-button" onClick={onShowHistory}>查看完整修改历史</button>
      </div>
      {ordered.length > 0 ? (
        <ol className="card-fact-list inspector-activity-list">
          {ordered.map((entry) => (
            <li className="card-fact-entry" key={entry.id}>
              <strong>{progressKindLabels[entry.kind]}</strong>
              <span>{entry.summary}</span>
              {entry.externalRef?.label.trim() && <span>来源：{entry.externalRef.label}</span>}
              {entry.observedStageId && <span>观察阶段：{formatTaskStage({ ...task, stageId: entry.observedStageId })}</span>}
              <time dateTime={entry.observedAt}>观察时间：{entry.observedAt}</time>
              <time dateTime={entry.createdAt}>记录时间：{entry.createdAt}</time>
              {entry.conflict && <span className="inspector-conflict">进展记录存在冲突，需人工核对</span>}
            </li>
          ))}
        </ol>
      ) : <p className="card-empty">当前没有修改记录。</p>}
    </section>
  )
}

interface CardSection {
  id: string
  name: string
  badge: string | null
  facts: ReactNode
  actionLabel?: string
  composer?: ReactNode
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
  onExpandedChange,
  resetKey = 0,
}: CardSectionsProps) {
  const baseId = useId().replace(/:/g, '')
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set())
  const [composerOpen, setComposerOpen] = useState<Record<string, boolean>>({})
  const [dirtyForms, setDirtyForms] = useState<Record<string, boolean>>({})
  useEffect(() => {
    setOpenSections(new Set())
    setComposerOpen({})
    setDirtyForms({})
  }, [task.id])
  useEffect(() => {
    setComposerOpen({})
    setDirtyForms({})
  }, [resetKey])

  const reportProgress = useCallback((dirty: boolean) => setDirtyForms((current) =>
    current.progress === dirty ? current : { ...current, progress: dirty }), [])
  const reportWaiting = useCallback((dirty: boolean) => setDirtyForms((current) =>
    current.waiting === dirty ? current : { ...current, waiting: dirty }), [])
  const sectionsDirty = Object.values(dirtyForms).some(Boolean)
  useEffect(() => onDirtyChange?.(sectionsDirty), [sectionsDirty, onDirtyChange])
  useEffect(() => onExpandedChange?.(openSections.size > 0), [openSections, onExpandedChange])

  const steps = orderedSteps(snapshot, task.id)
  const criteriaSatisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const checklistDone = task.checklist.filter((item) => item.done).length
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const latest = progressEntries(entries, summary.latestEvidence)[0] ?? null
  const progressBadge = latest
    ? `最近：${latest.summary}`
    : task.criteria.length > 0
      ? `${criteriaSatisfied}/${task.criteria.length} 条件`
      : task.checklist.length > 0
        ? `${checklistDone}/${task.checklist.length} 清单`
        : null
  const waitingBadge = task.waitingFor
    ? [
        `等待 ${task.waitingFor.person}`,
        task.waitingFor.nextFollowUp ? `跟进 ${task.waitingFor.nextFollowUp}` : null,
      ].filter(Boolean).join(' · ')
    : reasons.length > 0 ? `阻塞原因：${reasons[0]}` : null
  const activityBadge = entries.length > 3
    ? `最近3条/共${entries.length}条`
    : entries.length > 0 ? `共${entries.length}条` : null
  const sections: CardSection[] = [
    {
      id: 'progress',
      name: '进展与验收',
      badge: progressBadge,
      facts: <ProgressFacts task={task} summary={summary} entries={entries} headingId={`${baseId}-progress-heading`} />,
      actionLabel: '记进展',
      composer: composerOpen.progress || dirtyForms.progress ? (
        <ProgressComposer
          key={`progress-${task.id}-${resetKey}`}
          task={task}
          submitCommand={submitCommand}
          submitting={submitting}
          onDirtyChange={reportProgress}
          hidden={!composerOpen.progress}
        />
      ) : null,
    },
    {
      id: 'waiting',
      name: '等待与阻塞',
      badge: waitingBadge,
      facts: <WaitingFacts snapshot={snapshot} task={task} headingId={`${baseId}-waiting-heading`} />,
      actionLabel: '设置等待',
      composer: composerOpen.waiting || dirtyForms.waiting ? (
        <WaitingEditor
          key={`waiting-${task.id}-${resetKey}`}
          task={task}
          submitCommand={submitCommand}
          submitting={submitting}
          onDirtyChange={reportWaiting}
          hidden={!composerOpen.waiting}
        />
      ) : null,
    },
    {
      id: 'steps',
      name: '步骤（目标）',
      badge: steps.length > 0 ? `${steps.filter((step) => step.lifecycle === 'done').length}/${steps.length} 完成` : null,
      facts: (
        <GoalChildren
          task={task}
          snapshot={snapshot}
          submitCommand={submitCommand}
          submitting={submitting}
          onSelectTask={onSelectTask}
          readOnly
        />
      ),
      actionLabel: '调整顺序',
      composer: composerOpen.steps ? (
        <StepReorderComposer
          task={task}
          snapshot={snapshot}
          steps={steps}
          submitCommand={submitCommand}
          submitting={submitting}
        />
      ) : null,
    },
    {
      id: 'activity',
      name: '修改历史',
      badge: activityBadge,
      facts: (
        <ActivityFacts
          task={task}
          entries={entries}
          onShowHistory={onShowHistory}
          headingId={`${baseId}-activity-heading`}
        />
      ),
    },
  ].filter((section) => section.id !== 'steps' || steps.length > 0)

  const toggle = (id: string) => {
    const closing = openSections.has(id)
    setOpenSections((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    // Report with the click so the card widens in the same render as the section body.
    onExpandedChange?.(closing ? openSections.size > 1 : true)
    if (closing && !dirtyForms[id]) setComposerOpen((current) => ({ ...current, [id]: false }))
  }

  const toggleComposer = (id: string) => setComposerOpen((current) => ({ ...current, [id]: !current[id] }))

  return (
    <div className="task-card-sections">
      {sections.map((section) => {
        const isOpen = openSections.has(section.id)
        const bodyId = `${baseId}-${section.id}-body`
        const composerId = `${bodyId}-composer`
        const composerExpanded = Boolean(composerOpen[section.id])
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
              {section.badge && <span className="task-card-section-badge" title={section.badge}>{section.badge}</span>}
            </button>
            <div id={bodyId} className="task-card-section-body" hidden={!isOpen}>
              {section.facts}
              {section.actionLabel && (
                <div className="card-section-edit-bar">
                  <button
                    type="button"
                    className="card-section-edit-toggle"
                    aria-expanded={composerExpanded}
                    aria-controls={composerId}
                    onClick={() => toggleComposer(section.id)}
                  >{section.actionLabel}</button>
                </div>
              )}
              <div id={composerId} className="card-section-composer-slot">{section.composer}</div>
            </div>
          </section>
        )
      })}
    </div>
  )
}
