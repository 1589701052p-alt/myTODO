import { getAvailability, type Availability } from '../../shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../../shared/model'
import { hasProgress } from '../../shared/progress-pair'
import { STATUS_WORDS } from './execution-row'
import { formatTaskStage, formatTaskTitle } from './task-display'

export interface DependencyGraphBlocker {
  dependencyId: string
  predecessorTaskId: string
  predecessorTitle: string
  inheritedFromTaskId: string | null
  inheritedFromTitle: string | null
}

/** A leaf task's node rect. Parents with visible children are title bands only. */
export interface DependencyGraphNode {
  taskId: string
  title: string
  x: number
  y: number
  width: number
  height: number
  stageLabel: string
  availability: Availability
  completed: boolean
  blockers: DependencyGraphBlocker[]
  progress: DependencyGraphProgress | null
  criteria: DependencyGraphCriteria | null
}

export interface DependencyGraphRect {
  x: number
  y: number
  width: number
  height: number
}

/** User-entered progress; the graph draws a bar only when a task has one. */
export interface DependencyGraphProgress {
  current: number
  total: number
}

/** Acceptance criteria: how many of a task's criteria are satisfied. */
export interface DependencyGraphCriteria {
  satisfied: number
  total: number
}

export interface DependencyGraphEdge {
  id: string
  fromTaskId: string
  toTaskId: string
  kind: 'finish-to-start' | 'related'
  source: Dependency['source']
  /** Optional title-band rects for containment routing; boxes remain the anchors. */
  fromBandRect?: DependencyGraphRect
  toBandRect?: DependencyGraphRect
  /** Whole-step box for a band-represented parent, else its leaf node rect. */
  fromRect: DependencyGraphRect
  toRect: DependencyGraphRect
}

/** A parent step: the whole box is the anchor, the title band is the control. */
export interface DependencyGraphGroup {
  taskId: string
  title: string
  taskIds: string[]
  kind: 'root' | 'nested'
  depth: number
  x: number
  y: number
  width: number
  height: number
  bandHeight: number
  stageLabel: string
  availability: Availability
  completed: boolean
  blockers: DependencyGraphBlocker[]
  progress: DependencyGraphProgress | null
  criteria: DependencyGraphCriteria | null
}

export interface DependencyGraphModel {
  /** Only leaf node rects; parent node rects are intentionally absent. */
  nodes: DependencyGraphNode[]
  edges: DependencyGraphEdge[]
  groups: DependencyGraphGroup[]
  /** Canonical keyboard/minimap/reveal order: one ID per visible task. */
  taskIds: string[]
  hiddenRelationTaskCount: number
  width: number
  height: number
}

export interface DependencyGraphTrace {
  upstream: Set<string>
  downstream: Set<string>
  related: Set<string>
}

interface TaskFacts {
  title: string
  stageLabel: string
  availability: Availability
  completed: boolean
  blockers: DependencyGraphBlocker[]
  progress: DependencyGraphProgress | null
  criteria: DependencyGraphCriteria | null
}

const NODE_WIDTH = 220
const NODE_HEIGHT = 76
/** Content-tight horizontal gaps: the old LAYER_GAP 88 left dead-grid whitespace. */
const SIBLING_GAP = 36
/** Parallel rows inside one parent stack with a tighter vertical gap. */
const ROW_GAP = 24
const CLUSTER_GAP = 44
/** Clearance between a title band / leaf bottom and the next depth row. */
const DEPTH_GAP = 28
const CANVAS_PADDING = 32
const ROOT_BAND_HEIGHT = 26
const NESTED_BAND_HEIGHT = 22
const ROOT_INSET_X = 14
const NESTED_INSET_X = 10
const ROOT_BOTTOM_INSET = 14
const NESTED_BOTTOM_INSET = 8

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareTasks(left: Task, right: Task): number {
  return compareIds(left.parentId ?? '', right.parentId ?? '')
    || left.order - right.order
    || compareIds(left.id, right.id)
}

