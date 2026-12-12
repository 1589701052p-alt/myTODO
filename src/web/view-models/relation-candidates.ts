import type { Dependency, Task, WorkspaceSnapshot } from '../../shared/model'

export type RelationType = 'depends-on' | 'blocks' | 'related'

export interface RelationOption {
  type: RelationType
  disabled: boolean
  reason: string
}

const REASON = {
  duplicate: '已有同样的关系',
  lineage: '上级与下级之间不能建依赖',
  cycle: '会形成循环',
  restore: '需先恢复',
  self: '不能关联自身',
} as const

const TYPES: readonly RelationType[] = ['depends-on', 'blocks', 'related']

/** Children of every task, even when the parent itself is missing from the snapshot. */
function childrenByParent(snapshot: WorkspaceSnapshot): Map<string, string[]> {
  const children = new Map<string, string[]>()
  for (const task of snapshot.tasks) {
    if (!task.parentId) continue
    const list = children.get(task.parentId) ?? []
    list.push(task.id)
    children.set(task.parentId, list)
  }
  return children
}

/** Transitive descendants, excluding the origin; a malformed parent chain cannot loop. */
function descendants(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const children = childrenByParent(snapshot)
  const found = new Set<string>()
  const pending = [taskId]
  while (pending.length > 0) {
    const current = pending.pop()!
    if (found.has(current)) continue
    if (current !== taskId) found.add(current)
    for (const child of children.get(current) ?? []) if (!found.has(child)) pending.push(child)
  }
  return found
}

/** Ancestors through parentId; cycle-safe for snapshots with a malformed hierarchy. */
function ancestors(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const byId = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const found = new Set<string>()
  const visited = new Set<string>([taskId])
  let current = byId.get(taskId)?.parentId ?? null
  while (current !== null && !visited.has(current)) {
    visited.add(current)
    found.add(current)
    current = byId.get(current)?.parentId ?? null
  }
  return found
}

/**
 * The effective blocking graph: every finish-to-start edge u → v (any source)
 * also reaches all descendants of v. It is a superset of the server's explicit
 * cycle graph, so an enabled option can never be rejected for forming a cycle.
 */
function effectiveSuccessors(snapshot: WorkspaceSnapshot, ignoredDependencyId?: string): Map<string, Set<string>> {
  const successors = new Map<string, Set<string>>()
  const add = (from: string, to: string) => {
    const list = successors.get(from) ?? new Set<string>()
    list.add(to)
    successors.set(from, list)
  }
  for (const dependency of snapshot.dependencies) {
    if (dependency.id === ignoredDependencyId || dependency.kind !== 'finish-to-start') continue
    add(dependency.predecessorId, dependency.successorId)
    for (const child of descendants(snapshot, dependency.successorId)) {
      add(dependency.predecessorId, child)
    }
  }
  return successors
}

function reaches(successors: Map<string, Set<string>>, from: string, to: string): boolean {
  const visited = new Set<string>([from])
  const pending = [from]
  while (pending.length > 0) {
    for (const next of successors.get(pending.pop()!) ?? []) {
      if (next === to) return true
      if (visited.has(next)) continue
      visited.add(next)
      pending.push(next)
    }
  }
  return false
}

function blocksForever(task: Task | undefined): boolean {
  return task?.lifecycle === 'archived' || task?.lifecycle === 'discarded'
}

/**
 * Exactly three options in a stable order. `related` is only subject to the
 * duplicate rule; the dependency types take the FIRST matching reason.
 */
export function relationOptions(
  snapshot: WorkspaceSnapshot,
  taskId: string,
  otherId: string,
  ignoredDependencyId?: string,
): RelationOption[] {
  // Historical self-loops exist in old data, but the server rejects every
  // replacement of one: 不能依赖或关联自身. Never offer a selectable type.
  if (otherId === taskId) {
    return TYPES.map((type) => ({ type, disabled: true, reason: REASON.self }))
  }
  const edges = snapshot.dependencies.filter((dependency) => dependency.id !== ignoredDependencyId)
  const duplicate = (type: RelationType): boolean => edges.some((edge: Dependency) => {
    if (type === 'related') {
      return edge.kind === 'related' && (
        (edge.predecessorId === taskId && edge.successorId === otherId)
        || (edge.predecessorId === otherId && edge.successorId === taskId)
      )
    }
    if (edge.kind !== 'finish-to-start') return false
    return type === 'depends-on'
      ? edge.predecessorId === otherId && edge.successorId === taskId
      : edge.predecessorId === taskId && edge.successorId === otherId
  })
  const lineage = ancestors(snapshot, taskId).has(otherId) || descendants(snapshot, taskId).has(otherId)
  const successors = effectiveSuccessors(snapshot, ignoredDependencyId)
  const byId = new Map(snapshot.tasks.map((task) => [task.id, task]))

  return TYPES.map((type): RelationOption => {
    if (duplicate(type)) return { type, disabled: true, reason: REASON.duplicate }
    if (type === 'related') return { type, disabled: false, reason: '' }
    if (lineage) return { type, disabled: true, reason: REASON.lineage }
    // depends-on: other → task; blocks: task → other.
    const predecessorId = type === 'depends-on' ? otherId : taskId
    const successorId = type === 'depends-on' ? taskId : otherId
    if (reaches(successors, successorId, predecessorId)) {
      return { type, disabled: true, reason: REASON.cycle }
    }
    if (blocksForever(byId.get(predecessorId))) return { type, disabled: true, reason: REASON.restore }
    return { type, disabled: false, reason: '' }
  })
}

/** The other endpoint of every dependency (any kind, either direction) touching taskId. */
export function relatedTaskIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const ids = new Set<string>()
  for (const dependency of snapshot.dependencies) {
    if (dependency.predecessorId === taskId) ids.add(dependency.successorId)
    if (dependency.successorId === taskId) ids.add(dependency.predecessorId)
  }
  return ids
}

/** Other endpoints of the finish-to-start edges touching taskId or any of its descendants. */
export function dependencyLinkedTaskIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const subtree = new Set<string>([taskId, ...descendants(snapshot, taskId)])
  const ids = new Set<string>()
  for (const dependency of snapshot.dependencies) {
    if (dependency.kind !== 'finish-to-start') continue
    const predecessorInside = subtree.has(dependency.predecessorId)
    const successorInside = subtree.has(dependency.successorId)
    if (predecessorInside && !successorInside) ids.add(dependency.successorId)
    if (successorInside && !predecessorInside) ids.add(dependency.predecessorId)
  }
  return ids
}

/** Each linked task and all its descendants make an unsafe parent candidate. */
export function conflictingParentIds(snapshot: WorkspaceSnapshot, linkedIds: Iterable<string>): Set<string> {
  const ids = new Set<string>()
  for (const linkedId of linkedIds) {
    ids.add(linkedId)
    for (const child of descendants(snapshot, linkedId)) ids.add(child)
  }
  return ids
}
