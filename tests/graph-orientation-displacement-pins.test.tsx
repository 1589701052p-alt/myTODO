// @vitest-environment jsdom
//
// RED-on-4e1ed24 pins for the orientation + drag-displacement wave. Every
// assertion reads the publicly rendered DOM / persisted localStorage, so this
// file compiles on BASE and fails only on the two approved rules.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

interface Rect { x: number; y: number; width: number; height: number }

function sequence(id: string, from: string, to: string): Dependency {
  return { id, predecessorId: from, successorId: to, kind: 'finish-to-start', role: 'sequence', source: 'human-report', revision: 0 }
}

/** One goal with three sibling steps: a sequence chain or three parallel steps. */
function siblingSnapshot(chain: boolean): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'a', parentId: 'goal', title: '步骤 A', order: 1 }),
      makeTask({ id: 'b', parentId: 'goal', title: '步骤 B', order: 2 }),
      makeTask({ id: 'c', parentId: 'goal', title: '步骤 C', order: 3 }),
      makeTask({ id: 'stray', title: '无关联根', order: 4 }),
    ],
    dependencies: chain ? [sequence('a-b', 'a', 'b'), sequence('b-c', 'b', 'c')] : [],
    progressEntries: [],
  }
}

/** Chain C→A→B deliberately conflicts with canonical (order,id) sibling order. */
function reorderedSequenceSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0 }),
      makeTask({ id: 'a', parentId: 'goal', title: '步骤 A', order: 1 }),
      makeTask({ id: 'b', parentId: 'goal', title: '步骤 B', order: 2 }),
      makeTask({ id: 'c', parentId: 'goal', title: '步骤 C', order: 3 }),
    ],
    dependencies: [sequence('c-a', 'c', 'a'), sequence('a-b', 'a', 'b')],
    progressEntries: [],
  }
}

/** Chain A→B plus a parallel C: the mixed-parent mockup case. */
function mixedSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '混合目标', order: 0 }),
      makeTask({ id: 'a', parentId: 'goal', title: '链首', order: 1 }),
      makeTask({ id: 'b', parentId: 'goal', title: '链尾', order: 2 }),
      makeTask({ id: 'c', parentId: 'goal', title: '并行', order: 3 }),
    ],
    dependencies: [sequence('a-b', 'a', 'b')],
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
      makeTask({ id: 'beta', title: '非后代簇', order: 3 }),
      makeTask({ id: 'b1', parentId: 'beta', title: '子 3', order: 4 }),
      makeTask({ id: 'b2', parentId: 'beta', title: '子 4', order: 5 }),
    ],
    dependencies: [],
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

function targetBox(id: string): Rect {
  return domRect(document.querySelector(`[data-graph-target="${id}"]`)!)
}

function groupBox(id: string): Rect {
  return domRect(document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!)
}

function grip(id: string): Element {
  return document.querySelector(`[data-graph-grip="${id}"]`)!
}

