// @vitest-environment jsdom
//
// RED-on-4af8c93 pins for the parent-title-band wave. Every new assertion is
// written against existing public types and rendered DOM, so this file compiles
// on BASE and fails on the behavior the approved mockup requires.

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph, traceDependencyGraph, type DependencyGraphModel } from '../src/web/view-models/dependency-graph'
import { WorkspaceView, type WorkspaceViewProps } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

interface Rect { x: number; y: number; width: number; height: number }

function relation(id: string, from: string, to: string, kind: Dependency['kind'] = 'finish-to-start'): Dependency {
  return { id, predecessorId: from, successorId: to, kind, source: 'human-report', revision: 0 }
}

/** Goal → two parent sub-boxes → leaves, plus external and isolated peer lanes. */
function bandSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '验收示例目标', order: 0 }),
      makeTask({ id: 'first', parentId: 'goal', title: '第一步：准备', order: 1 }),
      makeTask({ id: 'grand', parentId: 'first', title: '准备材料', order: 2 }),
      makeTask({ id: 'second', parentId: 'goal', title: '第二步：执行', order: 3 }),
      makeTask({ id: 'grand-2', parentId: 'second', title: '环境就绪', order: 4 }),
      makeTask({ id: 'sibling', parentId: 'goal', title: '同级检查', order: 5 }),
      makeTask({ id: 'before', title: '外部前置', order: 6 }),
      makeTask({ id: 'after', title: '外部后续', order: 7 }),
      makeTask({ id: 'related', title: '树外关联', order: 8 }),
      makeTask({ id: 'isolated', title: '独立任务', order: 9 }),
    ],
    dependencies: [
      relation('before-goal', 'before', 'goal'),
      relation('goal-first', 'goal', 'first'),
      relation('first-grand', 'first', 'grand'),
      relation('first-second', 'first', 'second'),
      relation('first-after', 'first', 'after'),
      relation('grand-grand-2', 'grand', 'grand-2'),
      relation('first-related', 'first', 'related', 'related'),
    ],
    progressEntries: [],
  }
}

function revealSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '聚焦目标', order: 0 }),
      makeTask({ id: 'child', parentId: 'goal', title: '唯一子步骤', order: 1 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function traceSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: '追溯目标', order: 0 }),
      makeTask({ id: 'child', parentId: 'goal', title: '子步骤', order: 1 }),
      makeTask({ id: 'external', title: '外部后续', order: 2 }),
    ],
    dependencies: [relation('goal-external', 'goal', 'external')],
    progressEntries: [],
  }
}

function hiddenChildrenSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'parent', title: '隐藏子项父任务', order: 0 }),
      makeTask({ id: 'child', parentId: 'parent', title: '唯一可见步骤', order: 1 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function cycleSnapshot(): WorkspaceSnapshot {
  const tasks = ['a', 'b', 'c'].map((id, order) => makeTask({ id, title: id, order }))
  return {
    revision: 1,
    tasks,
    dependencies: [relation('a-b', 'a', 'b'), relation('b-c', 'b', 'c'), relation('c-a', 'c', 'a')],
    progressEntries: [],
  }
}

interface RenderOptions extends Pick<WorkspaceViewProps, 'selectedTaskId' | 'onSelectTask' | 'onEditTask' | 'onOpenDetails' | 'visibleTaskIds' | 'revealRequest'> {}

function renderGraph(snapshot: WorkspaceSnapshot, options: RenderOptions = {}) {
  return render(
    <WorkspaceProvider>
      <WorkspaceView snapshot={snapshot} {...options} />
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

function targetElement(taskId: string): Element {
  const element = document.querySelector(`[data-graph-target="${taskId}"]`)
  expect(element, `missing graph target ${taskId}`).toBeTruthy()
  return element!
}

function targetBox(taskId: string): Rect {
  return domRect(targetElement(taskId))
}

function groupBox(taskId: string): Rect {
  const element = document.querySelector(`.dependency-graph-group[data-group-id="${taskId}"]`)
  expect(element, `missing group box ${taskId}`).toBeTruthy()
  return domRect(element!)
}

function band(taskId: string): Element {
  const element = document.querySelector(`[data-graph-band="${taskId}"]`)
  expect(element, `missing parent title band ${taskId}`).toBeTruthy()
  return element!
}

function groupOf(model: DependencyGraphModel, taskId: string) {
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing graph group: ${taskId}`)
  return group
}

/** Leaf node rect OR the whole group box for a band-represented parent. */
function targetOf(model: DependencyGraphModel, taskId: string) {
  const node = model.nodes.find((candidate) => candidate.taskId === taskId)
  if (node) return node
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing graph target: ${taskId}`)
  return group
}

function rectOf(shape: Rect): Rect {
  return { x: shape.x, y: shape.y, width: shape.width, height: shape.height }
}

function edgeOf(model: DependencyGraphModel, id: string) {
  const edge = model.edges.find((candidate) => candidate.id === id)
  if (!edge) throw new Error(`Missing graph edge: ${id}`)
  return edge
}

function targetIds(model: DependencyGraphModel): string[] {
  return [
    ...model.nodes.map((node) => node.taskId),
    ...model.groups.map((group) => group.taskId),
  ].sort()
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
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

describe('P1 parent title bands (RED on 4af8c93)', () => {
  it('renders each parent once as a status-tinted title band and keeps leaves as node rects', () => {
    const input = bandSnapshot()
    renderGraph(input)
    const model = buildDependencyGraph(input)
    const parents = ['goal', 'first', 'second']

    expect(model.nodes.map((node) => node.taskId)).toEqual([
      'after', 'before', 'grand', 'grand-2', 'isolated', 'related', 'sibling',
    ])
    expect(new Set(model.groups.map((group) => group.taskId))).toEqual(new Set(parents))
    for (const parent of parents) {
      expect(document.querySelector(`[data-graph-node="${parent}"]`), `${parent} must have no node rect`).toBeNull()
      expect(band(parent).getAttribute('role')).toBe('button')
      expect(band(parent).getAttribute('tabindex')).toBe('0')
      expect(band(parent).getAttribute('class')).toMatch(/\b(ready|waiting|blocked|inactive)\b/)
      expect(band(parent).querySelector('.dependency-graph-band-fill')).toBeTruthy()
      expect(band(parent).textContent).not.toMatch(/可推进|等待|阻塞|已结束/)
    }

    const groupTitles = model.groups.map((group) => group.title)
    const nodeTitles = [...document.querySelectorAll('[data-graph-node] > title')]
      .map((element) => element.textContent?.trim() ?? '')
    expect(nodeTitles.filter((title) => groupTitles.includes(title)), 'no same-name inner node').toEqual([])
    for (const title of groupTitles) {
      const visible = [...document.querySelectorAll('.dependency-graph-canvas text')]
        .filter((element) => element.textContent?.trim() === title)
      expect(visible, `title ${title} appears once in the band`).toHaveLength(1)
      expect(visible[0].getAttribute('class')).toBe('dependency-graph-band-title')
    }

    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toContain('.dependency-graph-band.ready > .dependency-graph-band-fill')
    expect(css).toContain('.dependency-graph-band.waiting > .dependency-graph-band-fill')
    expect(css).toContain('.dependency-graph-band.blocked > .dependency-graph-band-fill')
    expect(css).toContain('.dependency-graph-band.inactive > .dependency-graph-band-fill')
  })

  it('uses the cold parent open path on band click and preserves Enter/Space activation', () => {
    const onSelectTask = vi.fn()
    const onEditTask = vi.fn()
    const onOpenDetails = vi.fn()
    renderGraph(bandSnapshot(), { selectedTaskId: null, onSelectTask, onEditTask, onOpenDetails })
    const goalBand = band('goal')

    expect(goalBand.getAttribute('aria-label')).toMatch(/^图节点：验收示例目标 /)
    expect(goalBand.getAttribute('aria-label')).toContain('Enter 打开详情编辑器')
    expect(goalBand.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(goalBand)
    expect(onSelectTask).toHaveBeenCalledWith('goal')
    expect(onEditTask).toHaveBeenCalledWith('goal')
    expect(onOpenDetails).not.toHaveBeenCalled()

    onSelectTask.mockClear()
    fireEvent.keyDown(goalBand, { key: ' ' })
    expect(onSelectTask).toHaveBeenCalledWith('goal')

    onSelectTask.mockClear()
    fireEvent.keyDown(goalBand, { key: 'Enter' })
    expect(onSelectTask).toHaveBeenCalledWith('goal')
    expect(onOpenDetails).toHaveBeenCalledWith('goal')

    fireEvent.focus(goalBand)
    expect(goalBand).toHaveClass('is-focused')
    expect(document.querySelector(`.dependency-graph-group[data-group-id="goal"]`)).toHaveClass('is-focused')
  })

  it('nudges and resets a whole subtree from the band and persists its grip drag', () => {
    const first = renderGraph(bandSnapshot())
    const goalBand = band('first')
    const autoBox = groupBox('first')
    const autoLeaf = targetBox('grand')

    fireEvent.keyDown(goalBand, { key: 'ArrowRight' })
    expect(groupBox('first').x).toBe(autoBox.x + 16)
    expect(targetBox('grand').x).toBe(autoLeaf.x + 16)
    expect(JSON.parse(window.localStorage.getItem('local-workbench.graph.pos') ?? 'null')?.first).toEqual({ x: 16, y: 0 })

    fireEvent.doubleClick(goalBand)
    expect(groupBox('first').x).toBe(autoBox.x)
    expect(window.localStorage.getItem('local-workbench.graph.pos')).toBeNull()

    const grip = document.querySelector('[data-graph-grip="first"]')!
    fireEvent.pointerDown(grip, { button: 0, pointerId: 9, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(grip, { pointerId: 9, clientX: 180, clientY: 100 })
    fireEvent.pointerUp(grip, { pointerId: 9, clientX: 180, clientY: 100 })
    const stored = JSON.parse(window.localStorage.getItem('local-workbench.graph.pos')!) as Record<string, { x: number; y: number }>
    expect(stored.first.x).toBeGreaterThan(0)
    expect(groupBox('first').x).toBeGreaterThan(autoBox.x)
    first.unmount()

    renderGraph(bandSnapshot())
    expect(groupBox('first').x - autoBox.x).toBeCloseTo(stored.first.x, 1)
    expect(targetBox('grand').x - autoLeaf.x).toBeCloseTo(stored.first.x, 1)
  })

  it('applies hover, focus, selected, trace and dimmed classes to both the band and box', () => {
    const selected = renderGraph(bandSnapshot(), { selectedTaskId: 'first' })
    const firstBand = band('first')
    const firstBox = document.querySelector(`.dependency-graph-group[data-group-id="first"]`)!
    expect(firstBand).toHaveClass('is-selected')
    expect(firstBox).toHaveClass('is-selected')

    fireEvent.pointerEnter(firstBand)
    expect(firstBand).toHaveClass('is-hovered')
    expect(firstBox).toHaveClass('is-hovered')
    fireEvent.focus(firstBand)
    expect(firstBand).toHaveClass('is-focused')
    expect(firstBox).toHaveClass('is-focused')
    selected.unmount()

    renderGraph(bandSnapshot(), { selectedTaskId: 'grand' })
    for (const selector of [
      `[data-graph-band="first"]`,
      `.dependency-graph-group[data-group-id="first"]`,
    ]) {
      expect(document.querySelector(selector)).toHaveClass('is-upstream')
    }
    for (const selector of [
      `[data-graph-band="second"]`,
      `.dependency-graph-group[data-group-id="second"]`,
    ]) {
      expect(document.querySelector(selector)).toHaveClass('is-dimmed')
    }

    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toContain('.dependency-graph-group.is-selected > rect')
    expect(css).toContain('.dependency-graph-band.is-selected > .dependency-graph-band-fill')
    expect(css).toContain('.dependency-graph-band.is-dimmed')
    expect(css).toContain('.dependency-graph-band.is-upstream > .dependency-graph-band-fill')
  })
})

describe('P2 parent box centers and canonical order (RED on 4af8c93)', () => {
  it('renders one canonical keyboard target per task with parent bands in order', () => {
    renderGraph(bandSnapshot())
    const elements = [...document.querySelectorAll('[data-graph-target]')]
    const expected = ['after', 'before', 'first', 'goal', 'grand', 'grand-2', 'isolated', 'related', 'second', 'sibling']
    expect(elements.map((element) => element.getAttribute('data-graph-target'))).toEqual(expected)
    expect(elements.map((element) => element.getAttribute('data-graph-target-order')))
      .toEqual(expected.map((_, index) => String(index)))
    expect(elements.filter((element) => element.getAttribute('data-graph-target-kind') === 'band')).toHaveLength(3)
    expect(elements.filter((element) => element.getAttribute('data-graph-target-kind') === 'node')).toHaveLength(7)
  })

  it('uses whole box centers for parent endpoints in the minimap and reveal', async () => {
    renderGraph(bandSnapshot())
    const goal = groupBox('goal')
    const first = groupBox('first')
    const line = document.querySelector('[data-minimap-edge-id="goal-first"]')!
    expect(line).toBeTruthy()
    expect(Number(line.getAttribute('x1'))).toBeCloseTo(goal.x + goal.width / 2, 1)
    expect(Number(line.getAttribute('y1'))).toBeCloseTo(goal.y + goal.height / 2, 1)
    expect(Number(line.getAttribute('x2'))).toBeCloseTo(first.x + first.width / 2, 1)
    expect(Number(line.getAttribute('y2'))).toBeCloseTo(first.y + first.height / 2, 1)
    const parentMarker = document.querySelector('[data-graph-minimap-target="goal"]')!
    expect(parentMarker).toBeTruthy()
    expect(Number(parentMarker.getAttribute('x'))).toBeCloseTo(goal.x, 1)
    expect(Number(parentMarker.getAttribute('width'))).toBeCloseTo(goal.width, 1)
    cleanup()

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 900, height: 560, x: 0, y: 0, top: 0, right: 900, bottom: 560, left: 0,
      toJSON: () => ({}),
    } as DOMRect)
    renderGraph(revealSnapshot(), { revealRequest: { taskId: 'goal', nonce: 1 } })
    const svg = document.querySelector('svg.dependency-graph-canvas')!
    await waitFor(() => expect(svg).toHaveAttribute('data-revealed-task', 'goal'))
    const box = groupBox('goal')
    const scale = Number(svg.getAttribute('data-scale'))
    const panX = Number(svg.getAttribute('data-pan-x'))
    const panY = Number(svg.getAttribute('data-pan-y'))
    expect(panX + (box.x + box.width / 2) * scale).toBeCloseTo(450, 1)
    expect(panY + (box.y + box.height / 2) * scale).toBeCloseTo(280, 1)
  })

  it('traces a band-represented parent and keeps a hidden-children parent as a leaf node', () => {
    const traced = traceDependencyGraph(buildDependencyGraph(traceSnapshot()), 'goal')
    expect(traced.downstream).toEqual(new Set(['external']))

    const hidden = buildDependencyGraph(hiddenChildrenSnapshot(), new Set(['child']))
    expect(hidden.nodes.map((node) => node.taskId)).toEqual(['child'])
    expect(hidden.groups).toEqual([])
    cleanup()
    renderGraph(hiddenChildrenSnapshot(), { visibleTaskIds: new Set(['child']) })
    expect(document.querySelectorAll('[data-graph-band]')).toHaveLength(0)
    expect(document.querySelector('[data-graph-node="child"]')).toBeTruthy()
  })
})

describe('P3 anchors and AUTO confinement (RED on 4af8c93)', () => {
  it('anchors every parent endpoint to its box and confines only descendants', () => {
    const input = bandSnapshot()
    renderGraph(input)
    const model = buildDependencyGraph(input)

    expect(edgeOf(model, 'goal-first').fromRect).toEqual(rectOf(groupOf(model, 'goal')))
    expect(edgeOf(model, 'goal-first').toRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(edgeOf(model, 'first-grand').fromRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(edgeOf(model, 'first-grand').toRect).toEqual(rectOf(targetOf(model, 'grand')))
    expect(edgeOf(model, 'first-second').fromRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(edgeOf(model, 'first-second').toRect).toEqual(rectOf(groupOf(model, 'second')))
    expect(edgeOf(model, 'first-after').fromRect).toEqual(rectOf(groupOf(model, 'first')))
    expect(edgeOf(model, 'first-after').toRect).toEqual(rectOf(targetOf(model, 'after')))

    for (const group of model.groups) {
      for (const member of group.taskIds) {
        expect(contains(group, targetOf(model, member)), `${group.taskId} box misses ${member}`).toBe(true)
      }
      for (const id of targetIds(model).filter((candidate) => !group.taskIds.includes(candidate))) {
        const foreign = targetOf(model, id)
        // An ancestor group box legitimately contains this nested box; every
        // other foreign leaf/node box must stay outside the AUTO confinement.
        if (contains(foreign, group)) continue
        expect(intersects(group, foreign), `foreign target ${id} inside ${group.taskId}`).toBe(false)
      }
    }

    expect(targetOf(model, 'grand').y).toBe(targetOf(model, 'grand-2').y)
    expect(targetOf(model, 'grand').x).toBeLessThan(targetOf(model, 'grand-2').x)
    const goalChildren = ['first', 'second', 'sibling'].map((id) => targetOf(model, id))
    const spanCenter = (Math.min(...goalChildren.map((shape) => shape.x))
      + Math.max(...goalChildren.map((shape) => shape.x + shape.width))) / 2
    expect(groupOf(model, 'goal').x + groupOf(model, 'goal').width / 2).toBeCloseTo(spanCenter, 1)
  })

  it('keeps a dependency cycle finite with leaf-only targets and no phantom bands', () => {
    const input = cycleSnapshot()
    const model = buildDependencyGraph(input)
    renderGraph(input)
    expect(model.nodes).toHaveLength(3)
    expect(model.groups).toEqual([])
    expect(model.nodes.every((node) => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)
    expect(document.querySelectorAll('[data-graph-target]')).toHaveLength(3)
    expect(document.querySelectorAll('[data-graph-band]')).toHaveLength(0)
  })
})
