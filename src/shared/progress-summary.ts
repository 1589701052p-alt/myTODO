import { buildAgenda } from './agenda'
import { getAvailability } from './availability'
import type { ProgressEntry, Task, WorkspaceSnapshot } from './model'
import { parseStrictIsoTimestamp } from './strict-timestamp'

export interface ProgressSummary {
  total: number
  done: number
  discarded: number
  archived: number
  stageCounts: Record<string, number>
  ready: number
  waiting: number
  blocked: number
  latestEvidence: ProgressEntry | null
  criteriaSatisfied: number
  criteriaRequired: number
  nextActionTaskId: string | null
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function timestamp(value: string): number {
  return parseStrictIsoTimestamp(value) ?? Number.NEGATIVE_INFINITY
}

function compareEvidence(left: ProgressEntry, right: ProgressEntry): number {
  return timestamp(right.observedAt) - timestamp(left.observedAt)
    || timestamp(right.createdAt) - timestamp(left.createdAt)
    || compareIds(left.id, right.id)
}

function descendantsOf(snapshot: WorkspaceSnapshot, rootId: string): Task[] {
  const childrenByParent = new Map<string, Task[]>()
  for (const task of snapshot.tasks) {
    if (task.parentId === null) continue
    const children = childrenByParent.get(task.parentId) ?? []
    children.push(task)
    childrenByParent.set(task.parentId, children)
  }

  const descendants: Task[] = []
  const visited = new Set<string>([rootId])
  const pending = [...(childrenByParent.get(rootId) ?? [])]
  while (pending.length > 0) {
    const task = pending.pop()
    if (task === undefined || visited.has(task.id)) continue
    visited.add(task.id)
    descendants.push(task)
    pending.push(...(childrenByParent.get(task.id) ?? []))
  }
  return descendants
}

/**
 * Summarizes actual descendants for a container, or the task itself for a leaf.
 * The container's own stage, criteria, availability, and evidence are never
 * inferred from or added to its descendants' distribution.
 */
export function summarizeTaskProgress(snapshot: WorkspaceSnapshot, taskId: string): ProgressSummary {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
  const descendants = task ? descendantsOf(snapshot, taskId) : []
  const workItems = task ? (descendants.length > 0 ? descendants : [task]) : []
  const workItemIds = new Set(workItems.map((item) => item.id))
  const stageCounts = new Map<string, number>()
  let done = 0
  let discarded = 0
  let archived = 0
  let ready = 0
  let waiting = 0
  let blocked = 0
  let criteriaSatisfied = 0
  let criteriaRequired = 0

  for (const item of workItems) {
    stageCounts.set(item.stageId, (stageCounts.get(item.stageId) ?? 0) + 1)
    if (item.lifecycle === 'done') done += 1
    if (item.lifecycle === 'discarded') discarded += 1
    if (item.lifecycle === 'archived') archived += 1
    const availability = getAvailability(snapshot, item.id)
    if (availability.status === 'ready') ready += 1
    if (availability.status === 'waiting') waiting += 1
    if (availability.status === 'blocked') blocked += 1
    for (const criterion of item.criteria) {
      if (!criterion.required) continue
      criteriaRequired += 1
      if (criterion.satisfied) criteriaSatisfied += 1
    }
  }

  const latestEvidence = snapshot.progressEntries
    .filter((entry) => workItemIds.has(entry.taskId)
      && entry.kind === 'external-evidence'
      && parseStrictIsoTimestamp(entry.observedAt) !== null)
    .sort(compareEvidence)[0] ?? null
  const nextActionTaskId = buildAgenda(snapshot).ready
    .find((item) => workItemIds.has(item.task.id))?.task.id ?? null

  return {
    total: workItems.length,
    done,
    discarded,
    archived,
    stageCounts: Object.fromEntries(
      [...stageCounts].sort(([left], [right]) => compareIds(left, right)),
    ),
    ready,
    waiting,
    blocked,
    latestEvidence,
    criteriaSatisfied,
    criteriaRequired,
    nextActionTaskId,
  }
}