function storedOffsets(): Record<string, { x: number; y: number }> | null {
  return JSON.parse(window.localStorage.getItem('local-workbench.graph.pos') ?? 'null')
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

/** DOM-rect zero-overlap proof: dragged subtree vs EVERY non-descendant target. */
function expectZeroForeignOverlap(draggedIds: string[]): void {
  const targets = [...document.querySelectorAll('[data-graph-target]')].map((element) => ({
    id: element.getAttribute('data-graph-target')!, rect: domRect(element),
  }))
  const boxRects = [...document.querySelectorAll('.dependency-graph-group[data-group-id]')].map((element) => ({
    id: element.getAttribute('data-group-id')!, rect: domRect(element),
  }))
  // Ancestor boxes MUST contain the dragged subtree (parent wraps children), so
  // they are not foreign. Every other box/node must stay strictly disjoint.
  const ancestors = new Set<string>()
  for (const element of document.querySelectorAll('.dependency-graph-group[data-group-id]')) {
    const members = (element.getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean)
    if (draggedIds.some((id) => members.includes(id))) ancestors.add(element.getAttribute('data-group-id')!)
  }
  const dragged = [...targets, ...boxRects].filter((shape) => draggedIds.includes(shape.id))
  const foreign = [...targets, ...boxRects].filter((shape) => !draggedIds.includes(shape.id) && !ancestors.has(shape.id))
  for (const own of dragged) {
    for (const other of foreign) {
      expect(intersects(own.rect, other.rect), `${other.id} overlaps dragged ${own.id}`).toBe(false)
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

describe('O1 sequence horizontal / parallel vertical (RED on 4e1ed24)', () => {
  it('places a role=sequence chain on one horizontal row in sequence order', () => {
    renderGraph(siblingSnapshot(true))
    const a = targetBox('a'), b = targetBox('b'), c = targetBox('c')
    expect(a.y).toBe(b.y)
    expect(b.y).toBe(c.y)
    expect(a.x).toBeLessThan(b.x)
    expect(b.x).toBeLessThan(c.x)
    const box = groupBox('goal')
    expect(box.y + box.height).toBeGreaterThanOrEqual(a.y + a.height)
    for (const id of ['a', 'b', 'c']) expect(contains(box, targetBox(id)), `goal box wraps ${id}`).toBe(true)
  })

  it('orders a role=sequence chain by its links, not by canonical sibling order', () => {
    renderGraph(reorderedSequenceSnapshot())
    const a = targetBox('a'), b = targetBox('b'), c = targetBox('c')
    expect(a.y).toBe(b.y)
    expect(b.y).toBe(c.y)
    expect(c.x).toBeLessThan(a.x)
    expect(a.x).toBeLessThan(b.x)
    expect(contains(groupBox('goal'), c), 'wide chain box wraps the sequence head').toBe(true)
  })

  it('stacks parallel siblings vertically at one x in canonical y order', () => {    renderGraph(siblingSnapshot(false))
    const a = targetBox('a'), b = targetBox('b'), c = targetBox('c')
    expect(a.x).toBe(b.x)
    expect(b.x).toBe(c.x)
    expect(a.y).toBeLessThan(b.y)
    expect(b.y).toBeLessThan(c.y)
    expect(contains(groupBox('goal'), c), 'tall parent box wraps the last parallel child').toBe(true)
  })

  it('stacks unrelated root clusters vertically at one x below the first cluster', () => {
    renderGraph(siblingSnapshot(true))
    const box = groupBox('goal')
    const stray = targetBox('stray')
    expect(stray.x).toBe(box.x)
    expect(stray.y).toBeGreaterThan(box.y + box.height)
  })

  it('puts a mixed parent chain in one row with the parallel child below it', () => {
    renderGraph(mixedSnapshot())
    const a = targetBox('a'), b = targetBox('b'), c = targetBox('c')
    expect(a.y).toBe(b.y)
    expect(a.x).toBeLessThan(b.x)
    expect(c.x).toBe(a.x)
    expect(c.y).toBeGreaterThan(Math.max(a.y + a.height, b.y + b.height))
    expect(contains(groupBox('goal'), c), 'mixed parent box follows its content').toBe(true)
  })

  it('shapes the parent box after its content: chains are wide, parallel stacks tall', () => {
    renderGraph(siblingSnapshot(true))
    const chainBox = groupBox('goal')
    cleanup()
    renderGraph(siblingSnapshot(false))
    const parallelBox = groupBox('goal')
    expect(chainBox.width).toBeGreaterThan(parallelBox.width)
    expect(parallelBox.height).toBeGreaterThan(chainBox.height)
  })
})

describe('O2 rigid subtree drag pushes non-descendants (RED on 4e1ed24)', () => {
  it('pushes an intersecting non-descendant cluster by a persisted minimal offset, with zero DOM overlap', () => {
    const first = renderGraph(displacementSnapshot())
    const autoAlpha = targetBox('alpha')
    const autoBeta = targetBox('beta')
    const handle = grip('alpha')
    fireEvent.pointerDown(handle, { button: 0, pointerId: 11, clientX: 10, clientY: 10 })
    fireEvent.pointerMove(handle, { pointerId: 11, clientX: 10, clientY: 58 })
    fireEvent.pointerUp(handle, { pointerId: 11, clientX: 10, clientY: 58 })
    const stored = storedOffsets()
    expect(stored?.alpha.y).toBeGreaterThan(0)
    expect(stored?.beta, 'pushed non-descendant offset persists in local-workbench.graph.pos').toBeTruthy()
    expect(stored!.beta.y).toBeGreaterThan(0)
    expect(targetBox('alpha').y).toBeGreaterThan(autoAlpha.y)
    expect(targetBox('beta').y).toBeGreaterThan(autoBeta.y)
    expectZeroForeignOverlap(['alpha', 'a1', 'a2'])
    first.unmount()

    renderGraph(displacementSnapshot())
    expect(targetBox('beta').y).toBeCloseTo(autoBeta.y + stored!.beta.y, 1)
    expect(storedOffsets()?.beta).toEqual(stored!.beta)
    expectZeroForeignOverlap(['alpha', 'a1', 'a2'])

    fireEvent.click(screen.getByRole('button', { name: '重置布局' }))
    expect(storedOffsets()).toBeNull()
    expect(targetBox('beta').y).toBeCloseTo(autoBeta.y, 1)
    expect(targetBox('alpha').y).toBeCloseTo(autoAlpha.y, 1)
  })

  it('applies the same displacement rule to keyboard Arrow nudges', () => {
    renderGraph(displacementSnapshot())
    const autoAlpha = targetBox('alpha')
    const autoBeta = targetBox('beta')
    fireEvent.keyDown(grip('alpha'), { key: 'ArrowDown', shiftKey: true })
    expect(storedOffsets()?.alpha).toEqual({ x: 0, y: 48 })
    expect(storedOffsets()?.beta, 'keyboard nudge pushes and persists the non-descendant').toBeTruthy()
    expect(targetBox('beta').y).toBeGreaterThan(autoBeta.y)
    expect(targetBox('alpha').y).toBe(autoAlpha.y + 48)
    expectZeroForeignOverlap(['alpha', 'a1', 'a2'])
  })

  it('resets a pushed task on double-click without leaving any overlap', () => {
    renderGraph(displacementSnapshot())
    const autoBeta = targetBox('beta')
    fireEvent.keyDown(grip('alpha'), { key: 'ArrowDown', shiftKey: true })
    expect(storedOffsets()?.beta, 'beta was pushed first').toBeTruthy()
    expect(targetBox('beta').y).toBeGreaterThan(autoBeta.y)

    fireEvent.doubleClick(document.querySelector('[data-graph-band="beta"]')!)
    expect(storedOffsets()?.beta, 'dblclick resets the pushed task offset').toBeUndefined()
    expect(targetBox('beta').y).toBeCloseTo(autoBeta.y, 1)
    expectZeroForeignOverlap(['alpha', 'a1', 'a2'])
  })

  it('keeps the parent box wrapped around children after a child is dragged out', () => {    renderGraph(displacementSnapshot())
    const autoBox = groupBox('alpha')
    const handle = grip('a1')
    for (let step = 0; step < 5; step += 1) {
      fireEvent.keyDown(handle, { key: 'ArrowDown', shiftKey: true })
    }
    const box = groupBox('alpha')
    expect(targetBox('a1').y).toBeGreaterThan(autoBox.y + autoBox.height)
    expect(box.height).toBeGreaterThan(autoBox.height)
    for (const id of ['alpha', 'a1', 'a2']) {
      expect(contains(box, targetBox(id)), `alpha box still wraps ${id} after child drag`).toBe(true)
    }
    expectZeroForeignOverlap(['a1'])
  })
})
