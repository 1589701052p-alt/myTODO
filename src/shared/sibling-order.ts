import type { Dependency, Task } from './model'

/** A sibling that must move down by one slot to make room. */
export interface OrderShift { taskId: string; order: number }

function compareSiblings(left: Task, right: Task): number {
  return left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

function siblingsOf(tasks: readonly Task[], parentId: string, excludeTaskId?: string): Task[] {
  return tasks
    .filter((task) => task.parentId === parentId && task.id !== excludeTaskId)
    .sort(compareSiblings)
}

/**
 * Order for a child that just arrived among its siblings (a new task, or a
 * reopened one): right after the LAST sibling that is not done. Siblings that
 * already sit after that point and would collide move down one slot each,
 * keeping their relative order; the rest are left alone.
 */
export function orderAfterOpenSiblings(
  tasks: readonly Task[],
  parentId: string,
  excludeTaskId?: string,
): { order: number; shifted: OrderShift[] } {
  const siblings = siblingsOf(tasks, parentId, excludeTaskId)
  let lastOpen = -1
  for (let index = 0; index < siblings.length; index += 1) {
    if (siblings[index].lifecycle !== 'done') lastOpen = index
  }
  const order = lastOpen >= 0 ? siblings[lastOpen].order + 1 : 0
  const shifted: OrderShift[] = []
  let cursor = order
  for (const sibling of siblings.slice(lastOpen + 1)) {
    if (sibling.order <= cursor) {
      cursor += 1
      shifted.push({ taskId: sibling.id, order: cursor })
    } else {
      cursor = sibling.order
    }
  }
  return { order, shifted }
}

/** Order for a parallel child that just became done: below every sibling. */
export function orderBelowSiblings(
  tasks: readonly Task[],
  parentId: string,
  excludeTaskId: string,
): number {
  const siblings = siblingsOf(tasks, parentId, excludeTaskId)
  return siblings.reduce((next, sibling) => Math.max(next, sibling.order + 1), 0)
}

/**
 * True when the task has a parent and no human-reported finish-to-start
 * dependency ties it to a sibling: in the dependency graph it is a row of its
 * own, not a link in a sequence chain.
 */
export function isParallelSibling(
  tasks: readonly Task[],
  dependencies: readonly Dependency[],
  taskId: string,
): boolean {
  const task = tasks.find((candidate) => candidate.id === taskId)
  if (!task || task.parentId === null) return false
  const siblingIds = new Set(
    tasks.filter((candidate) => candidate.parentId === task.parentId && candidate.id !== taskId)
      .map((candidate) => candidate.id),
  )
  return !dependencies.some((dependency) =>
    dependency.kind === 'finish-to-start'
    && dependency.source === 'human-report'
    && ((dependency.predecessorId === taskId && siblingIds.has(dependency.successorId))
      || (dependency.successorId === taskId && siblingIds.has(dependency.predecessorId))))
}
