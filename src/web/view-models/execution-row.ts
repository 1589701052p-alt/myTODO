import type { AgendaItem } from '../../shared/agenda'
import type { AvailabilityInfo } from '../../shared/availability'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { parseStrictIsoTimestamp } from '../../shared/strict-timestamp'
import type { SnapshotPerformanceSelectors } from './performance-selectors'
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
} from './task-display'

export interface ExecutionRowData {
  item: AgendaItem
  title: string
  goalLabel: string | null
  stageLabel: string
  nextActionLabel: string
  criteriaLabel: string | null
  impactLabel: string | null
  evidenceLabel: string | null
  evidenceDescription: string
  dueLabel: string | null
  statusLabel: string
  availability: AvailabilityInfo
  availabilityDescription: string
  predecessors: Array<{ id: string; title: string }>
  needsClarification: boolean
  future: boolean
  intervention: boolean
}

const STALE_EVIDENCE_MS = 3 * 86_400_000

function localDay(now: Date): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function goalLabel(selectors: SnapshotPerformanceSelectors, task: Task): string | null {
  if (!task.parentId) return null
  const visited = new Set<string>([task.id])
  let current = task
  let goalId = task.parentId
  while (current.parentId && !visited.has(current.parentId)) {
    goalId = current.parentId
    visited.add(goalId)
    const parent = selectors.taskById.get(goalId)
    if (!parent) break
    current = parent
  }
  const goal = selectors.taskById.get(goalId)
  return `目标：${goal ? formatTaskTitle(goal) : '未知任务'}`
}

function dueLabel(task: Task): string | null {
  if (task.hardDue) return `硬截止：${task.hardDue}`
  if (task.softDue) return `软截止：${task.softDue}`
  if (task.plannedEnd) return `计划结束：${task.plannedEnd}`
  return null
}

export function buildExecutionRow(
  snapshot: WorkspaceSnapshot,
  selectors: SnapshotPerformanceSelectors,
  item: AgendaItem,
  now: Date,
): ExecutionRowData {
  const { task } = item
  const availability = selectors.availabilityById.get(task.id)!
  const summary = selectors.summaryById.get(task.id)!
  const latestEvidence = summary.latestEvidence
  const evidenceSource = latestEvidence?.externalRef?.label.trim() || '未注明来源'
  const evidenceLabel = latestEvidence
    ? `${evidenceSource} · ${formatEvidenceAge(latestEvidence.observedAt, now)}${latestEvidence.conflict ? ' · 需人工核对' : ''}`
    : null
  // Closed lifecycle (done/archived/discarded) has no attention claim: it is
  // `inactive` here, the same predicate used by the sort and the chip guard.
  const needsClarification = availability.status !== 'inactive' && !task.nextAction.trim()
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
    goalLabel: goalLabel(selectors, task),
    stageLabel: formatTaskStage(task),
    nextActionLabel: formatNextAction(task),
    criteriaLabel: summary.criteriaRequired > 0 ? formatCriteriaProgress(summary) : null,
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

export interface ExecutionSections {
  focus: ExecutionRowData[]
  intervention: ExecutionRowData[]
  clarification: ExecutionRowData[]
  ready: ExecutionRowData[]
  waitingBlocked: ExecutionRowData[]
  future: ExecutionRowData[]
}

export type ExecutionSectionKey = keyof ExecutionSections

export const SECTION_ORDER: readonly ExecutionSectionKey[] = [
  'focus', 'intervention', 'clarification', 'ready', 'waitingBlocked', 'future',
]

/** The single priority decision shared by section grouping and the concise list sort. */
export function classifyExecutionRow(row: ExecutionRowData, focusTaskIds: readonly string[]): ExecutionSectionKey {
  if (focusTaskIds.includes(row.item.task.id)) return 'focus'
  if (row.needsClarification) return 'clarification'
  if (row.intervention) return 'intervention'
  if (row.future) return 'future'
  if (row.availability.status === 'waiting' || row.availability.status === 'blocked') return 'waitingBlocked'
  return 'ready'
}

export function groupExecutionRows(rows: ExecutionRowData[], focusTaskIds: readonly string[]): ExecutionSections {
  const sections: ExecutionSections = {
    focus: [], intervention: [], clarification: [], ready: [], waitingBlocked: [], future: [],
  }
  for (const row of rows) {
    sections[classifyExecutionRow(row, focusTaskIds)].push(row)
  }
  return sections
}

/**
 * Attention-first ordering: reuse the section priority as a sort instead of rendering headings.
 * Closed work has no attention claim and stays below the actionable rows.
 */
export function sortExecutionRowsByAttention(rows: ExecutionRowData[], focusTaskIds: readonly string[]): ExecutionRowData[] {
  const open = rows.filter((row) => row.availability.status !== 'inactive')
  const closed = rows.filter((row) => row.availability.status === 'inactive')
  const sections = groupExecutionRows(open, focusTaskIds)
  return [...SECTION_ORDER.flatMap((key) => sections[key]), ...closed]
}

/**
 * Scope-aware rows for the concise list: keep the agenda order for open leaves,
 * then append closed leaves that the global scope explicitly includes (「包含已完成」).
 */
export function buildExecutionRows(
  snapshot: WorkspaceSnapshot,
  selectors: SnapshotPerformanceSelectors,
  visibleTaskIds: ReadonlySet<string> | undefined,
  now: Date,
): ExecutionRowData[] {
  const { agenda } = selectors
  const rows = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .filter((item) => !visibleTaskIds || visibleTaskIds.has(item.task.id))
    .map((item) => buildExecutionRow(snapshot, selectors, item, now))
  if (!visibleTaskIds) return rows
  const included = new Set(rows.map((row) => row.item.task.id))
  const parentIds = new Set<string>()
  for (const task of snapshot.tasks) {
    if (task.parentId !== null) parentIds.add(task.parentId)
  }
  for (const task of snapshot.tasks) {
    if (!visibleTaskIds.has(task.id) || included.has(task.id) || parentIds.has(task.id)) continue
    rows.push(buildExecutionRow(snapshot, selectors, { task, reasons: [] }, now))
  }
  return rows
}
