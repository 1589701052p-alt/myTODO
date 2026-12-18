import {
  getAvailability,
  predecessorUnblocks,
  type AvailabilityInfo,
} from './availability'
import { getDependencyTargetIds } from './dependency-targets'
import { formatShortDate } from './date-display'
import { isClosedLifecycle, type Priority, type Task, type WorkspaceSnapshot } from './model'

export interface AgendaItem {
  task: Task
  reasons: string[]
}

export interface Agenda {
  ready: AgendaItem[]
  waiting: AgendaItem[]
  blocked: AgendaItem[]
  /**
   * The SAME map buildAgenda used to rank sections and to write the unlock
   * reason. Sections skip parent goals and AgendaItem deliberately strips the
   * number, so this is the single exposure for consumers that need any task's
   * transitive-influence projection (including container parents).
   * INVARIANT: this is the LIVE internal map, read-only by contract — consumers
   * must NOT mutate it (a defensive runtime copy would break the same-instance
   * exposure described above).
   */
  unlockCountById: ReadonlyMap<string, number>
}

interface RankedAgendaItem extends AgendaItem {
  unlockCount: number
}

const priorityRank: Record<Priority, number> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
}

const priorityLabels: Partial<Record<Priority, string>> = {
  urgent: '紧急',
  high: '高',
  low: '低',
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareHardDeadlines(left: Task, right: Task): number {
  const leftDue = left.hardDue?.trim() || null
  const rightDue = right.hardDue?.trim() || null
  if (leftDue === rightDue) return 0
  if (leftDue === null) return 1
  if (rightDue === null) return -1
  return compareIds(leftDue, rightDue)
}

function compareAgendaItems(left: RankedAgendaItem, right: RankedAgendaItem): number {
  return priorityRank[left.task.priority] - priorityRank[right.task.priority]
    || compareHardDeadlines(left.task, right.task)
    || right.unlockCount - left.unlockCount
    || left.task.order - right.task.order
    || compareIds(left.task.id, right.task.id)
}

function unfinished(task: Task | undefined): task is Task {
  return task !== undefined && !isClosedLifecycle(task.lifecycle)
}

export function buildAgenda(
  snapshot: WorkspaceSnapshot,
  providedAvailabilityById?: ReadonlyMap<string, AvailabilityInfo>,
): Agenda {
  const tasksById = new Map<string, Task>()
  for (const task of snapshot.tasks) {
    if (!tasksById.has(task.id)) tasksById.set(task.id, task)
  }

  // Availability is computed ONCE per snapshot (or reused when the caller already
  // has it); the unlock simulation and the section pass share the same truth.
  let availabilityById: ReadonlyMap<string, AvailabilityInfo>
  if (providedAvailabilityById) {
    availabilityById = providedAvailabilityById
  } else {
    const computed = new Map<string, AvailabilityInfo>()
    for (const taskId of tasksById.keys()) {
      computed.set(taskId, getAvailability(snapshot, taskId))
    }
    availabilityById = computed
  }

  // Group confirmed finish-to-start edges by their direct successor. The two
  // maps below are then built from ONE walk: getDependencyTargetIds is the same
  // ancestor-chain source getAvailability uses, so an edge on a parent/goal
  // blocks (and can later unlock) the whole container chain. Deriving
  // successorIdsByPredecessor as the exact inverse keeps the two maps from
  // drifting apart.
  const predecessorIdsByTarget = new Map<string, Set<string>>()
  for (const dependency of snapshot.dependencies) {
    if (dependency.kind !== 'finish-to-start' || dependency.source !== 'human-report') continue
    const predecessors = predecessorIdsByTarget.get(dependency.successorId) ?? new Set<string>()
    predecessors.add(dependency.predecessorId)
    predecessorIdsByTarget.set(dependency.successorId, predecessors)
  }

  const successorIdsByPredecessor = new Map<string, Set<string>>()
  const predecessorIdsBySuccessor = new Map<string, Set<string>>()
  // With no confirmed finish-to-start edges there is nothing to inherit, so
  // skip the SECOND ancestor walk entirely (the no-map path already walked the
  // chain inside getAvailability). Both maps stay empty, which is exactly what
  // the simulation's `?? new Set()` fallbacks expect.
  if (predecessorIdsByTarget.size > 0) {
    for (const task of tasksById.values()) {
      const predecessors = new Set<string>()
      // The index agenda already built turns each ancestor hop into O(1);
      // getAvailability keeps the find walk for its byte-identical legal path.
      for (const targetId of getDependencyTargetIds(snapshot, task, tasksById)) {
        for (const predecessorId of predecessorIdsByTarget.get(targetId) ?? []) {
          predecessors.add(predecessorId)
        }
      }
      predecessorIdsBySuccessor.set(task.id, predecessors)
      for (const predecessorId of predecessors) {
        const successors = successorIdsByPredecessor.get(predecessorId) ?? new Set<string>()
        successors.add(task.id)
        successorIdsByPredecessor.set(predecessorId, successors)
      }
    }
  }

  // unlockCount is a TRANSITIVE-INFLUENCE PROJECTION, not a prediction that all
  // these tasks become ready at once: it assumes each counted intermediate is
  // subsequently completed/accepted, so work behind it can eventually move.
  // The counted⇒currently-blocked guard below is that projection's boundary.
  const unlockCounts = new Map<string, number>()
  for (const originId of tasksById.keys()) {
    const visited = new Set<string>([originId])
    const pending = Array.from(successorIdsByPredecessor.get(originId) ?? [])
    let count = 0
    while (pending.length > 0) {
      const successorId = pending.pop()
      if (successorId === undefined || visited.has(successorId)) continue
      const successor = tasksById.get(successorId)
      if (!unfinished(successor)) {
        visited.add(successorId)
        continue
      }
      // INVARIANT: every counted successor is CURRENTLY blocked. Acceptance
      // handoff can already have made a successor ready/waiting; such a node is
      // not counted, not marked visited, and its downstream chain is not traversed.
      // Inherited predecessors are part of willBeUnblocked too, so a descendant
      // still held by another live predecessor is never falsely counted.
      if (availabilityById.get(successorId)?.status !== 'blocked') continue
      const predecessors = predecessorIdsBySuccessor.get(successorId) ?? new Set<string>()
      const willBeUnblocked = Array.from(predecessors).every((predecessorId) => {
        const predecessor = tasksById.get(predecessorId)
        return predecessorUnblocks(predecessor)
          || (visited.has(predecessorId) && unfinished(predecessor))
      })
      if (!willBeUnblocked) continue
      visited.add(successorId)
      count += 1
      pending.push(...successorIdsByPredecessor.get(successorId) ?? [])
    }
    unlockCounts.set(originId, count)
  }

  const parentIds = new Set<string>()
  for (const task of tasksById.values()) {
    if (task.parentId !== null && tasksById.has(task.parentId)) parentIds.add(task.parentId)
  }

  const sections: Record<Exclude<keyof Agenda, 'unlockCountById'>, RankedAgendaItem[]> = { ready: [], waiting: [], blocked: [] }
  for (const task of tasksById.values()) {
    if (parentIds.has(task.id)) continue
    const availability = availabilityById.get(task.id)!
    if (availability.status === 'inactive') continue

    const unlockCount = unlockCounts.get(task.id) ?? 0
    const reasons: string[] = []
    const priorityLabel = priorityLabels[task.priority]
    if (priorityLabel) reasons.push(`优先级：${priorityLabel}`)
    const hardDue = task.hardDue?.trim()
    if (hardDue) reasons.push(`截止：${formatShortDate(hardDue)}`)
    if (unlockCount > 0) reasons.push(`验收或完成后可解锁 ${unlockCount} 项工作`)
    if (task.blockedPeople.length > 0) reasons.push(`阻塞人员：${task.blockedPeople.join('、')}`)
    reasons.push(...availability.reasons)
    const missingNextAction = !task.nextAction.trim()
    if (missingNextAction) reasons.push('下一行动可选：可稍后补一句')
    // A blank next action is an optional field hint, never a readiness status.
    const section = availability.status

    sections[section].push({
      task,
      reasons: Array.from(new Set(reasons)),
      unlockCount,
    })
  }

  const finishSection = (items: RankedAgendaItem[]): AgendaItem[] => items
    .sort(compareAgendaItems)
    .map(({ task, reasons }) => ({ task, reasons }))

  return {
    ready: finishSection(sections.ready),
    waiting: finishSection(sections.waiting),
    blocked: finishSection(sections.blocked),
    unlockCountById: unlockCounts,
  }
}
