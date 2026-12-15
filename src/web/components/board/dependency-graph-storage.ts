import {
  graphGroupInsets,
  type DependencyGraphEdge,
  type DependencyGraphGroup,
  type DependencyGraphModel,
  type DependencyGraphNode,
  type DependencyGraphRect,
} from '../../view-models/dependency-graph'
import type { GraphHiddenState } from '../../view-models/graph-hidden'

export const DEPENDENCY_GRAPH_STORAGE_KEY = 'local-workbench.dependency-graph.v1'
/** Manual box/node offsets are user-owned view state, persisted across reloads. */
export const GRAPH_POSITION_STORAGE_KEY = 'local-workbench.graph.pos'
/** Matches CANVAS_PADDING in the graph view-model; applied exactly once. */
const GRAPH_CANVAS_PADDING = 32
/** Bounded settle: each iteration pushes ONE overlapping unit by a minimal step. */
const MAX_DISPLACEMENT_ITERATIONS = 128
/** Strict separation epsilon: touching rects are still an overlap for the DOM. */
const SEPARATION_EPSILON = 1

export interface DependencyGraphScene {
  version: 1
  mode: 'stages' | 'dependencies'
  scale: number
  pan: { x: number; y: number }
  transformSaved: boolean
}

const defaultScene: DependencyGraphScene = {
  version: 1,
  mode: 'stages',
  scale: 1,
  pan: { x: 0, y: 0 },
  transformSaved: false,
}

function storageOrNull(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try { return window.sessionStorage } catch { return null }
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function loadDependencyGraphScene(storage?: Storage | null): DependencyGraphScene | null {
  const target = storageOrNull(storage)
  if (!target) return null
  try {
    const parsed = JSON.parse(target.getItem(DEPENDENCY_GRAPH_STORAGE_KEY) ?? 'null') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const value = parsed as Record<string, unknown>
    if (value.version !== 1 || (value.mode !== 'stages' && value.mode !== 'dependencies')) return null
    const pan = typeof value.pan === 'object' && value.pan !== null ? value.pan as Record<string, unknown> : {}
    return {
      version: 1,
      mode: value.mode,
      scale: Math.min(2.5, Math.max(0.02, finite(value.scale, 1))),
      pan: { x: finite(pan.x, 0), y: finite(pan.y, 0) },
      transformSaved: value.transformSaved === true,
    }
  } catch {
    return null
  }
}

export function saveDependencyGraphScene(
  patch: Partial<Pick<DependencyGraphScene, 'mode' | 'scale' | 'pan'>>,
  storage?: Storage | null,
): void {
  const target = storageOrNull(storage)
  if (!target) return
  const next = { ...(loadDependencyGraphScene(target) ?? defaultScene), ...patch, version: 1 as const }
  next.transformSaved = next.transformSaved || patch.scale !== undefined || patch.pan !== undefined
  try { target.setItem(DEPENDENCY_GRAPH_STORAGE_KEY, JSON.stringify(next)) } catch { /* Session persistence is optional. */ }
}

export interface GraphOffset { x: number; y: number }
export type GraphOffsets = Record<string, GraphOffset>

function positionStorageOrNull(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try { return window.localStorage } catch { return null }
}

function finiteOffset(value: unknown): GraphOffset | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { x, y } = value as Record<string, unknown>
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    ? { x, y }
    : null
}