function compareEdges(left: Dependency, right: Dependency): number {
  return compareIds(left.id, right.id)
}

function bandHeight(kind: DependencyGraphGroup['kind']): number {
  return kind === 'root' ? ROOT_BAND_HEIGHT : NESTED_BAND_HEIGHT
}

function insetX(kind: DependencyGraphGroup['kind']): number {
  return kind === 'root' ? ROOT_INSET_X : NESTED_INSET_X
}

function bottomInset(kind: DependencyGraphGroup['kind']): number {
  return kind === 'root' ? ROOT_BOTTOM_INSET : NESTED_BOTTOM_INSET
}

/** Shared with the offset overlay: manual drags must keep the same box insets. */
export function graphGroupInsets(kind: DependencyGraphGroup['kind']): { insetX: number; bottomInset: number; depthGap: number } {
  return { insetX: insetX(kind), bottomInset: bottomInset(kind), depthGap: DEPTH_GAP }
}

/**
 * Fixed vertical gap between stacked rows: 'root' is the gap between top-level
 * clusters, 'nested' the gap between the rows inside one parent box. Shared with
 * the offset overlay, where auto boxes keep this gap to the box above them.
 */
export function graphStackGap(kind: DependencyGraphGroup['kind']): number {
  return kind === 'root' ? CLUSTER_GAP : ROW_GAP
}

/**
 * A top-down tidy tree per cluster: children keep canonical (order,id) order,
 * every subtree owns a contiguous horizontal span, parents are centered over
 * their children, and each depth row clears the previous row's band/leaf by
 * DEPTH_GAP. This replaces the old DFS-row stacking + dependency-layer columns.
 */
interface ClusterTree {
  rootId: string
  /** Spanning-tree children in canonical order; a malformed parent cycle is pruned. */
  children: Map<string, Task[]>
  depth: Map<string, number>
}

function clusterTree(cluster: GraphCluster): ClusterTree {
  const raw = clusterChildren(cluster.tasks, cluster.ids)
  const children = new Map<string, Task[]>()
  const depth = new Map<string, number>()
  const seen = new Set<string>()
  const visit = (id: string, level: number) => {
    if (seen.has(id)) return
    seen.add(id)
    depth.set(id, level)
    const kids: Task[] = []
    children.set(id, kids)
    for (const child of raw.get(id) ?? []) {
      if (seen.has(child.id)) continue
      kids.push(child)
      visit(child.id, level + 1)
    }
  }
  visit(cluster.root.id, 0)
  // Cycle fallback: any task unreachable from the root (e.g. a malformed
  // parent cycle) becomes a finite root-level sibling instead of being dropped.
  const orphans = [...cluster.tasks].filter((task) => !seen.has(task.id)).sort(compareTasks)
  if (orphans.length > 0) {
    const rootKids = children.get(cluster.root.id) ?? []
    for (const orphan of orphans) {
      seen.add(orphan.id)
      depth.set(orphan.id, 1)
      children.set(orphan.id, [])
      rootKids.push(orphan)
    }
    children.set(cluster.root.id, rootKids)
  }
  return { rootId: cluster.root.id, children, depth }
}

/** DFS preorder of a parent's spanning-tree subtree (exact group membership). */
function subtreeMembers(tree: ClusterTree, rootId: string): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    ids.push(id)
    for (const child of tree.children.get(id) ?? []) visit(child.id)
  }
  visit(rootId)
  return ids
}

/**
 * O1 AUTO layout: sequence-linked units form one horizontal row left→right;
 * parallel units / unrelated root clusters stack into vertical rows. The rule
 * is recursive: each parent measures its children rows first (so the box shape
 * follows its content), then places its band above the children area. Every row
 * is placed on its own, so a node's x never depends on a node of another row.
 * Manual subtree offsets are overlaid by the component, never here.
 */
interface SequencePair { from: string; to: string }
interface UnitSize { width: number; height: number }
interface TreeLayout {
  positions: Map<string, { x: number; y: number }>
  sizes: Map<string, UnitSize>
}

