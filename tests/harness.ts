import { CommandService } from '../src/server/command-service'
import { RevisionConflict, type Store } from '../src/server/store'
import type { ChangeSet, CommandEnvelope, Operation } from '../src/shared/commands'
import {
  HUMAN_ACTOR,
  type Actor,
  type Dependency,
  type ProgressEntry,
  type Task,
  type WorkspaceSnapshot,
} from '../src/shared/model'

export const COMMAND_NOW = '2026-02-01T10:00:00.000Z'

function clone<T>(value: T): T {
  return structuredClone(value)
}

export class MemoryStore implements Store {
  commitCount = 0
  private snapshot: WorkspaceSnapshot
  private changeSets: ChangeSet[] = []

  constructor(tasks: Task[] = []) {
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

  commit(expectedRevision: number, changeSet: ChangeSet): void {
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
    this.changeSets.push(clone(changeSet))
    this.commitCount += 1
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
