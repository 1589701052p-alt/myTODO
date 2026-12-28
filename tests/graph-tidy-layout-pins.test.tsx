// @vitest-environment jsdom
//
// RED-on-9c2aa65 pins for the tidy-layout wave. Every assertion below is written
// against the publicly rendered DOM (no new imports), so the whole file compiles
// on the BASE commit and fails on the new behavior it pins.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { crossingFallbackPath } from '../src/web/components/board/DependencyGraph'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

interface Rect { x: number; y: number; width: number; height: number }
interface Point { x: number; y: number }
interface Cubic { start: Point; c1: Point; c2: Point; end: Point }

function relation(id: string, from: string, to: string, kind: Dependency['kind'] = 'finish-to-start'): Dependency {
  return { id, predecessorId: from, successorId: to, kind, source: 'human-report', revision: 0 }
}

/** Goal with three canonical siblings (one owning a deeper child) plus a peer root. */
function tidySnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'step-1', parentId: 'goal', title: '第一步', order: 1 }),
      makeTask({ id: 'step-2', parentId: 'goal', title: '第二步', order: 2 }),
      makeTask({ id: 'step-3', parentId: 'goal', title: '第三步', order: 3 }),
      makeTask({ id: 'sub-1', parentId: 'step-1', title: '孙步骤', order: 4 }),
      makeTask({ id: 'related', title: '树外关联', order: 5 }),
    ],
    dependencies: [relation('step-1-step-2', 'step-1', 'step-2'), relation('step-2-step-3', 'step-2', 'step-3')],
    progressEntries: [],
  }
}

/** Two sibling parent sub-boxes joined by a sequence edge (mockup "提议" case). */
function boxSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'first', parentId: 'goal', title: '第一步', order: 1 }),
      makeTask({ id: 'grand', parentId: 'first', title: '准备材料', order: 2 }),
      makeTask({ id: 'second', parentId: 'goal', title: '第二步', order: 3 }),
      makeTask({ id: 'grand-2', parentId: 'second', title: '环境就绪', order: 4 }),
    ],
    dependencies: [relation('first-second', 'first', 'second'), relation('goal-first', 'goal', 'first')],
    progressEntries: [],
  }
}

function renderGraph(snapshot: WorkspaceSnapshot) {
  return render(
    <WorkspaceProvider>
      <WorkspaceView snapshot={snapshot} />
    </WorkspaceProvider>,
  )
}

function domRect(element: Element): Rect {
  const rect = element.querySelector('rect')!
  const transform = element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
  return {
    x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
    y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
    width: Number(rect.getAttribute('width')),
    height: Number(rect.getAttribute('height')),
  }
}

function nodeBox(id: string): Rect {
  return domRect(document.querySelector(`[data-graph-target="${id}"]`)!)
}

function bandHeight(id: string): number {
  const fill = document.querySelector(`[data-graph-band="${id}"] .dependency-graph-band-fill`)!
  return Number(fill.getAttribute('height'))
}

function groupBox(id: string): Rect {
  return domRect(document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!)
}

function bandBox(id: string): Rect {
  return { ...groupBox(id), height: bandHeight(id) }
}

function groupIds(): string[] {
  return [...document.querySelectorAll('.dependency-graph-group[data-group-id]')]
    .map((element) => element.getAttribute('data-group-id')!)
}

function groupMembers(id: string): string[] {
  return (document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!
    .getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean)
}

function cubicOf(edgeId: string): Cubic {
  const path = document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('d')!
  const match = path.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
  if (!match) throw new Error(`Unexpected edge path for ${edgeId}: ${path}`)
  return {
    start: { x: Number(match[1]), y: Number(match[2]) },
    c1: { x: Number(match[3]), y: Number(match[4]) },
    c2: { x: Number(match[5]), y: Number(match[6]) },
    end: { x: Number(match[7]), y: Number(match[8]) },
  }
}

