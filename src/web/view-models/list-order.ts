import type { Operation } from '../../shared/commands'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { buildSequenceReorderOperations } from '../components/create/create-operations'

/**
 * Canonical manual order shared by the concise list and its drag commands:
 * task.order first, id as the stable tie-break. Attention never enters here.
 */
export function compareTasksByOrder(left: Task, right: Task): number {
  return left.order - right.order || left.id.localeCompare(right.id)
}

/** Every sibling of a parent (or every root) in canonical order, including hidden tasks. */
export function canonicalSiblingIds(snapshot: WorkspaceSnapshot, parentId: string | null): string[] {
  return snapshot.tasks
    .filter((task) => (task.parentId ?? null) === parentId)
    .sort(compareTasksByOrder)
    .map((task) => task.id)
}

/**
 * Move a row to another row's position within the SAME sibling set. Both ids
 * must belong to that parentId; a cross-parent drop returns no operations.
 * Nested step reorders reuse the card's sequence helper: for a clean sequence
 * chain it keeps generated dependencies aligned with the new order; otherwise
 * it changes display order only. Roots only need task.move.
 */
export function buildListReorderOperations(
  snapshot: WorkspaceSnapshot,
  parentId: string | null,
  fromTaskId: string,
  toTaskId: string,
): Operation[] {
  const ids = canonicalSiblingIds(snapshot, parentId)
  const from = ids.indexOf(fromTaskId)
  const to = ids.indexOf(toTaskId)
  if (from < 0 || to < 0 || from === to) return []

  const reordered = [...ids]
  reordered.splice(from, 1)
  reordered.splice(to, 0, fromTaskId)
  if (parentId !== null) return buildSequenceReorderOperations(snapshot, parentId, reordered)

  const byId = new Map(snapshot.tasks.map((task) => [task.id, task]))
  return reordered.flatMap((taskId, order) => {
    const task = byId.get(taskId)!
    return task.order === order
      ? []
      : [{ type: 'task.move' as const, taskId, parentId: null, order }]
  })
}
