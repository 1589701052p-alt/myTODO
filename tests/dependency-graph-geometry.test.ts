import { describe, expect, it } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, graphGroupInsets, graphStackGap, type DependencyGraphEdge, type DependencyGraphGroup, type DependencyGraphModel, type DependencyGraphNode, type DependencyGraphRect } from '../src/web/view-models/dependency-graph'
import {
  closestPerimeterPoint,
  crossingFallbackPath,
  edgePath,
  graphLayoutFits,
  nearestAnchors,
} from '../src/web/components/board/DependencyGraph'
import {
  GRAPH_POSITION_STORAGE_KEY,
  GRAPH_SYSTEM_STORAGE_KEY,
  applyGraphOffsets,
  displaceGraphOffsets,
  loadGraphPositions,
  loadGraphSystemOffsets,
  saveGraphPositions,
  saveGraphSystemOffsets,
  withoutGraphPushes,
} from '../src/web/components/board/dependency-graph-storage'
import { makeTask } from './factories'

interface Point { x: number; y: number }
interface Cubic { start: Point; c1: Point; c2: Point; end: Point }

function rect(x: number, y: number, width: number, height: number): DependencyGraphRect {
  return { x, y, width, height }
}

function path(edge: Pick<DependencyGraphEdge, 'fromRect' | 'toRect'>): string {
  return edgePath({
    id: 'synthetic', fromTaskId: 'a', toTaskId: 'b',
    kind: 'finish-to-start', source: 'human-report',
    fromRect: edge.fromRect, toRect: edge.toRect,
  })
}

function cubicOf(d: string): Cubic {
  const match = d.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
  if (!match) throw new Error(`Unexpected path: ${d}`)
  return {
    start: { x: Number(match[1]), y: Number(match[2]) },
    c1: { x: Number(match[3]), y: Number(match[4]) },
    c2: { x: Number(match[5]), y: Number(match[6]) },
    end: { x: Number(match[7]), y: Number(match[8]) },
  }
}

function bezierPoint(cubic: Cubic, t: number): Point {
  const u = 1 - t
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
  return {
    x: a * cubic.start.x + b * cubic.c1.x + c * cubic.c2.x + d * cubic.end.x,
    y: a * cubic.start.y + b * cubic.c1.y + c * cubic.c2.y + d * cubic.end.y,
  }
}

function onBoundary(r: DependencyGraphRect, p: Point, tolerance = 0.51): boolean {
  return p.x >= r.x - tolerance && p.x <= r.x + r.width + tolerance
    && p.y >= r.y - tolerance && p.y <= r.y + r.height + tolerance
    && (Math.abs(p.x - r.x) <= tolerance || Math.abs(p.x - r.x - r.width) <= tolerance
      || Math.abs(p.y - r.y) <= tolerance || Math.abs(p.y - r.y - r.height) <= tolerance)
}

function entersInterior(cubic: Cubic, r: DependencyGraphRect): boolean {
  for (let step = 1; step < 100; step += 1) {
    const p = bezierPoint(cubic, step / 100)
    if (p.x > r.x + 0.5 && p.x < r.x + r.width - 0.5
      && p.y > r.y + 0.5 && p.y < r.y + r.height - 0.5) return true
  }
  return false
}

function tangentInto(cubic: Cubic, target: DependencyGraphRect): boolean {
  const tangent = { x: cubic.end.x - cubic.c2.x, y: cubic.end.y - cubic.c2.y }
  const inward = { x: target.x + target.width / 2 - cubic.end.x, y: target.y + target.height / 2 - cubic.end.y }
  return tangent.x * inward.x + tangent.y * inward.y > 0
}

/** Non-overlapping rect pairs: horizontal, vertical, diagonal, and reversed. */
const disjointPairs: Array<[string, DependencyGraphRect, DependencyGraphRect]> = [
  ['horizontal side-by-side', rect(0, 0, 220, 76), rect(280, 0, 220, 76)],
  ['horizontal offset y', rect(0, 0, 220, 76), rect(300, 30, 220, 76)],
  ['horizontal reversed', rect(400, 0, 220, 76), rect(0, 20, 220, 76)],
  ['vertical stacked', rect(0, 0, 220, 76), rect(60, 150, 220, 76)],
  ['vertical reversed', rect(0, 300, 220, 76), rect(60, 0, 220, 76)],
  ['diagonal down-right', rect(0, 0, 220, 76), rect(320, 190, 220, 76)],
  ['diagonal up-right', rect(0, 300, 220, 76), rect(320, 0, 220, 76)],
  ['adjacent touching', rect(0, 0, 220, 76), rect(220, 0, 220, 76)],
  ['tall source to short target', rect(0, 0, 220, 210), rect(280, 40, 220, 76)],
]

