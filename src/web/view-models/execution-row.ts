import type { AgendaItem } from '../../shared/agenda'
import type { Availability, AvailabilityInfo } from '../../shared/availability'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { formatShortDate } from '../../shared/date-display'
import { parseStrictIsoTimestamp } from '../../shared/strict-timestamp'
import type { SnapshotPerformanceSelectors } from './performance-selectors'
import { compareTasksByOrder } from './list-order'
import {
  formatAvailabilityReasons,
  formatAvailabilityStatus,
  formatCriteriaProgress,
  formatEvidenceAge,
  formatLatestEvidence,
  formatTaskReference,
  formatTaskStage,
  formatTaskTitle,
} from './task-display'

export interface ExecutionRowData {
  item: AgendaItem
  title: string
  goalLabel: string | null
  stageLabel: string
  criteriaLabel: string | null
  impactLabel: string | null
  evidenceLabel: string | null
  evidenceDescription: string
  dueLabel: string | null
  /** 进行中 / 等待中 / 阻塞中 / 已完成; the row shows it while the task has no entered progress. */
  statusWord: string
  progressCurrent: number | null
  progressTotal: number | null
  availability: AvailabilityInfo
  availabilityDescription: string
  predecessors: Array<{ id: string; title: string }>
  future: boolean
  intervention: boolean
  /** True when this row renders indented beneath a displayed parent goal row. */
  nested?: boolean
  /** Number of displayed ancestor rows; drives depth-proportional indentation. */
  nestedDepth?: number
  /** The displayed parent's task id when nested; null/undefined for top-level rows. */
  nestedUnder?: string | null
  /** Group attention band for badges/chip filters; no longer a row-position key. */
  attentionBand?: ExecutionSectionKey | 'closed'
}

const STALE_EVIDENCE_MS = 3 * 86_400_000

export const STATUS_WORDS: Record<Availability, string> = {
  ready: '进行中',
  waiting: '等待中',
  blocked: '阻塞中',
  inactive: '已完成',
}

export function localDay(now: Date): string {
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

function dueLabel(task: Task, future: boolean): string | null {
  const facts: string[] = []
  if (task.hardDue) facts.push(`截止：${formatShortDate(task.hardDue)}`)
  else if (task.softDue) facts.push(`软截止：${formatShortDate(task.softDue)}`)
  else if (task.plannedEnd) facts.push(`计划结束：${formatShortDate(task.plannedEnd)}`)
  if (future && task.plannedStart) facts.push(`未来 · 计划开始：${formatShortDate(task.plannedStart)}`)
  return facts.length > 0 ? facts.join(' · ') : null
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
    criteriaLabel: summary.criteriaRequired > 0 ? formatCriteriaProgress(summary) : null,
    impactLabel: item.reasons.find((reason) => reason.startsWith('验收或完成后可解锁 ')) ?? null,
    evidenceLabel,
    evidenceDescription: formatLatestEvidence(latestEvidence, now),
    dueLabel: dueLabel(task, future),
    statusWord: STATUS_WORDS[availability.status],
    progressCurrent: task.progressCurrent ?? null,
    progressTotal: task.progressTotal ?? null,
    availability,
    availabilityDescription: availabilityReasons.join('；') || formatAvailabilityStatus(availability.status),
    predecessors,
    future,
    intervention,
  }
}

/** Attention band keys; ExecutionSectionKey and rank order derive from this shape. */
export interface ExecutionSections {
  intervention: ExecutionRowData[]
  ready: ExecutionRowData[]
  waitingBlocked: ExecutionRowData[]
  future: ExecutionRowData[]
}

export type ExecutionSectionKey = keyof ExecutionSections

export const SECTION_ORDER: readonly ExecutionSectionKey[] = [
  'intervention', 'ready', 'waitingBlocked', 'future',
]

/** The single priority decision shared by band ranks, chip filters and badges. */
export function classifyExecutionRow(row: ExecutionRowData): ExecutionSectionKey {
  if (row.intervention) return 'intervention'
  if (row.future) return 'future'
  if (row.availability.status === 'waiting' || row.availability.status === 'blocked') return 'waitingBlocked'
  return 'ready'
}

