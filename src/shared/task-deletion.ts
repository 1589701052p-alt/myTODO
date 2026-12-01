import type { Dependency, ProgressEntry, Task, WorkspaceSnapshot } from './model'

export interface TaskDeletionImpact {
  rootTaskId: string
  tasks: Task[]
  dependencies: Dependency[]
  progressEntries: ProgressEntry[]
  originTasksToDetach: Task[]
}

function uniqueById<T extends { id: string }>(
  entities: readonly T[],
  isIncluded: (entity: T) => boolean,
): T[] {
  // First included occurrence per ID wins, in snapshot order.
  const seen = new Set<string>()
  return entities.filter((entity) => {
    if (seen.has(entity.id) || !isIncluded(entity)) return false
    seen.add(entity.id)
    return true
  })
}

export function getTaskDeletionImpact(
  snapshot: WorkspaceSnapshot,
  rootTaskId: string,
): TaskDeletionImpact | null {
  if (!snapshot.tasks.some((task) => task.id === rootTaskId)) return null

  const childrenByParent = new Map<string, Task[]>()
  for (const task of snapshot.tasks) {
    if (task.parentId === null) continue
    const children = childrenByParent.get(task.parentId) ?? []
    children.push(task)
    childrenByParent.set(task.parentId, children)
  }

  const visited = new Set<string>()
  const pending = [rootTaskId]
  while (pending.length > 0) {
    const taskId = pending.pop()
    if (taskId === undefined || visited.has(taskId)) continue
    visited.add(taskId)
    for (const child of childrenByParent.get(taskId) ?? []) {
      if (!visited.has(child.id)) pending.push(child.id)
    }
  }

  return {
    rootTaskId,
    tasks: uniqueById(snapshot.tasks, (task) => visited.has(task.id)),
    dependencies: uniqueById(
      snapshot.dependencies,
      (dependency) => visited.has(dependency.predecessorId)
        || visited.has(dependency.successorId),
    ),
    progressEntries: uniqueById(
      snapshot.progressEntries,
      (entry) => visited.has(entry.taskId),
    ),
    originTasksToDetach: uniqueById(
      snapshot.tasks,
      (task) => !visited.has(task.id)
        && task.originTaskId !== null
        && visited.has(task.originTaskId),
    ),
  }
}
