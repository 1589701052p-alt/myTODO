import type { Task } from '../../shared/model'

/**
 * What the dependency graph remembers about hiding completed nodes. This is
 * browser-local view state: it never touches the workspace, undo history or
 * exports, and it only ever affects the graph.
 */
export interface GraphHiddenState {
  /** Individually hidden tasks (top-most hidden boxes). */
  hiddenTaskIds: string[]
  /** The toolbar master switch: hide every completed node. */
  hideCompleted: boolean
}

export interface ResolvedGraphHidden {
  /** Recorded ids that still exist and are still done. */
  explicit: Set<string>
  /** Done descendants that sit inside an explicitly hidden box. */
  derived: Set<string>
  /** Everything the graph leaves out with the current state. */
  effective: Set<string>
  /** The state with reopened/deleted records dropped. */
  pruned: GraphHiddenState
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function childrenByParent(tasks: readonly Task[]): Map<string, string[]> {
  const children = new Map<string, string[]>()
  for (const task of tasks) {
    if (!task.parentId) continue
    children.set(task.parentId, [...(children.get(task.parentId) ?? []), task.id])
  }
  return children
}

function taskMap(tasks: readonly Task[]): Map<string, Task> {
  return new Map(tasks.map((task) => [task.id, task]))
}

/**
 * A hidden box takes the done descendants that are drawn inside it: the chain
 * from the box down to them is done all the way. An unfinished task in between
 * becomes its own top-level box, so the done tasks under it stay visible.
 */
function collectDerived(
  byId: ReadonlyMap<string, Task>,
  children: ReadonlyMap<string, string[]>,
  explicit: ReadonlySet<string>,
): Set<string> {
  const derived = new Set<string>()
  for (const rootId of explicit) {
    const pending = [...(children.get(rootId) ?? [])]
    while (pending.length > 0) {
      const taskId = pending.pop()!
      const task = byId.get(taskId)
      if (!task || task.lifecycle !== 'done' || derived.has(taskId) || explicit.has(taskId)) continue
      derived.add(taskId)
      pending.push(...(children.get(taskId) ?? []))
    }
  }
  return derived
}

export function resolveGraphHidden(tasks: readonly Task[], state: GraphHiddenState): ResolvedGraphHidden {
  const byId = taskMap(tasks)
  const explicit = new Set<string>()
  for (const taskId of state.hiddenTaskIds) {
    if (byId.get(taskId)?.lifecycle === 'done') explicit.add(taskId)
  }
  const derived = collectDerived(byId, childrenByParent(tasks), explicit)
  const effective = new Set([...explicit, ...derived])
  if (state.hideCompleted) {
    for (const task of tasks) if (task.lifecycle === 'done') effective.add(task.id)
  }
  return {
    explicit,
    derived,
    effective,
    pruned: { hiddenTaskIds: [...explicit].sort(compareIds), hideCompleted: state.hideCompleted },
  }
}

/**
 * Hide one completed box. Records of the descendants that end up inside the
 * box are dropped: they are hidden with it now, and must come back when the
 * box is unhidden. A done task behind an unfinished intermediate keeps its own
 * record, because the box does not hide it. The master switch is never touched.
 */
export function hideTask(state: GraphHiddenState, tasks: readonly Task[], taskId: string): GraphHiddenState {
  const byId = taskMap(tasks)
  if (byId.get(taskId)?.lifecycle !== 'done') return state
  const inside = collectDerived(byId, childrenByParent(tasks), new Set([taskId]))
  const hiddenTaskIds = state.hiddenTaskIds.filter((id) => id !== taskId && !inside.has(id))
  hiddenTaskIds.push(taskId)
  return { hiddenTaskIds: hiddenTaskIds.sort(compareIds), hideCompleted: state.hideCompleted }
}

/**
 * Undo one individual hide: drop the task's own record, or the record of the
 * nearest hidden box it sits in. A task that is not individually hidden (for
 * example one the master switch hides) leaves the state alone.
 */
export function unhideTask(state: GraphHiddenState, tasks: readonly Task[], taskId: string): GraphHiddenState {
  const byId = taskMap(tasks)
  const { explicit, derived } = resolveGraphHidden(tasks, state)
  let removeId: string | null = null
  if (explicit.has(taskId)) {
    removeId = taskId
  } else if (derived.has(taskId)) {
    const visited = new Set<string>()
    let current = byId.get(taskId)?.parentId ?? null
    while (current && !visited.has(current)) {
      visited.add(current)
      if (explicit.has(current)) {
        removeId = current
        break
      }
      current = byId.get(current)?.parentId ?? null
    }
  }
  if (removeId === null) return state
  return {
    hiddenTaskIds: state.hiddenTaskIds.filter((id) => id !== removeId),
    hideCompleted: state.hideCompleted,
  }
}