/** Load persisted manual offsets; corrupt/unavailable storage degrades to AUTO. */
export function loadGraphPositions(storage?: Storage | null): GraphOffsets {
  const target = positionStorageOrNull(storage)
  if (!target) return {}
  try {
    const parsed = JSON.parse(target.getItem(GRAPH_POSITION_STORAGE_KEY) ?? 'null') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const offsets: GraphOffsets = {}
    for (const [taskId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const offset = finiteOffset(value)
      if (offset) offsets[taskId] = offset
    }
    return offsets
  } catch {
    return {}
  }
}

export function saveGraphPositions(offsets: GraphOffsets, storage?: Storage | null): void {
  const target = positionStorageOrNull(storage)
  if (!target) return
  try {
    if (Object.keys(offsets).length === 0) target.removeItem(GRAPH_POSITION_STORAGE_KEY)
    else target.setItem(GRAPH_POSITION_STORAGE_KEY, JSON.stringify(offsets))
  } catch { /* localStorage persistence is optional. */ }
}

/** Graph-only hide state: individually hidden completed nodes and the master switch. */
export const GRAPH_HIDDEN_STORAGE_KEY = 'local-workbench.graph.hidden'

const EMPTY_GRAPH_HIDDEN: GraphHiddenState = { hiddenTaskIds: [], hideCompleted: false }

/** Corrupt/unavailable storage degrades to "nothing hidden, switch off". */
export function loadGraphHidden(storage?: Storage | null): GraphHiddenState {
  const target = positionStorageOrNull(storage)
  if (!target) return { ...EMPTY_GRAPH_HIDDEN }
  try {
    const parsed = JSON.parse(target.getItem(GRAPH_HIDDEN_STORAGE_KEY) ?? 'null') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...EMPTY_GRAPH_HIDDEN }
    const value = parsed as Record<string, unknown>
    if (value.version !== 1 || !Array.isArray(value.hiddenTaskIds) || typeof value.hideCompleted !== 'boolean') {
      return { ...EMPTY_GRAPH_HIDDEN }
    }
    const hiddenTaskIds = [...new Set(value.hiddenTaskIds
      .filter((id): id is string => typeof id === 'string' && id.trim() !== ''))]
    return { hiddenTaskIds, hideCompleted: value.hideCompleted }
  } catch {
    return { ...EMPTY_GRAPH_HIDDEN }
  }
}

export function saveGraphHidden(state: GraphHiddenState, storage?: Storage | null): void {
  const target = positionStorageOrNull(storage)
  if (!target) return
  try {
    target.setItem(GRAPH_HIDDEN_STORAGE_KEY, JSON.stringify({ version: 1, ...state }))
  } catch { /* localStorage persistence is optional. */ }
}

function shiftRect<T extends DependencyGraphRect>(rect: T, offset: GraphOffset | undefined): T {
  return offset ? { ...rect, x: rect.x + offset.x, y: rect.y + offset.y } : rect
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function rectOf(shape: DependencyGraphRect): DependencyGraphRect {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height }
}

function intersects(left: DependencyGraphRect, right: DependencyGraphRect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

function boundingRect(rects: DependencyGraphRect[]): DependencyGraphRect | null {
  if (rects.length === 0) return null
  const x = Math.min(...rects.map((rect) => rect.x))
  const y = Math.min(...rects.map((rect) => rect.y))
  const right = Math.max(...rects.map((rect) => rect.x + rect.width))
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height))
  return { x, y, width: right - x, height: bottom - y }
}

function targetRects(model: DependencyGraphModel): Map<string, DependencyGraphRect> {
  const rects = new Map<string, DependencyGraphRect>()
  for (const node of model.nodes) rects.set(node.taskId, rectOf(node))
  for (const group of model.groups) rects.set(group.taskId, rectOf(group))
  return rects
}

/** Innermost owning group of each target; parent boxes then wrap those children. */
function directChildrenByGroup(
  nodes: DependencyGraphNode[],
  groups: DependencyGraphGroup[],
): Map<string, string[]> {
  const innermost = new Map<string, string>()
  for (const id of [...nodes.map((node) => node.taskId), ...groups.map((group) => group.taskId)]) {
    let owner: DependencyGraphGroup | undefined
    for (const group of groups) {
      if (group.taskId === id || !group.taskIds.includes(id)) continue
      if (!owner || group.depth > owner.depth) owner = group
    }
    if (owner) innermost.set(id, owner.taskId)
  }
  const children = new Map<string, string[]>()
  for (const [id, parentId] of innermost) children.set(parentId, [...(children.get(parentId) ?? []), id])
  return children
}

/**
 * O2 rigid-wrap pass: after offsets shift the shapes, every parent box is grown
 * (deepest first) so it still wraps its children and its band stays above the
 * children area. Edge anchors and band rects are rebuilt from those fresh boxes.
 */