describe('L3 nearest-point perimeter geometry', () => {
  it('returns mutual closest perimeter points on both anchors for every disjoint pair', () => {
    for (const [name, from, to] of disjointPairs) {
      const { start, end } = nearestAnchors(from, to)
      expect(onBoundary(from, start), `${name}: start on source perimeter`).toBe(true)
      expect(onBoundary(to, end), `${name}: end on target perimeter`).toBe(true)
      const closestStart = closestPerimeterPoint(from, end)
      const closestEnd = closestPerimeterPoint(to, start)
      expect(start, `${name}: start is closest to other anchor`).toEqual(closestStart)
      expect(end, `${name}: end is closest to other anchor`).toEqual(closestEnd)
    }
  })

  it('routes a smooth cubic that avoids BOTH rect interiors with an inward arrowhead tangent', () => {
    // Content gaps always separate real anchor rects; the exact-touching pair is
    // covered separately below as a degenerate boundary case.
    for (const [name, from, to] of disjointPairs.filter(([label]) => label !== 'adjacent touching')) {
      const cubic = cubicOf(path({ fromRect: from, toRect: to }))
      expect(onBoundary(from, cubic.start), `${name}: start boundary`).toBe(true)
      expect(onBoundary(to, cubic.end), `${name}: end boundary`).toBe(true)
      expect(entersInterior(cubic, from), `${name}: curve re-enters source interior`).toBe(false)
      expect(entersInterior(cubic, to), `${name}: curve enters target interior`).toBe(false)
      expect(tangentInto(cubic, to), `${name}: arrowhead tangent into target`).toBe(true)
    }
  })

  it('keeps both endpoints on the boundary for an exactly touching pair', () => {
    const from = rect(0, 0, 220, 76)
    const to = rect(220, 0, 220, 76)
    const cubic = cubicOf(path({ fromRect: from, toRect: to }))
    expect(onBoundary(from, cubic.start)).toBe(true)
    expect(onBoundary(to, cubic.end)).toBe(true)
    expect(entersInterior(cubic, from)).toBe(false)
  })

  it('is symmetric: reversing the endpoints reverses the cubic', () => {
    const from = rect(0, 0, 220, 76)
    const to = rect(300, 30, 220, 76)
    const forward = nearestAnchors(from, to)
    const backward = nearestAnchors(to, from)
    expect(backward.start).toEqual(forward.end)
    expect(backward.end).toEqual(forward.start)

    // The reversed-edge path must be the forward cubic with endpoints and both
    // control points swapped — not a tautological self-comparison.
    const fc = cubicOf(path({ fromRect: from, toRect: to }))
    const rc = cubicOf(path({ fromRect: to, toRect: from }))
    expect(rc.start).toEqual(fc.end)
    expect(rc.end).toEqual(fc.start)
    expect(rc.c1).toEqual(fc.c2)
    expect(rc.c2).toEqual(fc.c1)
    expect(rc).not.toEqual(fc)
  })

  // 9c2aa65 fallback is preserved verbatim for pathological overlaps: it keeps
  // the source interior clear and the arrowhead tangent into the target even
  // when facing boundaries cross. (Target-interior exclusion is only guaranteed
  // for the disjoint nearest-anchor path, matching the original contract.)
  it('keeps the 9c2aa65 crossing fallback for overlapping rects', () => {
    const from = rect(0, 0, 200, 120)
    const to = rect(150, 40, 220, 120)
    const mixed = path({ fromRect: from, toRect: to })
    expect(mixed).toBe(crossingFallbackPath(from, to))
    const cubic = cubicOf(mixed)
    expect(onBoundary(from, cubic.start)).toBe(true)
    expect(onBoundary(to, cubic.end)).toBe(true)
    expect(entersInterior(cubic, from), 'fallback must not reverse into the source').toBe(false)
    expect(tangentInto(cubic, to)).toBe(true)
  })
})

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() { return data.size },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => { data.delete(key) },
    setItem: (key: string, value: string) => { data.set(key, value) },
  } as Storage
}

describe('L4 offset persistence and rigid subtree composition', () => {
  it('round-trips offsets under the documented key and survives corrupt storage', () => {
    const storage = memoryStorage()
    expect(loadGraphPositions(storage)).toEqual({})
    const offsets = { goal: { x: 32, y: -16 }, leaf: { x: 0, y: 0 } }
    saveGraphPositions(offsets, storage)
    expect(storage.getItem(GRAPH_POSITION_STORAGE_KEY)).toBe(JSON.stringify(offsets))
    expect(loadGraphPositions(storage)).toEqual(offsets)
    saveGraphPositions({}, storage)
    expect(storage.getItem(GRAPH_POSITION_STORAGE_KEY)).toBeNull()

    storage.setItem(GRAPH_POSITION_STORAGE_KEY, '{broken')
    expect(loadGraphPositions(storage)).toEqual({})
    storage.setItem(GRAPH_POSITION_STORAGE_KEY, JSON.stringify({ a: { x: 'NaN', y: 1 }, b: { x: 4, y: 5 }, c: null }))
    expect(loadGraphPositions(storage)).toEqual({ b: { x: 4, y: 5 } })
    storage.setItem(GRAPH_POSITION_STORAGE_KEY, '[]')
    expect(loadGraphPositions(storage)).toEqual({})
  })

  it('moves a parent and its whole subtree rigidly and composes nested offsets', () => {
    const relation = (id: string, from: string, to: string): Dependency =>
      ({ id, predecessorId: from, successorId: to, kind: 'finish-to-start', source: 'human-report', revision: 0 })
    const snapshot: WorkspaceSnapshot = {
      revision: 1,
      tasks: [
        makeTask({ id: 'goal', title: '目标', order: 0 }),
        makeTask({ id: 'child-a', parentId: 'goal', title: '子 A', order: 1 }),
        makeTask({ id: 'grand-a', parentId: 'child-a', title: '孙 A', order: 2 }),
        makeTask({ id: 'child-b', parentId: 'goal', title: '子 B', order: 3 }),
        makeTask({ id: 'peer', title: '树外', order: 4 }),
      ],
      dependencies: [relation('child-a-child-b', 'child-a', 'child-b')],
      progressEntries: [],
    }
    const auto = buildDependencyGraph(snapshot)
    const shifted = applyGraphOffsets(auto, { goal: { x: 10, y: 20 }, 'child-a': { x: 5, y: -3 } })
    const at = (model: typeof auto, id: string) => model.nodes.find((node) => node.taskId === id)
      ?? model.groups.find((group) => group.taskId === id)!
    const delta = (id: string) => ({
      x: at(shifted, id).x - at(auto, id).x,
      y: at(shifted, id).y - at(auto, id).y,
    })
    // MIGRATED O2 PIN: child-a has its own -3px nudge, so the parent band rises
    // 3px to keep its box wrapped around the whole subtree (20 → 17).
    // MIGRATED 2026-12-26 (the box hugs its children): child-a also carries +5px,
    // and it is the left-most child, so the box's left edge follows it (10 → 15).
    // A rigid goal-only offset still moves the parent box by exactly its own offset.
    expect(delta('goal')).toEqual({ x: 15, y: 17 })
    expect(delta('child-a')).toEqual({ x: 15, y: 17 })
    expect(delta('grand-a')).toEqual({ x: 15, y: 17 })
    expect(delta('child-b')).toEqual({ x: 10, y: 20 })
    expect(delta('peer')).toEqual({ x: 0, y: 0 })
    const wrapped = shifted.groups.find((group) => group.taskId === 'goal')!
    const contains = (outer: DependencyGraphRect, inner: DependencyGraphRect) =>
      inner.x >= outer.x && inner.y >= outer.y
      && inner.x + inner.width <= outer.x + outer.width
      && inner.y + inner.height <= outer.y + outer.height
    for (const id of ['child-a', 'grand-a', 'child-b']) {
      expect(contains(wrapped, at(shifted, id)), `goal box wraps ${id} after nested offsets`).toBe(true)
    }
    expect(applyGraphOffsets(auto, { goal: { x: 10, y: 20 } }).groups.find((group) => group.taskId === 'goal')!.y)
      .toBe(auto.groups.find((group) => group.taskId === 'goal')!.y + 20)

    // Group boxes and edge anchor rects move with their owning subtrees.
    for (const group of auto.groups) {
      const moved = shifted.groups.find((candidate) => candidate.taskId === group.taskId)!
      const owner = delta(group.taskId)
      expect({ x: moved.x - group.x, y: moved.y - group.y }).toEqual(owner)
    }
    auto.edges.forEach((edge, index) => {
      const moved = shifted.edges[index]
      expect({ x: moved.fromRect.x - edge.fromRect.x, y: moved.fromRect.y - edge.fromRect.y })
        .toEqual(delta(edge.fromTaskId))
      expect({ x: moved.toRect.x - edge.toRect.x, y: moved.toRect.y - edge.toRect.y })
        .toEqual(delta(edge.toTaskId))
    })

    // AUTO layout is unaffected by the overlay: clearing offsets restores it.
    expect(applyGraphOffsets(auto, {})).toBe(auto)
    expect(shifted.width).toBeGreaterThanOrEqual(auto.width)
    expect(shifted.height).toBeGreaterThanOrEqual(auto.height)
  })
})

