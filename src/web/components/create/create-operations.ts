import type { Operation } from '../../../shared/commands'
import type { Dependency, WorkflowId, WorkspaceSnapshot } from '../../../shared/model'
import { appendStepsCreatesWaitCycle } from '../../view-models/relation-candidates'

export type GuidedRelationCreation = 'child' | 'predecessor' | 'successor' | 'related'

export interface GuidedCreateStep {
  id: string
  title: string
}

export interface GuidedCreateRelations {
  parentId: string | null
  dependsOnIds: string[]
  successorIds: string[]
  relatedIds: string[]
}

export interface GuidedCreateInput {
  title: string
  notes: string
  templateId: WorkflowId
  steps: GuidedCreateStep[]
  sequential: boolean
  relations: GuidedCreateRelations
}

export interface GuidedCreateResult {
  rootTaskId: string
  hasChildren: boolean
}

export function buildGuidedCreateOperations(
  input: GuidedCreateInput,
  createId: () => string,
): { operations: Operation[]; result: GuidedCreateResult } {
  const title = input.title.trim()
  if (!title) throw new Error('请输入要完成的事情')
  const steps = input.steps.map((step, index) => {
    const stepTitle = step.title.trim()
    if (!stepTitle) throw new Error(`第 ${index + 1} 步需要填写内容`)
    return { ...step, title: stepTitle }
  })
  const rootTaskId = createId()
  const operations: Operation[] = [{
    type: 'task.create',
    input: {
      id: rootTaskId,
      title,
      description: input.notes.trim(),
      nextAction: steps.length > 0 ? '' : title,
      templateId: input.templateId,
      parentId: input.relations.parentId,
    },
  }]

  for (const step of steps) {
    operations.push({
      type: 'task.create',
      input: {
        id: step.id,
        title: step.title,
        nextAction: step.title,
        templateId: input.templateId,
        parentId: rootTaskId,
      },
    })
  }
  if (input.sequential) {
    for (let index = 1; index < steps.length; index += 1) {
      operations.push({
        type: 'dependency.add',
        predecessorId: steps[index - 1].id,
        successorId: steps[index].id,
        kind: 'finish-to-start',
        role: 'sequence',
        source: 'human-report',
      })
    }
  }

  for (const predecessorId of new Set(input.relations.dependsOnIds)) {
    operations.push({
      type: 'dependency.add', predecessorId, successorId: rootTaskId,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    })
  }
  for (const successorId of new Set(input.relations.successorIds)) {
    operations.push({
      type: 'dependency.add', predecessorId: rootTaskId, successorId,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    })
  }
  for (const successorId of new Set(input.relations.relatedIds)) {
    operations.push({
      type: 'dependency.add', predecessorId: rootTaskId, successorId,
      kind: 'related', role: 'manual', source: 'human-report',
    })
  }

  return { operations, result: { rootTaskId, hasChildren: steps.length > 0 } }
}

