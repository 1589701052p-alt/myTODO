import type { WorkflowId, WorkspaceSnapshot } from '../../shared/model'
import { getTaskMap } from '../../shared/task-map'

export interface BoardLocalFilters {
  rootId: string
  templateId: 'all' | WorkflowId
}

export const DEFAULT_BOARD_LOCAL_FILTERS: BoardLocalFilters = { rootId: 'all', templateId: 'all' }

function subtreeTaskIds(snapshot: WorkspaceSnapshot, rootId: string): Set<string> {
  const ids = new Set<string>()
  const pending = [rootId]
  while (pending.length > 0) {
    const taskId = pending.pop()
    if (!taskId || ids.has(taskId)) continue
    ids.add(taskId)
    for (const task of snapshot.tasks) {
      if (task.parentId === taskId) pending.push(task.id)
    }
  }
  return ids
}

export function getBoardEligibleTaskIds(
  snapshot: WorkspaceSnapshot,
  filters: BoardLocalFilters,
): ReadonlySet<string> {
  const validRoot = filters.rootId !== 'all'
    && getTaskMap(snapshot).map((node) => node.task).some((task) => task.id === filters.rootId)
  const rootIds = validRoot
    ? subtreeTaskIds(snapshot, filters.rootId)
    : new Set(snapshot.tasks.map((task) => task.id))
  return new Set(snapshot.tasks.filter((task) => rootIds.has(task.id)
    && (filters.templateId === 'all' || task.templateId === filters.templateId)).map((task) => task.id))
}