/** Goal → child (own box) → grandchild, plus a sibling: a real nested graph. */
function nestedSnapshot(): WorkspaceSnapshot {
  const relation = (id: string, from: string, to: string): Dependency =>
    ({ id, predecessorId: from, successorId: to, kind: 'finish-to-start', source: 'human-report', revision: 0 })
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'child', parentId: 'goal', title: '子目标', order: 1 }),
      makeTask({ id: 'grand', parentId: 'child', title: '孙步骤', order: 2 }),
      makeTask({ id: 'sibling', parentId: 'goal', title: '同级', order: 3 }),
    ],
    dependencies: [relation('goal-child', 'goal', 'child')],
    progressEntries: [],
  }
}

describe('M1 one-axis touching must use the crossing fallback', () => {
  // MIGRATED O2 PIN: a parent box now ALWAYS wraps its children, so a dragged
  // child can no longer touch only the parent's bottom edge from outside. The
  // containment route and the parent-wrap invariant are pinned here instead;
  // the one-axis touching fallback itself stays pinned on a synthetic pair.
  it('a manual-offset child box stays wrapped and keeps a band-bottom inward arrow', () => {
    const auto = buildDependencyGraph(nestedSnapshot())
    const goalBox = auto.groups.find((group) => group.taskId === 'goal')!
    const childBox = auto.groups.find((group) => group.taskId === 'child')!
    const shifted = applyGraphOffsets(auto, { child: { x: 0, y: goalBox.y + goalBox.height - childBox.y } })
    const edge = shifted.edges.find((candidate) => candidate.id === 'goal-child')!
    const { fromRect, toRect } = edge
    // MIGRATED 2026-12-26 (the box hugs its children): the displaced child is now
    // the lowest one, so the box's bottom edge sits on it instead of on the old
    // automatic bottom (the box may be shorter than the automatic one).
    expect(fromRect.y + fromRect.height).toBeCloseTo(toRect.y + toRect.height + graphGroupInsets(goalBox.kind).bottomInset, 5)
    expect(toRect.y).toBeGreaterThanOrEqual(fromRect.y + (edge.fromBandRect?.height ?? 0))
    expect(toRect.y + toRect.height).toBeLessThanOrEqual(fromRect.y + fromRect.height)
    expect(toRect.x).toBeGreaterThanOrEqual(fromRect.x)
    expect(toRect.x + toRect.width).toBeLessThanOrEqual(fromRect.x + fromRect.width)

    const d = edgePath(edge)
    const cubic = cubicOf(d)
    expect(onBoundary(edge.fromBandRect!, cubic.start), 'nested edge starts on the parent band bottom').toBe(true)
    expect(cubic.start.y).toBeCloseTo(edge.fromBandRect!.y + edge.fromBandRect!.height, 1)
    expect(cubic.end.y).toBeCloseTo(toRect.y, 1)
    expect(entersInterior(cubic, edge.fromBandRect!), 'curve must not reverse into the band').toBe(false)
    expect(tangentInto(cubic, toRect), 'arrowhead tangent must point into the child box').toBe(true)
  })

  it('routes a synthetic one-axis touching pair to the 9c2aa65 fallback', () => {
    const from = rect(0, 0, 220, 76)
    const to = rect(0, 76, 220, 76) // x-overlapping, y-touching
    expect(path({ fromRect: from, toRect: to })).toBe(crossingFallbackPath(from, to))
    const cubic = cubicOf(path({ fromRect: from, toRect: to }))
    expect(onBoundary(from, cubic.start)).toBe(true)
    expect(entersInterior(cubic, from), 'curve must not reverse into the source').toBe(false)
    expect(tangentInto(cubic, to), 'arrowhead tangent must point into the target').toBe(true)
  })

  it('also routes the mirrored one-axis touching case', () => {
    const from = rect(0, 0, 220, 76)
    const to = rect(220, 20, 240, 210) // x-touching, y-overlapping
    expect(path({ fromRect: from, toRect: to })).toBe(crossingFallbackPath(from, to))
    const cubic = cubicOf(path({ fromRect: from, toRect: to }))
    expect(tangentInto(cubic, to)).toBe(true)
  })
})

