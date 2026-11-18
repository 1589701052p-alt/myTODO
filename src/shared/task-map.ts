import type { Dependency, Task, WorkspaceSnapshot } from './model'

export type TaskMapBadge =
  | 'missing-outcome'
  | 'missing-next-action'
  | 'missing-required-criteria'
  | 'detached-origin'

export interface TaskMapNode {
  task: Task
  children: TaskMapNode[]
  confirmedDependencyIds: string[]
  suggestedDependencyIds: string[]
  badges: TaskMapBadge[]
}

function compareTasks(left: Task, right: Task): number {
  return left.order - right.order
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function getBadges(task: Task): TaskMapBadge[] {
  const badges: TaskMapBadge[] = []
  if (!task.outcome.trim()) badges.push('missing-outcome')
  if (!task.nextAction.trim()) badges.push('missing-next-action')
  if (!task.criteria.some((criterion) => criterion.required)) {
    badges.push('missing-required-criteria')
  }
  if (task.originTaskId !== null && task.parentId === null) badges.push('detached-origin')
  return badges
}

function dependencyIds(
  dependencies: Dependency[],
  taskId: string,
  source: Dependency['source'],
): string[] {
  return Array.from(new Set(dependencies
    .filter((dependency) => dependency.successorId === taskId
      && dependency.kind === 'finish-to-start'
      && dependency.source === source)
    .map((dependency) => dependency.predecessorId)))
    .sort(compareIds)
}

export function getTaskMap(snapshot: WorkspaceSnapshot): TaskMapNode[] {
  const tasksById = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const childrenByParent = new Map<string, Task[]>()
  for (const task of snapshot.tasks) {
    if (task.parentId === null || !tasksById.has(task.parentId)) continue
    const siblings = childrenByParent.get(task.parentId) ?? []
    siblings.push(task)
    childrenByParent.set(task.parentId, siblings)
  }
  for (const siblings of childrenByParent.values()) siblings.sort(compareTasks)

  const projected = new Set<string>()
  const buildNode = (task: Task): TaskMapNode | null => {
    if (projected.has(task.id)) return null
    projected.add(task.id)
    return {
      task: structuredClone(task),
      children: (childrenByParent.get(task.id) ?? [])
        .map(buildNode)
        .filter((node): node is TaskMapNode => node !== null),
      confirmedDependencyIds: dependencyIds(snapshot.dependencies, task.id, 'human-report'),
      suggestedDependencyIds: dependencyIds(snapshot.dependencies, task.id, 'ai-suggested'),
      badges: getBadges(task),
    }
  }
  const buildNodes = (tasks: Task[]): TaskMapNode[] => tasks
    .slice()
    .sort(compareTasks)
    .map(buildNode)
    .filter((node): node is TaskMapNode => node !== null)

  const roots = snapshot.tasks.filter((task) => task.parentId === null
    || !tasksById.has(task.parentId))
  const nodes = buildNodes(roots)
  if (projected.size < snapshot.tasks.length) nodes.push(...buildNodes(snapshot.tasks))
  return nodes
}