/** Map a scope's raw finish-to-start links onto its immediate child units. */
function scopePairs(pairs: SequencePair[], unitOf: ReadonlyMap<string, string>): Array<[string, string]> {
  const seen = new Set<string>()
  const scoped: Array<[string, string]> = []
  for (const pair of pairs) {
    const from = unitOf.get(pair.from)
    const to = unitOf.get(pair.to)
    if (!from || !to || from === to) continue
    const key = `${from}\0${to}`
    if (seen.has(key)) continue
    seen.add(key)
    scoped.push([from, to])
  }
  return scoped
}

/**
 * Longest-path columns decide which chain a unit joins and in which order the
 * rows stack; a greedy walk then lays each linear chain into one row.
 * Branch/merger units and unlinked units become their own rows. Columns never
 * become x: scopeGeometry places every row from the left edge on its own.
 * Cycles fall back to finite column-0 rows instead of recursing forever, so
 * every unit is placed exactly once.
 */
interface SequenceScope {
  rows: string[][]
}

function sequenceScope(
  units: string[],
  pairs: Array<[string, string]>,
  compare: (left: string, right: string) => number,
): SequenceScope {
  const unitSet = new Set(units)
  const successors = new Map<string, string[]>()
  const indegree = new Map<string, number>(units.map((id) => [id, 0]))
  for (const [from, to] of pairs) {
    if (!unitSet.has(from) || !unitSet.has(to)) continue
    successors.set(from, [...(successors.get(from) ?? []), to])
    indegree.set(to, (indegree.get(to) ?? 0) + 1)
  }
  const columns = new Map<string, number>(units.map((id) => [id, 0]))
  const remaining = new Map(indegree)
  const processed = new Set<string>()
  const ready = units.filter((id) => remaining.get(id) === 0).sort(compare)
  while (ready.length > 0) {
    const id = ready.shift()!
    if (processed.has(id)) continue
    processed.add(id)
    const column = columns.get(id) ?? 0
    for (const successor of (successors.get(id) ?? []).sort(compare)) {
      if (processed.has(successor)) continue
      columns.set(successor, Math.max(columns.get(successor) ?? 0, column + 1))
      const left = (remaining.get(successor) ?? 0) - 1
      remaining.set(successor, left)
      if (left === 0) {
        ready.push(successor)
        ready.sort(compare)
      }
    }
  }
  const order = (left: string, right: string) =>
    (columns.get(left) ?? 0) - (columns.get(right) ?? 0) || compare(left, right)
  const assigned = new Set<string>()
  const rows: string[][] = []
  for (const start of [...units].sort(order)) {
    if (assigned.has(start)) continue
    const row = [start]
    assigned.add(start)
    let current = start
    while (true) {
      const next = (successors.get(current) ?? [])
        .filter((id) => !assigned.has(id) && (columns.get(id) ?? 0) > (columns.get(current) ?? 0))
        .sort(order)[0]
      if (!next) break
      row.push(next)
      assigned.add(next)
      current = next
    }
    rows.push(row)
  }
  return { rows }
}

/**
 * Every row is laid out on its own. A unit's x is the widths of the units
 * before it IN THE SAME ROW plus one gap each, counted from the scope's left
 * edge. Rows share no column widths: a wide unit in one row can neither push a
 * node of another row sideways nor indent the first node of another row.
 */
interface ScopeGeometry {
  /** For each row, the x of every unit in row order. */
  rowXs: number[][]
  rowHeights: number[]
  width: number
  height: number
}

function scopeGeometry(
  scope: SequenceScope,
  sizes: ReadonlyMap<string, UnitSize>,
  gapX: number,
  gapY: number,
): ScopeGeometry {
  const rowXs: number[][] = []
  let width = 0
  for (const row of scope.rows) {
    const xs: number[] = []
    let cursor = 0
    for (const id of row) {
      xs.push(cursor)
      cursor += (sizes.get(id)?.width ?? 0) + gapX
    }
    rowXs.push(xs)
    width = Math.max(width, Math.max(0, cursor - gapX))
  }
  const rowHeights = scope.rows.map((row) => Math.max(0, ...row.map((id) => sizes.get(id)?.height ?? 0)))
  return {
    rowXs,
    rowHeights,
    width,
    height: rowHeights.reduce((sum, height, index) => sum + height + (index > 0 ? gapY : 0), 0),
  }
}

