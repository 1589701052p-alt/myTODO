import { type ProgressEntry, type Task, type WorkspaceSnapshot } from '../../shared/model'
import { parseStrictIsoTimestamp } from '../../shared/strict-timestamp'
import type { FilterState, WorkspaceViewState } from './types'

const DAY_MS = 86_400_000

type WorkspaceQuery = Pick<WorkspaceViewState, 'search' | 'filter'>

function isRecordDateValid(date: Date): boolean {
  return Number.isFinite(date.getTime())
}

function parseLocalDate(value: string): Date | null {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  const date = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(value)
  return isRecordDateValid(date) ? date : null
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function deadlineMatches(task: Task, filter: FilterState, now: Date): boolean {
  if (filter.deadline === 'all') return true
  const dates = [task.hardDue, task.softDue]
    .filter((value): value is string => typeof value === 'string')
    .map(parseLocalDate)
    .filter((value): value is Date => value !== null)
  if (dates.length === 0) return false

  const today = startOfDay(now)
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  if (filter.deadline === 'overdue') return dates.some((date) => date < today)
  if (filter.deadline === 'today') return dates.some((date) => date >= today && date < tomorrow)

  const daysSinceMonday = (today.getDay() + 6) % 7
  const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysSinceMonday)
  const nextWeek = new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 7)
  return dates.some((date) => date >= weekStart && date < nextWeek)
}

function waitingIsOverdue(task: Task, now: Date): boolean {
  const followUp = task.waitingFor?.nextFollowUp
  if (!followUp) return false
  const parsed = parseLocalDate(followUp)
  if (!parsed) return false
  if (/^\d{4}-\d{2}-\d{2}$/.test(followUp)) {
    return parsed < startOfDay(now)
  }
  return parsed.getTime() <= now.getTime()
}

function latestExternalEvidence(entries: ProgressEntry[]): Map<string, number> {
  const latest = new Map<string, number>()
  for (const entry of entries) {
    if (entry.kind !== 'external-evidence') continue
    const observedAt = parseStrictIsoTimestamp(entry.observedAt)
    if (observedAt === null) continue
    latest.set(entry.taskId, Math.max(latest.get(entry.taskId) ?? Number.NEGATIVE_INFINITY, observedAt))
  }
  return latest
}

function evidenceMatches(
  taskId: string,
  threshold: number | null,
  latestEvidence: Map<string, number>,
  now: Date,
): boolean {
  if (threshold === null) return true
  const observedAt = latestEvidence.get(taskId)
  if (observedAt === undefined) return true
  return now.getTime() - observedAt > threshold * DAY_MS
}

function createGoalResolver(tasks: Task[]): (task: Task) => Task {
  const tasksById = new Map(tasks.map((task) => [task.id, task]))
  const cache = new Map<string, Task>()

  return (task: Task): Task => {
    const cached = cache.get(task.id)
    if (cached) return cached

    const origin = task
    const visited = new Set<string>()
    let current = task
    while (true) {
      if (visited.has(current.id)) {
        current = origin
        break
      }
      visited.add(current.id)
      if (!current.parentId) break
      const parent = tasksById.get(current.parentId)
      if (!parent) break
      current = parent
    }

    cache.set(origin.id, current)
    return current
  }
}

function searchText(task: Task, goal: Task): string {
  return [
    task.title,
    task.nextAction,
    task.waitingFor?.person ?? '',
    goal.title,
    ...task.externalRefs.flatMap((reference) => [
      reference.kind,
      reference.label,
      reference.url ?? '',
      reference.externalId ?? '',
    ]),
  ].join('\n').toLowerCase()
}

export function applyTaskFilter(
  snapshot: WorkspaceSnapshot,
  query: WorkspaceQuery,
  now: Date,
): Task[] {
  const filter = query.filter
  const terms = query.search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const latestEvidence = latestExternalEvidence(snapshot.progressEntries)
  const resolveGoal = createGoalResolver(snapshot.tasks)

  return snapshot.tasks.filter((task) => {
    // Archived and discarded tasks live only in the 归档 view: no search or
    // filter brings them back into the list, the graph or the Gantt view.
    if (task.lifecycle === 'archived' || task.lifecycle === 'discarded') return false
    if (!filter.includeCompleted && task.lifecycle === 'done') return false
    const goal = resolveGoal(task)
    if (filter.templateId !== 'all' && task.templateId !== filter.templateId) return false
    if (filter.goalId !== null && goal.id !== filter.goalId) return false
    if (filter.missingNextAction && task.nextAction.trim()) return false
    if (filter.hasMergeRequest && !task.externalRefs.some((reference) => reference.kind === 'merge-request')) return false
    if (filter.waitingOverdue && !waitingIsOverdue(task, now)) return false
    if (!deadlineMatches(task, filter, now)) return false
    if (!evidenceMatches(task.id, filter.evidenceOlderThanDays, latestEvidence, now)) return false
    if (terms.length > 0) {
      const haystack = searchText(task, goal)
      if (!terms.every((term) => haystack.includes(term))) return false
    }
    return true
  })
}
