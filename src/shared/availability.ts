import type { WorkspaceSnapshot } from './model'

export type Availability = 'ready' | 'waiting' | 'blocked' | 'inactive'

export interface AvailabilityInfo {
  status: Availability
  reasons: string[]
  blockingDependencyIds: string[]
}

export function getAvailability(snapshot: WorkspaceSnapshot, taskId: string): AvailabilityInfo {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
  if (!task) {
    return { status: 'inactive', reasons: [`Task not found: ${taskId}`], blockingDependencyIds: [] }
  }
  if (task.lifecycle === 'done' || task.lifecycle === 'archived') {
    return {
      status: 'inactive',
      reasons: [`Task is ${task.lifecycle}`],
      blockingDependencyIds: [],
    }
  }

  const blockingDependencies = snapshot.dependencies
    .filter((dependency) => dependency.successorId === taskId
      && dependency.kind === 'finish-to-start'
      && dependency.source === 'human-report')
    .map((dependency) => ({
      dependency,
      predecessor: snapshot.tasks.find((candidate) => candidate.id === dependency.predecessorId),
    }))
    .filter(({ predecessor }) => predecessor?.lifecycle !== 'done')
    .sort((left, right) => compareIds(left.dependency.id, right.dependency.id))

  const reasons = blockingDependencies.map(({ dependency, predecessor }) => {
    if (!predecessor) return `Predecessor ${dependency.predecessorId} is missing; resolve this conflict`
    if (predecessor.lifecycle === 'archived') {
      return `Predecessor ${predecessor.id} is archived but not complete; resolve this conflict`
    }
    return `Predecessor ${predecessor.id} is not complete`
  })
  const blockingDependencyIds = blockingDependencies.map(({ dependency }) => dependency.id)
  const waitingReason = task.waitingFor ? `Waiting for ${task.waitingFor.person}` : null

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