describe('M3 shifted bounds are padded exactly once', () => {
  it('a 1px offset does not inflate width/height by a second 32px padding', () => {
    const auto = buildDependencyGraph(nestedSnapshot())
    const shifted = applyGraphOffsets(auto, { goal: { x: 1, y: 1 } })
    expect(shifted.width).toBeGreaterThanOrEqual(auto.width)
    expect(shifted.width).toBeLessThanOrEqual(auto.width + 1)
    expect(shifted.height).toBeGreaterThanOrEqual(auto.height)
    expect(shifted.height).toBeLessThanOrEqual(auto.height + 1)
    // A large offset still expands the canvas to cover the shifted content,
    // with exactly one padding applied to the shifted raw bounds.
    const far = applyGraphOffsets(auto, { goal: { x: 400, y: 200 } })
    const farRight = Math.max(...far.nodes.map((node) => node.x + node.width), ...far.groups.map((group) => group.x + group.width))
    const farBottom = Math.max(...far.nodes.map((node) => node.y + node.height), ...far.groups.map((group) => group.y + group.height))
    expect(far.width).toBeGreaterThan(auto.width)
    expect(far.width).toBe(farRight + 32)
    expect(far.height).toBeGreaterThan(auto.height)
    expect(far.height).toBe(farBottom + 32)
  })
})

describe('M4 re-frame guard includes group boxes and a grip margin', () => {
  function inside(shape: DependencyGraphRect, pan: Point, scale: number, viewport: { width: number; height: number }, margin: number): boolean {
    return pan.x + (shape.x - margin) * scale >= 0
      && pan.y + (shape.y - margin) * scale >= 0
      && pan.x + (shape.x + shape.width + margin) * scale <= viewport.width
      && pan.y + (shape.y + shape.height + margin) * scale <= viewport.height
  }

  it('flags a grown box clipped at the canvas edge even when its nodes fit', () => {
    const model: DependencyGraphModel = buildDependencyGraph(nestedSnapshot())
    const nodeRight = Math.max(...model.nodes.map((node) => node.x + node.width))
    const groupRight = Math.max(...model.groups.map((group) => group.x + group.width))
    expect(groupRight, 'group boxes carry a +14/+10 inset beyond nodes').toBeGreaterThan(nodeRight)
    const viewport = { width: 600, height: 400 }
    // Put the rightmost NODE exactly on the canvas edge. A nodes-only check
    // says "fits", but the root box (and its top-right grip) is clipped.
    const pan = { x: viewport.width - nodeRight, y: 0 }
    expect(model.nodes.every((node) => inside(node, pan, 1, viewport, 0)), 'nodes alone fit').toBe(true)
    expect(graphLayoutFits(model, pan, 1, viewport, 0), 'group rects reveal the clipping').toBe(false)
    // The default grip margin also catches a node sitting 10px from the edge.
    const nearEdge = { x: viewport.width - nodeRight - 10, y: 0 }
    expect(model.nodes.every((node) => inside(node, nearEdge, 1, viewport, 0))).toBe(true)
    expect(graphLayoutFits(model, nearEdge, 1, viewport)).toBe(false)
    // A properly centered transform with room for the 24px margin fits.
    const fitted = { x: 40, y: 40 }
    expect(graphLayoutFits(model, fitted, 1, viewport, 0)).toBe(true)
    expect(graphLayoutFits(model, fitted, 1, viewport)).toBe(true)
  })
})

/** Two unrelated root clusters, each owning two parallel children. */
function displacementModel(): DependencyGraphModel {
  return buildDependencyGraph({
    revision: 1,
    tasks: [
      makeTask({ id: 'alpha', title: '被拖簇', order: 0 }),
      makeTask({ id: 'a1', parentId: 'alpha', title: '子 1', order: 1 }),
      makeTask({ id: 'a2', parentId: 'alpha', title: '子 2', order: 2 }),
      makeTask({ id: 'beta', title: '非后代簇', order: 3 }),
      makeTask({ id: 'b1', parentId: 'beta', title: '子 3', order: 4 }),
      makeTask({ id: 'b2', parentId: 'beta', title: '子 4', order: 5 }),
    ],
    dependencies: [],
    progressEntries: [],
  })
}

