import type { ChangeSet, EntityChange } from '../shared/commands'
import type {
  Dependency,
  ProgressEntry,
  Task,
  WorkspaceSnapshot,
} from '../shared/model'

export class UndoConflict extends Error {
  constructor(
    readonly changeSetId: string,
    readonly entityType: EntityChange['entityType'],
    readonly entityId: string,
    reason = 'the entity has changed since the original changeset',
  ) {
    super(`Cannot undo changeset ${changeSetId} for ${entityType} ${entityId}: ${reason}`)
    this.name = 'UndoConflict'
  }
}

export interface UndoPlan {
  changes: EntityChange[]
  changedTaskIds: string[]
}

type Entity = Task | Dependency | ProgressEntry

function clone<T>(value: T): T {
  return structuredClone(value)
}

function findEntity(
  snapshot: WorkspaceSnapshot,
  entityType: EntityChange['entityType'],
  entityId: string,
): Entity | null {
  switch (entityType) {
    case 'task':
      return snapshot.tasks.find((task) => task.id === entityId) ?? null
    case 'dependency':
      return snapshot.dependencies.find((dependency) => dependency.id === entityId) ?? null
    case 'progress-entry':
      return snapshot.progressEntries.find((entry) => entry.id === entityId) ?? null
  }
}

function applyChange(snapshot: WorkspaceSnapshot, change: EntityChange): void {
  if (change.entityType === 'task') {
    const index = snapshot.tasks.findIndex((task) => task.id === change.entityId)
    if (change.after === null) {
      if (index >= 0) snapshot.tasks.splice(index, 1)
    } else if (index >= 0) {
      snapshot.tasks[index] = clone(change.after) as Task
    } else {
      snapshot.tasks.push(clone(change.after) as Task)
    }
  } else if (change.entityType === 'dependency') {
    const index = snapshot.dependencies.findIndex(
      (dependency) => dependency.id === change.entityId,
    )
    if (change.after === null) {
      if (index >= 0) snapshot.dependencies.splice(index, 1)
    } else if (index >= 0) {
      snapshot.dependencies[index] = clone(change.after) as Dependency
    } else {
      snapshot.dependencies.push(clone(change.after) as Dependency)
    }
  } else {
    const index = snapshot.progressEntries.findIndex((entry) => entry.id === change.entityId)
    if (change.after === null) {
      if (index >= 0) snapshot.progressEntries.splice(index, 1)
    } else if (index >= 0) {
      snapshot.progressEntries[index] = clone(change.after) as ProgressEntry
    } else {
      snapshot.progressEntries.push(clone(change.after) as ProgressEntry)
    }
  }
}

function assertReferencesRemainValid(
  snapshot: WorkspaceSnapshot,
  changeSetId: string,
): void {
  const taskIds = new Set(snapshot.tasks.map((task) => task.id))
  const conflict = (entityType: EntityChange['entityType'], entityId: string): never => {
    throw new UndoConflict(
      changeSetId,
      entityType,
      entityId,
      'the inverse changes would orphan an entity reference',
    )
  }

  for (const task of snapshot.tasks) {
    if ((task.parentId !== null && !taskIds.has(task.parentId))
      || (task.originTaskId !== null && !taskIds.has(task.originTaskId))) {
      conflict('task', task.id)
    }
  }
  for (const dependency of snapshot.dependencies) {
    if (!taskIds.has(dependency.predecessorId) || !taskIds.has(dependency.successorId)) {
      conflict('dependency', dependency.id)
    }
  }
  for (const entry of snapshot.progressEntries) {
    if (!taskIds.has(entry.taskId)) conflict('progress-entry', entry.id)
  }
}

export function buildUndoPlan(
  snapshot: WorkspaceSnapshot,
  original: ChangeSet,
  workspaceRevision: number,
  timestamp: string,
  changesToUndo: EntityChange[] = original.changes,
): UndoPlan {
  for (const change of changesToUndo) {
    const current = findEntity(snapshot, change.entityType, change.entityId)
    if (change.after === null) {
      if (current !== null) {
        throw new UndoConflict(original.id, change.entityType, change.entityId)
      }
    } else if (current === null || current.revision !== change.after.revision) {
      throw new UndoConflict(original.id, change.entityType, change.entityId)
    }
  }

  const draft = clone(snapshot)
  const changes: EntityChange[] = []
  for (const originalChange of [...changesToUndo].reverse()) {
    const current = findEntity(draft, originalChange.entityType, originalChange.entityId)
    const after = clone(originalChange.before)
    if (after !== null) {
      after.revision = workspaceRevision
      if (originalChange.entityType === 'task') (after as Task).updatedAt = timestamp
    }
    const inverse: EntityChange = {
      entityType: originalChange.entityType,
      entityId: originalChange.entityId,
      before: clone(current),
      after,
    }
    changes.push(inverse)
    applyChange(draft, inverse)
  }

  assertReferencesRemainValid(draft, original.id)
  return {
    changes,
    changedTaskIds: changes
      .filter((change) => change.entityType === 'task')
      .map((change) => change.entityId),
  }
}