export function buildAppendGuidedStepsOperations(
  snapshot: WorkspaceSnapshot,
  parentId: string,
  input: GuidedCreateInput,
  createId: () => string,
): { operations: Operation[]; result: GuidedCreateResult } {
  const parent = snapshot.tasks.find((task) => task.id === parentId)
  if (!parent) throw new Error('上级任务已不存在，请刷新后重试')
  const firstTitle = input.title.trim()
  if (!firstTitle) throw new Error('请输入要追加的步骤')
  const additionalSteps = input.steps.map((step, index) => {
    const title = step.title.trim()
    if (!title) throw new Error(`第 ${index + 2} 个新步骤需要填写内容`)
    return { id: step.id, title }
  })
  const firstStep = { id: createId(), title: firstTitle }
  const newSteps = [firstStep, ...additionalSteps]
  const operations: Operation[] = newSteps.map((step, index) => ({
    type: 'task.create',
    input: {
      id: step.id,
      title: step.title,
      description: index === 0 ? input.notes.trim() : '',
      nextAction: step.title,
      templateId: parent.templateId,
      parentId,
    },
  }))

  if (input.sequential) {
    const newStepIds = newSteps.map((step) => step.id)
    const oldChildren = snapshot.tasks
      .filter((task) => task.parentId === parentId)
      .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    const siblingsById = new Map(oldChildren.map((task) => [task.id, task]))
    // Only blocking out-edges to siblings that can still be tails define order.
    // A closed successor is skipped as a tail, so it must not strand its
    // predecessor; a non-blocking ai-suggested edge never defines order.
    // A done successor still disqualifies its predecessor.
    const tails = oldChildren.filter((task) => (task.lifecycle !== 'archived' && task.lifecycle !== 'discarded')
      && !snapshot.dependencies.some((dependency) => {
        if (dependency.kind !== 'finish-to-start' || dependency.source !== 'human-report'
          || dependency.predecessorId !== task.id) return false
        const successor = siblingsById.get(dependency.successorId)
        return successor !== undefined && successor.lifecycle !== 'archived' && successor.lifecycle !== 'discarded'
      }))
    // The shared precedence rule decides which tails can be chained. A tail
    // that would close a wait-for cycle is skipped (like an archived tail); the
    // other tails keep their edges, and the whole batch is checked once more.
    const tailsToChain: string[] = []
    for (const tail of tails) {
      if (appendStepsCreatesWaitCycle(snapshot, parentId, newStepIds, [...tailsToChain, tail.id])) continue
      tailsToChain.push(tail.id)
    }
    if (appendStepsCreatesWaitCycle(snapshot, parentId, newStepIds, tailsToChain)) {
      throw new Error('新增步骤会与现有依赖形成循环，请先调整相关关系。')
    }
    for (const tailId of tailsToChain) {
      operations.push({
        type: 'dependency.add', predecessorId: tailId, successorId: newSteps[0].id,
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      })
    }
    for (let index = 1; index < newSteps.length; index += 1) {
      operations.push({
        type: 'dependency.add', predecessorId: newSteps[index - 1].id, successorId: newSteps[index].id,
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      })
    }
  }
  return { operations, result: { rootTaskId: firstStep.id, hasChildren: false } }
}

function dependencyPair(predecessorId: string, successorId: string): string {
  return `${predecessorId}\0${successorId}`
}

