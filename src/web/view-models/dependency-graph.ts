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
  /** Whole-step box when that endpoint has visible children, else its node rect. */
  fromRect: DependencyGraphRect
  toRect: DependencyGraphRect
}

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
}

export interface DependencyGraphModel {
  nodes: DependencyGraphNode[]
  edges: DependencyGraphEdge[]
  groups: DependencyGraphGroup[]
  hiddenRelationTaskCount: number
  width: number
  height: number
}

export interface DependencyGraphTrace {
  upstream: Set<string>
  downstream: Set<string>
  related: Set<string>
}

const NODE_WIDTH = 220
const NODE_HEIGHT = 76
/** Content-tight horizontal gaps: the old LAYER_GAP 88 left dead-grid whitespace. */
const SIBLING_GAP = 36
const CLUSTER_GAP = 44
/**
 * Depth rows stay 28px apart: a 22px nested title band must clear the previous
 * row's node bottom (76 + 22 < 104), otherwise AUTO-layout confinement breaks.
 */
const DEPTH_GAP = 28
const ROW_HEIGHT = NODE_HEIGHT + DEPTH_GAP
const CANVAS_PADDING = 32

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

/** Geometric containment of the other endpoint's node in a candidate group box. */
function rectContains(outer: DependencyGraphRect, inner: DependencyGraphRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

/**
 * A top-down tidy tree per cluster: children keep canonical (order,id) order,
 * every subtree owns a contiguous horizontal span, parents are centered over
 * their children, and tree depth owns the vertical row. This replaces the old
 * DFS-row stacking + dependency-layer columns.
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
 * and give each a tidy-tree horizontal span. Manual subtree offsets are applied
 * later by the component, never here, so this confinement baseline stays pure.
 */
function layoutClusters(clusters: GraphCluster[], trees: Map<string, ClusterTree>): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>()
  let cursor = CANVAS_PADDING
  for (const cluster of clusters) {
    const tree = trees.get(cluster.root.id)!
    const place = (id: string): { left: number; right: number } => {
      const y = CANVAS_PADDING + (tree.depth.get(id) ?? 0) * ROW_HEIGHT
      const kids = tree.children.get(id) ?? []
      if (kids.length === 0) {
        const left = cursor
        cursor = left + NODE_WIDTH + SIBLING_GAP
        positions.set(id, { x: left, y })
        return { left, right: left + NODE_WIDTH }
      }
      const spans = kids.map((child) => place(child.id))
      const left = Math.min(...spans.map((span) => span.left))
      const right = Math.max(...spans.map((span) => span.right))
      const parentX = (left + right) / 2 - NODE_WIDTH / 2
      positions.set(id, { x: parentX, y })
      // The parent node is centered inside the children span, so the subtree
      // span stays contiguous; the union is only a guard for degenerate widths.
      return { left: Math.min(left, parentX), right: Math.max(right, parentX + NODE_WIDTH) }
    }
    place(cluster.root.id)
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

function graphGroups(
  clusters: GraphCluster[],
  nodes: DependencyGraphNode[],
  trees: Map<string, ClusterTree>,
): DependencyGraphGroup[] {
  const nodeById = new Map(nodes.map((node) => [node.taskId, node]))
  const candidates: Array<DependencyGraphGroup & { clusterIndex: number }> = []
  clusters.forEach((cluster, clusterIndex) => {
    // A singleton lane has no parent-child box to draw.
    if (cluster.tasks.length < 2) return
    const tree = trees.get(cluster.root.id)!
    const byId = new Map(cluster.tasks.map((task) => [task.id, task]))
    const addGroup = (parent: Task, kind: DependencyGraphGroup['kind'], depth: number, taskIds: string[]) => {
      const memberNodes = taskIds.map((id) => nodeById.get(id)!)
      const minX = Math.min(...memberNodes.map((node) => node.x))
      const minY = Math.min(...memberNodes.map((node) => node.y))
      const maxX = Math.max(...memberNodes.map((node) => node.x + node.width))
      const maxY = Math.max(...memberNodes.map((node) => node.y + node.height))
      // A parent node is centered over its children's span, so the bounding box
      // of all members is itself centered over that span. The 22px nested title
      // band stays clear of the previous depth row (DEPTH_GAP 28 > 22).
      const insetX = kind === 'root' ? 14 : 10
      const top = kind === 'root' ? 38 : 22
      const bottom = kind === 'root' ? 14 : 8
      const x = Math.max(0, minX - insetX)
      const y = Math.max(0, minY - top)
      candidates.push({
        taskId: parent.id,
        title: formatTaskTitle(parent),
        taskIds,
        kind,
        depth,
        x,
        y,
        width: maxX + insetX - x,
        height: maxY + bottom - y,
        clusterIndex,
      })
    }

    addGroup(cluster.root, 'root', 0, subtreeMembers(tree, cluster.root.id))
    for (const [parentId, kids] of tree.children) {
      if (parentId === cluster.root.id || kids.length === 0) continue
      const parent = byId.get(parentId)
      if (!parent) continue
      addGroup(parent, 'nested', tree.depth.get(parentId) ?? 0, subtreeMembers(tree, parentId))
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
  const taskIds = new Set(snapshot.tasks.map((task) => task.id))
  const visibleDependencies = snapshot.dependencies
    .filter((dependency) => visibleIds.has(dependency.predecessorId) && visibleIds.has(dependency.successorId))
    .sort(compareEdges)
  const hiddenNeighbors = new Set<string>()
  for (const dependency of snapshot.dependencies) {
    if (visibleIds.has(dependency.predecessorId) && !visibleIds.has(dependency.successorId)
      && taskIds.has(dependency.successorId)) hiddenNeighbors.add(dependency.successorId)
    if (visibleIds.has(dependency.successorId) && !visibleIds.has(dependency.predecessorId)
      && taskIds.has(dependency.predecessorId)) hiddenNeighbors.add(dependency.predecessorId)
  }

  const clusters = graphClusters(visibleTasks)
  const trees = new Map(clusters.map((cluster) => [cluster.root.id, clusterTree(cluster)]))
  // AUTO layout is the initial baseline only: cross-lane order still comes from
  // finish-to-start edges, while sibling order/depth/span come from the tidy tree.
  // Manual subtree offsets are overlaid by the component and never re-run this.
  const positions = layoutClusters(orderClusters(clusters, visibleDependencies), trees)

  const nodes: DependencyGraphNode[] = visibleTasks.map((task) => {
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
      taskId: task.id,
      title: formatTaskTitle(task),
      ...positions.get(task.id)!,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      stageLabel: formatTaskStage(task),
      availability: availability.status,
      completed: task.lifecycle === 'done',
      blockers,
    }
  }).sort((left, right) => compareIds(left.taskId, right.taskId))
  const groups = graphGroups(clusters, nodes, trees)
  const nodeById = new Map(nodes.map((node) => [node.taskId, node]))
  const groupByTaskId = new Map(groups.map((group) => [group.taskId, group]))
  /**
   * A box with visible children means the WHOLE step completes: anchor on that
   * box unless the other endpoint's node lies inside it. Then the edge is
   * internal to the box and must stay on the individual node instead.
   */
  const anchorRect = (endpointId: string, otherEndpointId: string): DependencyGraphRect => {
    const endpoint = nodeById.get(endpointId)!
    const other = nodeById.get(otherEndpointId)!
    const box = groupByTaskId.get(endpointId)
    const rect = box && !rectContains(box, other) ? box : endpoint
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }
  const edges = visibleDependencies.map((dependency) => ({
    id: dependency.id,
    fromTaskId: dependency.predecessorId,
    toTaskId: dependency.successorId,
    kind: dependency.kind,
    source: dependency.source,
    fromRect: anchorRect(dependency.predecessorId, dependency.successorId),
    toRect: anchorRect(dependency.successorId, dependency.predecessorId),
  }))
  const nodeRight = Math.max(0, ...nodes.map((node) => node.x + node.width))
  const nodeBottom = Math.max(0, ...nodes.map((node) => node.y + node.height))
  const groupRight = Math.max(0, ...groups.map((group) => group.x + group.width))
  const groupBottom = Math.max(0, ...groups.map((group) => group.y + group.height))

  return {
    nodes,
    edges,
    groups,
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
  if (!model.nodes.some((node) => node.taskId === selectedTaskId)) {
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