function layoutTrees(
  clusters: GraphCluster[],
  trees: Map<string, ClusterTree>,
  pairs: SequencePair[],
): TreeLayout {
  const rootById = new Map(clusters.map((cluster) => [cluster.root.id, cluster.root]))
  const taskById = new Map(clusters.flatMap((cluster) => cluster.tasks.map((task) => [task.id, task] as const)))
  const treeByTaskId = new Map<string, ClusterTree>()
  const kindById = new Map<string, DependencyGraphGroup['kind']>()
  const unitOfCluster = new Map<string, string>()
  const unitOfParent = new Map<string, Map<string, string>>()
  for (const cluster of clusters) {
    const tree = trees.get(cluster.root.id)!
    kindById.set(cluster.root.id, 'root')
    for (const task of cluster.tasks) {
      treeByTaskId.set(task.id, tree)
      unitOfCluster.set(task.id, cluster.root.id)
      if (task.id !== cluster.root.id) kindById.set(task.id, 'nested')
    }
    for (const [parentId, kids] of tree.children) {
      if (kids.length === 0) continue
      const unitOf = new Map<string, string>()
      for (const child of kids) {
        for (const member of subtreeMembers(tree, child.id)) unitOf.set(member, child.id)
      }
      unitOfParent.set(parentId, unitOf)
    }
  }
  const compareRoot = (left: string, right: string) =>
    compareTasks(rootById.get(left)!, rootById.get(right)!) || compareIds(left, right)
  const compareChild = (left: string, right: string) =>
    compareTasks(taskById.get(left)!, taskById.get(right)!) || compareIds(left, right)
  const scopesByParent = new Map<string, SequenceScope>()
  const scopeOf = (parentId: string): SequenceScope => {
    const cached = scopesByParent.get(parentId)
    if (cached) return cached
    const tree = treeByTaskId.get(parentId)!
    const units = (tree.children.get(parentId) ?? []).map((child) => child.id)
    const scope = sequenceScope(units, scopePairs(pairs, unitOfParent.get(parentId)!), compareChild)
    scopesByParent.set(parentId, scope)
    return scope
  }
  const sizes = new Map<string, UnitSize>()
  const measure = (id: string): UnitSize => {
    const cached = sizes.get(id)
    if (cached) return cached
    const tree = treeByTaskId.get(id)!
    const kids = tree.children.get(id) ?? []
    if (kids.length === 0) {
      const size = { width: NODE_WIDTH, height: NODE_HEIGHT }
      sizes.set(id, size)
      return size
    }
    const kind = kindById.get(id) ?? 'nested'
    const scope = scopeOf(id)
    for (const row of scope.rows) for (const childId of row) measure(childId)
    const geometry = scopeGeometry(scope, sizes, SIBLING_GAP, ROW_GAP)
    const size = {
      width: geometry.width + 2 * insetX(kind),
      height: bandHeight(kind) + DEPTH_GAP + geometry.height + bottomInset(kind),
    }
    sizes.set(id, size)
    return size
  }
  const positions = new Map<string, { x: number; y: number }>()
  const place = (id: string, x: number, y: number): void => {
    positions.set(id, { x, y })
    const tree = treeByTaskId.get(id)!
    if ((tree.children.get(id) ?? []).length === 0) return
    const kind = kindById.get(id) ?? 'nested'
    const scope = scopeOf(id)
    const geometry = scopeGeometry(scope, sizes, SIBLING_GAP, ROW_GAP)
    let rowY = y + bandHeight(kind) + DEPTH_GAP
    for (const [rowIndex, row] of scope.rows.entries()) {
      for (const [unitIndex, childId] of row.entries()) {
        place(childId, x + insetX(kind) + geometry.rowXs[rowIndex][unitIndex], rowY)
      }
      rowY += geometry.rowHeights[rowIndex] + ROW_GAP
    }
  }
  const topScope = sequenceScope(clusters.map((cluster) => cluster.root.id), scopePairs(pairs, unitOfCluster), compareRoot)
  for (const row of topScope.rows) for (const rootId of row) measure(rootId)
  const topGeometry = scopeGeometry(topScope, sizes, CLUSTER_GAP, CLUSTER_GAP)
  let rowY = CANVAS_PADDING
  for (const [rowIndex, row] of topScope.rows.entries()) {
    for (const [unitIndex, rootId] of row.entries()) {
      place(rootId, CANVAS_PADDING + topGeometry.rowXs[rowIndex][unitIndex], rowY)
    }
    rowY += topGeometry.rowHeights[rowIndex] + CLUSTER_GAP
  }
  return { positions, sizes }
}

