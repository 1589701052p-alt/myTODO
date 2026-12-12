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

/** A cycle made only by the new task's own relations has no parent to change. */
export const RELATION_CONFLICT_MESSAGE = '所选的前置任务与后续任务之间已经互相等待，会形成循环，请去掉其中一条关系。'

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
  // The origin counts as seen, so a self-parented task (only direct DB edits
  // can produce one) terminates instead of looping forever. Acyclic trees
  // reach every node by exactly one path, so the result is unchanged for them.
  const seen = new Set<string>([taskId])
  const pending = [taskId]
  while (pending.length > 0) {
    const current = pending.pop()!
    if (current !== taskId) found.add(current)
    for (const child of hierarchy.children.get(current) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      pending.push(child)
    }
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

/** True when a parentId chain loops; only direct DB edits can produce one. */
const cyclicHierarchyCache = new WeakMap<object, boolean>()

function hierarchyIsCyclic(tasks: readonly TaskNode[]): boolean {
  const cached = cyclicHierarchyCache.get(tasks)
  if (cached !== undefined) return cached
  const { parentOf } = hierarchyOf(tasks)
  let cyclic = false
  for (const task of tasks) {
    const seen = new Set<string>([task.id])
    let current = parentOf.get(task.id) ?? null
    while (current !== null && !seen.has(current)) {
      seen.add(current)
      current = parentOf.get(current) ?? null
    }
    if (current !== null) {
      cyclic = true
      break
    }
  }
  cyclicHierarchyCache.set(tasks, cyclic)
  return cyclic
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

/**
 * Incremental fast path. A Patch holds POST-ONLY edges (`tail → heads`).
 * `cycleInPatch` decides the same question as `createsWaitCycle(before, after)`
 * without building `after`: reachability runs over `base − removed ∪ added`,
 * which is exactly P(after) when the patch was derived from the definition.
 */
export type PrecedencePatch = ReadonlyMap<string, ReadonlySet<string>>

interface GuardPatch {
  added: PrecedencePatch
  /** Base edges that disappear in P(after); they must not be used in a path. */
  removed: PrecedencePatch
}

interface PatchDraft {
  added: Map<string, Set<string>>
  removed: Map<string, Set<string>>
}

function newPatch(): PatchDraft {
  return { added: new Map(), removed: new Map() }
}

function patchAdd(draft: PatchDraft, tail: string, head: string): void {
  const heads = draft.added.get(tail) ?? new Set<string>()
  heads.add(head)
  draft.added.set(tail, heads)
}

const EMPTY_HEADS: ReadonlySet<string> = new Set<string>()

export function cycleInPatch(
  before: PrecedenceGraph,
  added: PrecedencePatch,
  removed?: PrecedencePatch,
): boolean {
  const adjacency = new Map<string, ReadonlySet<string>>()
  const headsOf = (tail: string): ReadonlySet<string> => {
    const cached = adjacency.get(tail)
    if (cached) return cached
    const base = before.waitsFor.get(tail)
    const gone = removed?.get(tail)
    const extra = added.get(tail)
    if (!gone && !extra) {
      const result = base ?? EMPTY_HEADS
      adjacency.set(tail, result)
      return result
    }
    const heads = new Set<string>()
    for (const head of base ?? []) if (!gone?.has(head)) heads.add(head)
    for (const head of extra ?? []) heads.add(head)
    adjacency.set(tail, heads)
    return heads
  }
  // At most ONE reachability search per distinct head, shared by every post-only
  // edge with that head. Including the head itself makes a self-loop count.
  const reachableFrom = new Map<string, ReadonlySet<string>>()
  const reachable = (head: string): ReadonlySet<string> => {
    const cached = reachableFrom.get(head)
    if (cached) return cached
    const seen = new Set<string>([head])
    const pending = [head]
    while (pending.length > 0) {
      for (const next of headsOf(pending.pop()!)) {
        if (seen.has(next)) continue
        seen.add(next)
        pending.push(next)
      }
    }
    reachableFrom.set(head, seen)
    return seen
  }
  for (const [tail, heads] of added) {
    const existing = before.waitsFor.get(tail)
    for (const head of heads) {
      if (existing?.has(head)) continue
      if (reachable(head).has(tail)) return true
    }
  }
  return false
}

/** Cheap facts about a patched hierarchy, used to decide if a BASE edge survives. */
interface AfterShape {
  ancestors(id: string): ReadonlySet<string>
  isLeaf(id: string): boolean
}

/** predecessor → successors of all finish-to-start edges; once per snapshot. */
const forwardCache = new WeakMap<WorkspaceSnapshot, Map<string, ReadonlySet<string>>>()

function successorsOfPredecessor(snapshot: WorkspaceSnapshot): Map<string, ReadonlySet<string>> {
  const cached = forwardCache.get(snapshot)
  if (cached) return cached
  const forward = new Map<string, Set<string>>()
  for (const dependency of snapshot.dependencies) {
    if (dependency.kind !== 'finish-to-start') continue
    const successors = forward.get(dependency.predecessorId) ?? new Set<string>()
    successors.add(dependency.successorId)
    forward.set(dependency.predecessorId, successors)
  }
  forwardCache.set(snapshot, forward)
  return forward
}

/** Membership of ONE wait edge in P(after), from the definition (no graph build). */
function edgeExistsInAfter(snapshot: WorkspaceSnapshot, shape: AfterShape, tail: string, head: string): boolean {
  for (const successor of successorsOfPredecessor(snapshot).get(head) ?? []) {
    if (successor === tail || shape.ancestors(tail).has(successor)) return true
  }
  return shape.isLeaf(head) && shape.ancestors(head).has(tail)
}

/**
 * Disappearing edges, computed EXACTLY: only tails touched by the change can
 * lose an edge, and each base edge is kept unless P(after) really drops it.
 * This avoids falsely removing an edge that survives through another dependency.
 */
function exactRemovals(
  before: PrecedenceGraph,
  snapshot: WorkspaceSnapshot,
  shape: AfterShape,
  added: PrecedencePatch,
  affectedTails: Iterable<string>,
  candidateHeads: ReadonlySet<string>,
): Map<string, Set<string>> {
  const removed = new Map<string, Set<string>>()
  const tails = new Set<string>([...affectedTails, ...added.keys()])
  for (const tail of tails) {
    for (const head of before.waitsFor.get(tail) ?? []) {
      // Only heads touched by the change can disappear; skip untouched edges.
      if (!candidateHeads.has(head)) continue
      if (edgeExistsInAfter(snapshot, shape, tail, head)) continue
      const heads = removed.get(tail) ?? new Set<string>()
      heads.add(head)
      removed.set(tail, heads)
    }
  }
  return removed
}

/** Hierarchy = base + new leaves under parentId (or root leaves). */
function addedLeavesShape(hierarchy: Hierarchy, parentId: string | null, newIds: readonly string[]): AfterShape {
  const added = new Set(newIds)
  const leafAncestors = new Set(newAncestors(hierarchy, parentId))
  return {
    ancestors: (id) => added.has(id) ? leafAncestors : ancestorsOf(hierarchy, id),
    isLeaf: (id) => added.has(id) ? true
      : id === parentId ? false : (hierarchy.children.get(id) ?? []).length === 0,
  }
}

/** Ancestors after reparenting `taskId`: only that one parentId changes. */
function ancestorsAfterMove(hierarchy: Hierarchy, taskId: string, parentId: string | null, id: string): ReadonlySet<string> {
  const found = new Set<string>()
  const visited = new Set<string>([id])
  let current = id === taskId ? parentId : (hierarchy.parentOf.get(id) ?? null)
  while (current !== null && !visited.has(current)) {
    visited.add(current)
    found.add(current)
    current = current === taskId ? parentId : (hierarchy.parentOf.get(current) ?? null)
  }
  return found
}

function movedShape(hierarchy: Hierarchy, taskId: string, parentId: string | null): AfterShape {
  const oldParent = hierarchy.parentOf.get(taskId) ?? null
  const ancestorsCache = new Map<string, ReadonlySet<string>>()
  const ancestors = (id: string): ReadonlySet<string> => {
    const cached = ancestorsCache.get(id)
    if (cached) return cached
    const found = ancestorsAfterMove(hierarchy, taskId, parentId, id)
    ancestorsCache.set(id, found)
    return found
  }
  return {
    ancestors,
    isLeaf: (id) => {
      const children = hierarchy.children.get(id) ?? []
      if (id === oldParent && parentId !== oldParent) return children.length === 1
      if (id === parentId && parentId !== null) return false
      return children.length === 0
    },
  }
}

/** successor → predecessors of all finish-to-start edges; once per snapshot. */
const blockersCache = new WeakMap<WorkspaceSnapshot, Map<string, ReadonlySet<string>>>()

function blockersOf(snapshot: WorkspaceSnapshot): Map<string, ReadonlySet<string>> {
  const cached = blockersCache.get(snapshot)
  if (cached) return cached
  const blockers = new Map<string, Set<string>>()
  for (const dependency of snapshot.dependencies) {
    if (dependency.kind !== 'finish-to-start') continue
    const predecessors = blockers.get(dependency.successorId) ?? new Set<string>()
    predecessors.add(dependency.predecessorId)
    blockers.set(dependency.successorId, predecessors)
  }
  blockersCache.set(snapshot, blockers)
  return blockers
}

/** Ancestors of the new leaf N, including its parent P, in the BASE hierarchy. */
function newAncestors(hierarchy: Hierarchy, parentId: string | null): string[] {
  return parentId === null ? [] : [parentId, ...ancestorsOf(hierarchy, parentId)]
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

/**
 * Post-only edges for P(snapshot + N): dependency edges involving N, their
 * inheritance copies, inheritance copies of existing blockers of N's new
 * ancestors, parent-completion edges to the new leaf N, and the completion
 * edges that disappear when P itself stops being a leaf.
 */
function createDialogPatch(
  snapshot: WorkspaceSnapshot,
  relations: CreateRelationSelection,
  parentId: string | null,
): GuardPatch {
  const hierarchy = hierarchyOf(snapshot.tasks)
  const blockers = blockersOf(snapshot)
  const ancestors = newAncestors(hierarchy, parentId)
  const ancestorSet = new Set(ancestors)
  const draft = newPatch()
  for (const id of relations.dependsOnIds) patchAdd(draft, NEW_TASK_ID, id)
  for (const id of relations.successorIds) {
    patchAdd(draft, id, NEW_TASK_ID)
    for (const descendant of descendantsOf(hierarchy, id)) patchAdd(draft, descendant, NEW_TASK_ID)
    // In the after hierarchy N is a descendant of Y when Y is its ancestor.
    if (ancestorSet.has(id)) patchAdd(draft, NEW_TASK_ID, NEW_TASK_ID)
  }
  for (const ancestor of ancestors) {
    patchAdd(draft, ancestor, NEW_TASK_ID)
    for (const blocker of blockers.get(ancestor) ?? []) patchAdd(draft, NEW_TASK_ID, blocker)
  }
  // P stops being a leaf: which of its completion edges really disappear is
  // decided by P(after)'s definition, not by a hand-written subtraction.
  draft.removed = exactRemovals(
    precedenceGraph(snapshot), snapshot,
    addedLeavesShape(hierarchy, parentId, [NEW_TASK_ID]),
    draft.added, ancestors,
    new Set(parentId === null ? [] : [parentId]),
  )
  return draft
}

/** Per-parent disabled options for the dialog's parent select and submit guard. */
export function createParentConflicts(snapshot: WorkspaceSnapshot, relations: CreateRelationSelection): Set<string> {
  const before = precedenceGraph(snapshot)
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    const patch = createDialogPatch(snapshot, relations, task.id)
    if (cycleInPatch(before, patch.added, patch.removed)) conflicts.add(task.id)
  }
  return conflicts
}

/** Post-only edges for adding ONE relation to the dialog's own (parent-free) N. */
function createRelationOptionPatch(
  snapshot: WorkspaceSnapshot,
  key: 'dependsOnIds' | 'successorIds',
  otherId: string,
): PrecedencePatch {
  const draft = newPatch()
  if (key === 'dependsOnIds') {
    patchAdd(draft, NEW_TASK_ID, otherId)
  } else {
    patchAdd(draft, otherId, NEW_TASK_ID)
    for (const descendant of descendantsOf(hierarchyOf(snapshot.tasks), otherId)) {
      patchAdd(draft, descendant, NEW_TASK_ID)
    }
  }
  return draft.added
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
    const patch = createRelationOptionPatch(snapshot, key, task.id)
    if (cycleInPatch(before, patch)) conflicts.add(task.id)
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

/**
 * Post-only and disappearing edges for P(snapshot with T.parentId = parentId).
 * `S` = moved subtree; `newAnc` = {P} ∪ ancestors(P). Edges appear/disappear
 * exactly where descendants(v) or the ancestor chain of a leaf changes.
 * Returns null for a would-be cyclic hierarchy (the reference handles those).
 */
function reparentPatch(snapshot: WorkspaceSnapshot, taskId: string, parentId: string | null): GuardPatch | null {
  const hierarchy = hierarchyOf(snapshot.tasks)
  const subtree = new Set<string>([taskId, ...descendantsOf(hierarchy, taskId)])
  if (parentId !== null && subtree.has(parentId)) return null
  const newAnc = new Set(newAncestors(hierarchy, parentId))
  const oldAnc = ancestorsOf(hierarchy, taskId)
  const blockers = blockersOf(snapshot)
  const leaves = [...subtree].filter((id) => (hierarchy.children.get(id) ?? []).length === 0)
  const draft = newPatch()
  // Inheritance: descendants(A) gains S for A ∈ newAnc; completion: A waits for moved leaves.
  for (const ancestor of newAnc) {
    for (const blocker of blockers.get(ancestor) ?? []) {
      for (const member of subtree) patchAdd(draft, member, blocker)
    }
    for (const leaf of leaves) patchAdd(draft, ancestor, leaf)
  }
  // Inheritance/completion edges of old ancestors that are no longer ancestors
  // are only CANDIDATES for removal; exactRemovals keeps the ones that survive
  // through another dependency.
  const affected = new Set<string>([...subtree, ...oldAnc, ...newAnc])
  const oldParent = hierarchy.parentOf.get(taskId) ?? null
  if (oldParent !== null) {
    affected.add(oldParent)
    for (const ancestor of ancestorsOf(hierarchy, oldParent)) affected.add(ancestor)
  }
  if (parentId !== null) for (const ancestor of ancestorsOf(hierarchy, parentId)) affected.add(ancestor)
  const candidateHeads = new Set<string>(leaves)
  if (parentId !== null && (hierarchy.children.get(parentId) ?? []).length === 0) candidateHeads.add(parentId)
  for (const ancestor of oldAnc) {
    if (newAnc.has(ancestor)) continue
    for (const blocker of blockers.get(ancestor) ?? []) candidateHeads.add(blocker)
  }
  // The old parent can become a new leaf when T was its only child; its own
  // ancestors then wait for it. (Only T's parentId changes.)
  if (oldParent !== null && parentId !== oldParent
    && (hierarchy.children.get(oldParent) ?? []).length === 1) {
    for (const ancestor of ancestorsOf(hierarchy, oldParent)) patchAdd(draft, ancestor, oldParent)
  }
  draft.removed = exactRemovals(
    precedenceGraph(snapshot), snapshot,
    movedShape(hierarchy, taskId, parentId),
    draft.added, affected, candidateHeads,
  )
  return draft
}

/** Only real parent candidates are evaluated; the component excludes the subtree itself. */
export function conflictingReparentIds(snapshot: WorkspaceSnapshot, taskId: string): Set<string> {
  const hierarchy = hierarchyOf(snapshot.tasks)
  const excluded = new Set<string>([taskId, ...descendantsOf(hierarchy, taskId)])
  const before = precedenceGraph(snapshot)
  // A pre-existing parentId cycle breaks the tree assumptions of the patch, so
  // the validated reference answers instead (never over-blocks, never misses).
  const useReference = hierarchyIsCyclic(snapshot.tasks)
  const conflicts = new Set<string>()
  for (const task of snapshot.tasks) {
    if (excluded.has(task.id)) continue
    const patch = useReference ? null : reparentPatch(snapshot, taskId, task.id)
    const unsafe = patch === null
      ? reparentCreatesWaitCycle(snapshot, taskId, task.id)
      : cycleInPatch(before, patch.added, patch.removed)
    if (unsafe) conflicts.add(task.id)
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

/** Post-only edges for P(snapshot + new leaf steps + tail edges + the new chain). */
function appendStepsPatch(
  snapshot: WorkspaceSnapshot,
  parentId: string,
  newStepIds: readonly string[],
  tailIds: readonly string[],
): GuardPatch {
  const hierarchy = hierarchyOf(snapshot.tasks)
  const blockers = blockersOf(snapshot)
  const ancestors = newAncestors(hierarchy, parentId)
  const draft = newPatch()
  if (newStepIds.length > 0) {
    for (const tailId of tailIds) patchAdd(draft, newStepIds[0], tailId)
    for (let index = 1; index < newStepIds.length; index += 1) {
      patchAdd(draft, newStepIds[index], newStepIds[index - 1])
    }
    for (const stepId of newStepIds) {
      for (const ancestor of ancestors) {
        patchAdd(draft, ancestor, stepId)
        for (const blocker of blockers.get(ancestor) ?? []) patchAdd(draft, stepId, blocker)
      }
    }
    draft.removed = exactRemovals(
      precedenceGraph(snapshot), snapshot,
      addedLeavesShape(hierarchy, parentId, newStepIds),
      draft.added, [...ancestors, ...newStepIds],
      new Set(parentId === null ? [] : [parentId]),
    )
  }
  return draft
}

export function appendStepsCreatesWaitCycle(
  snapshot: WorkspaceSnapshot,
  parentId: string,
  newStepIds: readonly string[],
  tailIds: readonly string[],
): boolean {
  const patch = appendStepsPatch(snapshot, parentId, newStepIds, tailIds)
  return cycleInPatch(precedenceGraph(snapshot), patch.added, patch.removed)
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
