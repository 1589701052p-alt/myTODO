import { describe, expect, it } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, type DependencyGraphEdge, type DependencyGraphRect } from '../src/web/view-models/dependency-graph'
import {
  closestPerimeterPoint,
  crossingFallbackPath,
  edgePath,
  nearestAnchors,
} from '../src/web/components/board/DependencyGraph'
import {
  GRAPH_POSITION_STORAGE_KEY,
  applyGraphOffsets,
  loadGraphPositions,
  saveGraphPositions,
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

  it('is symmetric and stable for reversed endpoints', () => {
    const from = rect(0, 0, 220, 76)
    const to = rect(300, 30, 220, 76)
    const forward = nearestAnchors(from, to)
    const backward = nearestAnchors(to, from)
    expect(backward.start).toEqual(forward.end)
    expect(backward.end).toEqual(forward.start)
    expect(path({ fromRect: from, toRect: to })).toBe(path({ fromRect: from, toRect: to }))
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
    const at = (model: typeof auto, id: string) => model.nodes.find((node) => node.taskId === id)!
    const delta = (id: string) => ({
      x: at(shifted, id).x - at(auto, id).x,
      y: at(shifted, id).y - at(auto, id).y,
    })
    expect(delta('goal')).toEqual({ x: 10, y: 20 })
    expect(delta('child-a')).toEqual({ x: 15, y: 17 })
    expect(delta('grand-a')).toEqual({ x: 15, y: 17 })
    expect(delta('child-b')).toEqual({ x: 10, y: 20 })
    expect(delta('peer')).toEqual({ x: 0, y: 0 })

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
