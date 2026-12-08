import { isClosedLifecycle, type ClosedLifecycle, type Task, type WorkspaceSnapshot } from './model'
import { getWorkflow } from './workflows'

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

function currentStage(predecessor: Task) {
  return getWorkflow(predecessor.templateId)?.stages.find((stage) => stage.id === predecessor.stageId)
}

/**
 * The one source of truth for inherited blocking: a task's dependency targets
 * are itself PLUS its whole ancestor chain. A confirmed finish-to-start edge on
 * a parent/grandparent therefore blocks every descendant too. Both
 * getAvailability and buildAgenda consume this exact walk; never duplicate it.
 * The visited check keeps a malformed parent cycle finite.
 */
export function getDependencyTargetIds(
  snapshot: WorkspaceSnapshot,
  task: Task,
): ReadonlySet<string> {
  const dependencyTargets = new Set<string>()
  let current: Task | undefined = task
  while (current?.parentId && !dependencyTargets.has(current.id)) {
    dependencyTargets.add(current.id)
    current = snapshot.tasks.find((candidate) => candidate.id === current?.parentId)
  }
  if (current && !dependencyTargets.has(current.id)) dependencyTargets.add(current.id)
  return dependencyTargets
}

/**
 * One source of truth for the predecessor handoff: done tasks and tasks at the
 * owner-completion (acceptance) gate no longer block downstream work. Criteria
 * satisfaction belongs to task.complete only; missing, archived and discarded
 * predecessors stay explicit conflicts.
 */
export function predecessorUnblocks(predecessor: Task | undefined): boolean {
  if (!predecessor) return false
  if (predecessor.lifecycle === 'done') return true
  if (isClosedLifecycle(predecessor.lifecycle)) return false
  return currentStage(predecessor)?.requiresOwnerCompletion === true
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

  const dependencyTargets = getDependencyTargetIds(snapshot, task)

  const blockingDependencies = snapshot.dependencies
    .filter((dependency) => dependencyTargets.has(dependency.successorId)
      && dependency.kind === 'finish-to-start'
      && dependency.source === 'human-report')
    .map((dependency) => ({
      dependency,
      predecessor: snapshot.tasks.find((candidate) => candidate.id === dependency.predecessorId),
    }))
    .filter(({ predecessor }) => !predecessorUnblocks(predecessor))
    .sort((left, right) => compareIds(left.dependency.id, right.dependency.id))

  const reasons = blockingDependencies.map(({ dependency, predecessor }) => {
    if (!predecessor) return `前置任务 ${dependency.predecessorId} 缺失，请解决此冲突`
    if (predecessor.lifecycle === 'archived') {
      return `前置任务 ${predecessor.id} 已归档但未完成，请解决此冲突`
    }
    if (predecessor.lifecycle === 'discarded') {
      return `前置任务 ${predecessor.id} 已废弃但未完成，请解决此冲突`
    }
    const stageLabel = currentStage(predecessor)?.label
    return stageLabel
      ? `前置任务 ${predecessor.id} 尚未完成（当前：${stageLabel}）`
      : `前置任务 ${predecessor.id} 尚未完成`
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
