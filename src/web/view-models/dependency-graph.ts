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
const LAYER_GAP = 88
const ROW_GAP = 28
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

function taskLayers(tasks: Task[], dependencies: Dependency[]): Map<string, number> {
  const ids = new Set(tasks.map((task) => task.id))
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  const successors = new Map<string, string[]>()
  const indegree = new Map<string, number>([...ids].map((id) => [id, 0]))
  for (const dependency of [...dependencies].sort(compareEdges)) {
    if (dependency.kind !== 'finish-to-start' || dependency.source !== 'human-report'
      || !ids.has(dependency.predecessorId) || !ids.has(dependency.successorId)) continue
    successors.set(dependency.predecessorId, [...(successors.get(dependency.predecessorId) ?? []), dependency.successorId])
    indegree.set(dependency.successorId, (indegree.get(dependency.successorId) ?? 0) + 1)
  }

  const remaining = new Set(ids)
  const layers = new Map<string, number>()
  let layer = 0
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((id) => indegree.get(id) === 0)
      .map((id) => taskById.get(id)!)
      .sort(compareTasks)
      .map((task) => task.id)
    if (ready.length === 0) break
    for (const id of ready) {
      layers.set(id, layer)
      remaining.delete(id)
    }
    for (const id of ready) {
      for (const successorId of successors.get(id) ?? []) {
        if (remaining.has(successorId)) indegree.set(successorId, indegree.get(successorId)! - 1)
      }
    }
    layer += 1
  }

  // Legacy cycles are displayed as-is. A stable fallback keeps every node finite
  // without inventing a dependency or recursively traversing the cycle.
  const unresolved = [...remaining].map((id) => taskById.get(id)!).sort(compareTasks)
  for (const task of unresolved) {
    layers.set(task.id, layer)
    layer += 1
  }
  return layers
}

/**
 * A lane is a parent-child cluster: one visible root plus all of its visible
 * descendants. Unrelated roots are singleton lanes. Related edges never join
 * lanes, so a related-only root is always a peer instead of a grouped child.
 */
interface GraphCluster {
  root: Task
  tasks: Task[]
  /** DFS subtree order: every parent's descendants own one contiguous row range. */
  rows: Task[]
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
    return { root, tasks: rows, rows, ids }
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

function graphGroups(clusters: GraphCluster[], nodes: DependencyGraphNode[]): DependencyGraphGroup[] {
  const nodeById = new Map(nodes.map((node) => [node.taskId, node]))
  const candidates: Array<DependencyGraphGroup & { clusterIndex: number }> = []
  clusters.forEach((cluster, clusterIndex) => {
    // A singleton lane has no parent-child box to draw.
    if (cluster.tasks.length < 2) return
    const byId = new Map(cluster.rows.map((task) => [task.id, task]))
    const children = clusterChildren(cluster.rows, cluster.ids)
    const depthOf = (task: Task): number => {
      const seen = new Set([task.id])
      let current = task
      let depth = 0
      while (current.parentId && cluster.ids.has(current.parentId) && !seen.has(current.parentId)) {
        seen.add(current.parentId)
        current = byId.get(current.parentId)!
        depth += 1
      }
      return depth
    }
    const subtreeIds = (parentId: string): string[] => {
      const ids: string[] = []
      const seen = new Set<string>()
      const visit = (id: string) => {
        if (seen.has(id) || !byId.has(id)) return
        seen.add(id)
        ids.push(id)
        for (const child of children.get(id) ?? []) visit(child.id)
      }
      visit(parentId)
      return ids
    }
    const addGroup = (parent: Task, kind: DependencyGraphGroup['kind'], depth: number, taskIds: string[]) => {
      const memberNodes = taskIds.map((id) => nodeById.get(id)!)
      const minX = Math.min(...memberNodes.map((node) => node.x))
      const minY = Math.min(...memberNodes.map((node) => node.y))
      const maxX = Math.max(...memberNodes.map((node) => node.x + node.width))
      const maxY = Math.max(...memberNodes.map((node) => node.y + node.height))
      // Nested boxes stay inside the root box and above foreign rows: DFS rows
      // leave a 28px lane gap, so a 22px title band cannot claim the prior row.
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

    addGroup(cluster.root, 'root', 0, cluster.rows.map((task) => task.id))
    for (const [parentId] of children) {
      if (parentId === cluster.root.id) continue
      const parent = byId.get(parentId)
      if (!parent) continue
      addGroup(parent, 'nested', depthOf(parent), subtreeIds(parentId))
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
  const positions = new Map<string, { x: number; y: number }>()
  let nextBase = 0
  for (const cluster of orderClusters(clusters, visibleDependencies)) {
    // Inner dependency layers keep the cluster's own finish-to-start order;
    // cross-lane edges are already ordered by orderClusters. Cycle fallback is
    // still handled by taskLayers.
    const layers = taskLayers(
      cluster.tasks,
      visibleDependencies.filter((dependency) =>
        cluster.ids.has(dependency.predecessorId) && cluster.ids.has(dependency.successorId)),
    )
    let width = 1
    for (const task of cluster.rows) width = Math.max(width, (layers.get(task.id) ?? 0) + 1)
    cluster.rows.forEach((task, row) => {
      // The lane root owns row 0: every root stays at peer height. DFS rows
      // keep each subtree contiguous while dependency layers still own x.
      positions.set(task.id, {
        x: CANVAS_PADDING + (nextBase + (layers.get(task.id) ?? 0)) * (NODE_WIDTH + LAYER_GAP),
        y: CANVAS_PADDING + row * (NODE_HEIGHT + ROW_GAP),
      })
    })
    nextBase += width
  }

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
  const groups = graphGroups(clusters, nodes)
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