function reframeGroups(
  model: DependencyGraphModel,
  nodes: DependencyGraphNode[],
  shiftedGroups: DependencyGraphGroup[],
): { groups: DependencyGraphGroup[]; edges: DependencyGraphEdge[] } {
  const groups = [...shiftedGroups]
  const rects = targetRects({ ...model, nodes, groups })
  const children = directChildrenByGroup(nodes, groups)
  for (const group of [...groups].sort((left, right) => right.depth - left.depth || compareIds(left.taskId, right.taskId))) {
    const childRects = (children.get(group.taskId) ?? []).map((id) => rects.get(id)).filter((rect): rect is DependencyGraphRect => Boolean(rect))
    if (childRects.length === 0) continue
    const current = rects.get(group.taskId)!
    const { insetX, bottomInset, depthGap } = graphGroupInsets(group.kind)
    const x = Math.min(current.x, Math.min(...childRects.map((rect) => rect.x)) - insetX)
    const y = Math.min(current.y, Math.min(...childRects.map((rect) => rect.y)) - group.bandHeight - depthGap)
    const right = Math.max(current.x + current.width, Math.max(...childRects.map((rect) => rect.x + rect.width)) + insetX)
    const bottom = Math.max(current.y + current.height, Math.max(...childRects.map((rect) => rect.y + rect.height)) + bottomInset)
    const rect = { x, y, width: right - x, height: bottom - y }
    rects.set(group.taskId, rect)
    const index = groups.findIndex((candidate) => candidate.taskId === group.taskId)
    groups[index] = { ...group, ...rect }
  }
  const groupById = new Map(groups.map((group) => [group.taskId, group]))
  const bandRect = (taskId: string): DependencyGraphRect | undefined => {
    const group = groupById.get(taskId)
    return group ? { x: group.x, y: group.y, width: group.width, height: group.bandHeight } : undefined
  }
  const edges = model.edges.map((edge) => {
    const fromBandRect = bandRect(edge.fromTaskId)
    const toBandRect = bandRect(edge.toTaskId)
    return {
      ...edge,
      ...(fromBandRect ? { fromBandRect } : {}),
      ...(toBandRect ? { toBandRect } : {}),
      fromRect: { ...rects.get(edge.fromTaskId)! },
      toRect: { ...rects.get(edge.toTaskId)! },
    }
  })
  return { groups, edges }
}

/**
 * Overlay manual offsets on the AUTO layout. A drag on a box applies to that
 * task AND its entire group subtree rigidly; nested drags compose with ancestor
 * offsets. Parent boxes are re-framed from the shifted children, so a dragged
 * child can never escape its ancestor box.
 */
export function applyGraphOffsets(model: DependencyGraphModel, offsets: GraphOffsets): DependencyGraphModel {
  const groupByTaskId = new Map(model.groups.map((group) => [group.taskId, group]))
  const shift = new Map<string, GraphOffset>()
  for (const [taskId, offset] of Object.entries(offsets)) {
    const members = groupByTaskId.get(taskId)?.taskIds ?? [taskId]
    for (const member of members) {
      const current = shift.get(member) ?? { x: 0, y: 0 }
      shift.set(member, { x: current.x + offset.x, y: current.y + offset.y })
    }
  }
  if (shift.size === 0) return model
  const nodes = model.nodes.map((node) => shiftRect(node, shift.get(node.taskId)))
  const { groups, edges } = reframeGroups(model, nodes, model.groups.map((group) => shiftRect(group, shift.get(group.taskId))))
  // Raw content bounds (model.width/height ALREADY include CANVAS_PADDING).
  // Pad those raw bounds exactly once, then keep the larger of the two padded
  // widths; the old `right + 32` padded model.width a second time.
  const right = Math.max(0, ...nodes.map((node) => node.x + node.width), ...groups.map((group) => group.x + group.width))
  const bottom = Math.max(0, ...nodes.map((node) => node.y + node.height), ...groups.map((group) => group.y + group.height))
  return {
    ...model, nodes, groups, edges,
    width: Math.max(model.width, right + GRAPH_CANVAS_PADDING),
    height: Math.max(model.height, bottom + GRAPH_CANVAS_PADDING),
  }
}

/** Minimal axis-aligned displacement: clear the smaller penetration, away from the obstacle. */
function minimalDisplacement(rect: DependencyGraphRect, obstacle: DependencyGraphRect): GraphOffset {
  const overlapX = Math.min(rect.x + rect.width, obstacle.x + obstacle.width) - Math.max(rect.x, obstacle.x)
  const overlapY = Math.min(rect.y + rect.height, obstacle.y + obstacle.height) - Math.max(rect.y, obstacle.y)
  if (overlapX <= 0 || overlapY <= 0) return { x: 0, y: 0 }
  const rectCenter = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  const obstacleCenter = { x: obstacle.x + obstacle.width / 2, y: obstacle.y + obstacle.height / 2 }
  if (overlapX <= overlapY) {
    const direction = rectCenter.x >= obstacleCenter.x ? 1 : -1
    return { x: direction * (overlapX + SEPARATION_EPSILON), y: 0 }
  }
  const direction = rectCenter.y >= obstacleCenter.y ? 1 : -1
  return { x: 0, y: direction * (overlapY + SEPARATION_EPSILON) }
}

