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
} from '../shared/commands'
import type { Actor, Task } from '../shared/model'
import type { Store } from './store'

export class ValidationError extends Error {
  constructor(message: string, readonly issues: unknown[] = []) {
    super(message)
    this.name = 'ValidationError'
  }
}

export class PermissionDenied extends Error {
  constructor(message = 'Only the local owner may change task progress policy') {
    super(message)
    this.name = 'PermissionDenied'
  }
}

export type CommandIdKind = 'change-set' | 'task' | 'criterion' | 'checklist-item'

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

function setsProgressPolicy(patch: TaskPatch): boolean {
  return patch.progressMode !== undefined || patch.allowAiStageAdvance !== undefined
}

function assertProgressPolicyAllowed(actor: Actor, patch: TaskPatch): void {
  if (setsProgressPolicy(patch) && (actor.type !== 'human' || actor.id !== 'local-owner')) {
    throw new PermissionDenied()
  }
}

function assertValidPlannedRange(task: Task): void {
  if (task.plannedStart !== null && task.plannedEnd !== null
    && task.plannedStart > task.plannedEnd) {
    throw new ValidationError('plannedStart must be on or before plannedEnd')
  }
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

    const snapshot = this.store.read()
    const draft = clone(snapshot)
    const revision = snapshot.revision + 1
    const timestamp = this.now()
    const taskChanges = new Map<string, EntityChange>()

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
      taskChanges.set(task.id, {
        entityType: 'task',
        entityId: task.id,
        before,
        after: clone(task),
      })
    }

    const createTask = (input: Extract<Operation, { type: 'task.create' }>['input']): void => {
      assertProgressPolicyAllowed(actor, input)
      const id = input.id ?? this.createId('task')
      if (draft.tasks.some((task) => task.id === id)) {
        throw new ValidationError(`Task already exists: ${id}`)
      }
      if (input.parentId === id) throw new ValidationError('A task cannot parent itself')
      if (input.originTaskId === id) throw new ValidationError('A task cannot originate from itself')
      if (input.parentId != null) requireTask(input.parentId)
      if (input.originTaskId != null) requireTask(input.originTaskId)

      const {
        id: _id,
        templateId,
        parentId,
        originTaskId,
        ...editableInput
      } = input
      const task: Task = {
        id,
        parentId: parentId ?? null,
        originTaskId: originTaskId ?? null,
        order: 0,
        title: editableInput.title,
        description: '',
        outcome: '',
        nextAction: '',
        templateId: templateId ?? 'simple',
        stageId: 'work',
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
      draft.tasks.push(task)
      taskChanges.set(id, {
        entityType: 'task',
        entityId: id,
        before: null,
        after: clone(task),
      })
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
      recordTask(task, (draftTask) => {
        draftTask.parentId = operation.parentId
        draftTask.order = operation.order
      })
    }

    for (const operation of parsed.operations) {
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
          })
          break
        }
        case 'task.move':
          moveTask(operation)
          break
        case 'task.archive': {
          const task = requireTask(operation.taskId)
          recordTask(task, (draftTask) => { draftTask.lifecycle = 'archived' })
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
      changes: Array.from(taskChanges.values(), (change) => clone(change)),
      createdAt: timestamp,
    }
    this.store.commit(parsed.expectedRevision, changeSet)

    return {
      revision,
      changeSetId: changeSet.id,
      changedTaskIds: Array.from(taskChanges.keys()),
    }
  }
}