/** The command path's explicit-cycle check (src/server/invariants.ts), local to the client. */
function hasExplicitDependencyCycle(dependencies: readonly Dependency[]): boolean {
  const successors = new Map<string, string[]>()
  for (const dependency of dependencies) {
    if (dependency.kind === 'related') continue
    successors.set(dependency.predecessorId, [...(successors.get(dependency.predecessorId) ?? []), dependency.successorId])
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (taskId: string): boolean => {
    if (visiting.has(taskId)) return true
    if (visited.has(taskId)) return false
    visiting.add(taskId)
    for (const successorId of successors.get(taskId) ?? []) if (visit(successorId)) return true
    visiting.delete(taskId)
    visited.add(taskId)
    return false
  }
  for (const taskId of successors.keys()) if (visit(taskId)) return true
  return false
}

/**
 * Replays a reorder's dependency.remove / dependency.add operations (in order)
 * on a copy of the dependency list with the server's rules: no duplicate
 * same-kind pair (`related` is symmetric), no self link and no explicit cycle.
 * A rejected operation would fail the whole batch, so display order alone wins.
 */
function reorderBatchIsRejected(operations: readonly Operation[], dependencies: readonly Dependency[]): boolean {
  const draft = dependencies.map((dependency) => ({ ...dependency }))
  for (const operation of operations) {
    if (operation.type === 'dependency.remove') {
      const index = draft.findIndex((dependency) => dependency.id === operation.dependencyId)
      if (index < 0) return true
      draft.splice(index, 1)
      continue
    }
    if (operation.type !== 'dependency.add') continue
    const kind = operation.kind ?? 'finish-to-start'
    if (operation.predecessorId === operation.successorId) return true
    const duplicate = draft.some((dependency) => {
      if (dependency.kind !== kind) return false
      if (kind === 'related') {
        return (dependency.predecessorId === operation.predecessorId && dependency.successorId === operation.successorId)
          || (dependency.predecessorId === operation.successorId && dependency.successorId === operation.predecessorId)
      }
      return dependency.predecessorId === operation.predecessorId
        && dependency.successorId === operation.successorId
    })
    if (duplicate) return true
    draft.push({
      id: `\0reorder-${draft.length}`,
      predecessorId: operation.predecessorId,
      successorId: operation.successorId,
      kind,
      ...(operation.role ? { role: operation.role } : {}),
      source: operation.source,
      revision: 0,
    })
    if (hasExplicitDependencyCycle(draft)) return true
  }
  return false
}

export function buildSequenceReorderOperations(
  snapshot: WorkspaceSnapshot,
  parentId: string,
  orderedChildIds: string[],
): Operation[] {
  const children = snapshot.tasks.filter((task) => task.parentId === parentId)
  const childIds = new Set(children.map((task) => task.id))
  if (children.length !== orderedChildIds.length || orderedChildIds.some((taskId) => !childIds.has(taskId))
    || new Set(orderedChildIds).size !== orderedChildIds.length) {
    throw new Error('重排必须包含该任务的全部直接步骤')
  }

  const operations: Operation[] = []
  for (const [order, taskId] of orderedChildIds.entries()) {
    const current = children.find((task) => task.id === taskId)!
    if (current.order !== order) {
      operations.push({ type: 'task.move', taskId, parentId, order })
    }
  }

  const sequenceEdges = snapshot.dependencies.filter((dependency) =>
    dependency.kind === 'finish-to-start' && dependency.role === 'sequence'
    && childIds.has(dependency.predecessorId) && childIds.has(dependency.successorId))
  const existingPairs = new Set(sequenceEdges.map((dependency) =>
    dependencyPair(dependency.predecessorId, dependency.successorId)))
  const currentOrder = [...children]
    .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .map((task) => task.id)
  // Only rewire when the existing sequence edges are exactly the complete
  // chain of the current display order. A sequential step appended to a
  // parallel group has several incoming edges; reordering must only change
  // display order, never chain the parallel siblings.
  const formsChain = sequenceEdges.length === currentOrder.length - 1
    && currentOrder.slice(1).every((taskId, index) => existingPairs.has(dependencyPair(currentOrder[index], taskId)))
  if (!formsChain) return operations

  const desiredPairs = new Set(orderedChildIds.slice(1).map((taskId, index) =>
    dependencyPair(orderedChildIds[index], taskId)))
  for (const dependency of sequenceEdges) {
    const pair = dependencyPair(dependency.predecessorId, dependency.successorId)
    if (!desiredPairs.has(pair)) {
      operations.push({ type: 'dependency.remove', dependencyId: dependency.id })
    }
  }
  for (let index = 1; index < orderedChildIds.length; index += 1) {
    const predecessorId = orderedChildIds[index - 1]
    const successorId = orderedChildIds[index]
    if (existingPairs.has(dependencyPair(predecessorId, successorId))) continue
    operations.push({
      type: 'dependency.add', predecessorId, successorId,
      kind: 'finish-to-start', role: 'sequence', source: 'human-report',
    })
  }
  // A manual edge across the chain can make the rewiring hit a duplicate or an
  // explicit cycle. The server would reject the entire batch; change only the
  // display order instead so the reorder never dead-ends.
  if (reorderBatchIsRejected(operations, snapshot.dependencies)) {
    return operations.filter((operation) => operation.type === 'task.move')
  }
  return operations
}
