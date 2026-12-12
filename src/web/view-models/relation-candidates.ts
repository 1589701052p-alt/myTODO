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

/** Both parent guards show the same localised diagnosis; pinned once. */
export const PARENT_CONFLICT_MESSAGE = '上级不能是它依赖或依赖它的任务（含其下级），请换一个上级或移除这条依赖。'

/** A candidate task / edge only needs the hierarchy or the dependency direction. */
interface TaskNode { id: string; parentId: string | null }
interface Edge { predecessorId: string; successorId: string; kind: Dependency['kind'] }

function fsEdge(predecessorId: string, successorId: string): Edge {
  return { predecessorId, successorId, kind: 'finish-to-start' }
}

/**
 * P(snapshot): `tail → head` means "tail waits for head". Every finish-to-start
 * edge u → v gives v → u and d → u for each descendant d of v (inheritance as
 * in getDependencyTargetIds); every ancestor A of a leaf L gives A → L (the
 * parent completion rule, assertAllLeafStepsComplete).
 */
export interface PrecedenceGraph {
  readonly waitsFor: ReadonlyMap<string, ReadonlySet<string>>
}

interface Hierarchy {
  children: Map<string, string[]>
  parentOf: Map<string, string | null>
  descendants: Map<string, ReadonlySet<string>>
  ancestors: Map<string, ReadonlySet<string>>
  leaves: readonly string[]
}

/** Hierarchy facts are memoised by the tasks array, so patching a candidate is cheap. */
const hierarchyCache = new WeakMap<object, Hierarchy>()

function hierarchyOf(tasks: readonly TaskNode[]): Hierarchy {
  const cached = hierarchyCache.get(tasks)
  if (cached) return cached
  const children = new Map<string, string[]>()
  const parentOf = new Map<string, string | null>()
  for (const task of tasks) {
    parentOf.set(task.id, task.parentId)
    if (!task.parentId) continue
    children.set(task.parentId, [...(children.get(task.parentId) ?? []), task.id])
  }
  const hierarchy: Hierarchy = {
    children,
    parentOf,
    descendants: new Map(),
    ancestors: new Map(),
    leaves: tasks.filter((task) => (children.get(task.id) ?? []).length === 0).map((task) => task.id),
  }
  hierarchyCache.set(tasks, hierarchy)
  return hierarchy
}

/** Transitive descendants, excluding the origin; a malformed parent chain cannot loop. */
function descendantsOf(hierarchy: Hierarchy, taskId: string): ReadonlySet<string> {
  const cached = hierarchy.descendants.get(taskId)
  if (cached) return cached
  const found = new Set<string>()
  const pending = [taskId]
  while (pending.length > 0) {
    const current = pending.pop()!
    if (found.has(current)) continue
    if (current !== taskId) found.add(current)
    for (const child of hierarchy.children.get(current) ?? []) if (!found.has(child)) pending.push(child)
  }
  hierarchy.descendants.set(taskId, found)
  return found
}

/** Ancestors through parentId; cycle-safe for snapshots with a malformed hierarchy. */
function ancestorsOf(hierarchy: Hierarchy, taskId: string): ReadonlySet<string> {
  const cached = hierarchy.ancestors.get(taskId)
  if (cached) return cached
  const found = new Set<string>()
  const visited = new Set<string>([taskId])
  let current = hierarchy.parentOf.get(taskId) ?? null
  while (current !== null && !visited.has(current)) {
    visited.add(current)
    found.add(current)
    current = hierarchy.parentOf.get(current) ?? null
  }
  hierarchy.ancestors.set(taskId, found)
  return found
}

function buildGraph(tasks: readonly TaskNode[], edges: readonly Edge[]): PrecedenceGraph {
  const hierarchy = hierarchyOf(tasks)
  const waitsFor = new Map<string, Set<string>>()
  const add = (tail: string, head: string) => {
    const heads = waitsFor.get(tail) ?? new Set<string>()
    heads.add(head)
    waitsFor.set(tail, heads)
  }
  // All sources are included: the client stays more conservative than the
  // server's explicit cycle check and than the real (human-report only) blocking.
  for (const edge of edges) {
    if (edge.kind !== 'finish-to-start') continue
    add(edge.successorId, edge.predecessorId)
    for (const descendant of descendantsOf(hierarchy, edge.successorId)) add(descendant, edge.predecessorId)
  }
  for (const leaf of hierarchy.leaves) {
    for (const ancestor of ancestorsOf(hierarchy, leaf)) add(ancestor, leaf)
  }
  return { waitsFor }
}

