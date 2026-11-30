import type { Operation } from '../../../shared/commands'
import type { WorkflowId, WorkspaceSnapshot } from '../../../shared/model'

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

export function isSequentialTaskGroup(snapshot: WorkspaceSnapshot, parentId: string): boolean {
  const children = snapshot.tasks.filter((task) => task.parentId === parentId)
  if (children.length <= 1) return true
  const childIds = new Set(children.map((task) => task.id))
  return snapshot.dependencies.some((dependency) => dependency.kind === 'finish-to-start'
    && dependency.role === 'sequence' && childIds.has(dependency.predecessorId) && childIds.has(dependency.successorId))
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

  if (isSequentialTaskGroup(snapshot, parentId)) {
    const oldChildren = snapshot.tasks
      .filter((task) => task.parentId === parentId)
      .sort((left, right) => left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    const chain = [...(oldChildren.length > 0 ? [oldChildren[oldChildren.length - 1].id] : []), ...newSteps.map((step) => step.id)]
    for (let index = 1; index < chain.length; index += 1) {
      operations.push({
        type: 'dependency.add', predecessorId: chain[index - 1], successorId: chain[index],
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      })
    }
  }
  return { operations, result: { rootTaskId: firstStep.id, hasChildren: false } }
}

function dependencyPair(predecessorId: string, successorId: string): string {
  return `${predecessorId}\0${successorId}`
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
  // A parallel decomposition has no execution chain to rewire. Reordering its
  // children changes display order only, never readiness.
  if (sequenceEdges.length === 0) return operations

  const desiredPairs = new Set(orderedChildIds.slice(1).map((taskId, index) =>
    dependencyPair(orderedChildIds[index], taskId)))
  const existingPairs = new Set<string>()
  for (const dependency of sequenceEdges) {
    const pair = dependencyPair(dependency.predecessorId, dependency.successorId)
    existingPairs.add(pair)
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
  return operations
}