function addDelta(offsets: GraphOffsets, taskId: string, delta: GraphOffset): void {
  const current = offsets[taskId] ?? { x: 0, y: 0 }
  offsets[taskId] = { x: current.x + delta.x, y: current.y + delta.y }
}

/** Strip the previous settle's push contributions so a drag recomputes them from scratch. */
export function withoutGraphPushes(offsets: GraphOffsets, pushed: GraphOffsets): GraphOffsets {
  const base = { ...offsets }
  for (const [taskId, delta] of Object.entries(pushed)) {
    const current = base[taskId]
    if (!current) continue
    const next = { x: current.x - delta.x, y: current.y - delta.y }
    if (Math.abs(next.x) < 1e-6 && Math.abs(next.y) < 1e-6) delete base[taskId]
    else base[taskId] = next
  }
  return base
}

export interface GraphDisplacement { offsets: GraphOffsets; pushed: GraphOffsets }

interface ProtectedRect {
  rect: DependencyGraphRect
  members: ReadonlySet<string>
  /** Active task whose subtree owns this protected rect (a dblclick can push it instead). */
  ownerId?: string
}

interface PushMove { id: string; delta: GraphOffset; user?: boolean }

/**
 * O2 displacement settle. `base` holds USER offsets (drag/nudge); every maximal
 * subtree disjoint from those dragged subtrees that intersects a protected rect
 * (dragged bounds or a re-framed ancestor box) is pushed by the minimal
 * axis-aligned step. Iterations are bounded and recompute the geometry after
 * every single push, so cascading pushes also settle at zero overlap, including
 * containment-direction landings (a dragged subtree fully inside a foreign box).
 * `pinnedIds` are tasks the user just reset with dblclick: they and their whole
 * ancestor chains stay at AUTO, so an overlapping active subtree is nudged away
 * instead of a parent box being re-pushed through the pinned child. The
 * returned `pushed` deltas let the component strip stale pushes before the next
 * interaction; the flat `offsets` map is what gets persisted.
 */