function bezierPoint(cubic: Cubic, t: number): Point {
  const u = 1 - t
  const a = u * u * u
  const b = 3 * u * u * t
  const c = 3 * u * t * t
  const d = t * t * t
  return {
    x: a * cubic.start.x + b * cubic.c1.x + c * cubic.c2.x + d * cubic.end.x,
    y: a * cubic.start.y + b * cubic.c1.y + c * cubic.c2.y + d * cubic.end.y,
  }
}

function curveEntersInterior(cubic: Cubic, rect: Rect): boolean {
  for (let step = 1; step < 80; step += 1) {
    const point = bezierPoint(cubic, step / 80)
    if (point.x > rect.x + 0.5 && point.x < rect.x + rect.width - 0.5
      && point.y > rect.y + 0.5 && point.y < rect.y + rect.height - 0.5) return true
  }
  return false
}

function onBoundary(rect: Rect, point: Point, tolerance = 0.51): boolean {
  const withinX = point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance
  const withinY = point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance
  return withinX && withinY && (
    Math.abs(point.x - rect.x) <= tolerance
    || Math.abs(point.x - rect.x - rect.width) <= tolerance
    || Math.abs(point.y - rect.y) <= tolerance
    || Math.abs(point.y - rect.y - rect.height) <= tolerance
  )
}

