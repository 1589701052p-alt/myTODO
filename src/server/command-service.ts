import { randomUUID } from 'node:crypto'
import { ZodError } from 'zod'
import {
  commandEnvelopeSchema,
  type ChangeSet,
  type CommandEnvelope,
  type CommandResult,
  type EntityChange,
  type Operation,
  type TaskPatch,
  type UndoState,
  type UndoStep,
} from '../shared/commands'
import { getAvailability } from '../shared/availability'
import {
  HUMAN_ACTOR,
  isClosedLifecycle,
  type Actor,
  type ClosedLifecycle,
  type Dependency,
  type ProgressEntry,
  type Task,
  type WorkspaceSnapshot,
} from '../shared/model'
import { getTaskDeletionImpact } from '../shared/task-deletion'
import { normalizeProgressPair } from '../shared/progress-pair'
import { isParallelSibling, orderAfterOpenSiblings, orderBelowSiblings } from '../shared/sibling-order'
import { getStageRank, getWorkflow } from '../shared/workflows'
import type { Store } from './store'
import { assertAcyclicDependencies, ValidationError } from './invariants'
import { buildUndoPlan, UndoStackChanged } from './undo'

// Re-exported so existing server imports keep the same source and behaviour.
export { ValidationError }

export class PermissionDenied extends Error {
  constructor(message = 'Only the local owner may change task progress policy') {
    super(message)
    this.name = 'PermissionDenied'
  }
}

export type CommandIdKind =
  | 'change-set' | 'task' | 'criterion' | 'checklist-item' | 'dependency' | 'progress-entry'

export interface CommandServiceOptions {
  createId?: (kind: CommandIdKind) => string
  now?: () => string
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function definedPatch(patch: TaskPatch): TaskPatch {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as TaskPatch
}

/** Merge the current operation's index into the entity's attribution set (first before, last after). */
function attributeChange(
  change: EntityChange,
  previous: EntityChange | undefined,
  operationIndex: number,
): EntityChange {
  const indexes = new Set(previous?.operationIndexes ?? [])
  indexes.add(operationIndex)
  return { ...change, operationIndexes: [...indexes].sort((left, right) => left - right) }
}

type AttributedEntityChange = EntityChange & { operationIndexes: number[] }

function hasAttribution(change: EntityChange): change is AttributedEntityChange {
  return Array.isArray(change.operationIndexes)
}

function isLocalOwner(actor: Actor): boolean {
  return actor.type === 'human' && actor.id === HUMAN_ACTOR.id
}

function setsProgressPolicy(patch: TaskPatch): boolean {
  return patch.progressMode !== undefined || patch.allowAiStageAdvance !== undefined
}

function assertProgressPolicyAllowed(actor: Actor, patch: TaskPatch): void {
  if (setsProgressPolicy(patch) && !isLocalOwner(actor)) {
    throw new PermissionDenied()
  }
}

const closedLifecycleCopy: Record<ClosedLifecycle, { state: string; remedy: string }> = {
  done: { state: '已完成', remedy: '明确重开' },
  archived: { state: '已归档', remedy: '恢复' },
  discarded: { state: '已废弃', remedy: '恢复' },
}

function requiredCriteriaSatisfied(task: Task): boolean {
  return task.criteria.every((criterion) => !criterion.required || criterion.satisfied)
}

function assertAllLeafStepsComplete(tasks: Task[], task: Task): void {
  const pending = tasks.filter((candidate) => candidate.parentId === task.id).map((candidate) => candidate.id)
  const visited = new Set<string>([task.id])
  while (pending.length > 0) {
    const currentId = pending.pop()!
    if (visited.has(currentId)) continue
    visited.add(currentId)
    const children = tasks.filter((candidate) => candidate.parentId === currentId)
    if (children.length > 0) {
      pending.push(...children.map((candidate) => candidate.id))
      continue
    }
    const leaf = tasks.find((candidate) => candidate.id === currentId)
    if (leaf && leaf.lifecycle !== 'done') {
      throw new ValidationError('A parent task cannot be completed while leaf steps are unfinished')
    }
  }
}

function assertValidPlannedRange(task: Task): void {
  if (task.plannedStart !== null && task.plannedEnd !== null
    && task.plannedStart > task.plannedEnd) {
    throw new ValidationError('plannedStart must be on or before plannedEnd')
  }
}

/** A typing burst may keep merging into its step for this long after the last edit. */
const MERGE_WINDOW_MS = 5 * 60_000

function entityKey(change: EntityChange): string {
  return `${change.entityType}:${change.entityId}`
}

function sameEntities(left: ChangeSet, right: ChangeSet): boolean {
  if (left.changes.length !== right.changes.length) return false
  const keys = new Set(left.changes.map(entityKey))
  return right.changes.every((change) => keys.has(entityKey(change)))
}

/** Nothing has touched the step's entities since the step was written. */
function untouchedSince(snapshot: WorkspaceSnapshot, changeSet: ChangeSet): boolean {
  return changeSet.changes.every((change) => {
    const list = change.entityType === 'task' ? snapshot.tasks
      : change.entityType === 'dependency' ? snapshot.dependencies
        : snapshot.progressEntries
    const current = list.find((entity) => entity.id === change.entityId) ?? null
    if (change.after === null) return current === null
    return current !== null && current.revision === change.after.revision
  })
}

export class CommandService {
  private readonly createId: (kind: CommandIdKind) => string
  private readonly now: () => string