/** Built once per snapshot (and per ignored edge), never per option. */
const graphCache = new WeakMap<WorkspaceSnapshot, Map<string, PrecedenceGraph>>()

export function precedenceGraph(snapshot: WorkspaceSnapshot, ignoredDependencyId?: string): PrecedenceGraph {
  let byIgnoredEdge = graphCache.get(snapshot)
  if (!byIgnoredEdge) {
    byIgnoredEdge = new Map<string, PrecedenceGraph>()
    graphCache.set(snapshot, byIgnoredEdge)
  }
  const key = ignoredDependencyId ?? ''
  const cached = byIgnoredEdge.get(key)
  if (cached) return cached
  const edges = ignoredDependencyId === undefined
    ? snapshot.dependencies
    : snapshot.dependencies.filter((dependency) => dependency.id !== ignoredDependencyId)
  const graph = buildGraph(snapshot.tasks, edges)
  byIgnoredEdge.set(key, graph)
  return graph
}

function patchedGraph(
  snapshot: WorkspaceSnapshot,
  tasks: readonly TaskNode[],
  extraEdges: readonly Edge[],
  ignoredDependencyId?: string,
): PrecedenceGraph {
  const edges: Edge[] = snapshot.dependencies
    .filter((dependency) => dependency.id !== ignoredDependencyId)
    .map((dependency) => dependency)
  edges.push(...extraEdges)
  return buildGraph(tasks, edges)
}

function reaches(graph: PrecedenceGraph, from: string, to: string): boolean {
  // A self-loop counts as a cycle; the head of a post-only edge is `from`.
  if (from === to) return true
  const visited = new Set<string>([from])
  const pending = [from]
  while (pending.length > 0) {
    for (const next of graph.waitsFor.get(pending.pop()!) ?? []) {
      if (next === to) return true
      if (visited.has(next)) continue
      visited.add(next)
      pending.push(next)
    }
  }
  return false
}

/**
 * Unsafe iff some edge of P(after) \ P(before) has its head reaching its tail in
 * P(after). Disappearing edges are ignored, and a cycle that already exists in
 * the pre-state cannot grey out unrelated candidates.
 */
export function createsWaitCycle(before: PrecedenceGraph, after: PrecedenceGraph): boolean {
  for (const [tail, heads] of after.waitsFor) {
    const existing = before.waitsFor.get(tail)
    for (const head of heads) {
      if (existing?.has(head)) continue
      if (reaches(after, head, tail)) return true
    }
  }
  return false
}

/** Entry point 1: adding / adjusting a relation, candidate edge pred → succ. */
export function relationCreatesWaitCycle(
  snapshot: WorkspaceSnapshot,
  predecessorId: string,
  successorId: string,
  ignoredDependencyId?: string,
): boolean {
  return createsWaitCycle(
    precedenceGraph(snapshot, ignoredDependencyId),
    patchedGraph(snapshot, snapshot.tasks, [fsEdge(predecessorId, successorId)], ignoredDependencyId),
  )
}

/** The selections of the create dialog that can affect the wait-for graph. */
export interface CreateRelationSelection {
  parentId: string | null
  dependsOnIds: readonly string[]
  successorIds: readonly string[]
}

/** The new root is a leaf; its internal steps belong to the batch, not to this guard. */
const NEW_TASK_ID = '\0guided-create-task'

/** Entry point 2: P(snapshot + N), where N is the new leaf task with its relations. */
export function createPrecedenceGraph(
  snapshot: WorkspaceSnapshot,
  relations: CreateRelationSelection,
  newTaskId = NEW_TASK_ID,
): PrecedenceGraph {
  const tasks: TaskNode[] = [...snapshot.tasks, { id: newTaskId, parentId: relations.parentId }]
  const extraEdges: Edge[] = [
    ...relations.dependsOnIds.map((id) => fsEdge(id, newTaskId)),
    ...relations.successorIds.map((id) => fsEdge(newTaskId, id)),
  ]
  return patchedGraph(snapshot, tasks, extraEdges)
}

export function createCreatesWaitCycle(snapshot: WorkspaceSnapshot, relations: CreateRelationSelection): boolean {
  return createsWaitCycle(precedenceGraph(snapshot), createPrecedenceGraph(snapshot, relations))
}

/** Per-parent disabled options for the dialog's parent select and submit guard. */
export function createParentConflicts(snapshot: WorkspaceSnapshot, relations: CreateRelationSelection): Set<string> {
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    if (createCreatesWaitCycle(snapshot, { ...relations, parentId: task.id })) conflicts.add(task.id)
  }
  return conflicts
}

