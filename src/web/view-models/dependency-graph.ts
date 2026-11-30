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

function graphGroups(tasks: Task[], nodes: DependencyGraphNode[]): DependencyGraphGroup[] {
  const nodeById = new Map(nodes.map((node) => [node.taskId, node]))
  const visibleIds = new Set(nodes.map((node) => node.taskId))
  const groups: DependencyGraphGroup[] = []
  for (const parent of [...tasks].sort(compareTasks)) {
    if (!visibleIds.has(parent.id)) continue
    const children = tasks
      .filter((task) => task.parentId === parent.id && visibleIds.has(task.id))
      .sort(compareTasks)
    if (children.length === 0) continue
    const members = [parent, ...children]
    const memberNodes = members.map((task) => nodeById.get(task.id)!)
    const minX = Math.min(...memberNodes.map((node) => node.x)) - 14
    const minY = Math.min(...memberNodes.map((node) => node.y)) - 38
    const maxX = Math.max(...memberNodes.map((node) => node.x + node.width)) + 14
    const maxY = Math.max(...memberNodes.map((node) => node.y + node.height)) + 14
    groups.push({
      taskId: parent.id,
      title: formatTaskTitle(parent),
      taskIds: members.map((task) => task.id),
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

  const layers = taskLayers(visibleTasks, visibleDependencies)
  const layerTasks = new Map<number, Task[]>()
  for (const task of visibleTasks) {
    const layer = layers.get(task.id) ?? 0
    layerTasks.set(layer, [...(layerTasks.get(layer) ?? []), task])
  }
  const positions = new Map<string, { x: number; y: number }>()
  for (const [layer, tasks] of [...layerTasks].sort(([left], [right]) => left - right)) {
    tasks.sort(compareTasks).forEach((task, index) => {
      positions.set(task.id, {
        x: CANVAS_PADDING + layer * (NODE_WIDTH + LAYER_GAP),
        y: CANVAS_PADDING + index * (NODE_HEIGHT + ROW_GAP),
      })
    })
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
  const groups = graphGroups(visibleTasks, nodes)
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