/**
 * A lane is a parent-child cluster: one visible root plus all of its visible
 * descendants. Unrelated roots are singleton lanes. Related edges never join
 * lanes, so a related-only root is always a peer instead of a grouped child.
 */
interface GraphCluster {
  root: Task
  /** Canonical DFS preorder (root first), kept as a deterministic member list. */
  tasks: Task[]
  ids: ReadonlySet<string>
}

function clusterChildren(tasks: Task[], ids: ReadonlySet<string>): Map<string, Task[]> {
  const children = new Map<string, Task[]>()
  for (const task of tasks) {
    if (!task.parentId || !ids.has(task.parentId)) continue
    children.set(task.parentId, [...(children.get(task.parentId) ?? []), task])
  }
  for (const siblings of children.values()) siblings.sort(compareTasks)
  return children
}

/** DFS preorder from the lane root, with a stable finite fallback for parent cycles. */
function subtreeTasks(root: Task, tasks: Task[], children: Map<string, Task[]>): Task[] {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const seen = new Set<string>()
  const rows: Task[] = []
  const visit = (id: string) => {
    if (seen.has(id)) return
    const task = byId.get(id)
    if (!task) return
    seen.add(id)
    rows.push(task)
    for (const child of children.get(id) ?? []) visit(child.id)
  }
  visit(root.id)
  for (const task of [...tasks].sort(compareTasks)) visit(task.id)
  return rows
}

function graphClusters(tasks: Task[]): GraphCluster[] {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const visible = new Set(byId.keys())
  // Union visible parent-child edges; a malformed parent cycle still becomes one
  // deterministic cluster instead of an infinite walk.
  const parentOf = new Map(tasks.map((task) => [task.id, task.id]))
  const find = (id: string): string => {
    let root = id
    while (parentOf.get(root) !== root) root = parentOf.get(root)!
    while (parentOf.get(id) !== id) {
      const next = parentOf.get(id)!
      parentOf.set(id, root)
      id = next
    }
    return root
  }
  for (const task of tasks) {
    if (!task.parentId || !visible.has(task.parentId)) continue
    const left = find(task.id)
    const right = find(task.parentId)
    if (left !== right) parentOf.set(left, right)
  }

  const members = new Map<string, Task[]>()
  for (const task of tasks) {
    const key = find(task.id)
    members.set(key, [...(members.get(key) ?? []), task])
  }
  const depthOf = (task: Task): number => {
    const seen = new Set([task.id])
    let current = task
    let depth = 0
    while (current.parentId && visible.has(current.parentId) && !seen.has(current.parentId)) {
      seen.add(current.parentId)
      current = byId.get(current.parentId)!
      depth += 1
    }
    return depth
  }
  return [...members.values()].map((list) => {
    // Root first, then descendants by real tree depth so root selection stays
    // deterministic even for malformed parent cycles.
    const sorted = [...list].sort((left, right) =>
      depthOf(left) - depthOf(right) || compareTasks(left, right))
    const root = sorted.find((task) => !task.parentId || !visible.has(task.parentId)) ?? sorted[0]
    const ids = new Set(list.map((task) => task.id))
    const rows = subtreeTasks(root, list, clusterChildren(list, ids))
    return { root, tasks: rows, ids }
  }).sort((left, right) => compareTasks(left.root, right.root) || compareIds(left.root.id, right.root.id))
}


