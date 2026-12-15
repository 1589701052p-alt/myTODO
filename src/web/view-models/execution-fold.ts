import type { ExecutionRowData } from './execution-row'

/** A displayed row plus the facts its fold control needs. */
export interface FoldedRow extends ExecutionRowData {
  /** Some displayed row nests under this one, so it owns a fold control. */
  hasChildren: boolean
  /** Its displayed children are hidden. */
  collapsed: boolean
  /** Displayed rows this row currently hides (0 while it is expanded). */
  hiddenCount: number
}

/** The displayed parent of a row; null for a top-level row. */
function parentOf(row: ExecutionRowData): string | null {
  const parentId = row.nestedUnder
  return parentId && parentId !== row.item.task.id ? parentId : null
}

/** Displayed ancestors of a row, nearest first; empty for a top-level row. */
function ancestorChain(row: ExecutionRowData, byId: ReadonlyMap<string, ExecutionRowData>): string[] {
  const chain: string[] = []
  const seen = new Set<string>([row.item.task.id])
  let parentId = parentOf(row)
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    chain.push(parentId)
    const parent = byId.get(parentId)
    if (!parent) break
    parentId = parentOf(parent)
  }
  return chain
}

/**
 * Hide the descendants of every collapsed parent. Only DISPLAYED ancestors
 * count: a row whose parent is filtered out is a top-level row and stays.
 * The input is the preorder output of `nestExecutionRows`; order is kept.
 */
export function foldExecutionRows(
  rows: readonly ExecutionRowData[],
  collapsedTaskIds: readonly string[],
): FoldedRow[] {
  const byId = new Map(rows.map((row) => [row.item.task.id, row]))
  const collapsed = new Set(collapsedTaskIds)
  const chains = new Map<string, string[]>()
  const descendants = new Map<string, number>()
  for (const row of rows) {
    const chain = ancestorChain(row, byId)
    chains.set(row.item.task.id, chain)
    for (const ancestorId of chain) descendants.set(ancestorId, (descendants.get(ancestorId) ?? 0) + 1)
  }
  const folded: FoldedRow[] = []
  for (const row of rows) {
    if (chains.get(row.item.task.id)!.some((ancestorId) => collapsed.has(ancestorId))) continue
    const count = descendants.get(row.item.task.id) ?? 0
    const isCollapsed = count > 0 && collapsed.has(row.item.task.id)
    folded.push({
      ...row,
      hasChildren: count > 0,
      collapsed: isCollapsed,
      hiddenCount: isCollapsed ? count : 0,
    })
  }
  return folded
}

/**
 * The displayed ancestors that currently hide `taskId`, nearest first; `null`
 * when the row is not in the list at all. Expanding these reveals the row.
 */
export function hiddenAncestors(
  rows: readonly ExecutionRowData[],
  collapsedTaskIds: readonly string[],
  taskId: string,
): string[] | null {
  const byId = new Map(rows.map((row) => [row.item.task.id, row]))
  const row = byId.get(taskId)
  if (!row) return null
  const collapsed = new Set(collapsedTaskIds)
  return ancestorChain(row, byId).filter((ancestorId) => collapsed.has(ancestorId))
}
