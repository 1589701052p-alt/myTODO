import type { Task } from '../../shared/model'
import { formatTaskTitle } from './task-display'

/** Ideographic space: a native <option> never collapses it, so levels stay visible. */
const LEVEL = '　'
const BRANCH = '└ '

export interface TaskOption {
  task: Task
  /** 0 for a top-level task, one more for every ancestor. */
  depth: number
  /** Visible option text: indentation by level, then the title. */
  label: string
}

/** The visible text of one option; the accessible name stays the plain title. */
export function taskOptionLabel(title: string, depth: number): string {
  return depth <= 0 ? title : `${LEVEL.repeat(depth)}${BRANCH}${title}`
}

function bySiblingOrder(left: Task, right: Task): number {
  return left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

/**
 * Every task in tree order (a parent before its children, siblings by order)
 * with its level, so a task dropdown shows the hierarchy instead of a flat list.
 *
 * `exclude` removes tasks without flattening their children: a child of an
 * excluded or missing parent keeps its level. Malformed hierarchies (a task
 * that is its own parent, a parent cycle) are listed once and cannot loop.
 */
export function taskOptions(tasks: readonly Task[], exclude?: ReadonlySet<string>): TaskOption[] {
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

  const options: TaskOption[] = []
  const visited = new Set<string>()
  const walk = (task: Task, depth: number): void => {
    if (visited.has(task.id)) return
    visited.add(task.id)
    if (!exclude?.has(task.id)) {
      options.push({ task, depth, label: taskOptionLabel(formatTaskTitle(task), depth) })
    }
    for (const child of children.get(task.id) ?? []) walk(child, depth + 1)
  }
  for (const root of roots) walk(root, 0)
  // A parent cycle has no root; every member still gets listed once.
  for (const task of [...tasks].sort(bySiblingOrder)) walk(task, 0)
  return options
}