function taskFacts(snapshot: WorkspaceSnapshot, task: Task): TaskFacts {
  const availability = getAvailability(snapshot, task.id)
  const blockers = availability.blockingDependencyIds.flatMap((dependencyId) => {
    const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
    if (!dependency) return []
    const predecessor = snapshot.tasks.find((candidate) => candidate.id === dependency.predecessorId)
    const inheritedFrom = dependency.successorId === task.id
      ? null
      : snapshot.tasks.find((candidate) => candidate.id === dependency.successorId)
    return [{
      dependencyId,
      predecessorTaskId: dependency.predecessorId,
      predecessorTitle: predecessor ? formatTaskTitle(predecessor) : `缺失任务（${dependency.predecessorId}）`,
      inheritedFromTaskId: inheritedFrom?.id ?? null,
      inheritedFromTitle: inheritedFrom ? formatTaskTitle(inheritedFrom) : null,
    }]
  })
  return {
    title: formatTaskTitle(task),
    // The node's second line: a completed task reads as done, a waiting or blocked
    // one as 等待中 / 阻塞中 (the simple flow's stage 进行中 would contradict it),
    // and a task that can move on as its stage.
    stageLabel: task.lifecycle === 'done' ? '已完成'
      : availability.status === 'waiting' || availability.status === 'blocked'
        ? STATUS_WORDS[availability.status]
        : formatTaskStage(task),
    availability: availability.status,
    completed: task.lifecycle === 'done',
    blockers,
    // A bar exists only while a total exists; tasks stored before progress
    // existed have no fields at all.
    progress: hasProgress(task.progressTotal)
      ? { current: task.progressCurrent ?? 0, total: task.progressTotal }
      : null,
    // A label exists only while the task has criteria.
    criteria: task.criteria.length > 0
      ? { satisfied: task.criteria.filter((criterion) => criterion.satisfied).length, total: task.criteria.length }
      : null,
  }
}

/**
 * Parent boxes use the recursive O1 measurement: a chain makes a wide box, a
 * parallel stack makes a tall one, and the band is its top edge. Group geometry
 * is produced from the same sizes/positions used for the leaves, so every
 * member target is inside its ancestors' boxes without a second bottom-up pass.
 */
function graphGroups(
  clusters: GraphCluster[],
  trees: Map<string, ClusterTree>,
  factsById: ReadonlyMap<string, TaskFacts>,
  bandTaskIds: ReadonlySet<string>,
  layout: TreeLayout,
): DependencyGraphGroup[] {
  const candidates: Array<DependencyGraphGroup & { clusterIndex: number }> = []
  clusters.forEach((cluster, clusterIndex) => {
    const tree = trees.get(cluster.root.id)!
    const parents = [...tree.children.entries()]
      .filter(([parentId, kids]) => kids.length > 0 && bandTaskIds.has(parentId))
      .sort(([left], [right]) => (tree.depth.get(right) ?? 0) - (tree.depth.get(left) ?? 0)
        || compareIds(left, right))
    for (const [parentId] of parents) {
      const kind: DependencyGraphGroup['kind'] = parentId === cluster.root.id ? 'root' : 'nested'
      const facts = factsById.get(parentId)!
      candidates.push({
        taskId: parentId,
        title: facts.title,
        taskIds: subtreeMembers(tree, parentId),
        kind,
        depth: tree.depth.get(parentId) ?? 0,
        ...layout.positions.get(parentId)!,
        ...layout.sizes.get(parentId)!,
        bandHeight: bandHeight(kind),
        stageLabel: facts.stageLabel,
        availability: facts.availability,
        completed: facts.completed,
        blockers: facts.blockers,
        progress: facts.progress,
        criteria: facts.criteria,
        clusterIndex,
      })
    }
  })
  return candidates
    .sort((left, right) => left.clusterIndex - right.clusterIndex
      || left.depth - right.depth
      || compareIds(left.taskId, right.taskId))
    .map(({ clusterIndex, ...group }) => group)
}