/**
 * Scope-aware rows for the concise list: keep the agenda order for open leaves,
 * then append every other visibly scoped task (including parent goals and closed
 * leaves that the global scope explicitly includes). Parents stay in the list;
 * `nestExecutionRows` places their steps beneath them at render time.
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
  for (const task of snapshot.tasks) {
    if (!visibleTaskIds.has(task.id) || included.has(task.id)) continue
    rows.push(buildExecutionRow(snapshot, selectors, { task, reasons: [] }, now))
  }
  return rows
}

/**
 * Group displayed parent goals with their steps: each child follows its parent
 * and is flagged as nested. A row whose parent is not displayed stays a normal
 * top-level row, so chip filters and virtual navigation still see every row.
 *
 * Manual order is the only position key: roots and every parent's children
 * (and deeper descendants) sort by task.order then id, independent of the
 * input attention order. Groups stay contiguous in that manual root order.
 * groupAttentionRank still computes the group's attention band; it is carried
 * as metadata for badges/chip filters instead of repositioning roots.
 */
export function nestExecutionRows(
  rows: ExecutionRowData[],
): ExecutionRowData[] {
  const byId = new Map(rows.map((row) => [row.item.task.id, row]))
  const childrenByParent = new Map<string, ExecutionRowData[]>()
  const roots: ExecutionRowData[] = []
  for (const row of rows) {
    const parentId = row.item.task.parentId
    const parent = parentId && parentId !== row.item.task.id ? byId.get(parentId) : undefined
    if (parent) {
      const siblings = childrenByParent.get(parent.item.task.id) ?? []
      siblings.push(row)
      childrenByParent.set(parent.item.task.id, siblings)
    } else {
      roots.push(row)
    }
  }
  const compareRows = (left: ExecutionRowData, right: ExecutionRowData) =>
    compareTasksByOrder(left.item.task, right.item.task)
  for (const siblings of childrenByParent.values()) siblings.sort(compareRows)
  roots.sort(compareRows)
  const nested: ExecutionRowData[] = []
  const visited = new Set<string>()
  const append = (row: ExecutionRowData, nestedUnder: string | null, depth: number) => {
    const id = row.item.task.id
    if (visited.has(id)) return
    visited.add(id)
    nested.push({ ...row, nested: nestedUnder !== null, nestedUnder, nestedDepth: depth })
    for (const child of childrenByParent.get(id) ?? []) append(child, id, depth + 1)
  }
  for (const root of roots) append(root, null, 0)
  // A malformed parent cycle has no roots; never drop such rows from the list.
  for (const row of [...rows].sort(compareRows)) {
    if (!visited.has(row.item.task.id)) append(row, null, 0)
  }

  const groups: ExecutionRowData[][] = []
  for (const row of nested) {
    if (!row.nested) groups.push([row])
    else if (groups.length > 0) groups[groups.length - 1].push(row)
    else groups.push([row])
  }
  return groups.flatMap((group) => {
    const attentionBand = attentionBandForRank(groupAttentionRank(group))
    return group.map((row) => ({ ...row, attentionBand }))
  })
}

const BAND_BY_RANK: Record<number, ExecutionSectionKey | 'closed'> = {
  0: 'intervention', 1: 'ready', 2: 'waitingBlocked', 3: 'future', 4: 'closed',
}

function attentionBandForRank(rank: number): ExecutionSectionKey | 'closed' {
  return BAND_BY_RANK[rank] ?? 'ready'
}

const ATTENTION_RANK: Record<ExecutionSectionKey, number> = {
  intervention: 0, ready: 1, waitingBlocked: 2, future: 3,
}
const READY_RANK = ATTENTION_RANK.ready
const CLOSED_RANK = SECTION_ORDER.length

function rowAttentionRank(row: ExecutionRowData): number {
  if (row.availability.status === 'inactive') return CLOSED_RANK
  return ATTENTION_RANK[classifyExecutionRow(row)]
}

/**
 * A group follows the most attention-worthy member that is neither plain ready
 * nor closed. Closed members stay visible (包含已完成) but never define the
 * band; a group whose members are ALL closed still ranks closed.
 */
function groupAttentionRank(members: ExecutionRowData[]): number {
  const ranks = members.map((row) => rowAttentionRank(row))
  const open = ranks.filter((rank) => rank !== CLOSED_RANK)
  if (open.length === 0) return CLOSED_RANK
  const attention = open.filter((rank) => rank !== READY_RANK)
  return attention.length > 0 ? Math.min(...attention) : READY_RANK
}
