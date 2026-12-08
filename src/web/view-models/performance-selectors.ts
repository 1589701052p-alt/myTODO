import { buildAgenda, type Agenda } from '../../shared/agenda'
import { getAvailability, type AvailabilityInfo } from '../../shared/availability'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../../shared/model'
import type { ProgressSummary } from '../../shared/progress-summary'
import { parseStrictIsoTimestamp } from '../../shared/strict-timestamp'

export interface SnapshotPerformanceSelectors {
  taskById: ReadonlyMap<string, Task>
  availabilityById: ReadonlyMap<string, AvailabilityInfo>
  summaryById: ReadonlyMap<string, ProgressSummary>
  agenda: Agenda
}

const cache = new WeakMap<WorkspaceSnapshot, SnapshotPerformanceSelectors>()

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

function createSelectors(snapshot: WorkspaceSnapshot): SnapshotPerformanceSelectors {
  const taskById = new Map<string, Task>()
  for (const task of snapshot.tasks) {
    if (!taskById.has(task.id)) taskById.set(task.id, task)
  }

  const availabilityById = new Map<string, AvailabilityInfo>()
  for (const task of taskById.values()) {
    availabilityById.set(task.id, getAvailability(snapshot, task.id))
  }

  const agenda = buildAgenda(snapshot, availabilityById)
  const childrenByParent = new Map<string, Task[]>()
  for (const task of snapshot.tasks) {
    if (task.parentId === null) continue
    const children = childrenByParent.get(task.parentId) ?? []
    children.push(task)
    childrenByParent.set(task.parentId, children)
  }
  const descendantsCache = new Map<string, Task[]>()
  const descendantsOf = (rootId: string): Task[] => {
    const cached = descendantsCache.get(rootId)
    if (cached) return cached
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
    descendantsCache.set(rootId, descendants)
    return descendants
  }

  const summaryById = new Map<string, ProgressSummary>()
  for (const task of taskById.values()) {
    const descendants = descendantsOf(task.id)
    const workItems = descendants.length > 0 ? descendants : [task]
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
      const status = availabilityById.get(item.id)?.status
      if (status === 'ready') ready += 1
      else if (status === 'waiting') waiting += 1
      else if (status === 'blocked') blocked += 1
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
    const nextActionTaskId = agenda.ready.find((item) => workItemIds.has(item.task.id))?.task.id ?? null
    summaryById.set(task.id, {
      total: workItems.length,
      done,
      discarded,
      archived,
      stageCounts: Object.fromEntries([...stageCounts].sort(([left], [right]) => compareIds(left, right))),
      ready,
      waiting,
      blocked,
      latestEvidence,
      criteriaSatisfied,
      criteriaRequired,
      nextActionTaskId,
    })
  }

  return { taskById, availabilityById, summaryById, agenda }
}

export function getSnapshotPerformanceSelectors(snapshot: WorkspaceSnapshot): SnapshotPerformanceSelectors {
  const cached = cache.get(snapshot)
  if (cached) return cached
  const created = createSelectors(snapshot)
  cache.set(snapshot, created)
  return created
}