export function buildDependencyGraph(
  snapshot: WorkspaceSnapshot,
  visibleTaskIds?: ReadonlySet<string>,
  graphHiddenTaskIds?: ReadonlySet<string>,
): DependencyGraphModel {
  const visibleTasks = snapshot.tasks
    .filter((task) => (!visibleTaskIds || visibleTaskIds.has(task.id)) && !graphHiddenTaskIds?.has(task.id))
    .sort(compareTasks)
  const visibleIds = new Set(visibleTasks.map((task) => task.id))
  const taskIds = visibleTasks.map((task) => task.id).sort(compareIds)
  const allTaskIds = new Set(snapshot.tasks.map((task) => task.id))
  const visibleDependencies = snapshot.dependencies
    .filter((dependency) => visibleIds.has(dependency.predecessorId) && visibleIds.has(dependency.successorId))
    .sort(compareEdges)
  const hiddenNeighbors = new Set<string>()
  const lifecycleById = new Map(snapshot.tasks.map((task) => [task.id, task.lifecycle]))
  // Nodes the graph itself hides are not "hidden by the current filter", and
  // neither are archived/discarded ones: no filter brings those back (归档 view).
  const hiddenByFilter = (taskId: string): boolean => allTaskIds.has(taskId)
    && !graphHiddenTaskIds?.has(taskId)
    && lifecycleById.get(taskId) !== 'archived'
    && lifecycleById.get(taskId) !== 'discarded'
  for (const dependency of snapshot.dependencies) {
    if (visibleIds.has(dependency.predecessorId) && !visibleIds.has(dependency.successorId)
      && hiddenByFilter(dependency.successorId)) hiddenNeighbors.add(dependency.successorId)
    if (visibleIds.has(dependency.successorId) && !visibleIds.has(dependency.predecessorId)
      && hiddenByFilter(dependency.predecessorId)) hiddenNeighbors.add(dependency.predecessorId)
  }

  const clusters = graphClusters(visibleTasks)
  const trees = new Map(clusters.map((cluster) => [cluster.root.id, clusterTree(cluster)]))
  const bandTaskIds = new Set<string>()
  for (const tree of trees.values()) {
    for (const [parentId, kids] of tree.children) if (kids.length > 0) bandTaskIds.add(parentId)
  }
  // O1 AUTO layout: human-reported finish-to-start links (guided sequences and
  // manual dependencies alike) chain units horizontally; everything else stacks.
  // Manual subtree offsets are overlaid by the component and never re-run this.
  const sequencePairs: SequencePair[] = visibleDependencies
    .filter((dependency) => dependency.kind === 'finish-to-start' && dependency.source === 'human-report')
    .map((dependency) => ({ from: dependency.predecessorId, to: dependency.successorId }))
  const layout = layoutTrees(clusters, trees, sequencePairs)
  const positions = layout.positions
  const factsById = new Map(visibleTasks.map((task) => [task.id, taskFacts(snapshot, task)]))

  const nodes: DependencyGraphNode[] = visibleTasks
    .filter((task) => !bandTaskIds.has(task.id))
    .map((task) => {
      const facts = factsById.get(task.id)!
      return {
        taskId: task.id,
        title: facts.title,
        ...positions.get(task.id)!,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        stageLabel: facts.stageLabel,
        availability: facts.availability,
        completed: facts.completed,
        blockers: facts.blockers,
        progress: facts.progress,
        criteria: facts.criteria,
      }
    })
    .sort((left, right) => compareIds(left.taskId, right.taskId))
  const groups = graphGroups(clusters, trees, factsById, bandTaskIds, layout)
  const groupByTaskId = new Map(groups.map((group) => [group.taskId, group]))
  const bandRectByTaskId = new Map(groups.map((group) => [group.taskId, {
    x: group.x, y: group.y, width: group.width, height: group.bandHeight,
  }]))
  /** Every visible task has exactly one target rect: leaf node or whole group box. */
  const targetById = new Map<string, DependencyGraphRect>([
    ...nodes.map((node) => [node.taskId, { x: node.x, y: node.y, width: node.width, height: node.height }] as const),
    ...groups.map((group) => [group.taskId, { x: group.x, y: group.y, width: group.width, height: group.height }] as const),
  ])
  /** Parent endpoints always anchor to the whole box; leaves use the node rect. */
  const anchorRect = (endpointId: string): DependencyGraphRect => {
    const rect = groupByTaskId.get(endpointId) ?? targetById.get(endpointId)!
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }
  const bandRect = (endpointId: string): DependencyGraphRect | undefined => {
    const rect = bandRectByTaskId.get(endpointId)
    return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : undefined
  }
  const edges = visibleDependencies.map((dependency) => {
    const fromBandRect = bandRect(dependency.predecessorId)
    const toBandRect = bandRect(dependency.successorId)
    return {
      id: dependency.id,
      fromTaskId: dependency.predecessorId,
      toTaskId: dependency.successorId,
      kind: dependency.kind,
      source: dependency.source,
      ...(fromBandRect ? { fromBandRect } : {}),
      ...(toBandRect ? { toBandRect } : {}),
      fromRect: anchorRect(dependency.predecessorId),
      toRect: anchorRect(dependency.successorId),
    }
  })
  const nodeRight = Math.max(0, ...nodes.map((node) => node.x + node.width))
  const nodeBottom = Math.max(0, ...nodes.map((node) => node.y + node.height))
  const groupRight = Math.max(0, ...groups.map((group) => group.x + group.width))
  const groupBottom = Math.max(0, ...groups.map((group) => group.y + group.height))

  return {
    nodes,
    edges,
    groups,
    taskIds,
    hiddenRelationTaskCount: hiddenNeighbors.size,
    width: Math.max(640, nodeRight, groupRight) + CANVAS_PADDING,
    height: Math.max(360, nodeBottom, groupBottom) + CANVAS_PADDING,
  }
}

