// @vitest-environment jsdom
//
// RED-on-576c46d fix-wave pins. All assertions use existing public APIs / DOM,
// so this file compiles on FIX_BASE and fails only on the three reviewed bugs.

import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, type DependencyGraphModel, type DependencyGraphRect } from '../src/web/view-models/dependency-graph'
import {
  applyGraphOffsets,
  displaceGraphOffsets,
  withoutGraphPushes,
  type GraphOffsets,
} from '../src/web/components/board/dependency-graph-storage'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

interface Rect { x: number; y: number; width: number; height: number }

/** One foreign parent box + two unrelated root leaves. */
function boxClusterSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'box', title: '盒簇', order: 0 }),
      makeTask({ id: 'b1', parentId: 'box', title: '子 1', order: 1 }),
      makeTask({ id: 'b2', parentId: 'box', title: '子 2', order: 2 }),
      makeTask({ id: 'leaf', title: '小叶', order: 3 }),
      makeTask({ id: 'active', title: '活动叶', order: 4 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

/** Parent P holds pinned leaf C and sibling D; A is a foreign root leaf. */
function pinnedChildSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'P', title: '父盒', order: 0 }),
      makeTask({ id: 'C', parentId: 'P', title: '被双击子', order: 1 }),
      makeTask({ id: 'D', parentId: 'P', title: '同级子', order: 2 }),
      makeTask({ id: 'A', title: '外部叶', order: 3 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

/** Two unrelated root clusters, each with two parallel children. */
function displacementSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'alpha', title: '被拖簇', order: 0 }),
      makeTask({ id: 'a1', parentId: 'alpha', title: '子 1', order: 1 }),
      makeTask({ id: 'a2', parentId: 'alpha', title: '子 2', order: 2 }),
      makeTask({ id: 'beta', title: '被推开簇', order: 3 }),
      makeTask({ id: 'b1', parentId: 'beta', title: '子 3', order: 4 }),
      makeTask({ id: 'b2', parentId: 'beta', title: '子 4', order: 5 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function rectOf(shape: DependencyGraphRect): Rect {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height }
}

function rectsOf(model: DependencyGraphModel): Map<string, Rect> {
  return new Map([
    ...model.nodes.map((node) => [node.taskId, rectOf(node)] as const),
    ...model.groups.map((group) => [group.taskId, rectOf(group)] as const),
  ])
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

/** Ancestor boxes legitimately contain the dragged subtree; every other rect must be disjoint. */
function foreignCollisions(model: DependencyGraphModel, draggedIds: string[]): string[] {
  const rects = rectsOf(model)
  const ancestors = new Set(model.groups
    .filter((group) => draggedIds.some((id) => group.taskIds.includes(id)))
    .map((group) => group.taskId))
  const own = draggedIds.map((id) => rects.get(id)!).filter(Boolean)
  const foreign = [...rects.entries()]
    .filter(([id]) => !draggedIds.includes(id) && !ancestors.has(id))
  const collisions: string[] = []
  for (const [index, rect] of own.entries()) {
    for (const [id, other] of foreign) {
      if (intersects(rect, other)) collisions.push(`${id} ↔ dragged[${index}]`)
    }
  }
  return collisions
}

/** Put ANY leaf fully INSIDE the foreign parent box, `top` px under its top edge. */
function insideBoxOffsetFor(model: DependencyGraphModel, id: string, top = 60): { x: number; y: number } {
  const box = model.groups.find((group) => group.taskId === 'box')!
  const node = model.nodes.find((candidate) => candidate.taskId === id)!
  return { x: box.x + 14 - node.x, y: box.y + top - node.y }
}

function insideBoxOffset(model: DependencyGraphModel, top = 60): { x: number; y: number } {
  return insideBoxOffsetFor(model, 'leaf', top)
}

/** Put a leaf fully INSIDE the parent box P (used by the pinned-child fixture). */
function insideParentOffset(model: DependencyGraphModel, id: string): { x: number; y: number } {
  const parent = model.groups.find((group) => group.taskId === 'P')!
  const node = model.nodes.find((candidate) => candidate.taskId === id)!
  return { x: parent.x + 14 - node.x, y: parent.y + 60 - node.y }
}

const tinyActiveOffset = { x: 0, y: 1 }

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

describe('F1 containment-direction overlaps must be pushed (RED on 576c46d)', () => {
  it('pass 1: a foreign cluster box that CONTAINS the dragged leaf is walked out', () => {
    const model = buildDependencyGraph(boxClusterSnapshot())
    const base = { leaf: insideBoxOffset(model), active: tinyActiveOffset }
    const result = displaceGraphOffsets(model, base, ['leaf', 'active'])
    const settled = applyGraphOffsets(model, result.offsets)
    const box = settled.groups.find((group) => group.taskId === 'box')!
    const leaf = settled.nodes.find((node) => node.taskId === 'leaf')!
    expect(result.pushed.box, 'containing foreign box must be pushed').toBeTruthy()
    expect(contains(box, leaf), 'dragged leaf must not rest inside a foreign box').toBe(false)
    expect(intersects(box, leaf), 'dragged leaf must not overlap the foreign box').toBe(false)
    expect(foreignCollisions(settled, ['leaf'])).toEqual([])
    expect(result.offsets.leaf).toEqual(base.leaf)
  })

  it('pass 2: a pinned task containing the active subtree nudges the ACTIVE subtree out', () => {
    const model = buildDependencyGraph(boxClusterSnapshot())
    const inside = insideBoxOffsetFor(model, 'active')
    const result = displaceGraphOffsets(model, { active: inside }, ['active'], ['box'])
    const settled = applyGraphOffsets(model, result.offsets)
    const box = settled.groups.find((group) => group.taskId === 'box')!
    const active = settled.nodes.find((node) => node.taskId === 'active')!
    expect(result.offsets.box, 'pinned box stays at AUTO').toBeUndefined()
    expect(result.offsets.active, 'active subtree was nudged').not.toEqual(inside)
    expect(contains(box, active), 'active leaf must not rest inside the pinned box').toBe(false)
    expect(foreignCollisions(settled, ['active'])).toEqual([])
  })

  it('pass 3: a pinned box containing a candidate leaf pushes the candidate out', () => {
    const model = buildDependencyGraph(boxClusterSnapshot())
    const base = { leaf: insideBoxOffset(model), active: tinyActiveOffset }
    const result = displaceGraphOffsets(model, base, ['active'], ['box'])
    const settled = applyGraphOffsets(model, result.offsets)
    const box = settled.groups.find((group) => group.taskId === 'box')!
    const leaf = settled.nodes.find((node) => node.taskId === 'leaf')!
    expect(result.offsets.box, 'pinned box stays at AUTO').toBeUndefined()
    expect(result.pushed.leaf, 'candidate leaf must be pushed out of the pinned box').toBeTruthy()
    expect(contains(box, leaf)).toBe(false)
    expect(intersects(box, leaf)).toBe(false)
    expect(foreignCollisions(settled, ['active'])).toEqual([])
  })

  // MIGRATED 2026-12-28 (B): the inner candidate now leaves BELOW the box (lower
  // half). When it leaves above, the stacking pass then gives the box the fixed
  // gap under it (auto rows keep the fixed gap to the row above), so the outer
  // box is no longer the one left in place.
  it('pass 4: a candidate box containing another candidate separates them', () => {
    const model = buildDependencyGraph(boxClusterSnapshot())
    const base = { leaf: insideBoxOffset(model, 130), active: tinyActiveOffset }
    const result = displaceGraphOffsets(model, base, ['active'])
    const settled = applyGraphOffsets(model, result.offsets)
    const box = settled.groups.find((group) => group.taskId === 'box')!
    const leaf = settled.nodes.find((node) => node.taskId === 'leaf')!
    expect(result.pushed.leaf, 'inner candidate must be pushed out').toBeTruthy()
    expect(result.offsets.box, 'outer candidate is not the one moved').toBeUndefined()
    expect(contains(box, leaf)).toBe(false)
    expect(intersects(box, leaf)).toBe(false)
    expect(foreignCollisions(settled, ['active'])).toEqual([])
  })
})

describe('F2 pinned nested child must stay at AUTO (RED on 576c46d)', () => {
  it('a pushed parent is not re-pushed through its pinned leaf; the foreign subtree moves instead', () => {
    const model = buildDependencyGraph(pinnedChildSnapshot())
    const parent = model.groups.find((group) => group.taskId === 'P')!
    const c = model.nodes.find((node) => node.taskId === 'C')!
    const a = model.nodes.find((node) => node.taskId === 'A')!
    const drag = { x: parent.x + 168 - a.x, y: c.y + 14 - a.y }
    const first = displaceGraphOffsets(model, { A: drag }, ['A'])
    expect(first.pushed.P, 'the foreign drag pushes the parent box carrying C').toBeTruthy()

    // dblclick C strips the parent's push and pins C at AUTO.
    const base = withoutGraphPushes(first.offsets, first.pushed)
    const afterReset = displaceGraphOffsets(model, base, Object.keys(base), ['C'])
    const settled = applyGraphOffsets(model, afterReset.offsets)
    const cAfter = settled.nodes.find((node) => node.taskId === 'C')!
    expect(cAfter.x, 'pinned child returns to AUTO x').toBe(c.x)
    expect(cAfter.y, 'pinned child returns to AUTO y').toBe(c.y)
    expect(afterReset.offsets.P, 'parent box is never re-pushed through pinned C').toBeUndefined()
    expect(afterReset.offsets.A, 'foreign active subtree was nudged').not.toEqual(drag)
    expect(foreignCollisions(settled, ['C']), 'pinned child is disjoint from the nudged foreign subtree').toEqual([])
  })

  it('a pinned child reset also nudges the foreign subtree out of its ancestor box', () => {
    const model = buildDependencyGraph(pinnedChildSnapshot())
    const parent = model.groups.find((group) => group.taskId === 'P')!
    const c = model.nodes.find((node) => node.taskId === 'C')!
    const a = model.nodes.find((node) => node.taskId === 'A')!
    const drag = { x: parent.x + 168 - a.x, y: c.y + 14 - a.y }
    const first = displaceGraphOffsets(model, { A: drag }, ['A'])
    const base = withoutGraphPushes(first.offsets, first.pushed)
    const afterReset = displaceGraphOffsets(model, base, Object.keys(base), ['C'])
    const settled = applyGraphOffsets(model, afterReset.offsets)
    const parentBox = settled.groups.find((group) => group.taskId === 'P')!
    const aAfter = settled.nodes.find((node) => node.taskId === 'A')!
    const cAfter = settled.nodes.find((node) => node.taskId === 'C')!
    expect(cAfter.y, 'pinned child stays at AUTO').toBe(c.y)
    expect(intersects(parentBox, aAfter), 'foreign subtree must not overlap the pinned ancestor box').toBe(false)
    expect(contains(parentBox, aAfter), 'foreign subtree must not rest inside the pinned ancestor box').toBe(false)
  })
})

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

function targetBox(id: string): Rect {
  return domRect(document.querySelector(`[data-graph-target="${id}"]`)!)
}

function grip(id: string): Element {
  return document.querySelector(`[data-graph-grip="${id}"]`)!
}

function scaleNow(): number {
  return Number(document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-scale')) || 1
}

function storedOffsets(): GraphOffsets | null {
  return JSON.parse(window.localStorage.getItem('local-workbench.graph.pos') ?? 'null')
}

/** Small pointer move on a grip: delta is in CLIENT pixels. */
function smallDrag(id: string, clientX: number, clientY: number, dx: number, dy: number, pointerId: number): void {
  const handle = grip(id)
  fireEvent.pointerDown(handle, { button: 0, pointerId, clientX, clientY })
  fireEvent.pointerMove(handle, { pointerId, clientX: clientX + dx, clientY: clientY + dy })
  fireEvent.pointerUp(handle, { pointerId, clientX: clientX + dx, clientY: clientY + dy })
}

describe('F3 grabbing a pushed task must not teleport (RED on 576c46d)', () => {
  it('a 1px move before reload changes the pushed box by 1px/scale only', () => {
    const first = renderGraph(displacementSnapshot())
    const autoBeta = targetBox('beta')
    fireEvent.keyDown(grip('alpha'), { key: 'ArrowDown', shiftKey: true })
    const pushedBeta = targetBox('beta')
    expect(pushedBeta.y).toBeGreaterThan(autoBeta.y)
    expect(storedOffsets()?.beta, 'beta has a persisted push').toBeTruthy()

    const scale = scaleNow()
    smallDrag('beta', 100, 100, 1, 0, 41)
    expect(targetBox('beta').x - pushedBeta.x, 'no teleport on the first 1px move').toBeCloseTo(1 / scale, 1)
    expect(targetBox('beta').y, 'pushed y is preserved').toBeCloseTo(pushedBeta.y, 1)
    first.unmount()

    // Post-reload must stay smooth as well (pushedRef is empty after reload).
    renderGraph(displacementSnapshot())
    const reloadedBeta = targetBox('beta')
    expect(reloadedBeta.y).toBeCloseTo(pushedBeta.y, 1)
    const reloadScale = scaleNow()
    smallDrag('beta', 100, 100, 1, 0, 42)
    expect(targetBox('beta').x - reloadedBeta.x, 'post-reload 1px move').toBeCloseTo(1 / reloadScale, 1)
  })
})
