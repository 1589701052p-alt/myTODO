import { useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { buildAgenda } from '../../shared/agenda'
import { getAvailability } from '../../shared/availability'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import { parseStrictIsoTimestamp } from '../../shared/strict-timestamp'
import { CompareTray } from '../components/CompareTray'
import { TaskRow, type ExecutionRowData } from '../components/TaskRow'
import {
  formatAvailabilityReasons,
  formatAvailabilityStatus,
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatNextAction,
  formatTaskReference,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'
import { useWorkspace } from '../workspace/WorkspaceContext'

export interface AgendaViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  showCompareTray?: boolean
}

const WIP_LIMIT_STORAGE_KEY = 'local-workbench.agenda.wip-limit'
const DEFAULT_WIP_LIMIT = 3
const STALE_EVIDENCE_MS = 3 * 86_400_000

function validWipLimit(value: number): boolean {
  return Number.isInteger(value) && value >= 1
}

function readWipLimit(): number {
  try {
    const stored = window.localStorage.getItem(WIP_LIMIT_STORAGE_KEY)
    if (stored === null) return DEFAULT_WIP_LIMIT
    const value = Number(stored)
    return validWipLimit(value) ? value : DEFAULT_WIP_LIMIT
  } catch {
    return DEFAULT_WIP_LIMIT
  }
}

function localDay(now: Date): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function goalLabel(snapshot: WorkspaceSnapshot, task: Task): string {
  if (!task.parentId) return '目标：独立任务'
  const visited = new Set<string>([task.id])
  let current = task
  let goalId = task.parentId
  while (current.parentId && !visited.has(current.parentId)) {
    goalId = current.parentId
    visited.add(goalId)
    const parent = snapshot.tasks.find((candidate) => candidate.id === goalId)
    if (!parent) break
    current = parent
  }
  return `目标：${formatTaskReference(snapshot, goalId)}`
}

function dueLabel(task: Task): string {
  if (task.hardDue) return `硬截止：${task.hardDue}`
  if (task.softDue) return `软截止：${task.softDue}`
  if (task.plannedEnd) return `计划结束：${task.plannedEnd}`
  return '截止：未设置'
}

function buildRow(snapshot: WorkspaceSnapshot, item: ReturnType<typeof buildAgenda>['ready'][number], now: Date): ExecutionRowData {
  const { task } = item
  const availability = getAvailability(snapshot, task.id)
  const summary = summarizeTaskProgress(snapshot, task.id)
  const latestEvidence = summary.latestEvidence
  const evidenceSource = latestEvidence?.externalRef?.label.trim() || '未注明来源'
  const evidenceLabel = latestEvidence
    ? `${evidenceSource} · ${formatEvidenceAge(latestEvidence.observedAt, now)}${latestEvidence.conflict ? ' · 需人工核对' : ''}`
    : '暂无外部证据'
  const needsClarification = !task.nextAction.trim()
  const today = localDay(now)
  const future = task.plannedStart !== null && task.plannedStart > today
  const evidenceTime = latestEvidence ? parseStrictIsoTimestamp(latestEvidence.observedAt) : null
  const staleEvidence = evidenceTime !== null && now.getTime() - evidenceTime > STALE_EVIDENCE_MS
  const scheduleConflict = Boolean(
    (task.plannedStart && task.plannedEnd && task.plannedStart > task.plannedEnd)
    || (task.plannedEnd && task.hardDue && task.plannedEnd > task.hardDue),
  )
  const dueIntervention = [task.hardDue, task.softDue, task.waitingFor?.nextFollowUp]
    .some((value) => value !== null && value !== undefined && value <= today)
  const intervention = availability.status === 'blocked'
    || task.blockedPeople.length > 0
    || dueIntervention
    || staleEvidence
    || latestEvidence?.conflict === true
    || scheduleConflict
  const predecessorIds = new Set<string>()
  const predecessors: Array<{ id: string; title: string }> = []
  for (const dependencyId of availability.blockingDependencyIds) {
    const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
    if (!dependency || predecessorIds.has(dependency.predecessorId)) continue
    if (!snapshot.tasks.some((candidate) => candidate.id === dependency.predecessorId)) continue
    predecessorIds.add(dependency.predecessorId)
    predecessors.push({
      id: dependency.predecessorId,
      title: formatTaskReference(snapshot, dependency.predecessorId),
    })
  }
  const availabilityReasons = formatAvailabilityReasons(snapshot, task.id)

  return {
    item,
    title: formatTaskTitle(task),
    goalLabel: goalLabel(snapshot, task),
    stageLabel: formatTaskStage(task),
    nextActionLabel: formatNextAction(task),
    criteriaLabel: formatCriteriaProgress(summary),
    impactLabel: item.reasons.find((reason) => reason.startsWith('完成后可解锁 ')) ?? null,
    evidenceLabel,
    evidenceDescription: formatLatestEvidence(latestEvidence, now),
    dueLabel: dueLabel(task),
    statusLabel: needsClarification ? '需要澄清' : future ? '未来' : formatAvailabilityStatus(availability.status),
    availability,
    availabilityDescription: availabilityReasons.join('；') || formatAvailabilityStatus(availability.status),
    predecessors,
    needsClarification,
    future,
    intervention,
  }
}

interface ExecutionSections {
  focus: ExecutionRowData[]
  intervention: ExecutionRowData[]
  clarification: ExecutionRowData[]
  ready: ExecutionRowData[]
  waitingBlocked: ExecutionRowData[]
  future: ExecutionRowData[]
}

function groupRows(rows: ExecutionRowData[], focusTaskIds: string[]): ExecutionSections {
  const focusIds = new Set(focusTaskIds)
  const sections: ExecutionSections = {
    focus: [], intervention: [], clarification: [], ready: [], waitingBlocked: [], future: [],
  }
  for (const row of rows) {
    if (focusIds.has(row.item.task.id)) sections.focus.push(row)
    else if (row.needsClarification) sections.clarification.push(row)
    else if (row.intervention) sections.intervention.push(row)
    else if (row.future) sections.future.push(row)
    else if (row.availability.status === 'waiting' || row.availability.status === 'blocked') sections.waitingBlocked.push(row)
    else sections.ready.push(row)
  }
  return sections
}

interface ExecutionSectionProps {
  title: string
  regionLabel: string
  rows: ExecutionRowData[]
  onToggleFocus: (taskId: string, focused: boolean) => void
  collapsible?: boolean
}

function ExecutionSection({ title, regionLabel, rows, onToggleFocus, collapsible = false }: ExecutionSectionProps) {
  if (rows.length === 0) return null
  const list = (
    <div className="execution-list">
      {rows.map((row) => <TaskRow key={row.item.task.id} data={row} onToggleFocus={onToggleFocus} />)}
    </div>
  )
  return (
    <section className="agenda-section" aria-label={regionLabel}>
      {collapsible ? (
        <details className="execution-disclosure">
          <summary>{title}（{rows.length}）</summary>
          {list}
        </details>
      ) : (
        <><h3>{title}（{rows.length}）</h3>{list}</>
      )}
    </section>
  )
}

export function AgendaView({ snapshot, visibleTaskIds, showCompareTray = true }: AgendaViewProps) {
  const { preferences, setTaskFocused } = useWorkspace()
  const viewRef = useRef<HTMLElement>(null)
  const pendingFocusTaskId = useRef<string | null>(null)
  const [wipLimit, setWipLimit] = useState(readWipLimit)
  const agenda = useMemo(() => buildAgenda(snapshot), [snapshot])
  const rows = useMemo(() => {
    const now = new Date()
    return [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .map((item) => buildRow(snapshot, item, now))
  }, [snapshot, agenda])
  const visibleRows = useMemo(() => visibleTaskIds
    ? rows.filter((row) => visibleTaskIds.has(row.item.task.id))
    : rows, [rows, visibleTaskIds])
  const sections = useMemo(() => groupRows(visibleRows, preferences.focusTaskIds), [visibleRows, preferences.focusTaskIds])

  const toggleFocus = (taskId: string, focused: boolean) => {
    pendingFocusTaskId.current = taskId
    setTaskFocused(taskId, focused)
  }

  useLayoutEffect(() => {
    const taskId = pendingFocusTaskId.current
    if (!taskId) return
    pendingFocusTaskId.current = null
    const row = Array.from(viewRef.current?.querySelectorAll<HTMLElement>('.execution-row') ?? [])
      .find((candidate) => candidate.dataset.taskId === taskId)
    if (!row) return
    const disclosure = row.closest<HTMLDetailsElement>('details')
    if (disclosure && !disclosure.open) disclosure.open = true
    row.querySelector<HTMLElement>('.focus-toggle')?.focus({ preventScroll: true })
    if (typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [preferences.focusTaskIds])

  const changeWipLimit = (event: ChangeEvent<HTMLInputElement>) => {
    const nextLimit = event.currentTarget.valueAsNumber
    if (!validWipLimit(nextLimit)) return
    setWipLimit(nextLimit)
    try {
      window.localStorage.setItem(WIP_LIMIT_STORAGE_KEY, String(nextLimit))
    } catch {
      // The preference still applies for this view when browser storage is unavailable.
    }
  }

  const rowCount = visibleRows.length
  return (
    <section ref={viewRef} className="view-panel agenda-view" aria-label="执行清单内容">
      <p className="view-description">先处理聚焦与干预，再推进就绪行动。聚焦行或按行内 x 键可加入比较；等待与未来工作默认收起。</p>
      <div className="agenda-controls">
        <strong>当前聚焦 {sections.focus.length} 项</strong>
        <label>
          <span>WIP 上限</span>
          <input
            type="number"
            min="1"
            step="1"
            value={wipLimit}
            onChange={changeWipLimit}
            aria-label="WIP 上限"
          />
        </label>
        <p>聚焦仅保存在此浏览器；WIP 只提醒，不隐藏非聚焦工作。</p>
      </div>
      {sections.focus.length > wipLimit && (
        <p className="wip-warning" role="alert">
          当前聚焦为 {sections.focus.length} 项，超过 WIP 上限 {wipLimit} 项；请减少并行，其他工作仍保留在下方清单中。
        </p>
      )}
      {showCompareTray && <CompareTray snapshot={snapshot} />}
      {rowCount > 0 && (
        <div className="execution-column-header" aria-hidden="true">
          <span>现场</span><span>任务 / 目标</span><span>阶段</span><span>下一行动 / 验收</span>
          <span>状态 / 等待</span><span>最近证据</span><span>截止</span><span>行动</span>
        </div>
      )}
      <div className="agenda-sections">
        <ExecutionSection title="当前聚焦" regionLabel="当前聚焦工作" rows={sections.focus} onToggleFocus={toggleFocus} />
        <ExecutionSection title="需要干预" regionLabel="需要干预的工作" rows={sections.intervention} onToggleFocus={toggleFocus} />
        <ExecutionSection title="需要澄清" regionLabel="需要澄清的工作" rows={sections.clarification} onToggleFocus={toggleFocus} />
        <ExecutionSection title="可推进" regionLabel="可推进工作" rows={sections.ready} onToggleFocus={toggleFocus} />
        <ExecutionSection title="等待与受阻" regionLabel="等待与受阻工作" rows={sections.waitingBlocked} onToggleFocus={toggleFocus} collapsible />
        <ExecutionSection title="未来工作" regionLabel="未来工作" rows={sections.future} onToggleFocus={toggleFocus} collapsible />
      </div>
      {rowCount === 0 && <p className="agenda-empty">当前范围内没有可执行的叶子任务。</p>}
    </section>
  )
}
