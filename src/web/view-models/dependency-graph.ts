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

export interface DependencyGraphEdge {
  id: string
  fromTaskId: string
  toTaskId: string
  kind: 'finish-to-start' | 'related'
  source: Dependency['source']
}

export interface DependencyGraphGroup {
  taskId: string
  title: string
  taskIds: string[]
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
  ids: ReadonlySet<string>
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
    // Root first, then descendants by real tree depth: group member lists read
    // like the hierarchy instead of depending on parentId string order.
    const sorted = [...list].sort((left, right) =>
      depthOf(left) - depthOf(right) || compareTasks(left, right))
    const root = sorted.find((task) => !task.parentId || !visible.has(task.parentId)) ?? sorted[0]
    return {
      root,
      tasks: [root, ...sorted.filter((task) => task.id !== root.id)],
      ids: new Set(list.map((task) => task.id)),
    }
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
  const groups: DependencyGraphGroup[] = []
  for (const cluster of clusters) {
    // One box per cluster, confined to that cluster's contiguous columns. Its
    // member list is the whole cluster, so no foreign node can sit inside it.
    if (cluster.tasks.length < 2) continue
    const memberNodes = cluster.tasks.map((task) => nodeById.get(task.id)!)
    const minX = Math.min(...memberNodes.map((node) => node.x)) - 14
    const minY = Math.min(...memberNodes.map((node) => node.y)) - 38
    const maxX = Math.max(...memberNodes.map((node) => node.x + node.width)) + 14
    const maxY = Math.max(...memberNodes.map((node) => node.y + node.height)) + 14
    groups.push({
      taskId: cluster.root.id,
      title: formatTaskTitle(cluster.root),
      taskIds: cluster.tasks.map((task) => task.id),
      x: Math.max(0, minX),
      y: Math.max(0, minY),
      width: maxX - Math.max(0, minX),
      height: maxY - Math.max(0, minY),
    })
  }
  return groups.sort((left, right) => compareIds(left.taskId, right.taskId))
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
    const layerTasks = new Map<number, Task[]>()
    for (const task of cluster.tasks) {
      const layer = layers.get(task.id) ?? 0
      layerTasks.set(layer, [...(layerTasks.get(layer) ?? []), task])
    }
    let width = 1
    for (const [layer, tasks] of [...layerTasks].sort(([left], [right]) => left - right)) {
      width = Math.max(width, layer + 1)
      // The cluster root owns row 0 of its lane: every root is at peer height.
      tasks.sort((left, right) => left.id === cluster.root.id ? -1
        : right.id === cluster.root.id ? 1 : compareTasks(left, right))
      tasks.forEach((task, index) => {
        positions.set(task.id, {
          x: CANVAS_PADDING + (nextBase + layer) * (NODE_WIDTH + LAYER_GAP),
          y: CANVAS_PADDING + index * (NODE_HEIGHT + ROW_GAP),
        })
      })
    }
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
  const edges = visibleDependencies.map((dependency) => ({
    id: dependency.id,
    fromTaskId: dependency.predecessorId,
    toTaskId: dependency.successorId,
    kind: dependency.kind,
    source: dependency.source,
  }))
  const groups = graphGroups(clusters, nodes)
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