/**
 * Per-option guard for the dialog's dependsOn / successor pickers. It protects
 * the new task's OWN relation combination (N5); parent-related cycles belong to
 * the parent select and the submit guard, so the parent selection is ignored
 * here. `before` is the hypothetical graph holding N plus the current
 * selections, so only the option that actually closes a cycle is disabled (an
 * already-unsafe draft is refused at submit, not used to grey out the picker).
 */
export function createRelationConflicts(
  snapshot: WorkspaceSnapshot,
  relations: CreateRelationSelection,
  key: 'dependsOnIds' | 'successorIds',
): Set<string> {
  const selected = key === 'dependsOnIds' ? relations.dependsOnIds : relations.successorIds
  // Neutralise the parent only for this option-level check: the guard covers
  // N → u … v → N, not ancestor-waits-for-leaf edges introduced by a parent.
  const ownRelations: CreateRelationSelection = { ...relations, parentId: null }
  const before = createPrecedenceGraph(snapshot, ownRelations)
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    if (selected.includes(task.id)) continue
    const after = createPrecedenceGraph(snapshot, { ...ownRelations, [key]: [...selected, task.id] })
    if (createsWaitCycle(before, after)) conflicts.add(task.id)
  }
  return conflicts
}

/** Entry point 3: P(snapshot with T.parentId = parentId). */
export function reparentPrecedenceGraph(
  snapshot: WorkspaceSnapshot,
  taskId: string,
  parentId: string | null,
): PrecedenceGraph {
  return patchedGraph(snapshot, snapshot.tasks.map((task) =>
    task.id === taskId ? { ...task, parentId } : task), [])
}

export function reparentCreatesWaitCycle(snapshot: WorkspaceSnapshot, taskId: string, parentId: string | null): boolean {
  return createsWaitCycle(precedenceGraph(snapshot), reparentPrecedenceGraph(snapshot, taskId, parentId))
}

/** Only real parent candidates are evaluated; the component excludes the subtree itself. */
export function conflictingReparentIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const excluded = new Set<string>([taskId, ...descendantsOf(hierarchyOf(snapshot.tasks), taskId)])
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    if (excluded.has(task.id)) continue
    if (reparentCreatesWaitCycle(snapshot, taskId, task.id)) conflicts.add(task.id)
  }
  return conflicts
}

/** Entry point 4: P(snapshot + new leaf steps + tail edges + the new chain). */
export function appendStepsPrecedenceGraph(
  snapshot: WorkspaceSnapshot,
  parentId: string,
  newStepIds: readonly string[],
  tailIds: readonly string[],
): PrecedenceGraph {
  const tasks: TaskNode[] = [...snapshot.tasks, ...newStepIds.map((id) => ({ id, parentId }))]
  const extraEdges: Edge[] = []
  if (newStepIds.length > 0) {
    for (const tailId of tailIds) extraEdges.push(fsEdge(tailId, newStepIds[0]))
    for (let index = 1; index < newStepIds.length; index += 1) {
      extraEdges.push(fsEdge(newStepIds[index - 1], newStepIds[index]))
    }
  }
  return patchedGraph(snapshot, tasks, extraEdges)
}

export function appendStepsCreatesWaitCycle(
  snapshot: WorkspaceSnapshot,
  parentId: string,
  newStepIds: readonly string[],
  tailIds: readonly string[],
): boolean {
  return createsWaitCycle(
    precedenceGraph(snapshot),
    appendStepsPrecedenceGraph(snapshot, parentId, newStepIds, tailIds),
  )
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
  const hierarchy = hierarchyOf(snapshot.tasks)
  const lineage = ancestorsOf(hierarchy, taskId).has(otherId) || descendantsOf(hierarchy, taskId).has(otherId)
  const byId = new Map(snapshot.tasks.map((task) => [task.id, task]))

  return TYPES.map((type): RelationOption => {
    if (duplicate(type)) return { type, disabled: true, reason: REASON.duplicate }
    if (type === 'related') return { type, disabled: false, reason: '' }
    if (lineage) return { type, disabled: true, reason: REASON.lineage }
    // depends-on: other → task; blocks: task → other.
    const predecessorId = type === 'depends-on' ? otherId : taskId
    const successorId = type === 'depends-on' ? taskId : otherId
    if (relationCreatesWaitCycle(snapshot, predecessorId, successorId, ignoredDependencyId)) {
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
