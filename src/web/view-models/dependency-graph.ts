import { getAvailability, type Availability } from '../../shared/availability'
import type { Dependency, Task, WorkspaceSnapshot } from '../../shared/model'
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
}

export interface DependencyGraphRect {
  x: number
  y: number
  width: number
  height: number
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
}

const NODE_WIDTH = 220
const NODE_HEIGHT = 76
/** Content-tight horizontal gaps: the old LAYER_GAP 88 left dead-grid whitespace. */
const SIBLING_GAP = 36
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
 * AUTO layout (initial only): peel clusters left→right in `orderClusters` order
 * and give each a tidy-tree horizontal span. A parent's band occupies the top
 * of its box; all children start one DEPTH_GAP below that band. Manual subtree
 * offsets are applied later by the component, never here.
 */
function layoutClusters(clusters: GraphCluster[], trees: Map<string, ClusterTree>): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  let cursor = CANVAS_PADDING
  for (const cluster of clusters) {
    const tree = trees.get(cluster.root.id)!
    const kindOf = (id: string): DependencyGraphGroup['kind'] => id === cluster.root.id ? 'root' : 'nested'
    const place = (id: string, y: number): { left: number; right: number; bottom: number } => {
      const kids = tree.children.get(id) ?? []
      if (kids.length === 0) {
        const left = cursor
        cursor = left + NODE_WIDTH + SIBLING_GAP
        positions.set(id, { x: left, y })
        return { left, right: left + NODE_WIDTH, bottom: y + NODE_HEIGHT }
      }
      const kind = kindOf(id)
      const childY = y + bandHeight(kind) + DEPTH_GAP
      const spans = kids.map((child) => place(child.id, childY))
      const left = Math.min(...spans.map((span) => span.left))
      const right = Math.max(...spans.map((span) => span.right))
      const parentX = (left + right) / 2 - NODE_WIDTH / 2
      positions.set(id, { x: parentX, y })
      // Parent centering is preserved; no parent node rect is rendered. The
      // parent x is only a centering guard for a degenerate narrow span.
      return {
        left: Math.min(left, parentX),
        right: Math.max(right, parentX + NODE_WIDTH),
        bottom: Math.max(...spans.map((span) => span.bottom)) + bottomInset(kind),
      }
    }
    place(cluster.root.id, CANVAS_PADDING)
    cursor += CLUSTER_GAP
  }
  return positions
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

/** Order lanes by cross-lane finish-to-start edges so every chain still reads left→right. */
function orderClusters(clusters: GraphCluster[], dependencies: Dependency[]): GraphCluster[] {
  const laneOf = new Map<string, string>()
  for (const cluster of clusters) {
    for (const task of cluster.tasks) laneOf.set(task.id, cluster.root.id)
  }
  const successors = new Map<string, Set<string>>()
  const indegree = new Map(clusters.map((cluster) => [cluster.root.id, 0]))
  for (const dependency of [...dependencies].sort(compareEdges)) {
    if (dependency.kind !== 'finish-to-start' || dependency.source !== 'human-report') continue
    const from = laneOf.get(dependency.predecessorId)
    const to = laneOf.get(dependency.successorId)
    if (!from || !to || from === to) continue
    const targets = successors.get(from) ?? new Set<string>()
    if (targets.has(to)) continue
    targets.add(to)
    successors.set(from, targets)
    indegree.set(to, (indegree.get(to) ?? 0) + 1)
  }

  const remaining = new Map(clusters.map((cluster) => [cluster.root.id, cluster]))
  const ordered: GraphCluster[] = []
  const byRoot = (left: GraphCluster, right: GraphCluster) =>
    compareTasks(left.root, right.root) || compareIds(left.root.id, right.root.id)
  while (remaining.size > 0) {
    const ready = [...remaining.values()].filter((cluster) => indegree.get(cluster.root.id) === 0).sort(byRoot)
    if (ready.length === 0) break
    const next = ready[0]
    ordered.push(next)
    remaining.delete(next.root.id)
    for (const successor of successors.get(next.root.id) ?? []) {
      indegree.set(successor, (indegree.get(successor) ?? 0) - 1)
    }
  }
  // Legacy cross-lane cycles get the same stable finite fallback as taskLayers.
  for (const cluster of [...remaining.values()].sort(byRoot)) ordered.push(cluster)
  return ordered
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
    stageLabel: formatTaskStage(task),
    availability: availability.status,
    completed: task.lifecycle === 'done',
    blockers,
  }
}

/**
 * Group boxes are computed bottom-up from descendant shapes ONLY: a nested
 * parent contributes its whole box, a leaf contributes its node rect, and the
 * owning parent contributes just its top title band (never a same-name node).
 */