/** Independent projection: the closest point on a rect's perimeter to a target point. */
function closestPerimeterPoint(rect: Rect, target: Point): Point {
  const right = rect.x + rect.width
  const bottom = rect.y + rect.height
  const cx = Math.min(right, Math.max(rect.x, target.x))
  const cy = Math.min(bottom, Math.max(rect.y, target.y))
  if (target.x < rect.x || target.x > right || target.y < rect.y || target.y > bottom) return { x: cx, y: cy }
  const distances = [target.x - rect.x, right - target.x, target.y - rect.y, bottom - target.y]
  const nearest = Math.min(...distances)
  if (nearest === distances[0]) return { x: rect.x, y: target.y }
  if (nearest === distances[1]) return { x: right, y: target.y }
  if (nearest === distances[2]) return { x: target.x, y: rect.y }
  return { x: target.x, y: bottom }
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width
    && a.y < b.y + b.height && b.y < a.y + a.height
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

function expectNoForeignNodeInGroups(): void {
  const targets = [...document.querySelectorAll('[data-graph-target]')].map((element) => ({
    id: element.getAttribute('data-graph-target')!, rect: domRect(element),
  }))
  for (const id of groupIds()) {
    const box = groupBox(id)
    const members = groupMembers(id)
    for (const target of targets.filter((candidate) => !members.includes(candidate.id))) {
      // Ancestor group boxes legitimately contain nested boxes; no other
      // foreign band or leaf rect may intersect the AUTO-confined box.
      if (contains(target.rect, box)) continue
      expect(intersects(box, target.rect), `foreign target ${target.id} inside group ${id}`).toBe(false)
    }
  }
}

beforeEach(() => {
  window.sessionStorage.clear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('L1 tidy sibling layout (RED on 9c2aa65)', () => {
  it('places siblings side by side on one level in canonical x order, with depth vertical', () => {
    renderGraph(tidySnapshot())
    const y1 = nodeBox('step-1').y
    const y2 = nodeBox('step-2').y
    const y3 = nodeBox('step-3').y
    expect(y1).toBe(y2)
    expect(y2).toBe(y3)
    expect(nodeBox('step-1').x).toBeLessThan(nodeBox('step-2').x)
    expect(nodeBox('step-2').x).toBeLessThan(nodeBox('step-3').x)
    // Depth is vertical: parent above siblings, grandchild below its level.
    expect(nodeBox('goal').y).toBeLessThan(y1)
    expect(nodeBox('sub-1').y).toBeGreaterThan(y1)
    // MIGRATED O1 PIN: unrelated root clusters stack vertically at ONE x, so a
    // related-only root sits below the goal box rather than beside its children.
    const goalBox = groupBox('goal')
    expect(nodeBox('related').x).toBe(goalBox.x)
    expect(nodeBox('related').y).toBeGreaterThanOrEqual(goalBox.y + goalBox.height)
  })

  it('centers the parent box (and parent band) over the children span', () => {
    renderGraph(tidySnapshot())
    const children = ['step-1', 'step-2', 'step-3'].map(nodeBox)
    const spanLeft = Math.min(...children.map((rect) => rect.x))
    const spanRight = Math.max(...children.map((rect) => rect.x + rect.width))
    const spanCenter = (spanLeft + spanRight) / 2
    const box = groupBox('goal')
    expect(box.x + box.width / 2).toBeCloseTo(spanCenter, 1)
    expect(nodeBox('goal').x + nodeBox('goal').width / 2).toBeCloseTo(spanCenter, 1)
    expect(contains(box, groupBox('step-1')), 'deeper sub-box nests inside the parent box').toBe(true)
    for (const member of groupMembers('goal')) expect(contains(box, nodeBox(member)), `root box misses ${member}`).toBe(true)
  })

  it('keeps AUTO-layout confinement: no foreign node inside any group box', () => {
    renderGraph(tidySnapshot())
    expectNoForeignNodeInGroups()
    const model = buildDependencyGraph(tidySnapshot())
    const targets = [...model.nodes, ...model.groups]
    for (const group of model.groups) {
      for (const target of targets.filter((candidate) => !group.taskIds.includes(candidate.taskId))) {
        if (contains(target, group)) continue
        expect(intersects(group, target), `auto-layout foreign target ${target.taskId} in ${group.taskId}`).toBe(false)
      }
    }
  })

  it('keeps a dependency cycle finite without dropping nodes', () => {
    const tasks = ['a', 'b', 'c'].map((id, order) => makeTask({ id, title: id, order }))
    renderGraph({ revision: 0, tasks, dependencies: [
      relation('a-b', 'a', 'b'), relation('b-c', 'b', 'c'), relation('c-a', 'c', 'a'),
    ], progressEntries: [] })
    expect(document.querySelectorAll('[data-graph-target]')).toHaveLength(3)
    expect(document.querySelectorAll('[data-graph-band]')).toHaveLength(0)
    for (const id of ['a', 'b', 'c']) {
      expect(Number.isFinite(nodeBox(id).x)).toBe(true)
      expect(Number.isFinite(nodeBox(id).y)).toBe(true)
    }
  })
})

describe('L2 content-tight spacing (RED on 9c2aa65)', () => {
  it('uses a sibling gap tighter than the old LAYER_GAP 88 without dead-grid columns', () => {
    renderGraph(tidySnapshot())
    const gap = nodeBox('step-2').x - (nodeBox('step-1').x + nodeBox('step-1').width)
    expect(gap).toBeGreaterThan(0)
    expect(gap).toBeLessThan(88)
    const depthGap = nodeBox('sub-1').y - (nodeBox('step-1').y + bandHeight('step-1'))
    expect(depthGap).toBeGreaterThan(0)
    expect(depthGap).toBeLessThanOrEqual(28)
    expectNoForeignNodeInGroups()
  })
})

describe('L3 nearest-point perimeter anchors (RED on 9c2aa65)', () => {
  it('anchors a box→box edge on mutual closest perimeter points and avoids both interiors', () => {
    renderGraph(boxSnapshot())
    const from = groupBox('first')
    const to = groupBox('second')
    const cubic = cubicOf('first-second')
    expect(onBoundary(from, cubic.start), 'start on source perimeter').toBe(true)
    expect(onBoundary(to, cubic.end), 'end on target perimeter').toBe(true)
    const closestStart = closestPerimeterPoint(from, cubic.end)
    const closestEnd = closestPerimeterPoint(to, cubic.start)
    expect(cubic.start.x).toBeCloseTo(closestStart.x, 1)
    expect(cubic.start.y).toBeCloseTo(closestStart.y, 1)
    expect(cubic.end.x).toBeCloseTo(closestEnd.x, 1)
    expect(cubic.end.y).toBeCloseTo(closestEnd.y, 1)
    expect(curveEntersInterior(cubic, from), 'curve re-enters source interior').toBe(false)
    expect(curveEntersInterior(cubic, to), 'curve enters target interior').toBe(false)
    const tangent = { x: cubic.end.x - cubic.c2.x, y: cubic.end.y - cubic.c2.y }
    const inward = { x: to.x + to.width / 2 - cubic.end.x, y: to.y + to.height / 2 - cubic.end.y }
    expect(tangent.x * inward.x + tangent.y * inward.y, 'arrowhead tangent into target').toBeGreaterThan(0)
    expect(document.querySelector('[data-edge-id="first-second"]')!.getAttribute('marker-end')).toMatch(/^url\(#dependency-arrow-/)
  })

  it('routes the nested parent→box edge from band bottom to child top', () => {
    renderGraph(boxSnapshot())
    const parentBox = nodeBox('goal')
    const from = bandBox('goal')
    const to = groupBox('first')
    const edge = document.querySelector('[data-edge-id="goal-first"]')!
    const path = edge.getAttribute('d')!
    const cubic = cubicOf('goal-first')
    expect(contains(parentBox, to), 'nested child box lives inside its parent box').toBe(true)
    expect(path, 'containment uses nearest anchors, not the outer corridor').not.toBe(crossingFallbackPath(parentBox, to))
    expect(onBoundary(from, cubic.start)).toBe(true)
    expect(cubic.start.y).toBeCloseTo(from.y + from.height, 1)
    expect(cubic.end.y).toBeCloseTo(to.y, 1)
    expect(cubic.start.x).toBeCloseTo(cubic.end.x, 1)
    expect(onBoundary(to, cubic.end)).toBe(true)
    const tangent = { x: cubic.end.x - cubic.c2.x, y: cubic.end.y - cubic.c2.y }
    const inward = { x: to.x + to.width / 2 - cubic.end.x, y: to.y + to.height / 2 - cubic.end.y }
    expect(tangent.x * inward.x + tangent.y * inward.y, 'arrowhead tangent into nested box').toBeGreaterThan(0)
    expect(curveEntersInterior(cubic, from), 'curve does not enter the source band').toBe(false)
    expect(curveEntersInterior(cubic, to), 'curve does not enter the target interior').toBe(false)
    expect(edge.getAttribute('marker-end')).toMatch(/^url\(#dependency-arrow-/)
  })

  it('keeps related dashed, suggested dotted, labels and marker untouched', () => {
    const input = boxSnapshot()
    input.dependencies.push(relation('first-related', 'first', 'related', 'related'))
    // related-only root not in tasks: add it so the dashed link is rendered.
    input.tasks.push(makeTask({ id: 'related', title: '关联', order: 6 }))
    input.dependencies.push({ ...relation('suggested', 'grand', 'grand-2'), source: 'ai-suggested' })
    renderGraph(input)
    expect(document.querySelector('[data-edge-id="first-related"]')).toHaveAttribute('stroke-dasharray', '6 4')
    expect(document.querySelector('[data-edge-id="first-related"]')).not.toHaveAttribute('marker-end')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveAttribute('stroke-dasharray', '2 4')
    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toMatch(/\.dependency-graph-edge\.related\s*\{/)
    expect(css).toMatch(/\.dependency-graph-edge\.ai-suggested\s*\{/)
  })
})

describe('L4 draggable boxes with persisted whole-subtree offsets (RED on 9c2aa65)', () => {
  function grip(id: string): Element {
    return document.querySelector(`[data-graph-grip="${id}"]`)!
  }

  it('renders a focusable ⋮ grip on every group box and leaf node', () => {
    renderGraph(tidySnapshot())
    const ids = ['goal', 'step-1', 'step-2', 'step-3', 'sub-1', 'related']
    expect(document.querySelectorAll('[data-graph-grip]')).toHaveLength(ids.length)
    for (const id of ids) {
      const handle = grip(id)
      expect(handle).toBeTruthy()
      expect(handle.getAttribute('role')).toBe('button')
      expect(handle.getAttribute('tabindex')).toBe('0')
      expect(handle.getAttribute('aria-label')).toMatch(/位置/)
    }
  })

  // Fix-wave pin (RED on 4962173): a dedicated transparent hit rect must be the
  // last-painted, zoom-stable pointer target, and grips must come after nodes.
  // MIGRATED (2026-12-23): the related lines and the text copies paint after the
  // grips, so "last" is asserted as "nothing painted later takes pointer events".
  it('puts the grip layer above the nodes with a pointer-events:all hit rect and subtle visual', () => {
    renderGraph(tidySnapshot())
    const grips = document.querySelector('g.dependency-graph-grips')!
    expect(grips).toBeTruthy()
    const transformed = document.querySelector('.dependency-graph-canvas > g[transform]')!
    const layers = [...transformed.children]
    const gripsIndex = layers.indexOf(grips)
    expect(gripsIndex).toBeGreaterThanOrEqual(0)
    expect(layers.findIndex((layer) => layer.querySelector('[data-graph-target]'))).toBeLessThan(gripsIndex)
    for (const layer of layers.slice(gripsIndex + 1)) {
      expect(layer.getAttribute('pointer-events'), 'painted after the grips').toBe('none')
    }
    for (const handle of document.querySelectorAll('[data-graph-grip]')) {
      const hit = handle.querySelector('rect.dependency-graph-grip-hit')!
      const visual = handle.querySelector('rect.dependency-graph-grip-visual')!
      expect(hit, 'dedicated zoom-stable hit rect').toBeTruthy()
      expect(visual, 'subtle visual chip').toBeTruthy()
      const hitSize = Number(hit.getAttribute('width'))
      const visualSize = Number(visual.getAttribute('width'))
      expect(hitSize).toBeGreaterThan(visualSize)
      expect(hit.getAttribute('class')).toBe('dependency-graph-grip-hit')
    }
    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toMatch(/\.dependency-graph-grip-hit\s*\{[^}]*pointer-events:\s*all/)
    expect(css).toMatch(/\.dependency-graph-grip-visual\s*\{[^}]*pointer-events:\s*none/)
  })

  // M5 (RED on b7c6dd0): role="button" must answer Enter and Space as well as
  // the Arrow nudges; activation resets that task's manual offset.
  it('resets a grip offset on Enter and Space (complete button keyboard contract)', () => {
    renderGraph(tidySnapshot())
    const autoX = nodeBox('step-1').x
    fireEvent.keyDown(grip('step-1'), { key: 'ArrowRight' })
    expect(nodeBox('step-1').x).toBe(autoX + 16)

    fireEvent.keyDown(grip('step-1'), { key: 'Enter' })
    expect(nodeBox('step-1').x, 'Enter resets').toBe(autoX)

    fireEvent.keyDown(grip('step-1'), { key: 'ArrowRight', shiftKey: true })
    expect(nodeBox('step-1').x).toBe(autoX + 48)
    fireEvent.keyDown(grip('step-1'), { key: ' ' })
    expect(nodeBox('step-1').x, 'Space resets').toBe(autoX)
    expect(window.localStorage.getItem('local-workbench.graph.pos')).toBeNull()
  })

  it('nudges a whole subtree with Arrow (16) and Shift+Arrow (48) and persists to localStorage', () => {
    renderGraph(tidySnapshot())
    const before = { parent: nodeBox('step-1'), child: nodeBox('sub-1'), sibling: nodeBox('step-2') }
    const handle = grip('step-1')
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(nodeBox('step-1').x - before.parent.x).toBe(16)
    expect(nodeBox('sub-1').x - before.child.x).toBe(16)
    expect(nodeBox('step-2').x - before.sibling.x).toBe(0)
    fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true })
    expect(nodeBox('step-1').y - before.parent.y).toBe(48)
    expect(nodeBox('sub-1').y - before.child.y).toBe(48)
    const stored = JSON.parse(window.localStorage.getItem('local-workbench.graph.pos') ?? 'null') as Record<string, Point> | null
    expect(stored?.['step-1']).toEqual({ x: 16, y: 48 })
  })

  it('drags a subtree with the pointer and keeps the offset across a reload', () => {
    const first = renderGraph(tidySnapshot())
    const before = nodeBox('step-1').x
    const handle = grip('step-1')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(handle, { pointerId: 7, clientX: 180, clientY: 100 })
    fireEvent.pointerUp(handle, { pointerId: 7, clientX: 180, clientY: 100 })
    expect(nodeBox('step-1').x).toBeGreaterThan(before)
    const offset = (JSON.parse(window.localStorage.getItem('local-workbench.graph.pos')!) as Record<string, Point>)['step-1']
    expect(offset.x).toBeGreaterThan(0)
    first.unmount()

    renderGraph(tidySnapshot())
    expect(nodeBox('step-1').x - before).toBeCloseTo(offset.x, 1)
    expect(nodeBox('sub-1').x).toBeGreaterThan(0)
  })

  it('resets one offset on double-click and all offsets via 重置布局', () => {
    renderGraph(tidySnapshot())
    const autoX = nodeBox('step-1').x
    const autoPeer = nodeBox('step-2').x
    const autoPeerY = nodeBox('step-2').y
    const autoGoalY = groupBox('goal').y
    fireEvent.keyDown(grip('step-1'), { key: 'ArrowRight', shiftKey: true })
    // step-1's nudge pushed step-2 to the right; the second nudge starts from
    // there (MIGRATED 2026-12-28: a nudged box adopts what the system moved,
    // instead of jumping back to its automatic place first).
    const pushedPeer = nodeBox('step-2').x - autoPeer
    expect(pushedPeer).toBeGreaterThan(0)
    fireEvent.keyDown(grip('step-2'), { key: 'ArrowRight', shiftKey: true })
    expect(nodeBox('step-1').x).toBe(autoX + 48)
    expect(nodeBox('step-2').x).toBe(autoPeer + pushedPeer + 48)

    fireEvent.doubleClick(document.querySelector('[data-graph-band="step-1"]')!)
    expect(nodeBox('step-1').x).toBe(autoX)
    expect(nodeBox('step-2').x).toBe(autoPeer + pushedPeer + 48)
    // Resetting one child leaves its sibling where it is, inside the same box.
    expect(nodeBox('step-2').y).toBe(autoPeerY)
    expect(groupBox('goal').y).toBe(autoGoalY)

    fireEvent.click(screen.getByRole('button', { name: '重置布局' }))
    expect(nodeBox('step-1').x).toBe(autoX)
    expect(nodeBox('step-2').x).toBe(autoPeer)
    expect(window.localStorage.getItem('local-workbench.graph.pos')).toBeNull()
  })
})

/** goal → child-a (own box with grand-a) and child-b: two rows; below → below-step. */
function closeUpSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'child-a', parentId: 'goal', title: '子 A', order: 1 }),
      makeTask({ id: 'grand-a', parentId: 'child-a', title: '孙 A', order: 2 }),
      makeTask({ id: 'child-b', parentId: 'goal', title: '子 B', order: 3 }),
      makeTask({ id: 'below', title: '下面的父任务', order: 4 }),
      makeTask({ id: 'below-step', parentId: 'below', title: '下面的步骤', order: 5 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

describe('system offsets survive a reload (B)', () => {
  const gripOf = (id: string) => document.querySelector(`[data-graph-grip="${id}"]`)!
  /** child-b leaves the second row: up beside child-a and out of its column. */
  const moveChildBUp = () => {
    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(gripOf('child-b'), { key: 'ArrowUp', shiftKey: true })
    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(gripOf('child-b'), { key: 'ArrowRight', shiftKey: true })
  }
  const moveChildBBack = () => {
    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(gripOf('child-b'), { key: 'ArrowDown', shiftKey: true })
    for (let i = 0; i < 5; i += 1) fireEvent.keyDown(gripOf('child-b'), { key: 'ArrowLeft', shiftKey: true })
  }

  it('recomputes the close-up after a reload instead of freezing the auto boxes', () => {
    const first = renderGraph(closeUpSnapshot())
    const autoBelow = groupBox('below').y
    moveChildBUp()
    const closedUp = groupBox('below').y
    expect(closedUp).toBeLessThan(autoBelow)
    first.unmount()

    renderGraph(closeUpSnapshot())
    expect(groupBox('below').y).toBe(closedUp)
    // child-b goes back: the auto box below follows it again.
    moveChildBBack()
    expect(groupBox('below').y).toBe(autoBelow)
  })

  it("keeps a grabbed box as the user's own after a reload", () => {
    const first = renderGraph(closeUpSnapshot())
    const autoBelow = groupBox('below').y
    moveChildBUp()
    const closedUp = groupBox('below').y
    expect(closedUp).toBeLessThan(autoBelow)
    const handle = gripOf('below')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(handle, { pointerId: 7, clientX: 100, clientY: 120 })
    fireEvent.pointerUp(handle, { pointerId: 7, clientX: 100, clientY: 120 })
    const grabbed = groupBox('below').y
    expect(grabbed).toBeCloseTo(closedUp + 20, 1)
    first.unmount()

    renderGraph(closeUpSnapshot())
    // child-b goes back: the box the user grabbed stays where they put it.
    moveChildBBack()
    expect(groupBox('below').y).toBeCloseTo(grabbed, 1)
  })

  it('moves a system-moved box by the nudge alone when it is nudged from the keyboard', () => {
    renderGraph(closeUpSnapshot())
    moveChildBUp()
    const closedUp = groupBox('below').y
    fireEvent.keyDown(gripOf('below'), { key: 'ArrowDown', shiftKey: true })
    expect(groupBox('below').y).toBeCloseTo(closedUp + 48, 1)
  })

  it('moves a leaf inside a system-moved box by the drag alone', () => {
    renderGraph(closeUpSnapshot())
    moveChildBUp()
    const boxTop = groupBox('below').y
    const leafY = nodeBox('below-step').y
    const handle = gripOf('below-step')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(handle, { pointerId: 7, clientX: 100, clientY: 120 })
    fireEvent.pointerUp(handle, { pointerId: 7, clientX: 100, clientY: 120 })
    expect(nodeBox('below-step').y).toBeCloseTo(leafY + 20, 1)
    // The box hugs its only child, so its top follows the leaf by the same 20px.
    expect(groupBox('below').y).toBeCloseTo(boxTop + 20, 1)
  })

  it('does not freeze a system-moved box for a press without a move', () => {
    const first = renderGraph(closeUpSnapshot())
    const autoBelow = groupBox('below').y
    moveChildBUp()
    const handle = gripOf('below')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 9, clientX: 50, clientY: 50 })
    fireEvent.pointerUp(handle, { button: 0, pointerId: 9, clientX: 50, clientY: 50 })
    first.unmount()

    renderGraph(closeUpSnapshot())
    moveChildBBack()
    expect(groupBox('below').y).toBe(autoBelow)
  })
})