function traceDirection(edges: DependencyGraphEdge[], selectedTaskId: string, forward: boolean): Set<string> {
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.kind !== 'finish-to-start' || edge.source !== 'human-report') continue
    const from = forward ? edge.fromTaskId : edge.toTaskId
    const to = forward ? edge.toTaskId : edge.fromTaskId
    adjacency.set(from, [...(adjacency.get(from) ?? []), to])
  }
  const visited = new Set([selectedTaskId])
  const result = new Set<string>()
  const pending = [...(adjacency.get(selectedTaskId) ?? [])].sort(compareIds)
  while (pending.length > 0) {
    const taskId = pending.pop()!
    if (visited.has(taskId)) continue
    visited.add(taskId)
    result.add(taskId)
    pending.push(...(adjacency.get(taskId) ?? []).sort(compareIds))
  }
  return result
}

export function traceDependencyGraph(model: DependencyGraphModel, selectedTaskId: string): DependencyGraphTrace {
  if (!model.taskIds.includes(selectedTaskId)) {
    return { upstream: new Set(), downstream: new Set(), related: new Set() }
  }
  const related = new Set<string>()
  for (const edge of model.edges) {
    if (edge.kind !== 'related') continue
    if (edge.fromTaskId === selectedTaskId && edge.toTaskId !== selectedTaskId) related.add(edge.toTaskId)
    if (edge.toTaskId === selectedTaskId && edge.fromTaskId !== selectedTaskId) related.add(edge.fromTaskId)
  }
  return {
    upstream: traceDirection(model.edges, selectedTaskId, false),
    downstream: traceDirection(model.edges, selectedTaskId, true),
    related,
  }
}
