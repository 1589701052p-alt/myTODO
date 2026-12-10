import type { Dependency, Task } from '../shared/model'

export class ValidationError extends Error {
  constructor(message: string, readonly issues: unknown[] = []) {
    super(message)
    this.name = 'ValidationError'
  }
}

function taskTitle(tasks: Task[], taskId: string): string {
  return tasks.find((task) => task.id === taskId)?.title.trim() || taskId
}

type CycleCopy = (cycleTitles: string[]) => string

const commandDependencyCycleCopy: CycleCopy = (cycle) =>
  `依赖会形成循环：${cycle.join(' → ')}。请移除其中一条关系后重试。`

/** Undo lands on an INTERMEDIATE state: its copy must tell the user how to get out. */
export const undoDependencyCycleCopy: CycleCopy = (cycle) =>
  `撤销后依赖关系会形成循环：${cycle.join(' → ')}。请先移除其中一条关系再撤销。`

/**
 * The command path's DFS (dependency.add) and the post-inverse undo check share
 * this single implementation; `copy` only changes the diagnosis wording.
 */
export function assertAcyclicDependencies(
  dependencies: Dependency[],
  tasks: Task[],
  copy: CycleCopy = commandDependencyCycleCopy,
): void {
  const taskLabel = (taskId: string) => taskTitle(tasks, taskId)
  const successors = new Map<string, string[]>()
  for (const dependency of dependencies) {
    if (dependency.kind === 'related') continue
    const taskSuccessors = successors.get(dependency.predecessorId) ?? []
    taskSuccessors.push(dependency.successorId)
    successors.set(dependency.predecessorId, taskSuccessors)
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()
  const path: string[] = []
  const visit = (taskId: string): void => {
    if (visiting.has(taskId)) {
      const start = path.indexOf(taskId)
      const cycle = [...path.slice(Math.max(0, start)), taskId]
      throw new ValidationError(copy(cycle.map(taskLabel)))
    }
    if (visited.has(taskId)) return
    visiting.add(taskId)
    path.push(taskId)
    for (const successorId of successors.get(taskId) ?? []) visit(successorId)
    path.pop()
    visiting.delete(taskId)
    visited.add(taskId)
  }
  for (const taskId of successors.keys()) visit(taskId)
}

/** Mirrors moveTask's ancestor walk: no task may be its own ancestor. */
export function assertAcyclicTaskHierarchy(tasks: Task[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  for (const task of tasks) {
    const path: string[] = []
    const visited = new Set<string>()
    let ancestorId: string | null = task.id
    while (ancestorId !== null) {
      if (visited.has(ancestorId)) {
        const start = path.indexOf(ancestorId)
        const cycle = [...path.slice(Math.max(0, start)), ancestorId]
        const labels = cycle.map((taskId) => taskTitle(tasks, taskId)).join(' → ')
        throw new ValidationError(`撤销后任务层级会形成循环：${labels}。请先调整层级再撤销。`)
      }
      visited.add(ancestorId)
      path.push(ancestorId)
      // Missing parents are already rejected as dangling references by undo.ts.
      ancestorId = byId.get(ancestorId)?.parentId ?? null
    }
  }
}

/** Mirrors dependency.add's duplicate rule; `related` links are symmetric. */
export function assertNoDuplicateDependencies(dependencies: Dependency[], tasks: Task[]): void {
  const seen = new Map<string, Dependency>()
  for (const dependency of dependencies) {
    const pair = dependency.kind === 'related'
      ? [dependency.predecessorId, dependency.successorId].sort().join('\0')
      : `${dependency.predecessorId}\0${dependency.successorId}`
    const key = `${dependency.kind}\0${pair}`
    if (seen.has(key)) {
      const labels = `「${taskTitle(tasks, dependency.successorId)}」依赖于「${taskTitle(tasks, dependency.predecessorId)}」`
      throw new ValidationError(`撤销后会出现重复的依赖关系：${labels}。请先移除重复关系再撤销。`)
    }
    seen.set(key, dependency)
  }
}
