import type { ChangeSet, EntityChange } from '../shared/commands'
import { STALE_UNDO_MESSAGE } from '../shared/commands'
import type {
  Dependency,
  ProgressEntry,
  Task,
  WorkspaceSnapshot,
} from '../shared/model'

import {
  assertAcyclicDependencies,
  assertAcyclicTaskHierarchy,
  assertNoDuplicateDependencies,
  undoDependencyCycleCopy,
} from './invariants'

const entityLabels: Record<EntityChange['entityType'], string> = {
  task: '任务',
  dependency: '依赖关系',
  'progress-entry': '进展记录',
}

export class UndoConflict extends Error {
  constructor(
    readonly changeSetId: string,
    readonly entityType: EntityChange['entityType'],
    readonly entityId: string,
    reason = '该实体在这次变更之后又被修改，无法撤销',
  ) {
    super(`无法撤销变更集 ${changeSetId} 的${entityLabels[entityType]} ${entityId}：${reason}`)
    this.name = 'UndoConflict'
  }
}

/** Ctrl+Z / Ctrl+Y targeted a step that is no longer the top of its stack. */
export class UndoStackChanged extends Error {
  constructor() {
    super(STALE_UNDO_MESSAGE)
    this.name = 'UndoStackChanged'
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
      '撤销后会让引用它的数据悬空，无法撤销',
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

/** Key-order-independent structural equality, ignoring bookkeeping fields. */
function sameContent(left: unknown, right: unknown, ignored: ReadonlySet<string>): boolean {
  if (left === right) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((item, index) => sameContent(item, right[index], ignored))
  }
  if (typeof left === 'object' && left !== null && typeof right === 'object' && right !== null) {
    const leftRecord = left as Record<string, unknown>
    const rightRecord = right as Record<string, unknown>
    const keys = Object.keys(leftRecord).filter((key) => !ignored.has(key))
    const rightKeys = Object.keys(rightRecord).filter((key) => !ignored.has(key))
    if (keys.length !== rightKeys.length) return false
    return keys.every((key) =>
      Object.prototype.hasOwnProperty.call(rightRecord, key)
      && sameContent(leftRecord[key], rightRecord[key], ignored))
  }
  return false
}

/** An undo→redo cycle restores the SAME content with a newer revision. */
function matchesOriginalContent(
  current: Entity,
  after: Entity,
  entityType: EntityChange['entityType'],
): boolean {
  const ignored = entityType === 'task'
    ? new Set(['revision', 'updatedAt'])
    : new Set(['revision'])
  return sameContent(current, after, ignored)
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
    } else if (current === null || (current.revision !== change.after.revision
      && !matchesOriginalContent(current, change.after, change.entityType))) {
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
  // A per-operation (or later-changeset) undo lands on a state the command path
  // never validated: re-run its structural guards BEFORE anything is committed.
  assertAcyclicDependencies(draft.dependencies, draft.tasks, undoDependencyCycleCopy)
  assertAcyclicTaskHierarchy(draft.tasks)
  assertNoDuplicateDependencies(draft.dependencies, draft.tasks)
  return {
    changes,
    changedTaskIds: changes
      .filter((change) => change.entityType === 'task')
      .map((change) => change.entityId),
  }
}
