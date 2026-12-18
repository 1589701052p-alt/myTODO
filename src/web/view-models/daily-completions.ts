import type { ChangeSet, EntityChange } from '../../shared/commands'
import type { Task } from '../../shared/model'
import { ancestorTasks, levelLabel } from './task-level'

// The level helpers live in task-level.ts; re-exported so existing imports stay valid.
export { ancestorPath, levelLabel, taskLevel } from './task-level'

/** One completed task on a day: its level (1 = no parent), its ancestors' titles, and when it was completed. */
export interface DailyCompletionTask {
  task: Task
  level: number
  /** Ancestor titles from the top-most known parent down to the direct parent. */
  path: string[]
  completedAt: string
}

/** `level: 5` stands for 五级及以上. */
export interface DailyCompletionLevel {
  level: number
  count: number
}

export interface DailyCompletionDay {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string
  tasks: DailyCompletionTask[]
  total: number
  /** Only levels that have completions, ascending. */
  levels: DailyCompletionLevel[]
}

export const FOLDED_LEVEL = 5

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * A record is effective unless an effective whole-undo kills it (a whole undo
 * of an undo is a redo, so it kills the undo instead). Same chain rule as the
 * 修改历史 panel: newest first, and a killed record kills nothing.
 */
export function effectiveChangeSets(changeSets: readonly ChangeSet[]): ChangeSet[] {
  const newestFirst = [...changeSets].sort((left, right) => right.workspaceRevision - left.workspaceRevision)
  const killed = new Set<string>()
  for (const changeSet of newestFirst) {
    if (typeof changeSet.undoOf !== 'string' || killed.has(changeSet.id)) continue
    if (changeSet.undoOperationIndex === undefined) killed.add(changeSet.undoOf)
  }
  return changeSets.filter((changeSet) => !killed.has(changeSet.id))
}

function lifecycleOf(entity: EntityChange['before'] | EntityChange['after']): string | null {
  if (!entity || typeof entity !== 'object' || !('lifecycle' in entity)) return null
  return (entity as Task).lifecycle
}

/**
 * When each task that is done NOW last became done: the newest effective
 * lifecycle transition of that task. Later edits (title, order, parent) do not
 * move it. A task with no such record (imported data) falls back to `updatedAt`.
 */
export function completionTimes(tasks: readonly Task[], changeSets: readonly ChangeSet[]): Map<string, string> {
  const done = tasks.filter((task) => task.lifecycle === 'done')
  const times = new Map<string, string>()
  const remaining = new Set(done.map((task) => task.id))
  const newestFirst = effectiveChangeSets(changeSets)
    .sort((left, right) => right.workspaceRevision - left.workspaceRevision)
  for (const changeSet of newestFirst) {
    if (remaining.size === 0) break
    for (const change of changeSet.changes) {
      if (change.entityType !== 'task' || !remaining.has(change.entityId)) continue
      // Creating, deleting or restoring a task is not a lifecycle change: a task
      // whose delete was undone keeps the day it was completed on.
      if (change.before === null || change.after === null) continue
      const before = lifecycleOf(change.before)
      const after = lifecycleOf(change.after)
      if (before === after) continue
      remaining.delete(change.entityId)
      if (after === 'done') times.set(change.entityId, changeSet.createdAt)
    }
  }
  for (const task of done) {
    if (!times.has(task.id)) times.set(task.id, task.updatedAt)
  }
  return times
}

function compareChains(left: readonly string[], right: readonly string[], byId: ReadonlyMap<string, Task>): number {
  const shared = Math.min(left.length, right.length)
  for (let index = 0; index < shared; index += 1) {
    const leftTask = byId.get(left[index])
    const rightTask = byId.get(right[index])
    if (!leftTask || !rightTask) return compareIds(left[index], right[index])
    if (leftTask.order !== rightTask.order) return leftTask.order - rightTask.order
    const byIdOrder = compareIds(left[index], right[index])
    if (byIdOrder !== 0) return byIdOrder
  }
  return left.length - right.length
}

/** Days with completions, newest first; within a day, tree order (children right under their parent). */
export function buildDailyCompletions(tasks: readonly Task[], changeSets: readonly ChangeSet[]): DailyCompletionDay[] {
  const times = completionTimes(tasks, changeSets)
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const groups = new Map<string, Array<{ entry: DailyCompletionTask; chain: string[] }>>()

  for (const task of tasks) {
    if (task.lifecycle !== 'done') continue
    const completedAt = times.get(task.id) ?? task.updatedAt
    const completed = new Date(completedAt)
    if (Number.isNaN(completed.getTime())) continue
    const chain = ancestorTasks(tasks, task.id)
    const date = localDateKey(completed)
    const entry: DailyCompletionTask = {
      task,
      level: chain.length + 1,
      path: chain.map((ancestor) => ancestor.title),
      completedAt,
    }
    const group = groups.get(date)
    if (group) group.push({ entry, chain: [...chain.map((ancestor) => ancestor.id), task.id] })
    else groups.set(date, [{ entry, chain: [...chain.map((ancestor) => ancestor.id), task.id] }])
  }

  return [...groups.entries()]
    .map(([date, items]) => {
      items.sort((left, right) => compareChains(left.chain, right.chain, byId))
      const counts = new Map<number, number>()
      for (const { entry } of items) {
        const bucket = Math.min(entry.level, FOLDED_LEVEL)
        counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
      }
      return {
        date,
        tasks: items.map((item) => item.entry),
        total: items.length,
        levels: [...counts.entries()]
          .sort((left, right) => left[0] - right[0])
          .map(([level, count]) => ({ level, count })),
      }
    })
    .sort((left, right) => (left.date < right.date ? 1 : left.date > right.date ? -1 : 0))
}

export interface DailySummary {
  /** The window's local dates, oldest first, ending today. */
  dates: string[]
  counts: number[]
  total: number
  levels: DailyCompletionLevel[]
}

export function summarizeRecentDays(
  days: readonly DailyCompletionDay[],
  today: Date,
  windowDays = 14,
): DailySummary {
  const byDate = new Map(days.map((day) => [day.date, day]))
  const dates: string[] = []
  const counts: number[] = []
  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const key = localDateKey(new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset))
    dates.push(key)
    counts.push(byDate.get(key)?.total ?? 0)
  }
  const levelCounts = new Map<number, number>()
  for (const date of dates) {
    for (const { level, count } of byDate.get(date)?.levels ?? []) {
      levelCounts.set(level, (levelCounts.get(level) ?? 0) + count)
    }
  }
  return {
    dates,
    counts,
    total: counts.reduce((sum, count) => sum + count, 0),
    levels: [...levelCounts.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([level, count]) => ({ level, count })),
  }
}

/** Chip label for a level bucket: the folded bucket says 五级及以上. */
export function levelBucketLabel(level: number): string {
  return level >= FOLDED_LEVEL ? `${levelLabel(FOLDED_LEVEL)}及以上` : levelLabel(level)
}
