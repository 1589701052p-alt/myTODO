import { isClosedLifecycle, type ClosedLifecycle, type Task, type WorkspaceSnapshot } from './model'

export type Availability = 'ready' | 'waiting' | 'blocked' | 'inactive'

export interface AvailabilityInfo {
  status: Availability
  reasons: string[]
  blockingDependencyIds: string[]
}

const closedLifecycleReason: Record<ClosedLifecycle, string> = {
  done: '任务已完成',
  archived: '任务已归档',
  discarded: '任务已废弃',
}

export function getAvailability(snapshot: WorkspaceSnapshot, taskId: string): AvailabilityInfo {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
  if (!task) {
    return { status: 'inactive', reasons: [`未找到任务：${taskId}`], blockingDependencyIds: [] }
  }
  if (isClosedLifecycle(task.lifecycle)) {
    return {
      status: 'inactive',
      reasons: [closedLifecycleReason[task.lifecycle]],
      blockingDependencyIds: [],
    }
  }

  const dependencyTargets = new Set<string>()
  let current: Task | undefined = task
  while (current?.parentId && !dependencyTargets.has(current.id)) {
    dependencyTargets.add(current.id)
    current = snapshot.tasks.find((candidate) => candidate.id === current?.parentId)
  }
  if (current && !dependencyTargets.has(current.id)) dependencyTargets.add(current.id)

  const blockingDependencies = snapshot.dependencies
    .filter((dependency) => dependencyTargets.has(dependency.successorId)
      && dependency.kind === 'finish-to-start'
      && dependency.source === 'human-report')
    .map((dependency) => ({
      dependency,
      predecessor: snapshot.tasks.find((candidate) => candidate.id === dependency.predecessorId),
    }))
    .filter(({ predecessor }) => predecessor?.lifecycle !== 'done')
    .sort((left, right) => compareIds(left.dependency.id, right.dependency.id))

  const reasons = blockingDependencies.map(({ dependency, predecessor }) => {
    if (!predecessor) return `前置任务 ${dependency.predecessorId} 缺失，请解决此冲突`
    if (predecessor.lifecycle === 'archived') {
      return `前置任务 ${predecessor.id} 已归档但未完成，请解决此冲突`
    }
    if (predecessor.lifecycle === 'discarded') {
      return `前置任务 ${predecessor.id} 已废弃但未完成，请解决此冲突`
    }
    return `前置任务 ${predecessor.id} 尚未完成`
  })
  const blockingDependencyIds = blockingDependencies.map(({ dependency }) => dependency.id)
  const waitingReason = task.waitingFor ? `等待 ${task.waitingFor.person}` : null

  if (blockingDependencyIds.length > 0) {
    return {
      status: 'blocked',
      reasons: waitingReason ? [...reasons, waitingReason] : reasons,
      blockingDependencyIds,
    }
  }
  if (waitingReason) {
    return { status: 'waiting', reasons: [waitingReason], blockingDependencyIds: [] }
  }
  return { status: 'ready', reasons: [], blockingDependencyIds: [] }
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
