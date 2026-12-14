import type { Task } from '../../shared/model'
import { formatTaskTitle } from './task-display'

export interface TaskMenuOption {
  id: string
  title: string
  /** Why the task cannot be chosen (closed lifecycle, conflict); '' when it can. */
  reason: string
  children: TaskMenuOption[]
}

export interface TaskMenuTreeOptions {
  /** Tasks that are not offered; their children move up one level so they stay reachable. */
  exclude?: ReadonlySet<string>
  /** Why a task cannot be chosen; '' or undefined keeps it selectable. */
  reason?: (task: Task) => string
}

function bySiblingOrder(left: Task, right: Task): number {
  return left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

/**
 * The task tree as nested menu options: each level is the children of one task.
 *
 * A cascading menu shows only the top level until an option is hovered, so the
 * shape here is what the menu expands level by level. Excluded tasks drop out
 * and their children move up one level. Malformed hierarchies (a task that is
 * its own parent, a parent cycle) list every task once and cannot loop.
 */
export function taskMenuTree(tasks: readonly Task[], options: TaskMenuTreeOptions = {}): TaskMenuOption[] {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const children = new Map<string, Task[]>()
  const roots: Task[] = []
  for (const task of tasks) {
    if (task.parentId !== null && task.parentId !== task.id && byId.has(task.parentId)) {
      const siblings = children.get(task.parentId) ?? []
      siblings.push(task)
      children.set(task.parentId, siblings)
    } else {
      roots.push(task)
    }
  }
  for (const siblings of children.values()) siblings.sort(bySiblingOrder)
  roots.sort(bySiblingOrder)

  const visited = new Set<string>()
  const collect = (task: Task): TaskMenuOption[] => {
    if (visited.has(task.id)) return []
    visited.add(task.id)
    const descendants: TaskMenuOption[] = []
    for (const child of children.get(task.id) ?? []) descendants.push(...collect(child))
    if (options.exclude?.has(task.id)) return descendants
    return [{
      id: task.id,
      title: formatTaskTitle(task),
      reason: options.reason?.(task) ?? '',
      children: descendants,
    }]
  }

  const tree: TaskMenuOption[] = []
  for (const root of roots) tree.push(...collect(root))
  // A parent cycle has no root; every member still gets listed once.
  for (const task of [...tasks].sort(bySiblingOrder)) tree.push(...collect(task))
  return tree
}
