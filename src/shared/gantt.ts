import type { Dependency, Task, WorkspaceSnapshot } from './model'
import { formatShortDate } from './date-display'

export interface GanttRow {
  task: Task
  durationDays: number
  critical: boolean
}

export interface GanttConflict {
  kind: 'invalid-date' | 'date-order' | 'dependency-order' | 'deadline-overrun'
  taskIds: string[]
  message: string
}

export interface GanttProjection {
  rows: GanttRow[]
  unscheduled: { task: Task; reasons: string[] }[]
  conflicts: GanttConflict[]
  criticalPathTaskIds: string[]
}

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000

interface CalendarDate {
  value: string
  epochDays: number
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareTasks(left: Task, right: Task): number {
  return left.order - right.order || compareIds(left.id, right.id)
}

function parseCalendarDate(value: string): CalendarDate | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const timestamp = Date.parse(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(timestamp)) return null
  const date = new Date(timestamp)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
    return null
  }
  return { value, epochDays: timestamp / DAY_MILLISECONDS }
}

function dependencyKey(predecessorId: string, successorId: string): string {
  return JSON.stringify([predecessorId, successorId])
}

function confirmedDependencies(dependencies: Dependency[]): Dependency[] {
  const seen = new Set<string>()
  return dependencies
    .filter((dependency) => dependency.kind === 'finish-to-start' && dependency.source === 'human-report')
    .filter((dependency) => {
      const key = dependencyKey(dependency.predecessorId, dependency.successorId)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((left, right) => compareIds(left.id, right.id))
}

function findCriticalPath(rows: GanttRow[], dependencies: Dependency[]): Set<string> {
  const rowsById = new Map(rows.map((row) => [row.task.id, row]))
  const successorsById = new Map<string, Set<string>>()
  const indegreeById = new Map<string, number>(rows.map((row) => [row.task.id, 0]))

  for (const dependency of dependencies) {
    if (!rowsById.has(dependency.predecessorId) || !rowsById.has(dependency.successorId)) continue
    const successors = successorsById.get(dependency.predecessorId) ?? new Set<string>()
    if (successors.has(dependency.successorId)) continue
    successors.add(dependency.successorId)
    successorsById.set(dependency.predecessorId, successors)
    indegreeById.set(dependency.successorId, (indegreeById.get(dependency.successorId) ?? 0) + 1)
  }

  const pending = rows.map((row) => row.task.id).filter((taskId) => indegreeById.get(taskId) === 0)
  const topological: string[] = []
  for (let index = 0; index < pending.length; index += 1) {
    const taskId = pending[index]
    if (taskId === undefined) continue
    topological.push(taskId)
    for (const successorId of successorsById.get(taskId) ?? []) {
      const nextIndegree = (indegreeById.get(successorId) ?? 0) - 1
      indegreeById.set(successorId, nextIndegree)
      if (nextIndegree === 0) pending.push(successorId)
    }
  }

  const acyclicIds = new Set(topological)
  const bestThroughStart = new Map<string, number>()
  for (const taskId of topological) {
    const duration = rowsById.get(taskId)?.durationDays ?? 0
    bestThroughStart.set(taskId, Math.max(duration, bestThroughStart.get(taskId) ?? 0))
    for (const successorId of successorsById.get(taskId) ?? []) {
      if (!acyclicIds.has(successorId)) continue
      const candidate = (bestThroughStart.get(taskId) ?? 0) + (rowsById.get(successorId)?.durationDays ?? 0)
      bestThroughStart.set(successorId, Math.max(candidate, bestThroughStart.get(successorId) ?? 0))
    }
  }

  const bestThroughEnd = new Map<string, number>()
  for (let index = topological.length - 1; index >= 0; index -= 1) {
    const taskId = topological[index]
    if (taskId === undefined) continue
    const duration = rowsById.get(taskId)?.durationDays ?? 0
    let longestSuccessor = 0
    for (const successorId of successorsById.get(taskId) ?? []) {
      if (!acyclicIds.has(successorId)) continue
      longestSuccessor = Math.max(longestSuccessor, bestThroughEnd.get(successorId) ?? 0)
    }
    bestThroughEnd.set(taskId, duration + longestSuccessor)
  }

  const longestPath = Math.max(0, ...topological.map((taskId) => bestThroughStart.get(taskId) ?? 0))
  const critical = new Set<string>()
  for (const taskId of topological) {
    const duration = rowsById.get(taskId)?.durationDays ?? 0
    const pathLength = (bestThroughStart.get(taskId) ?? 0) + (bestThroughEnd.get(taskId) ?? 0) - duration
    if (pathLength === longestPath) critical.add(taskId)
  }
  return critical
}

export function buildGantt(snapshot: WorkspaceSnapshot): GanttProjection {
  const rows: GanttRow[] = []
  const unscheduled: GanttProjection['unscheduled'] = []
  const conflicts: GanttConflict[] = []
  const scheduledDates = new Map<string, { start: CalendarDate; end: CalendarDate }>()

  for (const task of snapshot.tasks) {
    const start = task.plannedStart === null ? null : parseCalendarDate(task.plannedStart)
    const end = task.plannedEnd === null ? null : parseCalendarDate(task.plannedEnd)
    const hardDue = task.hardDue === null ? null : parseCalendarDate(task.hardDue)
    const reasons: string[] = []

    if (task.plannedStart === null) {
      reasons.push('缺少计划开始日期')
    } else if (start === null) {
      reasons.push(`计划开始日期无效：${task.plannedStart}`)
      conflicts.push({
        kind: 'invalid-date',
        taskIds: [task.id],
        message: `任务 ${task.id} 的计划开始日期无效：${task.plannedStart}；应为真实的 YYYY-MM-DD 日期`,
      })
    }
    if (task.plannedEnd === null) {
      reasons.push('缺少计划结束日期')
    } else if (end === null) {
      reasons.push(`计划结束日期无效：${task.plannedEnd}`)
      conflicts.push({
        kind: 'invalid-date',
        taskIds: [task.id],
        message: `任务 ${task.id} 的计划结束日期无效：${task.plannedEnd}；应为真实的 YYYY-MM-DD 日期`,
      })
    }
    if (task.hardDue !== null && hardDue === null) {
      conflicts.push({
        kind: 'invalid-date',
        taskIds: [task.id],
        message: `任务 ${task.id} 的截止日期无效：${task.hardDue}；应为真实的 YYYY-MM-DD 日期`,
      })
    }

    if (start !== null && end !== null && start.epochDays > end.epochDays) {
      reasons.push('计划开始日期晚于计划结束日期')
      conflicts.push({
        kind: 'date-order',
        taskIds: [task.id],
        message: `任务 ${task.id} 的计划开始 ${formatShortDate(start.value)} 晚于计划结束 ${formatShortDate(end.value)}`,
      })
    } else if (start !== null && end !== null && reasons.length === 0) {
      scheduledDates.set(task.id, { start, end })
      rows.push({ task, durationDays: end.epochDays - start.epochDays + 1, critical: false })
    }

    if (reasons.length > 0) unscheduled.push({ task, reasons })

    if (start !== null && end !== null && start.epochDays <= end.epochDays && hardDue !== null
      && end.epochDays > hardDue.epochDays) {
      conflicts.push({
        kind: 'deadline-overrun',
        taskIds: [task.id],
        message: `任务 ${task.id} 的计划结束 ${formatShortDate(end.value)} 晚于截止 ${formatShortDate(hardDue.value)}`,
      })
    }
  }

  rows.sort((left, right) => {
    const leftDates = scheduledDates.get(left.task.id)
    const rightDates = scheduledDates.get(right.task.id)
    return (leftDates && rightDates ? leftDates.start.epochDays - rightDates.start.epochDays : 0)
      || (leftDates && rightDates ? leftDates.end.epochDays - rightDates.end.epochDays : 0)
      || compareTasks(left.task, right.task)
  })

  const dependencies = confirmedDependencies(snapshot.dependencies)
  for (const dependency of dependencies) {
    const predecessor = scheduledDates.get(dependency.predecessorId)
    const successor = scheduledDates.get(dependency.successorId)
    if (predecessor === undefined || successor === undefined) continue
    if (successor.start.epochDays <= predecessor.end.epochDays) {
      conflicts.push({
        kind: 'dependency-order',
        taskIds: [dependency.predecessorId, dependency.successorId],
        message: `后续任务 ${dependency.successorId} 的计划开始 ${formatShortDate(successor.start.value)} 未晚于前置任务 ${dependency.predecessorId} 的包含结束日 ${formatShortDate(predecessor.end.value)}`,
      })
    }
  }

  const critical = findCriticalPath(rows, dependencies)
  for (const row of rows) row.critical = critical.has(row.task.id)

  return {
    rows,
    unscheduled,
    conflicts,
    criticalPathTaskIds: rows.filter((row) => row.critical).map((row) => row.task.id),
  }
}