  constructor(private readonly store: Store, options: CommandServiceOptions = {}) {
    this.createId = options.createId ?? (() => randomUUID())
    this.now = options.now ?? (() => new Date().toISOString())
  }

  execute(actor: Actor, envelope: CommandEnvelope): CommandResult {
    let parsed: CommandEnvelope
    try {
      parsed = commandEnvelopeSchema.parse(envelope) as CommandEnvelope
    } catch (error) {
      if (error instanceof ZodError) {
        throw new ValidationError('Invalid command envelope', error.issues)
      }
      throw error
    }

    const undoOperation = parsed.operations.length === 1
      && parsed.operations[0].type === 'changeset.undo'
      ? parsed.operations[0]
      : undefined
    if (!undoOperation && parsed.operations.some((operation) =>
      operation.type === 'changeset.undo')) {
      throw new ValidationError('changeset.undo must be the sole operation in its envelope')
    }
    const deleteOperation = parsed.operations.length === 1
      && parsed.operations[0].type === 'task.delete'
      ? parsed.operations[0]
      : undefined
    if (!deleteOperation && parsed.operations.some((operation) => operation.type === 'task.delete')) {
      throw new ValidationError('task.delete 必须单独提交，不能与其他操作放在同一批次。')
    }
    if (deleteOperation && !isLocalOwner(actor)) {
      throw new PermissionDenied('只有本地所有者可以永久删除任务。')
    }

    const snapshot = this.store.read()
    const draft = clone(snapshot)
    const revision = snapshot.revision + 1
    const timestamp = this.now()

    if (undoOperation) {
      const original = this.store.getChangeSet(undoOperation.changeSetId)
      if (!original) throw new ValidationError(`Changeset not found: ${undoOperation.changeSetId}`)
      if (original.actor.type === 'human' && !isLocalOwner(actor)) {
        throw new PermissionDenied('Only the local owner may undo human changes')
      }
      // Ctrl+Z / Ctrl+Y undo the top of a stack, and only while it is the top.
      const undoStack = this.store.getStack('undo')
      const redoStack = this.store.getStack('redo')
      if (undoOperation.fromStack !== undefined) {
        const stack = undoOperation.fromStack === 'undo' ? undoStack : redoStack
        if (stack.at(-1) !== undoOperation.changeSetId) throw new UndoStackChanged()
      }
      const operationIndex = undoOperation.fromStack === undefined ? undoOperation.operationIndex : undefined
      let changesToUndo = original.changes
      if (operationIndex !== undefined) {
        if (operationIndex >= original.operations.length) {
          throw new ValidationError(
            `操作下标 ${operationIndex} 不存在：该变更集共有 ${original.operations.length} 条操作。`,
          )
        }
        if (original.changes.length === 0 || !original.changes.every(hasAttribution)) {
          throw new ValidationError('该变更记录过旧，无法按操作撤销；请整条撤销')
        }
        const attributed = original.changes.filter(hasAttribution)
        const touched = attributed.filter(
          (change) => change.operationIndexes.includes(operationIndex),
        )
        if (touched.length === 0) {
          throw new ValidationError('该操作没有可单独撤销的变更；请整条撤销')
        }
        if (touched.some((change) => change.operationIndexes.length !== 1
          || change.operationIndexes[0] !== operationIndex)) {
          throw new ValidationError('该操作与其他操作修改了同一实体，无法单独撤销')
        }
        changesToUndo = touched
      }
      const undo = buildUndoPlan(snapshot, original, revision, timestamp, changesToUndo)
      const changeSet: ChangeSet = {
        id: this.createId('change-set'),
        workspaceRevision: revision,
        actor: clone(actor),
        reason: parsed.reason,
        operations: clone(parsed.operations),
        changes: undo.changes,
        createdAt: timestamp,
        undoOf: original.id,
        ...(operationIndex !== undefined ? { undoOperationIndex: operationIndex } : {}),
      }
      let nextUndo = undoStack
      let nextRedo = redoStack
      if (undoOperation.fromStack === 'undo') {
        nextUndo = undoStack.slice(0, -1)
        // Redo re-applies the original change by undoing this undo record.
        nextRedo = [...redoStack, changeSet.id]
      } else if (undoOperation.fromStack === 'redo') {
        nextRedo = redoStack.slice(0, -1)
        nextUndo = original.undoOf ? [...undoStack, original.undoOf] : undoStack
      } else {
        // A history-page undo of any record: it leaves the stack, redo is dropped.
        nextUndo = undoStack.filter((id) => id !== original.id)
        nextRedo = []
      }
      this.store.commit(parsed.expectedRevision, changeSet, { undoStack: nextUndo, redoStack: nextRedo })
      return {
        revision,
        changeSetId: changeSet.id,
        changedTaskIds: undo.changedTaskIds,
        undoState: this.undoState(),
      }
    }

    const taskChanges = new Map<string, EntityChange>()
    const dependencyChanges = new Map<string, EntityChange>()
    const progressChanges = new Map<string, EntityChange>()

    // Side effects (e.g. auto-advance) run inside the triggering operation's turn.
    let currentOperationIndex = 0
    const attributed = (change: EntityChange, previous?: EntityChange): EntityChange =>
      attributeChange(change, previous, currentOperationIndex)

    const requireTask = (taskId: string): Task => {
      const task = draft.tasks.find((candidate) => candidate.id === taskId)
      if (!task) throw new ValidationError(`Task not found: ${taskId}`)
      return task
    }

    const recordTask = (task: Task, mutate: (task: Task) => void): void => {
      const previousChange = taskChanges.get(task.id)
      const before = previousChange ? previousChange.before : clone(task)
      mutate(task)
      task.revision = revision
      task.updatedAt = timestamp
      taskChanges.set(task.id, attributed({
        entityType: 'task',
        entityId: task.id,
        before,
        after: clone(task),
      }, previousChange))
    }

    const recordDependency = (
      dependencyId: string,
      before: Dependency | null,
      after: Dependency | null,
    ): void => {
      const previousChange = dependencyChanges.get(dependencyId)
      dependencyChanges.set(dependencyId, attributed({
        entityType: 'dependency',
        entityId: dependencyId,
        before: previousChange ? previousChange.before : clone(before),
        after: clone(after),
      }, previousChange))
    }

    const recordProgress = (
      task: Task,
      input: Extract<Operation, { type: 'progress.add' }>['entry'],
      conflict = false,
    ): void => {
      const entry: ProgressEntry = {
        id: this.createId('progress-entry'),
        taskId: task.id,
        kind: input.kind,
        summary: input.summary,
        observedStageId: input.observedStageId ?? null,
        externalRef: input.externalRef ? clone(input.externalRef) : null,
        observedAt: input.observedAt ?? timestamp,
        createdAt: timestamp,
        conflict,
        revision,
      }
      if (draft.progressEntries.some((candidate) => candidate.id === entry.id)) {
        throw new ValidationError(`Progress entry already exists: ${entry.id}`)
      }
      draft.progressEntries.push(entry)
      progressChanges.set(entry.id, attributed({
        entityType: 'progress-entry',
        entityId: entry.id,
        before: null,
        after: clone(entry),
      }))
    }

    const changeStage = (
      task: Task,
      stageId: string,
      input: Extract<Operation, { type: 'progress.add' }>['entry'],
    ): void => {
      const currentRank = getStageRank(task.templateId, task.stageId)
      const targetRank = getStageRank(task.templateId, stageId)
      const targetStage = getWorkflow(task.templateId).stages[targetRank]
      if (currentRank < 0 || !targetStage) {
        throw new ValidationError(`Invalid workflow stage: ${stageId}`)
      }

      const movesStage = targetRank !== currentRank
      if (input.kind === 'external-evidence' && targetRank < currentRank) {
        recordProgress(task, { ...input, observedStageId: stageId }, true)
        return
      }
      if (movesStage && isClosedLifecycle(task.lifecycle)) {
        const copy = closedLifecycleCopy[task.lifecycle]
        throw new ValidationError(`${copy.state}的任务不能变更阶段；请先${copy.remedy}。`)
      }

      if (movesStage && targetStage.requiresOwnerCompletion
        && !requiredCriteriaSatisfied(task) && !isLocalOwner(actor)) {
        throw new PermissionDenied('Acceptance requires satisfied required criteria or the local owner')
      }
      if (movesStage && actor.type === 'ai') {
        if (input.kind === 'ai-note') {
          throw new PermissionDenied('An AI note cannot change task stage')
        }
        if (input.kind === 'external-evidence'
          && ((task.progressMode !== 'ai-verify' && task.progressMode !== 'hybrid')
            || !task.allowAiStageAdvance)) {
          throw new PermissionDenied('AI external stage advance is not enabled for this task')
        }
      }

      recordProgress(task, { ...input, observedStageId: stageId })
      if (movesStage) {
        recordTask(task, (draftTask) => { draftTask.stageId = stageId })
      }
    }

    /**
     * After a successful completion, walk the parent chain: a parent whose
     * DIRECT children are all truly done is ready for owner acceptance. The
     * final completion stays an explicit owner action; the stage advance and
     * its honest 'system' provenance entry join the SAME changeset as the
     * completion, so undo reverts both.
     */
    const autoAdvanceAncestors = (completed: Task): void => {
      const visited = new Set<string>()
      let ancestorId = completed.parentId
      while (ancestorId !== null && !visited.has(ancestorId)) {
        visited.add(ancestorId)
        const ancestor = draft.tasks.find((task) => task.id === ancestorId)
        if (!ancestor) break
        ancestorId = ancestor.parentId

        const children = draft.tasks.filter((task) => task.parentId === ancestor.id)
        if (children.length === 0 || !children.every((child) => child.lifecycle === 'done')) continue
        if (isClosedLifecycle(ancestor.lifecycle)) continue
        const stages = getWorkflow(ancestor.templateId).stages
        const acceptanceRank = stages.findIndex((stage) => stage.requiresOwnerCompletion)
        const currentRank = getStageRank(ancestor.templateId, ancestor.stageId)
        if (acceptanceRank < 0 || currentRank < 0 || currentRank >= acceptanceRank) continue
        // Single source for blocking, including inherited ancestor edges.
        if (getAvailability(draft, ancestor.id).status === 'blocked') continue

        changeStage(ancestor, stages[acceptanceRank].id, {
          kind: 'system',
          summary: '子任务全部完成，自动推进至待验收',
        })
      }
    }

    const createTask = (input: Extract<Operation, { type: 'task.create' }>['input']): void => {
      assertProgressPolicyAllowed(actor, input)
      const id = input.id ?? this.createId('task')
      if (draft.tasks.some((task) => task.id === id)) {
        throw new ValidationError(`Task already exists: ${id}`)
      }
      if (input.parentId === id) throw new ValidationError('A task cannot parent itself')
      if (input.originTaskId === id) throw new ValidationError('A task cannot originate from itself')
      const parent = input.parentId != null ? requireTask(input.parentId) : null
      if (parent && isClosedLifecycle(parent.lifecycle)) {
        const copy = closedLifecycleCopy[parent.lifecycle]
        throw new ValidationError(`父任务“${parent.title.trim() || parent.id}”${copy.state}；请先${copy.remedy}父任务，再添加未完成步骤。`)
      }
      if (input.originTaskId != null) requireTask(input.originTaskId)

      const {
        id: _id,
        templateId,
        parentId,
        originTaskId,
        ...editableInput
      } = input
      // A new child lands after the last sibling that is not done; roots keep
      // the plain next-sibling order.
      const placement = parent ? orderAfterOpenSiblings(draft.tasks, parent.id) : null
      const task: Task = {
        id,
        parentId: parentId ?? null,
        originTaskId: originTaskId ?? null,
        order: placement ? placement.order : draft.tasks.reduce(
          (nextOrder, sibling) => sibling.parentId === null
            ? Math.max(nextOrder, sibling.order + 1)
            : nextOrder,
          0,
        ),
        title: editableInput.title,
        description: '',
        outcome: '',
        nextAction: '',
        templateId: templateId ?? 'simple',
        stageId: getWorkflow(templateId ?? 'simple').stages[0].id,
        lifecycle: 'active',
        criteria: [],
        checklist: [],
        priority: 'normal',
        plannedStart: null,
        plannedEnd: null,
        hardDue: null,
        softDue: null,
        estimateMinutes: null,
        remainingMinutes: null,
        progressCurrent: null,
        progressTotal: null,
        progressMode: 'human-report',
        allowAiStageAdvance: false,
        waitingFor: null,
        blockedPeople: [],
        externalRefs: [],
        revision,
        createdAt: timestamp,
        updatedAt: timestamp,
        ...definedPatch(editableInput),
      }
      assertValidPlannedRange(task)
      // A task stored before progress existed keeps its shape until progress is set.
      if (task.progressCurrent !== undefined || task.progressTotal !== undefined) {
        Object.assign(task, normalizeProgressPair(task.progressCurrent, task.progressTotal))
      }
      draft.tasks.push(task)
      taskChanges.set(id, attributed({
        entityType: 'task',
        entityId: id,
        before: null,
        after: clone(task),
      }, taskChanges.get(id)))
      // Completed siblings that sat where the new child lands move down one
      // slot each; the change belongs to this create operation.
      for (const shift of placement?.shifted ?? []) {
        recordTask(requireTask(shift.taskId), (draftTask) => { draftTask.order = shift.order })
      }
    }

    const moveTask = (operation: Extract<Operation, { type: 'task.move' }>): void => {
      const task = requireTask(operation.taskId)
      let ancestorId = operation.parentId
      const visited = new Set<string>()
      while (ancestorId !== null) {
        if (ancestorId === task.id) {
          throw new ValidationError('A task cannot be moved beneath itself or its descendant')
        }
        if (visited.has(ancestorId)) {
          throw new ValidationError('The task hierarchy contains a cycle')
        }
        visited.add(ancestorId)
        ancestorId = requireTask(ancestorId).parentId
      }
      if (operation.parentId !== null && operation.parentId !== task.parentId
        && !isClosedLifecycle(task.lifecycle)) {
        const parent = requireTask(operation.parentId)
        if (isClosedLifecycle(parent.lifecycle)) {
          const copy = closedLifecycleCopy[parent.lifecycle]
          throw new ValidationError(`父任务“${parent.title.trim() || parent.id}”${copy.state}；请先${copy.remedy}父任务，再移入未完成工作。`)
        }
      }
      recordTask(task, (draftTask) => {
        draftTask.parentId = operation.parentId
        draftTask.order = operation.order
      })
    }

    for (const [operationIndex, operation] of parsed.operations.entries()) {
      currentOperationIndex = operationIndex
      switch (operation.type) {
        case 'task.create':
          createTask(operation.input)
          break
        case 'task.update': {
          assertProgressPolicyAllowed(actor, operation.patch)
          const task = requireTask(operation.taskId)
          recordTask(task, (draftTask) => {
            Object.assign(draftTask, definedPatch(operation.patch))
            assertValidPlannedRange(draftTask)
            // A task stored before progress existed keeps its shape until progress is set.
            if (draftTask.progressCurrent !== undefined || draftTask.progressTotal !== undefined) {
              Object.assign(draftTask, normalizeProgressPair(draftTask.progressCurrent, draftTask.progressTotal))
            }
          })
          break
        }
        case 'task.move':
          moveTask(operation)
          break
        case 'task.archive': {
          const task = requireTask(operation.taskId)
          if (task.lifecycle === 'done') {
            throw new ValidationError('已完成的任务不能直接归档；请先明确重开。')
          }
          if (task.lifecycle === 'archived') {
            throw new ValidationError('任务已归档，无需重复归档。')
          }
          if (task.lifecycle === 'discarded') {
            throw new ValidationError('已废弃的任务不能归档；请先恢复。')
          }
          recordTask(task, (draftTask) => { draftTask.lifecycle = 'archived' })
          break
        }
        case 'task.discard': {
          const task = requireTask(operation.taskId)
          if (task.lifecycle === 'done') {
            throw new ValidationError('已完成的任务不能直接废弃；请先明确重开，再废弃。')
          }
          if (task.lifecycle === 'discarded') {
            throw new ValidationError('任务已废弃，无需重复废弃。')
          }
          recordTask(task, (draftTask) => { draftTask.lifecycle = 'discarded' })
          break
        }
        case 'task.restore': {
          const task = requireTask(operation.taskId)
          if (task.lifecycle === 'done') {
            throw new ValidationError('已完成的任务不能恢复；请改用重开。')
          }
          if (task.lifecycle !== 'discarded' && task.lifecycle !== 'archived') {
            throw new ValidationError('任务未处于已废弃或已归档状态，无需恢复。')
          }
          recordTask(task, (draftTask) => { draftTask.lifecycle = 'active' })
          break
        }
        case 'task.reopen': {
          const task = requireTask(operation.taskId)
          if (task.lifecycle === 'discarded') {
            throw new ValidationError('已废弃的任务不能重开；请改用恢复。')
          }
          if (task.lifecycle === 'archived') {
            throw new ValidationError('已归档的任务不能重开；请改用恢复。')
          }
          if (task.lifecycle !== 'done') {
            throw new ValidationError('任务尚未完成，无需重开。')
          }
          recordTask(task, (draftTask) => { draftTask.lifecycle = 'active' })
          // A reopened parallel child is new work again: it lands after the last
          // sibling that is not done, above the completed ones. A link in a
          // sequence chain keeps its place.
          if (task.parentId !== null && isParallelSibling(draft.tasks, draft.dependencies, task.id)) {
            const placement = orderAfterOpenSiblings(draft.tasks, task.parentId, task.id)
            if (placement.order !== task.order) {
              recordTask(task, (draftTask) => { draftTask.order = placement.order })
            }
            for (const shift of placement.shifted) {
              recordTask(requireTask(shift.taskId), (draftTask) => { draftTask.order = shift.order })
            }
          }
          break
        }
        case 'task.stage.change': {
          const task = requireTask(operation.taskId)
          changeStage(task, operation.stageId, {
            kind: operation.source,
            summary: operation.summary,
          })
          break
        }
        case 'progress.add': {
          const task = requireTask(operation.taskId)
          if (operation.entry.observedStageId
            && getStageRank(task.templateId, operation.entry.observedStageId) < 0) {
            throw new ValidationError(`Invalid workflow stage: ${operation.entry.observedStageId}`)
          }
          if (operation.moveToStage) {
            if (!operation.entry.observedStageId) {
              throw new ValidationError('observedStageId is required when moveToStage is true')
            }
            changeStage(task, operation.entry.observedStageId, operation.entry)
          } else {
            const isBackwardExternalEvidence = operation.entry.kind === 'external-evidence'
              && operation.entry.observedStageId !== undefined
              && getStageRank(task.templateId, operation.entry.observedStageId)
                < getStageRank(task.templateId, task.stageId)
            recordProgress(task, operation.entry, isBackwardExternalEvidence)
          }
          break
        }
        case 'task.complete': {
          if (!isLocalOwner(actor)) {
            throw new PermissionDenied('Only the local owner may complete a task')
          }
          const task = requireTask(operation.taskId)
          if (task.lifecycle === 'discarded') {
            throw new ValidationError('已废弃的任务不能直接完成；请先恢复，再重新验收。')
          }
          assertAllLeafStepsComplete(draft.tasks, task)
          const currentStage = getWorkflow(task.templateId).stages.find(
            (stage) => stage.id === task.stageId,
          )
          if (!currentStage?.requiresOwnerCompletion) {
            throw new ValidationError('Task must be in acceptance before completion')
          }
          const overrideReason = operation.overrideReason?.trim()
          const needsOverride = !requiredCriteriaSatisfied(task)
          if (needsOverride && !overrideReason) {
            throw new ValidationError('A non-empty overrideReason is required for unsatisfied criteria')
          }
          recordTask(task, (draftTask) => { draftTask.lifecycle = 'done' })
          recordProgress(task, {
            kind: 'human-report',
            summary: needsOverride
              ? `Owner completion override: ${overrideReason}`
              : 'Owner confirmed completion',
            observedStageId: task.stageId,
          })
          autoAdvanceAncestors(task)
          // A parallel child that is done sinks below its siblings; a link in a
          // sequence chain keeps its place. The move belongs to this operation.
          if (task.parentId !== null && isParallelSibling(draft.tasks, draft.dependencies, task.id)) {
            const nextOrder = orderBelowSiblings(draft.tasks, task.parentId, task.id)
            if (nextOrder !== task.order) recordTask(task, (draftTask) => { draftTask.order = nextOrder })
          }
          break
        }
        case 'criterion.mark': {
          if (actor.type === 'ai' && operation.source !== 'human-report') {
            throw new PermissionDenied('AI may only transcribe an owner criterion report')
          }
          const task = requireTask(operation.taskId)
          const criterion = task.criteria.find(
            (candidate) => candidate.id === operation.criterionId,
          )
          if (!criterion) throw new ValidationError(`Criterion not found: ${operation.criterionId}`)
          recordTask(task, () => {
            criterion.satisfied = operation.satisfied
            criterion.source = operation.source
            if (operation.satisfied) criterion.satisfiedAt = timestamp
            else delete criterion.satisfiedAt
          })
          recordProgress(task, {
            kind: operation.source,
            summary: `Criterion "${criterion.text}" marked ${operation.satisfied ? 'satisfied' : 'unsatisfied'}`,
            observedStageId: task.stageId,
          })
          break
        }
        case 'criterion.upsert': {
          const task = requireTask(operation.taskId)
          recordTask(task, (draftTask) => {
            const existing = operation.criterion.id
              ? draftTask.criteria.find((criterion) => criterion.id === operation.criterion.id)
              : undefined
            if (existing) {
              existing.text = operation.criterion.text
              existing.required = operation.criterion.required
            } else {
              draftTask.criteria.push({
                id: operation.criterion.id ?? this.createId('criterion'),
                text: operation.criterion.text,
                required: operation.criterion.required,
                satisfied: false,
              })
            }
          })
          break
        }
        case 'criterion.remove': {
          const task = requireTask(operation.taskId)
          recordTask(task, (draftTask) => {
            const index = draftTask.criteria.findIndex(
              (criterion) => criterion.id === operation.criterionId,
            )
            if (index < 0) throw new ValidationError(`Criterion not found: ${operation.criterionId}`)
            draftTask.criteria.splice(index, 1)
          })
          break
        }
        case 'checklist.upsert': {
          const task = requireTask(operation.taskId)
          recordTask(task, (draftTask) => {
            const existing = operation.item.id
              ? draftTask.checklist.find((item) => item.id === operation.item.id)
              : undefined
            if (existing) {
              existing.text = operation.item.text
              existing.done = operation.item.done
            } else {
              draftTask.checklist.push({
                id: operation.item.id ?? this.createId('checklist-item'),
                text: operation.item.text,
                done: operation.item.done,
              })
            }
          })
          break
        }
        case 'checklist.remove': {
          const task = requireTask(operation.taskId)
          recordTask(task, (draftTask) => {
            const index = draftTask.checklist.findIndex((item) => item.id === operation.itemId)
            if (index < 0) throw new ValidationError(`Checklist item not found: ${operation.itemId}`)
            draftTask.checklist.splice(index, 1)
          })
          break
        }
        case 'dependency.add': {
          const predecessor = draft.tasks.find((task) => task.id === operation.predecessorId)
          const successor = draft.tasks.find((task) => task.id === operation.successorId)
          if (!predecessor || !successor) {
            const missingId = predecessor ? operation.successorId : operation.predecessorId
            throw new ValidationError(`所选关系任务已不存在：${missingId}。请刷新后重新选择。`)
          }
          const predecessorTitle = predecessor.title.trim() || predecessor.id
          const successorTitle = successor.title.trim() || successor.id
          if (operation.predecessorId === operation.successorId) {
            throw new ValidationError(`任务“${predecessorTitle}”不能依赖或关联自身，请移除这条关系。`)
          }
          const kind = operation.kind ?? 'finish-to-start'
          if (kind === 'related' && operation.role === 'sequence') {
            throw new ValidationError('A related link cannot be a sequence edge')
          }
          if (draft.dependencies.some((dependency) => {
            if (dependency.kind !== kind) return false
            if (kind === 'related') {
              return (dependency.predecessorId === operation.predecessorId
                  && dependency.successorId === operation.successorId)
                || (dependency.predecessorId === operation.successorId
                  && dependency.successorId === operation.predecessorId)
            }
            return dependency.predecessorId === operation.predecessorId
              && dependency.successorId === operation.successorId
          })) {
            if (kind === 'related') {
              const titles = [predecessor, successor]
                .sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
                .map((task) => task.title.trim() || task.id)
              throw new ValidationError(`任务“${titles[0]}”与“${titles[1]}”已经关联，请移除重复选择。`)
            }
            throw new ValidationError(`依赖关系“${successorTitle} 依赖于 ${predecessorTitle}”已经存在，请移除重复选择。`)
          }
          const dependency: Dependency = {
            id: this.createId('dependency'),
            predecessorId: operation.predecessorId,
            successorId: operation.successorId,
            kind,
            ...(operation.role ? { role: operation.role } : {}),
            source: operation.source,
            revision,
          }
          if (draft.dependencies.some((candidate) => candidate.id === dependency.id)) {
            throw new ValidationError(`Dependency already exists: ${dependency.id}`)
          }
          draft.dependencies.push(dependency)
          assertAcyclicDependencies(draft.dependencies, draft.tasks)
          recordDependency(dependency.id, null, dependency)
          break
        }
        case 'dependency.remove': {
          const index = draft.dependencies.findIndex(
            (dependency) => dependency.id === operation.dependencyId,
          )
          if (index < 0) throw new ValidationError(`Dependency not found: ${operation.dependencyId}`)
          const [dependency] = draft.dependencies.splice(index, 1)
          recordDependency(dependency.id, dependency, null)
          break
        }
        case 'task.delete': {
          const impact = getTaskDeletionImpact(snapshot, operation.taskId)
          if (!impact) {
            throw new ValidationError(`任务不存在：${operation.taskId}。请刷新后重新选择。`)
          }
          for (const task of impact.tasks) {
            const index = draft.tasks.findIndex((candidate) => candidate.id === task.id)
            if (index >= 0) draft.tasks.splice(index, 1)
            taskChanges.set(task.id, attributed({
              entityType: 'task',
              entityId: task.id,
              before: clone(task),
              after: null,
            }, taskChanges.get(task.id)))
          }
          for (const dependency of impact.dependencies) {
            const index = draft.dependencies.findIndex((candidate) => candidate.id === dependency.id)
            if (index >= 0) draft.dependencies.splice(index, 1)
            recordDependency(dependency.id, dependency, null)
          }
          for (const entry of impact.progressEntries) {
            const index = draft.progressEntries.findIndex((candidate) => candidate.id === entry.id)
            if (index >= 0) draft.progressEntries.splice(index, 1)
            progressChanges.set(entry.id, attributed({
              entityType: 'progress-entry',
              entityId: entry.id,
              before: clone(entry),
              after: null,
            }, progressChanges.get(entry.id)))
          }
          for (const originTask of impact.originTasksToDetach) {
            const task = requireTask(originTask.id)
            recordTask(task, (draftTask) => { draftTask.originTaskId = null })
          }
          break
        }
        default:
          throw new ValidationError(`Unsupported operation: ${operation.type}`)
      }
    }

    const changeSet: ChangeSet = {
      id: this.createId('change-set'),
      workspaceRevision: revision,
      actor: clone(actor),
      reason: parsed.reason,
      operations: clone(parsed.operations),
      changes: [
        ...Array.from(taskChanges.values(), (change) => clone(change)),
        ...Array.from(dependencyChanges.values(), (change) => clone(change)),
        ...Array.from(progressChanges.values(), (change) => clone(change)),
      ],
      createdAt: timestamp,
      ...(parsed.coalesceKey === undefined ? {} : { coalesceKey: parsed.coalesceKey }),
    }
    const changedTaskIds = Array.from(taskChanges.keys())
    const undoStack = this.store.getStack('undo')
    const top = undoStack.at(-1)
    const topSet = top === undefined ? undefined : this.store.getChangeSet(top)
    const merge = parsed.coalesceKey !== undefined && topSet !== undefined && topSet.undoOf === undefined
      && topSet.coalesceKey === parsed.coalesceKey
      && topSet.actor.type === actor.type && topSet.actor.id === actor.id
      && Date.parse(timestamp) - Date.parse(topSet.updatedAt ?? topSet.createdAt) <= MERGE_WINDOW_MS
      && sameEntities(topSet, changeSet)
      && untouchedSince(snapshot, topSet)
    if (merge && top !== undefined && topSet !== undefined) {
      // One typing burst stays one undo step: the top step grows to the latest state.
      const beforeByEntity = new Map(topSet.changes.map((change) => [entityKey(change), change.before]))
      const merged: ChangeSet = {
        ...topSet,
        workspaceRevision: revision,
        operations: clone(changeSet.operations),
        changes: changeSet.changes.map((change) => ({
          entityType: change.entityType,
          entityId: change.entityId,
          before: beforeByEntity.get(entityKey(change)) ?? change.before,
          after: change.after,
        })),
        updatedAt: timestamp,
        coalesceKey: parsed.coalesceKey,
      }
      this.store.commit(parsed.expectedRevision, merged, {
        replaceChangeSetId: top,
        undoStack,
        redoStack: [],
      })
      return { revision, changeSetId: top, changedTaskIds, undoState: this.undoState() }
    }

    this.store.commit(parsed.expectedRevision, changeSet, {
      undoStack: [...undoStack, changeSet.id],
      redoStack: [],
    })

    return {
      revision,
      changeSetId: changeSet.id,
      changedTaskIds,
      undoState: this.undoState(),
    }
  }

  /** The top of each persistent stack, for the client's Ctrl+Z / Ctrl+Y. */
  undoState(): UndoState {
    const step = (id: string | undefined): UndoStep | null => {
      if (id === undefined) return null
      const changeSet = this.store.getChangeSet(id)
      if (!changeSet) return null
      return {
        changeSetId: id,
        reason: changeSet.reason ?? '',
        operationCount: changeSet.operations.length,
        operationTypes: Array.from(new Set(changeSet.operations.map((operation) => operation.type))),
      }
    }
    return { undo: step(this.store.getStack('undo').at(-1)), redo: step(this.store.getStack('redo').at(-1)) }
  }
}
