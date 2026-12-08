import type { Task, WorkspaceSnapshot } from './model'

/**
 * The one source of truth for inherited blocking: a task's dependency targets
 * are itself PLUS its whole ancestor chain. A confirmed finish-to-start edge on
 * a parent/grandparent therefore blocks every descendant too. BOTH
 * getAvailability (availability.ts) and buildAgenda (agenda.ts) import this
 * binding; never duplicate the walk. The visited check keeps a malformed
 * parent cycle finite.
 *
 * `tasksById` is an optional first-match index (buildAgenda already builds one).
 * With no index the original `snapshot.tasks.find` walk is used, so
 * getAvailability's legal path stays byte-identical.
 */
export function getDependencyTargetIds(
  snapshot: WorkspaceSnapshot,
  task: Task,
  tasksById?: ReadonlyMap<string, Task>,
): ReadonlySet<string> {
  const parentOf = (parentId: string): Task | undefined => tasksById
    ? tasksById.get(parentId)
    : snapshot.tasks.find((candidate) => candidate.id === parentId)
  const dependencyTargets = new Set<string>()
  let current: Task | undefined = task
  while (current?.parentId && !dependencyTargets.has(current.id)) {
    dependencyTargets.add(current.id)
    current = parentOf(current.parentId)
  }
  if (current && !dependencyTargets.has(current.id)) dependencyTargets.add(current.id)
  return dependencyTargets
}
