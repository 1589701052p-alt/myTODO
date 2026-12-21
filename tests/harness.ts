import { CommandService } from '../src/server/command-service'
import { RevisionConflict, type CommitOptions, type Store } from '../src/server/store'
import { STALE_UNDO_MESSAGE } from '../src/shared/commands'
import type { ChangeSet, CommandEnvelope, Operation, UndoState, UndoStep } from '../src/shared/commands'
import {
  HUMAN_ACTOR,
  type Actor,
  type Dependency,
  type ProgressEntry,
  type Task,
  type WorkspaceSnapshot,
} from '../src/shared/model'
import { ApiError } from '../src/web/api'

export const COMMAND_NOW = '2026-02-01T10:00:00.000Z'

function clone<T>(value: T): T {
  return structuredClone(value)
}

export class MemoryStore implements Store {
  commitCount = 0
  private snapshot: WorkspaceSnapshot
  private changeSets: ChangeSet[] = []
  private undoStack: string[] = []
  private redoStack: string[] = []

  constructor(tasks: Task[] = [], private readonly changeSetRetention = 1000) {
    this.snapshot = { revision: 0, tasks: clone(tasks), dependencies: [], progressEntries: [] }
  }

  read(): WorkspaceSnapshot {
    return clone(this.snapshot)
  }

  listChangeSets(): ChangeSet[] {
    return clone(this.changeSets)
  }

  getChangeSet(id: string): ChangeSet | undefined {
    const changeSet = this.changeSets.find((candidate) => candidate.id === id)
    return changeSet ? clone(changeSet) : undefined
  }

  getStack(kind: 'undo' | 'redo'): string[] {
    return clone(kind === 'undo' ? this.undoStack : this.redoStack)
  }

  commit(expectedRevision: number, changeSet: ChangeSet, options: CommitOptions = {}): void {
    if (expectedRevision !== this.snapshot.revision) {
      throw new RevisionConflict(expectedRevision, this.snapshot.revision)
    }

    const next = clone(this.snapshot)
    for (const change of changeSet.changes) {
      if (change.entityType === 'task') {
        const index = next.tasks.findIndex((task) => task.id === change.entityId)
        if (change.after === null) {
          if (index >= 0) next.tasks.splice(index, 1)
        } else {
          const task = clone(change.after) as Task
          if (index >= 0) next.tasks[index] = task
          else next.tasks.push(task)
        }
      } else if (change.entityType === 'dependency') {
        const index = next.dependencies.findIndex((dependency) => dependency.id === change.entityId)
        if (change.after === null) {
          if (index >= 0) next.dependencies.splice(index, 1)
        } else {
          const dependency = clone(change.after) as Dependency
          if (index >= 0) next.dependencies[index] = dependency
          else next.dependencies.push(dependency)
        }
      } else if (change.entityType === 'progress-entry') {
        const index = next.progressEntries.findIndex((entry) => entry.id === change.entityId)
        if (change.after === null) {
          if (index >= 0) next.progressEntries.splice(index, 1)
        } else {
          const entry = clone(change.after) as ProgressEntry
          if (index >= 0) next.progressEntries[index] = entry
          else next.progressEntries.push(entry)
        }
      }
    }
    next.revision = changeSet.workspaceRevision
    this.snapshot = next
    if (options.replaceChangeSetId !== undefined) {
      const index = this.changeSets.findIndex((candidate) => candidate.id === options.replaceChangeSetId)
      if (index < 0) throw new Error(`Changeset not found: ${options.replaceChangeSetId}`)
      this.changeSets[index] = clone(changeSet)
    } else {
      this.changeSets.push(clone(changeSet))
    }
    if (options.undoStack !== undefined) this.undoStack = [...options.undoStack]
    if (options.redoStack !== undefined) this.redoStack = [...options.redoStack]
    if (this.changeSets.length > this.changeSetRetention) {
      const kept = this.changeSets.slice(-this.changeSetRetention)
      const keptIds = new Set(kept.map((candidate) => candidate.id))
      this.changeSets = kept
      this.undoStack = this.undoStack.filter((id) => keptIds.has(id))
      this.redoStack = this.redoStack.filter((id) => keptIds.has(id))
    }
    this.commitCount += 1
  }
}

function toUndoStep(changeSetId: string, operations: Operation[], reason?: string): UndoStep {
  return {
    changeSetId,
    reason: reason ?? '',
    operationCount: operations.length,
    operationTypes: Array.from(new Set(operations.map((operation) => operation.type))),
  }
}

/**
 * A tiny stand-in for the server's persistent undo/redo stacks, for fake
 * `executeCommand` doubles: an ordinary command becomes the undo top, a stack
 * undo moves the top across, and a stale stack target is refused like the server's.
 */
export class FakeUndoStacks {
  private undo: string[] = []
  private redo: string[] = []
  private readonly records = new Map<string, { step: UndoStep; undoOf?: string }>()

  state(): UndoState {
    const step = (id: string | undefined): UndoStep | null =>
      id === undefined ? null : clone(this.records.get(id)?.step ?? null)
    return { undo: step(this.undo.at(-1)), redo: step(this.redo.at(-1)) }
  }

  /** An ordinary command: it becomes the undo top and drops the redo stack. */
  push(changeSetId: string, operations: Operation[], reason?: string): UndoState {
    this.records.set(changeSetId, { step: toUndoStep(changeSetId, operations, reason) })
    this.undo = [...this.undo, changeSetId]
    this.redo = []
    return this.state()
  }

  /** A `changeset.undo` that creates the undo record `undoRecordId`. */
  apply(
    operation: Extract<Operation, { type: 'changeset.undo' }>,
    undoRecordId: string,
    operations: Operation[],
    reason?: string,
  ): UndoState {
    const target = operation.changeSetId
    if (operation.fromStack !== undefined) {
      const stack = operation.fromStack === 'undo' ? this.undo : this.redo
      if (stack.at(-1) !== target) throw new ApiError(STALE_UNDO_MESSAGE, 409)
    }
    const original = this.records.get(target)
    this.records.set(undoRecordId, {
      step: toUndoStep(undoRecordId, operations, reason),
      undoOf: target,
    })
    if (operation.fromStack === 'undo') {
      this.undo = this.undo.slice(0, -1)
      this.redo = [...this.redo, undoRecordId]
    } else if (operation.fromStack === 'redo') {
      this.redo = this.redo.slice(0, -1)
      // Redo re-applies the original change by undoing its undo record.
      if (original?.undoOf !== undefined) this.undo = [...this.undo, original.undoOf]
    } else {
      // A history-page undo of any record: it leaves the stack, redo is dropped.
      this.undo = this.undo.filter((id) => id !== target)
      this.redo = []
    }
    return this.state()
  }
}

export function createCommandHarness(tasks: Task[] = []) {
  const store = new MemoryStore(tasks)
  const idCounts = new Map<string, number>()
  const service = new CommandService(store, {
    createId: (kind) => {
      const count = (idCounts.get(kind) ?? 0) + 1
      idCounts.set(kind, count)
      return `${kind}-${count}`
    },
    now: () => COMMAND_NOW,
  })

  return {
    service,
    store,
    owner: HUMAN_ACTOR,
    envelope(operations: Operation[]): CommandEnvelope {
      return { expectedRevision: store.read().revision, operations }
    },
    execute(operations: Operation[], actor: Actor = HUMAN_ACTOR) {
      return service.execute(actor, { expectedRevision: store.read().revision, operations })
    },
  }
}