function modelContains(outer: DependencyGraphRect, inner: DependencyGraphRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

function modelIntersects(left: DependencyGraphRect, right: DependencyGraphRect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

function modelRects(model: DependencyGraphModel): Map<string, DependencyGraphRect> {
  return new Map([
    ...model.nodes.map((node) => [node.taskId, rect(node.x, node.y, node.width, node.height)] as const),
    ...model.groups.map((group) => [group.taskId, rect(group.x, group.y, group.width, group.height)] as const),
  ])
}

/** Ancestor boxes legitimately contain the dragged subtree; all others must be disjoint. */
function foreignOverlaps(model: DependencyGraphModel, draggedIds: string[]): string[] {
  const rects = modelRects(model)
  const ancestors = new Set(model.groups
    .filter((group) => draggedIds.some((id) => group.taskIds.includes(id)))
    .map((group) => group.taskId))
  const collisions: string[] = []
  for (const own of draggedIds) {
    for (const [id, other] of rects) {
      if (draggedIds.includes(id) || ancestors.has(id)) continue
      if (modelIntersects(rects.get(own)!, other)) collisions.push(`${id} ↔ ${own}`)
    }
  }
  return collisions
}

describe('O2 displacement settle and parent re-frame', () => {
  // MIGRATED 2026-12-28: a pushed cluster no longer rests one pixel under the
  // dragged one; it keeps the fixed cluster gap (auto rows keep the fixed gap
  // to the row above). The settle's minimal push is still what separates boxes
  // when no fixed gap fits, pinned in 'keeps the pushed arrangement when the
  // row above and an anchor leave no room'.
  it('keeps a pushed cluster at the fixed gap under the dragged one and settles at zero overlap', () => {
    const model = displacementModel()
    const base = { alpha: { x: 0, y: 48 } }
    const dragged = applyGraphOffsets(model, base)
    const alphaBox = dragged.groups.find((group) => group.taskId === 'alpha')!
    const betaAuto = model.groups.find((group) => group.taskId === 'beta')!
    const penetration = Math.min(alphaBox.y + alphaBox.height, betaAuto.y + betaAuto.height)
      - Math.max(alphaBox.y, betaAuto.y)
    expect(penetration, 'the drag really intersects the other cluster').toBeGreaterThan(0)

    const settled = displaceGraphOffsets(model, base, ['alpha'])
    expect(settled.offsets.alpha).toEqual(base.alpha)
    const layout = applyGraphOffsets(model, settled.offsets)
    const alpha = layout.groups.find((group) => group.taskId === 'alpha')!
    const beta = layout.groups.find((group) => group.taskId === 'beta')!
    expect(beta.y - (alpha.y + alpha.height)).toBeCloseTo(graphStackGap('root'), 6)
    expect(settled.pushed.beta).toEqual(settled.offsets.beta)
    expect(foreignOverlaps(layout, ['alpha', 'a1', 'a2'])).toEqual([])
  })

  it('is idempotent on reload and strips stale pushes before the next interaction', () => {
    const model = displacementModel()
    const base = { alpha: { x: 0, y: 48 } }
    const settled = displaceGraphOffsets(model, base, ['alpha'])
    const reloaded = displaceGraphOffsets(model, settled.offsets, Object.keys(settled.offsets))
    expect(reloaded.pushed).toEqual({})
    expect(reloaded.offsets).toEqual(settled.offsets)
    expect(withoutGraphPushes(settled.offsets, settled.pushed)).toEqual(base)
    expect(displaceGraphOffsets(model, {}, [])).toEqual({ offsets: {}, pushed: {} })
  })

  it('grows the parent box around a dragged child instead of letting it escape', () => {
    const model = displacementModel()
    const shifted = applyGraphOffsets(model, { a1: { x: 0, y: 240 } })
    const alpha = shifted.groups.find((group) => group.taskId === 'alpha')!
    const autoAlpha = model.groups.find((group) => group.taskId === 'alpha')!
    expect(alpha.height).toBeGreaterThan(autoAlpha.height)
    for (const id of ['a1', 'a2']) {
      const node = shifted.nodes.find((candidate) => candidate.taskId === id)!
      expect(modelContains(alpha, node), `alpha box wraps ${id}`).toBe(true)
    }
    const nested = buildDependencyGraph(nestedSnapshot())
    const moved = applyGraphOffsets(nested, { child: { x: 0, y: 80 } })
    const goalBox = moved.groups.find((group) => group.taskId === 'goal')!
    const edge = moved.edges.find((candidate) => candidate.id === 'goal-child')!
    expect(edge.fromRect).toEqual(rect(goalBox.x, goalBox.y, goalBox.width, goalBox.height))
    expect(edge.fromBandRect).toEqual(rect(goalBox.x, goalBox.y, goalBox.width, goalBox.bandHeight))
  })
})


/** goal → child-a (own box with grand-a) and child-b (leaf): two rows under the goal. */
function twoRowSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'child-a', parentId: 'goal', title: '子 A', order: 1 }),
      makeTask({ id: 'grand-a', parentId: 'child-a', title: '孙 A', order: 2 }),
      makeTask({ id: 'child-b', parentId: 'goal', title: '子 B', order: 3 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

describe('parent box follows its children', () => {
  it('shrinks the parent box when its second-row child is dragged up beside the first row', () => {
    const auto = buildDependencyGraph(twoRowSnapshot())
    const childA = auto.groups.find((group) => group.taskId === 'child-a')!
    const childB = auto.nodes.find((node) => node.taskId === 'child-b')!
    const autoGoal = auto.groups.find((group) => group.taskId === 'goal')!
    const inset = graphGroupInsets(autoGoal.kind)
    const shifted = applyGraphOffsets(auto, { 'child-b': { x: 260, y: childA.y - childB.y } })
    const goal = shifted.groups.find((group) => group.taskId === 'goal')!
    const movedB = shifted.nodes.find((node) => node.taskId === 'child-b')!

    // The box closes up to one row: its bottom edge sits on the lowest child.
    expect(goal.y + goal.height).toBeCloseTo(childA.y + childA.height + inset.bottomInset, 5)
    expect(goal.height).toBeLessThan(autoGoal.height)
    // It still wraps every child, and its right edge follows child-b.
    expect(goal.x).toBeCloseTo(childA.x - inset.insetX, 5)
    expect(goal.x + goal.width).toBeCloseTo(movedB.x + movedB.width + inset.insetX, 5)
    expect(goal.y).toBeCloseTo(childA.y - autoGoal.bandHeight - inset.depthGap, 5)
  })

  it('restores the automatic box exactly when the child is dragged back', () => {
    const auto = buildDependencyGraph(twoRowSnapshot())
    const back = applyGraphOffsets(auto, { 'child-b': { x: 0, y: 0 } })
    const goal = back.groups.find((group) => group.taskId === 'goal')!
    const autoGoal = auto.groups.find((group) => group.taskId === 'goal')!
    expect({ x: goal.x, y: goal.y, width: goal.width, height: goal.height })
      .toEqual({ x: autoGoal.x, y: autoGoal.y, width: autoGoal.width, height: autoGoal.height })
  })

  it('moves every edge of a single-child box with its child', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 1,
      tasks: [
        makeTask({ id: 'goal', title: '目标', order: 0 }),
        makeTask({ id: 'only', parentId: 'goal', title: '唯一子任务', order: 1 }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    const auto = buildDependencyGraph(snapshot)
    const autoGoal = auto.groups.find((group) => group.taskId === 'goal')!
    const inset = graphGroupInsets(autoGoal.kind)
    const shifted = applyGraphOffsets(auto, { only: { x: 40, y: -60 } })
    const goal = shifted.groups.find((group) => group.taskId === 'goal')!
    const only = shifted.nodes.find((node) => node.taskId === 'only')!

    expect(goal.x).toBeCloseTo(only.x - inset.insetX, 5)
    expect(goal.x + goal.width).toBeCloseTo(only.x + only.width + inset.insetX, 5)
    expect(goal.y).toBeCloseTo(only.y - autoGoal.bandHeight - inset.depthGap, 5)
    expect(goal.y + goal.height).toBeCloseTo(only.y + only.height + inset.bottomInset, 5)
    expect(goal.y).toBeCloseTo(autoGoal.y - 60, 5)
  })
})

/** goal → child-a (box with grand-a), child-b, child-c: three rows; below → below-step: a second cluster. */
function threeRowSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'child-a', parentId: 'goal', title: '子 A', order: 1 }),
      makeTask({ id: 'grand-a', parentId: 'child-a', title: '孙 A', order: 2 }),
      makeTask({ id: 'child-b', parentId: 'goal', title: '子 B', order: 3 }),
      makeTask({ id: 'child-c', parentId: 'goal', title: '子 C', order: 4 }),
      makeTask({ id: 'below', title: '下面的父任务', order: 5 }),
      makeTask({ id: 'below-step', parentId: 'below', title: '下面的步骤', order: 6 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

/** goal → left (box with left-step) → right in one row; below → below-step. */
function oneRowSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'left', parentId: 'goal', title: '左', order: 1 }),
      makeTask({ id: 'left-step', parentId: 'left', title: '左的步骤', order: 2 }),
      makeTask({ id: 'right', parentId: 'goal', title: '右', order: 3 }),
      makeTask({ id: 'below', title: '下面的父任务', order: 4 }),
      makeTask({ id: 'below-step', parentId: 'below', title: '下面的步骤', order: 5 }),
    ],
    dependencies: [{ id: 'left-right', predecessorId: 'left', successorId: 'right', kind: 'finish-to-start', source: 'human-report', revision: 0 }],
    progressEntries: [],
  }
}

