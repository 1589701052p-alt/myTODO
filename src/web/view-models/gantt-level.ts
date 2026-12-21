import { isClosedLifecycle, type WorkspaceSnapshot } from '../../shared/model'
import { taskLevel } from './task-level'

/**
 * Levels (一级 = 1, 二级 = 2, …) that have at least one displayable task,
 * ascending. Levels are measured on the full snapshot, so a task whose parent
 * is filtered out keeps its level.
 */
export function ganttLevels(
  snapshot: WorkspaceSnapshot,
  visibleTaskIds?: ReadonlySet<string>,
): number[] {
  const levels = new Set<number>()
  for (const task of snapshot.tasks) {
    if (visibleTaskIds !== undefined && !visibleTaskIds.has(task.id)) continue
    // A finished task is not charted; its open children keep their own level.
    if (isClosedLifecycle(task.lifecycle)) continue
    levels.add(taskLevel(snapshot.tasks, task.id))
  }
  return [...levels].sort((left, right) => left - right)
}

/**
 * One chart = one level: only that level's displayable tasks and the
 * dependencies whose two ends are both in it. Cross-level links are not drawn.
 */
export function scopeSnapshotToLevel(
  snapshot: WorkspaceSnapshot,
  level: number,
  visibleTaskIds?: ReadonlySet<string>,
): WorkspaceSnapshot {
  const tasks = snapshot.tasks.filter((task) => (
    (visibleTaskIds === undefined || visibleTaskIds.has(task.id))
    && !isClosedLifecycle(task.lifecycle)
    && taskLevel(snapshot.tasks, task.id) === level
  ))
  const ids = new Set(tasks.map((task) => task.id))
  return {
    ...snapshot,
    tasks,
    dependencies: snapshot.dependencies.filter((dependency) => (
      ids.has(dependency.predecessorId) && ids.has(dependency.successorId)
    )),
  }
}