function graphGroups(
  clusters: GraphCluster[],
  trees: Map<string, ClusterTree>,
  nodes: DependencyGraphNode[],
  factsById: ReadonlyMap<string, TaskFacts>,
  bandTaskIds: ReadonlySet<string>,
  positions: ReadonlyMap<string, { x: number; y: number }>,
): DependencyGraphGroup[] {
  const leafNodeById = new Map(nodes.map((node) => [node.taskId, node]))
  const groupRectByTaskId = new Map<string, DependencyGraphRect>()
  const candidates: Array<DependencyGraphGroup & { clusterIndex: number }> = []
  clusters.forEach((cluster, clusterIndex) => {
    const tree = trees.get(cluster.root.id)!
    const parents = [...tree.children.entries()]
      .filter(([parentId, kids]) => kids.length > 0 && bandTaskIds.has(parentId))
      .sort(([left], [right]) => (tree.depth.get(right) ?? 0) - (tree.depth.get(left) ?? 0)
        || compareIds(left, right))
    for (const [parentId, kids] of parents) {
      const childShapes: DependencyGraphRect[] = []
      for (const child of kids) {
        const shape = groupRectByTaskId.get(child.id) ?? leafNodeById.get(child.id)
        if (shape) childShapes.push(shape)
      }
      if (childShapes.length === 0) continue
      const kind: DependencyGraphGroup['kind'] = parentId === cluster.root.id ? 'root' : 'nested'
      const parentPosition = positions.get(parentId)!
      const minX = Math.min(...childShapes.map((shape) => shape.x), parentPosition.x)
      const maxX = Math.max(...childShapes.map((shape) => shape.x + shape.width), parentPosition.x + NODE_WIDTH)
      const maxY = Math.max(...childShapes.map((shape) => shape.y + shape.height))
      const x = Math.max(0, minX - insetX(kind))
      const y = parentPosition.y
      const width = maxX + insetX(kind) - x
      const height = maxY + bottomInset(kind) - y
      const rect = { x, y, width, height }
      groupRectByTaskId.set(parentId, rect)
      const facts = factsById.get(parentId)!
      candidates.push({
        taskId: parentId,
        title: facts.title,
        taskIds: subtreeMembers(tree, parentId),
        kind,
        depth: tree.depth.get(parentId) ?? 0,
        ...rect,
        bandHeight: bandHeight(kind),
        stageLabel: facts.stageLabel,
        availability: facts.availability,
        completed: facts.completed,
        blockers: facts.blockers,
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
): DependencyGraphModel {
  const visibleTasks = snapshot.tasks
    .filter((task) => !visibleTaskIds || visibleTaskIds.has(task.id))
    .sort(compareTasks)
  const visibleIds = new Set(visibleTasks.map((task) => task.id))
  const taskIds = visibleTasks.map((task) => task.id).sort(compareIds)
  const allTaskIds = new Set(snapshot.tasks.map((task) => task.id))
  const visibleDependencies = snapshot.dependencies
    .filter((dependency) => visibleIds.has(dependency.predecessorId) && visibleIds.has(dependency.successorId))
    .sort(compareEdges)
  const hiddenNeighbors = new Set<string>()
  for (const dependency of snapshot.dependencies) {
    if (visibleIds.has(dependency.predecessorId) && !visibleIds.has(dependency.successorId)
      && allTaskIds.has(dependency.successorId)) hiddenNeighbors.add(dependency.successorId)
    if (visibleIds.has(dependency.successorId) && !visibleIds.has(dependency.predecessorId)
      && allTaskIds.has(dependency.predecessorId)) hiddenNeighbors.add(dependency.predecessorId)
  }

  const clusters = graphClusters(visibleTasks)
  const trees = new Map(clusters.map((cluster) => [cluster.root.id, clusterTree(cluster)]))
  const bandTaskIds = new Set<string>()
  for (const tree of trees.values()) {
    for (const [parentId, kids] of tree.children) if (kids.length > 0) bandTaskIds.add(parentId)
  }
  // AUTO layout is the initial baseline only: cross-lane order still comes from
  // finish-to-start edges, while sibling order/depth/span come from the tidy tree.
  // Manual subtree offsets are overlaid by the component and never re-run this.
  const positions = layoutClusters(orderClusters(clusters, visibleDependencies), trees)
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
      }
    })
    .sort((left, right) => compareIds(left.taskId, right.taskId))
  const groups = graphGroups(clusters, trees, nodes, factsById, bandTaskIds, positions)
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
