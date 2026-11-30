import { getAvailability } from './availability'
import type { Priority, Task, WorkspaceSnapshot } from './model'

export interface AgendaItem {
  task: Task
  reasons: string[]
}

export interface Agenda {
  ready: AgendaItem[]
  waiting: AgendaItem[]
  blocked: AgendaItem[]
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
  return task !== undefined
    && task.lifecycle !== 'done'
    && task.lifecycle !== 'archived'
    && task.lifecycle !== 'discarded'
}

export function buildAgenda(snapshot: WorkspaceSnapshot): Agenda {
  const tasksById = new Map<string, Task>()
  for (const task of snapshot.tasks) {
    if (!tasksById.has(task.id)) tasksById.set(task.id, task)
  }

  const successorIdsByPredecessor = new Map<string, Set<string>>()
  const predecessorIdsBySuccessor = new Map<string, Set<string>>()
  for (const dependency of snapshot.dependencies) {
    if (dependency.kind !== 'finish-to-start' || dependency.source !== 'human-report') continue
    const successors = successorIdsByPredecessor.get(dependency.predecessorId) ?? new Set<string>()
    successors.add(dependency.successorId)
    successorIdsByPredecessor.set(dependency.predecessorId, successors)
    const predecessors = predecessorIdsBySuccessor.get(dependency.successorId) ?? new Set<string>()
    predecessors.add(dependency.predecessorId)
    predecessorIdsBySuccessor.set(dependency.successorId, predecessors)
  }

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
      const predecessors = predecessorIdsBySuccessor.get(successorId) ?? new Set<string>()
      const willBeUnblocked = Array.from(predecessors).every((predecessorId) => {
        const predecessor = tasksById.get(predecessorId)
        return predecessor?.lifecycle === 'done'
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

  const sections: Record<keyof Agenda, RankedAgendaItem[]> = { ready: [], waiting: [], blocked: [] }
  for (const task of tasksById.values()) {
    if (parentIds.has(task.id)) continue
    const availability = getAvailability(snapshot, task.id)
    if (availability.status === 'inactive') continue

    const unlockCount = unlockCounts.get(task.id) ?? 0
    const reasons: string[] = []
    const priorityLabel = priorityLabels[task.priority]
    if (priorityLabel) reasons.push(`优先级：${priorityLabel}`)
    const hardDue = task.hardDue?.trim()
    if (hardDue) reasons.push(`硬截止：${hardDue}`)
    if (unlockCount > 0) reasons.push(`完成后可解锁 ${unlockCount} 项工作`)
    if (task.blockedPeople.length > 0) reasons.push(`阻塞人员：${task.blockedPeople.join('、')}`)
    reasons.push(...availability.reasons)
    const missingNextAction = !task.nextAction.trim()
    if (missingNextAction) reasons.push('缺少下一行动，请先补充具体行动')
    const section = availability.status === 'ready' && missingNextAction
      ? 'blocked'
      : availability.status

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
  }
}
