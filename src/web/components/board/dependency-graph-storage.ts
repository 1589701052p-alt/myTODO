import type { DependencyGraphModel, DependencyGraphRect } from '../../view-models/dependency-graph'

export const DEPENDENCY_GRAPH_STORAGE_KEY = 'local-workbench.dependency-graph.v1'
/** Manual box/node offsets are user-owned view state, persisted across reloads. */
export const GRAPH_POSITION_STORAGE_KEY = 'local-workbench.graph.pos'
/** Matches CANVAS_PADDING in the graph view-model; applied exactly once. */
const GRAPH_CANVAS_PADDING = 32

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

function shiftRect<T extends DependencyGraphRect>(rect: T, offset: GraphOffset | undefined): T {
  return offset ? { ...rect, x: rect.x + offset.x, y: rect.y + offset.y } : rect
}

/**
 * Overlay manual offsets on the AUTO layout. A drag on a box applies to that
 * task AND its entire group subtree rigidly; nested drags compose with ancestor
 * offsets. Manual offsets are user-owned, so the AUTO-layout confinement pins
 * intentionally do not assert them (documented exemption) — containment within
 * a dragged subtree is preserved because the whole subtree moves together.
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
  const groups = model.groups.map((group) => shiftRect(group, shift.get(group.taskId)))
  const edges = model.edges.map((edge) => ({
    ...edge,
    ...(edge.fromBandRect ? { fromBandRect: shiftRect(edge.fromBandRect, shift.get(edge.fromTaskId)) } : {}),
    ...(edge.toBandRect ? { toBandRect: shiftRect(edge.toBandRect, shift.get(edge.toTaskId)) } : {}),
    fromRect: shiftRect(edge.fromRect, shift.get(edge.fromTaskId)),
    toRect: shiftRect(edge.toRect, shift.get(edge.toTaskId)),
  }))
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