export function displaceGraphOffsets(
  model: DependencyGraphModel,
  base: GraphOffsets,
  activeIds: string[],
  pinnedIds: string[] = [],
): GraphDisplacement {
  const offsets = { ...base }
  const pushed: GraphOffsets = {}
  const active = activeIds
    .filter((id) => offsets[id] && (offsets[id].x !== 0 || offsets[id].y !== 0))
    .sort(compareIds)
  if (active.length === 0) return { offsets, pushed }
  const pinned = new Set(pinnedIds)
  const groupById = new Map(model.groups.map((group) => [group.taskId, group]))
  const membersOf = (id: string): string[] => groupById.get(id)?.taskIds ?? [id]
  // A pinned LEAF also pins its whole ancestor chain: pushing that parent box
  // would move the pinned child through applyGraphOffsets. Sibling leaves remain
  // pushable candidates, so the active subtree is nudged instead.
  const pinnedMembers = new Set([...pinned].flatMap(membersOf))
  const pinnedAncestorGroupIds = new Set(model.groups
    .filter((group) => group.taskIds.some((member) => pinnedMembers.has(member)))
    .map((group) => group.taskId))
  const activeMembers = new Set(active.flatMap(membersOf))
  const ancestorGroups = model.groups.filter((group) => active.some((id) => group.taskIds.includes(id)))
  // Ancestor boxes legitimately CONTAIN the active subtree. With containment
  // skips removed they must be excluded from candidacy, or pass 1 would push a
  // parent box away from its own dragged child forever.
  const activeAncestorGroupIds = new Set(ancestorGroups.map((group) => group.taskId))
  const allTargetIds = [...model.nodes.map((node) => node.taskId), ...model.groups.map((group) => group.taskId)]
  const shallowGroups = [...model.groups].sort((left, right) => left.depth - right.depth || compareIds(left.taskId, right.taskId))
  const candidateIds = new Set<string>()
  for (const id of allTargetIds) {
    if (activeMembers.has(id) || activeAncestorGroupIds.has(id)
      || pinnedMembers.has(id) || pinnedAncestorGroupIds.has(id)) continue
    let outermost: string | undefined
    for (const group of shallowGroups) {
      if (group.taskId === id || activeMembers.has(group.taskId) || activeAncestorGroupIds.has(group.taskId)
        || pinnedAncestorGroupIds.has(group.taskId)
        || group.taskIds.some((member) => activeMembers.has(member))) continue
      if (group.taskIds.includes(id)) { outermost = group.taskId; break }
    }
    candidateIds.add(outermost ?? id)
  }
  const candidates = [...candidateIds].sort(compareIds)
  const pinnedList = [...pinned].sort(compareIds)
  for (let iteration = 0; iteration < MAX_DISPLACEMENT_ITERATIONS; iteration += 1) {
    const layout = applyGraphOffsets(model, offsets)
    const rects = targetRects(layout)
    const protectedRects: ProtectedRect[] = []
    for (const id of active) {
      const rect = boundingRect(membersOf(id).map((member) => rects.get(member)).filter((shape): shape is DependencyGraphRect => Boolean(shape)))
      if (rect) protectedRects.push({ rect, members: new Set(membersOf(id)), ownerId: id })
    }
    for (const group of ancestorGroups) {
      const rect = rects.get(group.taskId)
      const ownerId = active.find((id) => group.taskIds.includes(id))
      if (rect) protectedRects.push({ rect, members: new Set(group.taskIds), ownerId })
    }
    const candidateRects = candidates
      .map((id) => ({ id, rect: rects.get(id) }))
      .filter((entry): entry is { id: string; rect: DependencyGraphRect } => Boolean(entry.rect))
    const pinnedRects = pinnedList
      .map((id) => ({ id, rect: rects.get(id) }))
      .filter((entry): entry is { id: string; rect: DependencyGraphRect } => Boolean(entry.rect))
    // Pass 2 must clear the WHOLE pinned family, not just the pinned leaf: a
    // foreign subtree nudged past the leaf could still rest inside its ancestor
    // box. Pass 3 keeps the leaf-sized rect so siblings stay pushable candidates.
    const pinnedObstacles = pinnedList
      .map((id) => {
        const own = rects.get(id)
        if (!own) return null
        const ancestorRects = model.groups
          .filter((group) => pinnedAncestorGroupIds.has(group.taskId) && group.taskIds.includes(id))
          .map((group) => rects.get(group.taskId))
          .filter((shape): shape is DependencyGraphRect => Boolean(shape))
        return { id, rect: boundingRect([own, ...ancestorRects]) ?? own }
      })
      .filter((entry): entry is { id: string; rect: DependencyGraphRect } => Boolean(entry))
    let moved: PushMove | null = null
    for (const protectedRect of protectedRects) {
      for (const candidate of candidateRects) {
        if (protectedRect.members.has(candidate.id)) continue
        if (!intersects(candidate.rect, protectedRect.rect)) continue
        moved = { id: candidate.id, delta: minimalDisplacement(candidate.rect, protectedRect.rect) }
        break
      }
      if (moved) break
    }
    // An explicitly reset (pinned) task never moves: push the active subtree or
    // another candidate away instead, still with the minimal axis-aligned step.
    if (!moved) {
      for (const pinnedRect of pinnedObstacles) {
        for (const protectedRect of protectedRects) {
          if (!protectedRect.ownerId || protectedRect.members.has(pinnedRect.id)) continue
          if (!intersects(pinnedRect.rect, protectedRect.rect)) continue
          moved = {
            id: protectedRect.ownerId,
            delta: minimalDisplacement(protectedRect.rect, pinnedRect.rect),
            user: true,
          }
          break
        }
        if (moved) break
      }
    }
    if (!moved) {
      for (const pinnedRect of pinnedRects) {
        for (const candidate of candidateRects) {
          if (!intersects(pinnedRect.rect, candidate.rect)) continue
          moved = { id: candidate.id, delta: minimalDisplacement(candidate.rect, pinnedRect.rect) }
          break
        }
        if (moved) break
      }
    }
    if (!moved) {
      for (let left = 0; left < candidateRects.length && !moved; left += 1) {
        for (let right = left + 1; right < candidateRects.length; right += 1) {
          const a = candidateRects[left]
          const b = candidateRects[right]
          if (!intersects(a.rect, b.rect)) continue
          moved = { id: b.id, delta: minimalDisplacement(b.rect, a.rect) }
          break
        }
      }
    }
    if (!moved || (moved.delta.x === 0 && moved.delta.y === 0)) break
    addDelta(offsets, moved.id, moved.delta)
    if (!moved.user) addDelta(pushed, moved.id, moved.delta)
  }
  return { offsets, pushed }
}