function groupOf(model: DependencyGraphModel, taskId: string): DependencyGraphGroup {
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing group: ${taskId}`)
  return group
}

function nodeOf(model: DependencyGraphModel, taskId: string): DependencyGraphNode {
  const node = model.nodes.find((candidate) => candidate.taskId === taskId)
  if (!node) throw new Error(`Missing node: ${taskId}`)
  return node
}

describe('auto boxes keep the fixed gap to the box above (B)', () => {
  it('closes the freed row: later rows and the cluster below move up to the fixed gaps', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const childB = nodeOf(auto, 'child-b')
    const base = { 'child-b': { x: 260, y: childA.y - childB.y } }   // beside child-a
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const goal = groupOf(layout, 'goal')
    const movedB = nodeOf(layout, 'child-b')
    const childC = nodeOf(layout, 'child-c')
    const rowBottom = Math.max(childA.y + childA.height, movedB.y + movedB.height)
    expect(childC.y).toBeCloseTo(rowBottom + graphStackGap('nested'), 6)
    expect(goal.y + goal.height).toBeCloseTo(childC.y + childC.height + graphGroupInsets(goal.kind).bottomInset, 6)
    expect(groupOf(layout, 'below').y).toBeCloseTo(goal.y + goal.height + graphStackGap('root'), 6)
    expect(settled.offsets['child-b']).toEqual(base['child-b'])
    expect(settled.pushed['child-c'].y).toBeLessThan(0)
    expect(settled.pushed.below.y).toBeLessThan(0)
  })

  it('moves the cluster below down to keep the gap when a box grows', () => {
    const auto = buildDependencyGraph(oneRowSnapshot())
    const settled = displaceGraphOffsets(auto, { right: { x: 0, y: 120 } }, ['right'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const goal = groupOf(layout, 'goal')
    expect(goal.height).toBeGreaterThan(groupOf(auto, 'goal').height)
    expect(groupOf(layout, 'below').y).toBeCloseTo(goal.y + goal.height + graphStackGap('root'), 6)
  })

  it('leaves an anchored box where the user put it', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const base = { 'child-b': { x: 260, y: childA.y - nodeOf(auto, 'child-b').y }, 'child-c': { x: 0, y: 40 } }
    // As the component does: every task with a user offset is an anchor.
    const settled = displaceGraphOffsets(auto, base, Object.keys(base))
    const layout = applyGraphOffsets(auto, settled.offsets)
    const goal = groupOf(layout, 'goal')
    expect(nodeOf(layout, 'child-c').y).toBeCloseTo(nodeOf(auto, 'child-c').y + 40, 6)
    expect(groupOf(layout, 'below').y).toBeCloseTo(goal.y + goal.height + graphStackGap('root'), 6)
  })

  it('follows an anchor dragged down: the auto rows below it keep the gap', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const settled = displaceGraphOffsets(auto, { 'child-a': { x: 0, y: 60 } }, ['child-a'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const childA = groupOf(layout, 'child-a')
    const childB = nodeOf(layout, 'child-b')
    const childC = nodeOf(layout, 'child-c')
    expect(childB.y).toBeCloseTo(childA.y + childA.height + graphStackGap('nested'), 6)
    expect(childC.y).toBeCloseTo(childB.y + childB.height + graphStackGap('nested'), 6)
  })

  it('leaves an auto box on one side of an anchor dragged past it', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const childC = nodeOf(auto, 'child-c')
    const belowC = childC.y + childC.height + graphStackGap('nested')
    const base = { 'child-b': { x: 0, y: belowC - nodeOf(auto, 'child-b').y } }   // under child-c
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    expect(nodeOf(layout, 'child-b').y).toBeCloseTo(belowC, 6)
    expect(nodeOf(layout, 'child-c').y).toBeCloseTo(childA.y + childA.height + graphStackGap('nested'), 6)
    expect(foreignOverlaps(layout, ['child-b'])).toEqual([])
  })

  it('keeps the pushed arrangement when the row above and an anchor leave no room', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    // child-c, an anchor, moves up to y=302: 82px under the first row, too little for 76 + two gaps of 24.
    const base = { 'child-c': { x: 0, y: -42 } }
    const settled = displaceGraphOffsets(auto, base, ['child-c'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const childA = groupOf(layout, 'child-a')
    const childB = nodeOf(layout, 'child-b')
    const childC = nodeOf(layout, 'child-c')
    // The auto row between them stays where the settle pushed it: clear of both, closer than the fixed gap.
    expect(childB.y).toBeGreaterThanOrEqual(childA.y + childA.height)
    expect(childB.y + childB.height).toBeLessThanOrEqual(childC.y)
    expect(childB.y - (childA.y + childA.height)).toBeLessThan(graphStackGap('nested'))
    expect(childC.y - (childB.y + childB.height)).toBeLessThan(graphStackGap('nested'))
    expect(foreignOverlaps(layout, ['child-c'])).toEqual([])
    const again = displaceGraphOffsets(auto, settled.offsets, Object.keys(settled.offsets))
    expect(again.pushed).toEqual({})
    expect(again.offsets).toEqual(settled.offsets)
  })

  it('ignores offsets of tasks that no longer exist', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const base = { 'child-b': { x: 260, y: childA.y - nodeOf(auto, 'child-b').y } }
    const withStale = { ...base, 'deleted-task': { x: 10, y: 10 } }
    const settled = displaceGraphOffsets(auto, withStale, ['child-b', 'deleted-task'])
    const without = displaceGraphOffsets(auto, base, ['child-b'])
    expect(applyGraphOffsets(auto, settled.offsets)).toEqual(applyGraphOffsets(auto, without.offsets))
  })

  it('is idempotent and strips the stacking before the next interaction', () => {
    const auto = buildDependencyGraph(threeRowSnapshot())
    const childA = groupOf(auto, 'child-a')
    const base = { 'child-b': { x: 260, y: childA.y - nodeOf(auto, 'child-b').y } }
    const settled = displaceGraphOffsets(auto, base, ['child-b'])
    const reloaded = displaceGraphOffsets(auto, settled.offsets, Object.keys(settled.offsets))
    expect(reloaded.pushed).toEqual({})
    expect(reloaded.offsets).toEqual(settled.offsets)
    expect(withoutGraphPushes(settled.offsets, settled.pushed)).toEqual(base)
    expect(displaceGraphOffsets(auto, withoutGraphPushes(settled.offsets, settled.pushed), ['child-b'])).toEqual(settled)
  })
})

describe('system offsets are kept apart from user offsets', () => {
  it('round-trips system offsets under their own key and survives corrupt storage', () => {
    const storage = memoryStorage()
    expect(loadGraphSystemOffsets(storage)).toEqual({})
    const system = { below: { x: 0, y: -100 }, 'child-c': { x: 0, y: -100 } }
    saveGraphSystemOffsets(system, storage)
    expect(storage.getItem(GRAPH_SYSTEM_STORAGE_KEY)).toBe(JSON.stringify(system))
    expect(loadGraphSystemOffsets(storage)).toEqual(system)
    // The user offsets stay under their own key.
    expect(storage.getItem(GRAPH_POSITION_STORAGE_KEY)).toBeNull()
    saveGraphSystemOffsets({}, storage)
    expect(storage.getItem(GRAPH_SYSTEM_STORAGE_KEY)).toBeNull()

    storage.setItem(GRAPH_SYSTEM_STORAGE_KEY, '{broken')
    expect(loadGraphSystemOffsets(storage)).toEqual({})
    storage.setItem(GRAPH_SYSTEM_STORAGE_KEY, JSON.stringify({ a: { x: 'NaN', y: 1 }, b: { x: 4, y: 5 }, c: null }))
    expect(loadGraphSystemOffsets(storage)).toEqual({ b: { x: 4, y: 5 } })
    storage.setItem(GRAPH_SYSTEM_STORAGE_KEY, '[]')
    expect(loadGraphSystemOffsets(storage)).toEqual({})
  })
})

/** top (box with top-step) and three root leaves under it: one column. */
function columnSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'top', title: '上面的父任务', order: 0 }),
      makeTask({ id: 'top-step', parentId: 'top', title: '上面的步骤', order: 1 }),
      makeTask({ id: 'l1', title: '叶 1', order: 2 }),
      makeTask({ id: 'l2', title: '叶 2', order: 3 }),
      makeTask({ id: 'l3', title: '叶 3', order: 4 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

/** goal → short (leaf) → tall (box with tall-step) in one row, under (leaf) in the next; other → other-step. */
function mixedRowSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'short', parentId: 'goal', title: '矮的', order: 1 }),
      makeTask({ id: 'tall', parentId: 'goal', title: '高的', order: 2 }),
      makeTask({ id: 'tall-step', parentId: 'tall', title: '高的步骤', order: 3 }),
      makeTask({ id: 'under', parentId: 'goal', title: '第二行', order: 4 }),
      makeTask({ id: 'other', title: '另一个父任务', order: 5 }),
      makeTask({ id: 'other-step', parentId: 'other', title: '另一个步骤', order: 6 }),
    ],
    dependencies: [{ id: 'short-tall', predecessorId: 'short', successorId: 'tall', kind: 'finish-to-start', source: 'human-report', revision: 0 }],
    progressEntries: [],
  }
}

describe('stacking keeps rows apart (B)', () => {
  it('gives every row of a column the fixed gap when the box above dips into it', () => {
    const auto = buildDependencyGraph(columnSnapshot())
    const top = groupOf(auto, 'top')
    const first = nodeOf(auto, 'l1')
    // The dragged box dips 10px into the first leaf: the rows below move down as a whole to make room.
    const base = { top: { x: 0, y: first.y + 10 - (top.y + top.height) } }
    const settled = displaceGraphOffsets(auto, base, ['top'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const dragged = groupOf(layout, 'top')
    const rows = ['l1', 'l2', 'l3'].map((id) => nodeOf(layout, id))
    expect(rows[0].y).toBeCloseTo(dragged.y + dragged.height + graphStackGap('root'), 6)
    expect(rows[1].y).toBeCloseTo(rows[0].y + rows[0].height + graphStackGap('root'), 6)
    expect(rows[2].y).toBeCloseTo(rows[1].y + rows[1].height + graphStackGap('root'), 6)
    expect(foreignOverlaps(layout, ['top', 'top-step'])).toEqual([])
  })

  it('leaves a scope nothing was moved in at its automatic spacing', () => {
    const auto = buildDependencyGraph(mixedRowSnapshot())
    // The row below a mixed-height row sits under the short unit only.
    expect(nodeOf(auto, 'under').x).toBe(nodeOf(auto, 'short').x)
    const base = { 'other-step': { x: 0, y: 16 } }
    const layout = applyGraphOffsets(auto, displaceGraphOffsets(auto, base, ['other-step']).offsets)
    // Stacking changed nothing anywhere: the layout is the plain overlay of the nudge.
    expect(layout).toEqual(applyGraphOffsets(auto, base))
    expect(nodeOf(layout, 'under').y).toBe(nodeOf(auto, 'under').y)
  })
})

/** A (box with a1), Q (root leaf), B (box with b1 → b2 in one row and b3 below): one column. */
function squeezeSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'A', title: 'A', order: 0 }),
      makeTask({ id: 'a1', parentId: 'A', title: 'a1', order: 1 }),
      makeTask({ id: 'Q', title: 'Q', order: 2 }),
      makeTask({ id: 'B', title: 'B', order: 3 }),
      makeTask({ id: 'b1', parentId: 'B', title: 'b1', order: 4 }),
      makeTask({ id: 'b2', parentId: 'B', title: 'b2', order: 5 }),
      makeTask({ id: 'b3', parentId: 'B', title: 'b3', order: 6 }),
    ],
    dependencies: [{ id: 'b1-b2', predecessorId: 'b1', successorId: 'b2', kind: 'finish-to-start', source: 'human-report', revision: 0 }],
    progressEntries: [],
  }
}

describe('rows are kept apart even where the settle leaves an overlap (B)', () => {
  /** Every pair of top-level units is disjoint. */
  function topLevelCollisions(model: DependencyGraphModel): string[] {
    const units = [...model.groups.filter((group) => group.kind === 'root'), ...model.nodes.filter((node) => node.taskId === 'Q')]
    const collisions: string[] = []
    for (let i = 0; i < units.length; i += 1) {
      for (let j = i + 1; j < units.length; j += 1) {
        if (modelIntersects(units[i], units[j])) collisions.push(`${units[i].taskId} ↔ ${units[j].taskId}`)
      }
    }
    return collisions
  }

  it('separates a column the grown box above has swallowed', () => {
    const auto = buildDependencyGraph(squeezeSnapshot())
    // a1 is dragged down so far that A's box grows over the whole of Q.
    const settled = displaceGraphOffsets(auto, { a1: { x: 0, y: 150 } }, ['a1'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    const a = groupOf(layout, 'A')
    const q = nodeOf(layout, 'Q')
    const b = groupOf(layout, 'B')
    expect(topLevelCollisions(layout)).toEqual([])
    expect(q.y).toBeCloseTo(a.y + a.height + graphStackGap('root'), 6)
    expect(b.y).toBeCloseTo(q.y + q.height + graphStackGap('root'), 6)
  })

  it('keeps an auto cluster out of a box that only holds a pinned task', () => {
    const auto = buildDependencyGraph(squeezeSnapshot())
    // b2 was reset with a double-click (pinned); A's box then grows into the gap above B.
    const settled = displaceGraphOffsets(auto, { a1: { x: 0, y: 100 } }, ['a1'], ['b2'])
    const layout = applyGraphOffsets(auto, settled.offsets)
    expect(topLevelCollisions(layout)).toEqual([])
    expect(settled.offsets.B, 'the box holding the pinned task did not move').toBeUndefined()
  })
})
