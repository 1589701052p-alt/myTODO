// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { closestPerimeterPoint } from '../src/web/components/board/DependencyGraph'
import { saveDependencyGraphScene } from '../src/web/components/board/dependency-graph-storage'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { RelationPickProvider, useRelationPick } from '../src/web/workspace/relation-pick'
import { makeTask } from './factories'
import { menuItems, pickTask, taskTrigger } from './task-menu-actions'

function fixture(): WorkspaceSnapshot {
  const tasks = [
    makeTask({ id: 'a', title: '确认日期', lifecycle: 'done' }),
    makeTask({ id: 'b', title: '准备装备' }),
    makeTask({ id: 'c', title: '采购食物' }),
    makeTask({ id: 'd', title: '装车出发' }),
    makeTask({ id: 'related', title: '露营清单' }),
  ]
  const dependencies: Dependency[] = [
    { id: 'a-b', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'b-c', predecessorId: 'b', successorId: 'c', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'c-d', predecessorId: 'c', successorId: 'd', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'b-related', predecessorId: 'b', successorId: 'related', kind: 'related', source: 'human-report', revision: 0 },
  ]
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

interface WorkspaceRenderProps {
  snapshot?: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  selectedTaskId?: string | null
  onEditTask?: (taskId: string) => void
  onSelectTask?: (taskId: string) => void
  onClearFilters?: () => void
  revealRequest?: { taskId: string; nonce: number }
}

function renderWorkspace({
  snapshot = fixture(),
  visibleTaskIds,
  selectedTaskId,
  onEditTask,
  onSelectTask,
  onClearFilters,
  revealRequest,
}: WorkspaceRenderProps = {}) {
  return render(
    <WorkspaceProvider>
      <WorkspaceView
        snapshot={snapshot}
        visibleTaskIds={visibleTaskIds}
        selectedTaskId={selectedTaskId}
        onEditTask={onEditTask}
        onSelectTask={onSelectTask}
        onClearFilters={onClearFilters}
        revealRequest={revealRequest}
      />
    </WorkspaceProvider>,
  )
}

interface Rect { x: number; y: number; width: number; height: number }
interface Point { x: number; y: number }

/** SVG world-space rect: groups use x/y on the rect, nodes use a translate transform. */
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

function boxOf(taskId: string): Rect {
  return domRect(document.querySelector(`.dependency-graph-group[data-group-id="${taskId}"]`)!)
}

function nodeBox(taskId: string): Rect {
  return domRect(document.querySelector(`[data-graph-target="${taskId}"]`)!)
}

function leafBox(taskId: string): Rect {
  return domRect(document.querySelector(`[data-graph-node="${taskId}"]`)!)
}

function bandBox(taskId: string): Rect {
  const rect = document.querySelector(`[data-graph-band="${taskId}"] .dependency-graph-band-fill`)!
  return {
    x: Number(rect.getAttribute('x') ?? 0),
    y: Number(rect.getAttribute('y') ?? 0),
    width: Number(rect.getAttribute('width')),
    height: Number(rect.getAttribute('height')),
  }
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

function edgeEndpoints(edgeId: string): { start: Point; end: Point } {
  const path = document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('d')!
  const match = path.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
  if (!match) throw new Error(`Unexpected edge path for ${edgeId}: ${path}`)
  return {
    start: { x: Number(match[1]), y: Number(match[2]) },
    end: { x: Number(match[7]), y: Number(match[8]) },
  }
}

function onBoundary(rect: Rect, point: Point, tolerance = 0.51): boolean {
  const withinX = point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance
  const withinY = point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance
  if (!withinX || !withinY) return false
  return Math.abs(point.x - rect.x) <= tolerance
    || Math.abs(point.x - rect.x - rect.width) <= tolerance
    || Math.abs(point.y - rect.y) <= tolerance
    || Math.abs(point.y - rect.y - rect.height) <= tolerance
}

interface Cubic { start: Point; c1: Point; c2: Point; end: Point }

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

/** The arrowhead follows the end tangent; that tangent must point into the target box. */
function tangentIntoTarget(cubic: Cubic, target: Rect): boolean {
  const tangent = { x: cubic.end.x - cubic.c2.x, y: cubic.end.y - cubic.c2.y }
  const inward = {
    x: target.x + target.width / 2 - cubic.end.x,
    y: target.y + target.height / 2 - cubic.end.y,
  }
  return tangent.x * inward.x + tangent.y * inward.y > 0
}

function curveEntersInterior(cubic: Cubic, rect: Rect): boolean {
  for (let step = 1; step < 40; step += 1) {
    const point = bezierPoint(cubic, step / 40)
    if (point.x > rect.x + 0.5 && point.x < rect.x + rect.width - 0.5
      && point.y > rect.y + 0.5 && point.y < rect.y + rect.height - 0.5) return true
  }
  return false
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
  window.history.replaceState(null, '', '/')
})

describe('workspace dependency graph', () => {
  it('keeps graph selection and details alongside the concise list', async () => {
    const onEditTask = vi.fn()
    const onSelectTask = vi.fn()
    const user = userEvent.setup()
    renderWorkspace({ onEditTask, onSelectTask, selectedTaskId: 'b' })

    expect(screen.getByRole('region', { name: '工作台依赖图' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '工作台清单' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /图节点：准备装备/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/上游 1/)).toBeInTheDocument()
    expect(screen.getByText(/下游 2/)).toBeInTheDocument()
    expect(screen.getByText(/关联 1/)).toBeInTheDocument()
    expect(document.querySelector('[data-edge-id="b-related"]')).toHaveAttribute('stroke-dasharray', '6 4')
    expect(document.querySelector('[data-edge-id="a-b"]')).toHaveClass('is-completed')
    expect(document.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-selected')

    await user.click(screen.getByRole('button', { name: /图节点：采购食物/ }))
    expect(onSelectTask).toHaveBeenCalledWith('c')
    // Enter is not a shortcut here: the click already opened the card.
    fireEvent.keyDown(screen.getByRole('button', { name: /图节点：采购食物/ }), { key: 'Enter' })
    expect(onEditTask).not.toHaveBeenCalled()

    expect(screen.getByRole('button', { name: /图节点：准备装备/ })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-selected')
  })

  it('paints a related edge above every shape and below every text', () => {
    renderWorkspace()

    const related = document.querySelector<SVGElement>('[data-edge-id="b-related"]')!
    expect(related).toHaveAttribute('stroke-dasharray', '6 4')
    // Drawn once, in the top layer: no second copy underneath.
    expect(document.querySelectorAll('[data-edge-id="b-related"]')).toHaveLength(1)
    const relatedLayer = document.querySelector('.dependency-graph-related-layer')
    expect(relatedLayer).not.toBeNull()
    expect(relatedLayer).toContainElement(related)
    expect(relatedLayer).toHaveAttribute('pointer-events', 'none')

    const follows = (earlier: Element, later: Element) =>
      Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING)

    // No shape is painted after it: boxes, nodes, progress pills and grip chips all come first.
    const shapes = document.querySelectorAll(
      '.dependency-graph-group-layer rect, .dependency-graph-target-layer rect, .dependency-graph-grips rect',
    )
    expect(shapes.length).toBeGreaterThan(0)
    for (const shape of shapes) expect(follows(shape, related)).toBe(true)
    // A solid dependency stays underneath the nodes, as before.
    expect(follows(document.querySelector('[data-edge-id="a-b"]')!, document.querySelector('[data-graph-node="b"]')!)).toBe(true)

    // Every text is painted again above it, so text alone may cover the line.
    const textLayer = document.querySelector('.dependency-graph-text-layer')
    expect(textLayer).not.toBeNull()
    expect(textLayer).toHaveAttribute('pointer-events', 'none')
    const uses = [...textLayer!.querySelectorAll('use')]
    const texts = [...document.querySelectorAll('svg.dependency-graph-canvas text')]
    expect(uses).toHaveLength(texts.length)
    expect(uses.map((use) => use.getAttribute('href'))).toEqual(texts.map((text) => `#${text.id}`))
    for (const use of uses) {
      expect(follows(related, use)).toBe(true)
      const original = document.getElementById(use.getAttribute('href')!.slice(1))
      expect(original?.tagName.toLowerCase()).toBe('text')
      // A node's texts sit in the node's translated group; the copy repeats that offset.
      const translate = original!.parentElement?.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
      expect(Number(use.getAttribute('x') ?? 0)).toBe(translate ? Number(translate[1]) : 0)
      expect(Number(use.getAttribute('y') ?? 0)).toBe(translate ? Number(translate[2]) : 0)
    }
  })

  // Geometry helpers for the relation-pick band tests.
  const centre = (rect: Rect) => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
  const between = (value: number, low: number, high: number) => value >= low - 0.01 && value <= high + 0.01
  const onBorder = (point: { x: number; y: number }, rect: Rect) =>
    ((Math.abs(point.x - rect.x) < 0.01 || Math.abs(point.x - rect.x - rect.width) < 0.01) && between(point.y, rect.y, rect.y + rect.height))
    || ((Math.abs(point.y - rect.y) < 0.01 || Math.abs(point.y - rect.y - rect.height) < 0.01) && between(point.x, rect.x, rect.x + rect.width))
  /** b lies on the line a–c, within a hundredth of a pixel. */
  const straight = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) => {
    const cross = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    const length = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - a.x, c.y - a.y), 1)
    return Math.abs(cross) / length < 0.01
  }
  const ends = (line: Element) => ({
    start: { x: Number(line.getAttribute('x1')), y: Number(line.getAttribute('y1')) },
    end: { x: Number(line.getAttribute('x2')), y: Number(line.getAttribute('y2')) },
  })
  const toModel = (canvas: Element, clientX: number, clientY: number) => ({
    x: (clientX - Number(canvas.getAttribute('data-pan-x'))) / Number(canvas.getAttribute('data-scale')),
    y: (clientY - Number(canvas.getAttribute('data-pan-y'))) / Number(canvas.getAttribute('data-scale')),
  })
  const toClient = (canvas: Element, point: { x: number; y: number }) => ({
    clientX: point.x * Number(canvas.getAttribute('data-scale')) + Number(canvas.getAttribute('data-pan-x')),
    clientY: point.y * Number(canvas.getAttribute('data-scale')) + Number(canvas.getAttribute('data-pan-y')),
  })

  it('picks a task instead of selecting it while a relation pick is open', () => {
    const onSelectTask = vi.fn()
    function Harness() {
      const { start, picked } = useRelationPick()
      return (
        <>
          <button type="button" onClick={() => start('b')}>开始选取</button>
          <button type="button" onClick={() => start('ghost')}>选取不在图里的任务</button>
          <output data-testid="picked">{picked?.otherId ?? ''}</output>
          <WorkspaceProvider>
            <WorkspaceView snapshot={fixture()} onSelectTask={onSelectTask} />
          </WorkspaceProvider>
        </>
      )
    }
    render(<RelationPickProvider snapshot={fixture()}><Harness /></RelationPickProvider>)

    const graph = document.querySelector('.dependency-graph')!
    const source = document.querySelector('[data-graph-node="b"]')!
    const target = document.querySelector('[data-graph-node="d"]')!
    const viewport = document.querySelector('.dependency-graph-viewport')!
    const picked = () => screen.getByTestId('picked').textContent

    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    expect(graph).toHaveClass('is-picking')
    expect(source).toHaveClass('is-pick-source')
    expect(target).not.toHaveClass('is-pick-ineligible')
    // c already depends on b: it cannot be linked again.
    expect(document.querySelector('[data-graph-node="c"]')).toHaveClass('is-pick-ineligible')

    // Keyboard: Enter on a focused task picks it; nothing is selected.
    fireEvent.keyDown(target, { key: 'Enter' })
    expect(onSelectTask).not.toHaveBeenCalled()
    expect(picked()).toBe('d')

    // The source itself and an already related task never pick.
    fireEvent.click(source)
    fireEvent.click(document.querySelector('[data-graph-node="c"]')!)
    expect(picked()).toBe('d')
    expect(onSelectTask).not.toHaveBeenCalled()

    // A dashed band follows the pointer from the source.
    fireEvent.pointerMove(viewport, { clientX: 500, clientY: 400 })
    const band = document.querySelector('svg .dependency-graph-pick-band')
    expect(band).not.toBeNull()
    const sourceRect = domRect(source)
    const canvas = document.querySelector('svg.dependency-graph-canvas')!
    const scale = Number(canvas.getAttribute('data-scale'))
    const panX = Number(canvas.getAttribute('data-pan-x'))
    const panY = Number(canvas.getAttribute('data-pan-y'))
    expect(Number(band!.getAttribute('x1'))).toBeGreaterThanOrEqual(sourceRect.x)
    expect(Number(band!.getAttribute('x1'))).toBeLessThanOrEqual(sourceRect.x + sourceRect.width)
    expect(Number(band!.getAttribute('y1'))).toBeGreaterThanOrEqual(sourceRect.y)
    expect(Number(band!.getAttribute('y1'))).toBeLessThanOrEqual(sourceRect.y + sourceRect.height)
    expect(Number(band!.getAttribute('x2'))).toBeCloseTo((500 - panX) / scale, 5)
    expect(Number(band!.getAttribute('y2'))).toBeCloseTo((400 - panY) / scale, 5)

    // A source that is not drawn has no band; a click still picks.
    fireEvent.click(screen.getByRole('button', { name: '选取不在图里的任务' }))
    fireEvent.pointerMove(viewport, { clientX: 10, clientY: 10 })
    expect(document.querySelector('svg .dependency-graph-pick-band')).toBeNull()
    fireEvent.click(document.querySelector('[data-graph-node="a"]')!)
    expect(picked()).toBe('a')
  })

  it('shows every task while picking and draws the band from border to border', () => {
    function Harness() {
      const { start, stop } = useRelationPick()
      return (
        <>
          <button type="button" onClick={() => start('b')}>开始选取</button>
          <button type="button" onClick={() => stop('b')}>结束选取</button>
          <WorkspaceProvider>
            <WorkspaceView snapshot={fixture()} selectedTaskId="a" />
          </WorkspaceProvider>
        </>
      )
    }
    render(<RelationPickProvider snapshot={fixture()}><Harness /></RelationPickProvider>)

    const node = (id: string) => document.querySelector(`[data-graph-node="${id}"]`)!
    const textCopy = (id: string) => document.querySelector(`.dependency-graph-text-layer use[href$="-node-title-${id}"]`)!
    const band = () => document.querySelector('svg .dependency-graph-pick-band')
    const viewport = document.querySelector('.dependency-graph-viewport')!
    const canvas = document.querySelector('svg.dependency-graph-canvas')!

    // A selected task dims what it has no relation to.
    expect(node('related')).toHaveClass('is-dimmed')
    expect(textCopy('related')).toHaveClass('is-dimmed')
    expect(document.querySelector('[data-edge-id="b-related"]')).toHaveClass('is-dimmed')

    // While a pick is open every task that can be linked is shown in full.
    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    expect(node('b')).toHaveClass('is-pick-source')
    expect(node('related')).not.toHaveClass('is-dimmed')
    expect(textCopy('related')).not.toHaveClass('is-dimmed')
    expect(document.querySelector('[data-edge-id="b-related"]')).not.toHaveClass('is-dimmed')
    // An already related task is out of reach, its text included.
    expect(node('c')).toHaveClass('is-pick-ineligible')
    expect(textCopy('c')).toHaveClass('is-pick-ineligible')
    expect(textCopy('c')).not.toHaveClass('is-dimmed')

    // The band leaves the source from its border and ends at the pointer.
    const source = domRect(node('b'))
    const target = domRect(node('d'))
    fireEvent.pointerMove(viewport, { clientX: 500, clientY: 400 })
    const free = ends(band()!)
    const pointer = toModel(canvas, 500, 400)
    expect(free.end.x).toBeCloseTo(pointer.x, 5)
    expect(free.end.y).toBeCloseTo(pointer.y, 5)
    expect(onBorder(free.start, source)).toBe(true)
    expect(straight(centre(source), free.start, free.end)).toBe(true)

    // Over a task that can be linked it ends on that task's border, marked with a dot.
    fireEvent.pointerOver(node('d'))
    const snapped = ends(band()!)
    expect(onBorder(snapped.end, target)).toBe(true)
    expect(straight(centre(source), snapped.end, centre(target))).toBe(true)
    expect(onBorder(snapped.start, source)).toBe(true)
    const dot = document.querySelector('svg .dependency-graph-pick-dot')!
    expect(dot).not.toBeNull()
    expect(Number(dot.getAttribute('cx'))).toBeCloseTo(snapped.end.x, 5)
    expect(Number(dot.getAttribute('cy'))).toBeCloseTo(snapped.end.y, 5)

    // Inside the source there is nothing to point at.
    fireEvent.pointerOut(node('d'))
    fireEvent.pointerMove(viewport, toClient(canvas, centre(source)))
    expect(band()).toBeNull()

    // Closing the form brings the selection's dimming back.
    fireEvent.click(screen.getByRole('button', { name: '结束选取' }))
    expect(node('related')).toHaveClass('is-dimmed')
    expect(band()).toBeNull()
  })

  it('forgets the pointer when a pick ends and when it leaves the canvas', () => {
    function Harness() {
      const { start, stop } = useRelationPick()
      return (
        <>
          <button type="button" onClick={() => start('b')}>开始选取</button>
          <button type="button" onClick={() => stop('b')}>结束选取</button>
          <WorkspaceProvider>
            <WorkspaceView snapshot={fixture()} />
          </WorkspaceProvider>
        </>
      )
    }
    render(<RelationPickProvider snapshot={fixture()}><Harness /></RelationPickProvider>)

    const viewport = document.querySelector('.dependency-graph-viewport')!
    const band = () => document.querySelector('svg .dependency-graph-pick-band')

    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    expect(band()).toBeNull()
    fireEvent.pointerMove(viewport, { clientX: 500, clientY: 400 })
    expect(band()).not.toBeNull()

    // The pick ends and another one opens: nothing is drawn until the pointer moves again.
    fireEvent.click(screen.getByRole('button', { name: '结束选取' }))
    expect(band()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    expect(band()).toBeNull()

    // The pointer leaves the canvas: the band goes with it.
    fireEvent.pointerMove(viewport, { clientX: 520, clientY: 410 })
    expect(band()).not.toBeNull()
    fireEvent.pointerOut(viewport)
    expect(band()).toBeNull()
  })

  it('treats a double-click that picks as one pick: no second pick, no selection, no reset', () => {
    const onSelectTask = vi.fn()
    function Harness() {
      const { start, stop, picked } = useRelationPick()
      return (
        <>
          <button type="button" onClick={() => start('b')}>开始选取</button>
          <button type="button" onClick={() => stop('b')}>结束选取</button>
          <output data-testid="picked">{picked ? `${picked.otherId}:${picked.nonce}` : ''}</output>
          <WorkspaceProvider>
            <WorkspaceView snapshot={fixture()} onSelectTask={onSelectTask} />
          </WorkspaceProvider>
        </>
      )
    }
    render(<RelationPickProvider snapshot={fixture()}><Harness /></RelationPickProvider>)

    const node = (id: string) => document.querySelector(`[data-graph-node="${id}"]`)!
    const picked = () => screen.getByTestId('picked').textContent
    // d was moved to the right from the keyboard.
    const autoX = domRect(node('d')).x
    fireEvent.keyDown(document.querySelector('[data-graph-grip="d"]')!, { key: 'ArrowRight', shiftKey: true })
    const draggedX = domRect(node('d')).x
    expect(draggedX).toBeGreaterThan(autoX)

    // The form is still open (the link is refused): the second click must not pick again…
    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    fireEvent.click(node('d'))
    expect(picked()).toBe('d:1')
    fireEvent.click(node('d'), { detail: 2 })
    expect(picked()).toBe('d:1')
    // …and the double-click must not put the task back where it was.
    fireEvent.doubleClick(node('d'))
    expect(domRect(node('d')).x).toBe(draggedX)

    // The same gesture when the first click already closed the form: the second
    // click must not select the task either.
    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    fireEvent.click(node('d'))
    fireEvent.click(screen.getByRole('button', { name: '结束选取' }))
    fireEvent.click(node('d'), { detail: 2 })
    fireEvent.doubleClick(node('d'))
    expect(onSelectTask).not.toHaveBeenCalled()
    expect(domRect(node('d')).x).toBe(draggedX)

    // A double-click on a task that was not picked still resets its position, picking or not.
    const sourceAutoX = domRect(node('b')).x
    fireEvent.keyDown(document.querySelector('[data-graph-grip="b"]')!, { key: 'ArrowRight', shiftKey: true })
    expect(domRect(node('b')).x).toBeGreaterThan(sourceAutoX)
    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    fireEvent.doubleClick(node('b'))
    expect(domRect(node('b')).x).toBe(sourceAutoX)
    expect(onSelectTask).not.toHaveBeenCalled()
  })

  it('draws the band between title strips when parent tasks are picked', () => {
    const parents: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '目标', order: 0 }),
        makeTask({ id: 'step-1', parentId: 'goal', title: '第一步', order: 1 }),
        makeTask({ id: 'other', title: '另一个目标', order: 2 }),
        makeTask({ id: 'other-step', parentId: 'other', title: '它的步骤', order: 3 }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    function Harness() {
      const { start, picked } = useRelationPick()
      return (
        <>
          <button type="button" onClick={() => start('goal')}>开始选取</button>
          <output data-testid="picked">{picked?.otherId ?? ''}</output>
          <WorkspaceProvider>
            <WorkspaceView snapshot={parents} />
          </WorkspaceProvider>
        </>
      )
    }
    render(<RelationPickProvider snapshot={parents}><Harness /></RelationPickProvider>)

    const bandOf = (id: string) => document.querySelector(`[data-graph-band="${id}"]`)!
    const strip = (id: string): Rect => {
      const fill = bandOf(id).querySelector('.dependency-graph-band-fill')!
      return {
        x: Number(fill.getAttribute('x')), y: Number(fill.getAttribute('y')),
        width: Number(fill.getAttribute('width')), height: Number(fill.getAttribute('height')),
      }
    }
    const copy = (name: string) => document.querySelector(`.dependency-graph-text-layer use[href$="-${name}"]`)!
    const band = () => document.querySelector('svg .dependency-graph-pick-band')
    const viewport = document.querySelector('.dependency-graph-viewport')!
    const canvas = document.querySelector('svg.dependency-graph-canvas')!

    // The other parent was moved to the right from the keyboard.
    const autoX = strip('other').x
    fireEvent.keyDown(document.querySelector('[data-graph-grip="other"]')!, { key: 'ArrowRight', shiftKey: true })
    const draggedX = strip('other').x
    expect(draggedX).toBeGreaterThan(autoX)

    fireEvent.click(screen.getByRole('button', { name: '开始选取' }))
    const source = strip('goal')
    const target = strip('other')
    // The source is never shown as out of reach, in its text copies either.
    expect(bandOf('goal')).toHaveClass('is-pick-source')
    expect(bandOf('goal')).not.toHaveClass('is-pick-ineligible')
    expect(copy('band-title-goal')).not.toHaveClass('is-pick-ineligible')
    expect(copy('grip-goal')).not.toHaveClass('is-pick-ineligible')

    // The band leaves the title strip, not the middle of the whole box.
    fireEvent.pointerMove(viewport, toClient(canvas, { x: source.x + source.width + 60, y: source.y + source.height + 60 }))
    const free = ends(band()!)
    expect(onBorder(free.start, source)).toBe(true)
    expect(straight(centre(source), free.start, free.end)).toBe(true)

    // Over another parent it ends on that parent's title strip.
    fireEvent.pointerOver(bandOf('other'))
    const snapped = ends(band()!)
    expect(onBorder(snapped.end, target)).toBe(true)
    expect(straight(centre(source), snapped.end, centre(target))).toBe(true)
    expect(onBorder(snapped.start, source)).toBe(true)

    // A double-click links the parent without resetting its position.
    fireEvent.click(bandOf('other'))
    fireEvent.doubleClick(bandOf('other'))
    expect(screen.getByTestId('picked').textContent).toBe('other')
    expect(strip('other').x).toBe(draggedX)
  })

  it('draws the related-only root dashed below the parent cluster in one column', () => {
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
    const first = makeTask({ id: 'step-1', parentId: 'goal', title: '第一步：准备', order: 1 })
    const related = makeTask({ id: 'related', title: '树外关联任务', order: 2 })
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [goal, first, related],
      dependencies: [{ id: 'step-1-related', predecessorId: 'step-1', successorId: 'related', kind: 'related', source: 'human-report', revision: 0 }],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })

    const edge = document.querySelector('[data-edge-id="step-1-related"]')!
    const source = document.querySelector('[data-graph-node="step-1"]')!
    const target = document.querySelector('[data-graph-node="related"]')!
    const columnX = (element: Element) => domRect(element).x
    const rowY = (element: Element) => domRect(element).y
    const goalBand = document.querySelector('[data-graph-target="goal"]')!

    expect(edge).toHaveAttribute('stroke-dasharray', '6 4')
    // MIGRATED O1 PIN: unrelated root clusters stack vertically at ONE x, so
    // the related-only root now sits below the goal box instead of to its right.
    expect(columnX(target)).toBe(columnX(goalBand))
    expect(rowY(source)).toBeGreaterThan(rowY(goalBand))
    const groupBox = boxOf('goal')
    expect(rowY(target)).toBeGreaterThanOrEqual(groupBox.y + groupBox.height)
  })

  it('renders nested parent sub-boxes with exact DOM membership and confined geometry', () => {
    const goal = makeTask({ id: 'goal', title: '目标', order: 0 })
    const child = makeTask({ id: 'child', parentId: 'goal', title: '子目标', order: 1 })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child', title: '孙步骤', order: 2 })
    const sibling = makeTask({ id: 'sibling', parentId: 'goal', title: '同级步骤', order: 3 })
    const input: WorkspaceSnapshot = {
      revision: 1, tasks: [goal, child, grandchild, sibling], dependencies: [], progressEntries: [],
    }
    renderWorkspace({ snapshot: input })
    const model = buildDependencyGraph(input)
    const groups = [...document.querySelectorAll<SVGGElement>('.dependency-graph-group[data-group-id]')]
    expect(groups.map((group) => group.getAttribute('data-group-id'))).toEqual(model.groups.map((group) => group.taskId))
    expect(groups.map((group) => group.getAttribute('data-group-task-ids')))
      .toEqual(model.groups.map((group) => group.taskIds.join(',')))

    const childBox = document.querySelector('.dependency-graph-group[data-group-id="child"]')!
    expect(childBox).toHaveAttribute('data-group-kind', 'nested')
    expect(childBox).toHaveAttribute('data-group-task-ids', 'child,grandchild')
    expect(document.querySelector('[data-graph-band="child"] .dependency-graph-band-title')).toHaveTextContent('子目标')
    expect(document.querySelector('.dependency-graph-group[data-group-id="goal"]'))
      .toHaveAttribute('data-group-kind', 'root')

    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toMatch(/\.dependency-graph-group\[data-group-kind="nested"\] rect\s*\{[^}]*stroke:/)
    expect(css).toMatch(/\.dependency-graph-band-title\s*\{[^}]*fill:/)

    const rectOf = (element: Element) => {
      const rect = element.querySelector('rect')!
      const transform = element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
      return {
        x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
        y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
        width: Number(rect.getAttribute('width')),
        height: Number(rect.getAttribute('height')),
      }
    }
    const intersects = (left: ReturnType<typeof rectOf>, right: ReturnType<typeof rectOf>) =>
      left.x < right.x + right.width && right.x < left.x + left.width
      && left.y < right.y + right.height && right.y < left.y + left.height
    const nodes = new Map([...document.querySelectorAll('[data-graph-target]')]
      .map((element) => [element.getAttribute('data-graph-target')!, rectOf(element)]))
    const childRect = rectOf(childBox)
    const rootRect = rectOf(document.querySelector('.dependency-graph-group[data-group-id="goal"]')!)
    expect(intersects(childRect, nodes.get('sibling')!)).toBe(false)
    expect(contains(rootRect, childRect), 'nested parent band box is inside the root box').toBe(true)
    expect(childRect.x).toBeLessThanOrEqual(nodes.get('child')!.x)
    expect(childRect.y).toBeLessThanOrEqual(nodes.get('child')!.y)
    expect(childRect.x + childRect.width).toBeGreaterThanOrEqual(nodes.get('grandchild')!.x + nodes.get('grandchild')!.width)
    expect(childRect.y + childRect.height).toBeGreaterThanOrEqual(nodes.get('grandchild')!.y + nodes.get('grandchild')!.height)
  })

  it('provides bounded zoom, fit, reset, keyboard pan and a minimap', async () => {
    const user = userEvent.setup()
    renderWorkspace()
    const viewport = screen.getByRole('region', { name: '依赖图画布' })
    const svg = viewport.querySelector('svg.dependency-graph-canvas')!

    const initialScale = Number(svg.getAttribute('data-scale'))
    fireEvent.wheel(viewport, { deltaY: -100, ctrlKey: true })
    expect(Number(svg.getAttribute('data-scale'))).toBeGreaterThan(initialScale)
    await user.click(screen.getByRole('button', { name: '重置视图' }))
    await user.click(screen.getByRole('button', { name: '适应画布' }))
    const fittedScale = Number(svg.getAttribute('data-scale'))
    await user.click(screen.getByRole('button', { name: '放大' }))
    expect(Number(svg.getAttribute('data-scale'))).toBeGreaterThan(fittedScale)
    await user.click(screen.getByRole('button', { name: '缩小' }))
    expect(Number(svg.getAttribute('data-scale'))).toBeCloseTo(fittedScale)

    fireEvent.keyDown(viewport, { key: 'ArrowRight' })
    expect(Number(svg.getAttribute('data-pan-x'))).not.toBe(0)
    fireEvent.keyDown(viewport, { key: 'ArrowDown' })
    expect(Number(svg.getAttribute('data-pan-y'))).not.toBe(0)
    await user.click(screen.getByRole('button', { name: '重置视图' }))
    expect(svg).toHaveAttribute('data-scale', '1')
    expect(svg).toHaveAttribute('data-pan-x', '0')
    expect(svg).toHaveAttribute('data-pan-y', '0')

    await user.click(screen.getByRole('button', { name: '适应画布' }))
    expect(Number(svg.getAttribute('data-scale'))).toBeLessThanOrEqual(1)
    const minimap = screen.getByRole('button', { name: /小地图/ })
    fireEvent.keyDown(minimap, { key: 'Enter' })
    expect(minimap.querySelector('svg')).toBeInTheDocument()
  })

  it('offers direct/all tracing and a keyboard-equivalent relation list', async () => {
    const onSelectTask = vi.fn()
    const user = userEvent.setup()
    renderWorkspace({ onSelectTask, selectedTaskId: 'b' })

    await user.selectOptions(screen.getByLabelText('追溯范围'), 'direct')
    expect(screen.getByText(/下游 1/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('追溯范围'), 'all')
    expect(screen.getByText(/下游 2/)).toBeInTheDocument()
    const list = screen.getByRole('region', { name: '依赖关系列表' })
    expect(within(list).getByRole('button', { name: '依赖于：确认日期' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '被依赖：采购食物' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '关联任务：露营清单' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '全部上游任务：确认日期' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '全部下游任务：采购食物' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '全部下游任务：装车出发' })).toBeInTheDocument()
    await pickTask(user, '选择追溯任务', 'c')
    expect(onSelectTask).toHaveBeenLastCalledWith('c')
  })

  it('reports hidden endpoints without inventing direct edges and clears filters only on request', async () => {
    const onClearFilters = vi.fn()
    const user = userEvent.setup()
    renderWorkspace({ visibleTaskIds: new Set(['a', 'c']), onClearFilters })

    expect(screen.getByText('2 个关联端点被当前筛选隐藏')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(0)
    expect(onClearFilters).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '清除筛选以显示隐藏端点' }))
    expect(onClearFilters).toHaveBeenCalledTimes(1)
  })

  it('overrides an offscreen restored transform for an explicit creation reveal', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 900, height: 560, x: 0, y: 0, top: 0, right: 900, bottom: 560, left: 0,
      toJSON: () => ({}),
    } as DOMRect)
    saveDependencyGraphScene({ mode: 'dependencies', scale: 2.5, pan: { x: -10_000, y: -10_000 } })
    renderWorkspace({ selectedTaskId: 'd', revealRequest: { taskId: 'd', nonce: 1 } })

    const svg = document.querySelector('svg.dependency-graph-canvas')!
    await waitFor(() => expect(svg).toHaveAttribute('data-revealed-task', 'd'))
    expect(svg).not.toHaveAttribute('data-pan-x', '-10000')
    expect(svg).not.toHaveAttribute('data-pan-y', '-10000')
    expect(Number(svg.getAttribute('data-scale'))).toBeLessThanOrEqual(1)
  })

  it('labels AI suggestions as non-blocking and excludes them from execution traces', async () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [makeTask({ id: 'a', title: '确认日期' }), makeTask({ id: 'b', title: '准备装备' })],
      dependencies: [{ id: 'suggested', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'ai-suggested', revision: 0 }],
      progressEntries: [],
    }
    renderWorkspace({ snapshot: input, selectedTaskId: 'b' })

    expect(screen.getByRole('button', { name: /^图节点：准备装备 进行中/ })).toBeInTheDocument()
    expect(screen.getByText(/上游 0 · 下游 0/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 建议前置任务：确认日期（不阻塞）' })).toBeInTheDocument()
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('ai-suggested')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveAttribute('stroke-dasharray', '2 4')
  })

  it('does not mark an AI suggestion as traced when confirmed converging paths highlight both endpoints', () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'a', title: '确认日期' }),
        makeTask({ id: 'b', title: '准备装备' }),
        makeTask({ id: 'c', title: '采购食物' }),
      ],
      dependencies: [
        { id: 'a-b', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
        { id: 'c-b', predecessorId: 'c', successorId: 'b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
        { id: 'suggested', predecessorId: 'a', successorId: 'c', kind: 'finish-to-start', source: 'ai-suggested', revision: 0 },
      ],
      progressEntries: [],
    }
    renderWorkspace({ snapshot: input, selectedTaskId: 'b' })

    expect(document.querySelector('[data-edge-id="a-b"]')).toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="c-b"]')).toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('ai-suggested')
    expect(document.querySelector('[data-edge-id="suggested"]')).not.toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('is-dimmed')
  })

  it('labels an AI-suggested related link as a non-directional association', () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [makeTask({ id: 'a', title: '露营任务' }), makeTask({ id: 'b', title: '装备清单' })],
      dependencies: [{ id: 'suggested-related', predecessorId: 'a', successorId: 'b', kind: 'related', source: 'ai-suggested', revision: 0 }],
      progressEntries: [],
    }
    renderWorkspace({ snapshot: input, selectedTaskId: 'a' })

    expect(screen.getByRole('button', { name: 'AI 建议关联任务：装备清单（不阻塞）' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /AI 建议后续任务/ })).not.toBeInTheDocument()
  })

  it('names a hidden inherited blocker without inventing a direct child edge', async () => {
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '准备装备' })
    const predecessor = makeTask({ id: 'before', title: '确认假期' })
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [parent, child, predecessor],
      dependencies: [{ id: 'before-parent', predecessorId: 'before', successorId: 'parent', kind: 'finish-to-start', source: 'human-report', revision: 0 }],
      progressEntries: [],
    }
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    renderWorkspace({
      snapshot: input,
      visibleTaskIds: new Set(['child']),
      selectedTaskId: 'child',
      onEditTask,
    })

    const reasons = screen.getByRole('region', { name: '阻塞原因' })
    expect(reasons).toHaveTextContent('确认假期')
    expect(reasons).toHaveTextContent('继承自上级任务：准备露营')
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(0)
    await user.click(within(reasons).getByRole('button', { name: '打开阻塞前置：确认假期' }))
    expect(onEditTask).toHaveBeenCalledWith('before')
  })

  it('restores zoom and pan from versioned session storage', async () => {
    const user = userEvent.setup()
    const first = renderWorkspace()
    await user.click(screen.getByRole('button', { name: '放大' }))
    fireEvent.keyDown(screen.getByRole('region', { name: '依赖图画布' }), { key: 'ArrowRight' })
    const scale = document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-scale')
    const panX = document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-pan-x')
    first.unmount()

    renderWorkspace()
    expect(screen.getByRole('region', { name: '依赖图画布' })).toBeInTheDocument()
    expect(document.querySelector('svg.dependency-graph-canvas')).toHaveAttribute('data-scale', scale)
    expect(document.querySelector('svg.dependency-graph-canvas')).toHaveAttribute('data-pan-x', panX)
  })
})

function relation(id: string, from: string, to: string, kind: Dependency['kind'] = 'finish-to-start', source: Dependency['source'] = 'human-report'): Dependency {
  return { id, predecessorId: from, successorId: to, kind, source, revision: 0 }
}

describe('box-anchored edge rendering', () => {
  it('starts a parent endpoint on its sub-box boundary, never on any inner node boundary', () => {
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
    const first = makeTask({ id: 'first', parentId: 'goal', title: '第一步：准备', order: 1 })
    const grand = makeTask({ id: 'grand', parentId: 'first', title: '准备材料', order: 2 })
    const second = makeTask({ id: 'second', parentId: 'goal', title: '第二步：执行', order: 3 })
    renderWorkspace({
      snapshot: {
        revision: 1, tasks: [goal, first, grand, second],
        dependencies: [relation('first-second', 'first', 'second')], progressEntries: [],
      },
    })

    const { start, end } = edgeEndpoints('first-second')
    const firstBox = boxOf('first')
    const secondNode = nodeBox('second')
    expect(onBoundary(firstBox, start), 'edge must leave the whole sub-box').toBe(true)
    expect(start.x).toBeCloseTo(firstBox.x + firstBox.width, 1)
    // MIGRATED ANCHOR PIN: nearest-point anchors share one level and are mutual
    // closest perimeter points (stronger than the old fixed source center-y).
    expect(start.y).toBeCloseTo(end.y, 1)
    const closestStart = closestPerimeterPoint(firstBox, end)
    const closestEnd = closestPerimeterPoint(secondNode, start)
    expect(start.x).toBeCloseTo(closestStart.x, 1)
    expect(start.y).toBeCloseTo(closestStart.y, 1)
    expect(end.x).toBeCloseTo(closestEnd.x, 1)
    expect(end.y).toBeCloseTo(closestEnd.y, 1)
    expect(document.querySelector('[data-graph-node="first"]'), 'parent has no same-name node rect').toBeNull()
    expect(onBoundary(leafBox('grand'), start), 'edge must not start on an inner child node').toBe(false)

    expect(onBoundary(secondNode, end), 'leaf endpoint stays on the node rect').toBe(true)
    expect(end.x).toBeCloseTo(secondNode.x, 1)
    const cubic = cubicOf('first-second')
    expect(curveEntersInterior(cubic, firstBox), 'curve re-enters the source interior').toBe(false)
    expect(curveEntersInterior(cubic, secondNode), 'curve enters the target interior').toBe(false)
    expect(tangentIntoTarget(cubic, secondNode), 'arrowhead tangent into the target').toBe(true)
    expect(document.querySelector('[data-edge-id="first-second"]')!.getAttribute('marker-end')).toMatch(/^url\(#dependency-arrow-/)
  })

  it('anchors a leaf endpoint to its node and an incoming parent endpoint to its root box', () => {
    const before = makeTask({ id: 'before', title: '外部前置', order: 0 })
    const goal = makeTask({ id: 'goal', title: '目标', order: 1 })
    const child = makeTask({ id: 'child', parentId: 'goal', title: '子步骤', order: 2 })
    renderWorkspace({
      snapshot: {
        revision: 1, tasks: [before, goal, child],
        dependencies: [relation('before-goal', 'before', 'goal')], progressEntries: [],
      },
    })

    const { start, end } = edgeEndpoints('before-goal')
    const beforeNode = nodeBox('before')
    const goalBox = boxOf('goal')
    expect(onBoundary(beforeNode, start)).toBe(true)
    expect(start.x).toBeCloseTo(beforeNode.x + beforeNode.width, 1)
    expect(onBoundary(goalBox, end), 'incoming edge must enter the whole group box').toBe(true)
    expect(end.x).toBeCloseTo(goalBox.x, 1)
    expect(document.querySelector('[data-graph-node="goal"]'), 'parent has no same-name node rect').toBeNull()
    expect(onBoundary(nodeBox('child'), end)).toBe(false)
  })

  it('anchors both parent endpoints to both group boxes', () => {
    const goalA = makeTask({ id: 'goal-a', title: '目标 A', order: 0 })
    const first = makeTask({ id: 'first', parentId: 'goal-a', title: '第一步 A', order: 1 })
    const grand = makeTask({ id: 'grand', parentId: 'first', title: '孙步骤 A', order: 2 })
    const goalB = makeTask({ id: 'goal-b', title: '目标 B', order: 3 })
    const second = makeTask({ id: 'second', parentId: 'goal-b', title: '第一步 B', order: 4 })
    const grand2 = makeTask({ id: 'grand-2', parentId: 'second', title: '孙步骤 B', order: 5 })
    renderWorkspace({
      snapshot: {
        revision: 1, tasks: [goalA, first, grand, goalB, second, grand2],
        dependencies: [relation('first-second', 'first', 'second')], progressEntries: [],
      },
    })

    const { start, end } = edgeEndpoints('first-second')
    const firstBox = boxOf('first')
    const secondBox = boxOf('second')
    expect(onBoundary(firstBox, start)).toBe(true)
    expect(start.x).toBeCloseTo(firstBox.x + firstBox.width, 1)
    expect(onBoundary(secondBox, end)).toBe(true)
    expect(end.x).toBeCloseTo(secondBox.x, 1)
    expect(document.querySelector('[data-graph-node="first"]'), 'first parent has no node rect').toBeNull()
    expect(onBoundary(leafBox('grand'), start), 'grand node boundary').toBe(false)
    expect(document.querySelector('[data-graph-node="second"]'), 'second parent has no node rect').toBeNull()
    expect(onBoundary(leafBox('grand-2'), end), 'grand-2 node boundary').toBe(false)
    expect(document.querySelector('[data-edge-id="first-second"]')!.getAttribute('marker-end')).toMatch(/^url\(#dependency-arrow-/)
  })

  it('keeps a related link dashed between peer lanes while the parent anchors to its box', () => {
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
    const first = makeTask({ id: 'first', parentId: 'goal', title: '第一步：准备', order: 1 })
    const grand = makeTask({ id: 'grand', parentId: 'first', title: '准备材料', order: 2 })
    const related = makeTask({ id: 'related', title: '树外关联任务', order: 3 })
    renderWorkspace({
      snapshot: {
        revision: 1, tasks: [goal, first, grand, related],
        dependencies: [relation('first-related', 'first', 'related', 'related')], progressEntries: [],
      },
      selectedTaskId: 'first',
    })

    const edge = document.querySelector('[data-edge-id="first-related"]')!
    const { start, end } = edgeEndpoints('first-related')
    expect(edge).toHaveAttribute('stroke-dasharray', '6 4')
    expect(edge).toHaveClass('related')
    expect(edge).not.toHaveAttribute('marker-end')
    expect(onBoundary(boxOf('first'), start)).toBe(true)
    expect(document.querySelector('[data-graph-node="first"]'), 'parent has no same-name node rect').toBeNull()
    expect(onBoundary(nodeBox('related'), end)).toBe(true)
    // MIGRATED O1 PIN: the related-only root is an unrelated root cluster and
    // therefore stacks below the goal box at the same x, never beside it.
    const goalBox = boxOf('goal')
    expect(nodeBox('related').x).toBe(goalBox.x)
    expect(nodeBox('related').y).toBeGreaterThanOrEqual(goalBox.y + goalBox.height)
    expect(within(screen.getByRole('region', { name: '依赖关系列表' })).getByRole('button', { name: '关联任务：树外关联任务' })).toBeInTheDocument()
  })

  it('keeps the AI-suggested dotted style while the parent anchors to its box', () => {
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
    const first = makeTask({ id: 'first', parentId: 'goal', title: '第一步：准备', order: 1 })
    const grand = makeTask({ id: 'grand', parentId: 'first', title: '准备材料', order: 2 })
    const second = makeTask({ id: 'second', parentId: 'goal', title: '第二步：执行', order: 3 })
    renderWorkspace({
      snapshot: {
        revision: 1, tasks: [goal, first, grand, second],
        dependencies: [relation('suggested', 'first', 'second', 'finish-to-start', 'ai-suggested')], progressEntries: [],
      },
    })

    const edge = document.querySelector('[data-edge-id="suggested"]')!
    const { start, end } = edgeEndpoints('suggested')
    expect(edge).toHaveAttribute('stroke-dasharray', '2 4')
    expect(edge).toHaveClass('ai-suggested')
    expect(onBoundary(boxOf('first'), start)).toBe(true)
    expect(document.querySelector('[data-graph-node="first"]'), 'parent has no same-name node rect').toBeNull()
    expect(onBoundary(nodeBox('second'), end)).toBe(true)
  })

  // I1: an unwired sub-step stays in layer 0, so both parent boxes back-stretch
  // into column 0 and overlap in x. Center-based facing sides then cross: the
  // curve used to turn back through the source and the arrowhead pointed away.
  it('routes overlapping back-stretched boxes forward without re-entering the source', () => {
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
    const a = makeTask({ id: 'a', parentId: 'goal', title: '准备组 A', order: 1 })
    const grandA = makeTask({ id: 'grand-a', parentId: 'a', title: '准备子步骤', order: 2 })
    const b = makeTask({ id: 'b', parentId: 'goal', title: '执行组 B', order: 3 })
    const grandB = makeTask({ id: 'grand-b', parentId: 'b', title: '执行子步骤', order: 4 })
    renderWorkspace({
      snapshot: {
        revision: 1, tasks: [goal, a, grandA, b, grandB],
        dependencies: [relation('goal-a', 'goal', 'a'), relation('a-b', 'a', 'b')], progressEntries: [],
      },
    })

    const goalBox = nodeBox('goal')
    const aBox = boxOf('a')
    const bBox = boxOf('b')
    // MIGRATED TIDY-TREE PIN: sibling sub-boxes no longer back-stretch into the
    // source column; each owns a disjoint contiguous span at the same level.
    // The forward arrow, boundary anchors and sibling interior exclusion stay pinned.
    expect(aBox.x).toBeLessThanOrEqual(nodeBox('a').x)
    expect(bBox.x).toBeLessThanOrEqual(nodeBox('b').x)
    expect(aBox.x + aBox.width).toBeLessThan(bBox.x)
    expect(aBox.y).toBe(bBox.y)

    // Root→child uses the parent title-band bottom (no same-name root node).
    const goalBand = bandBox('goal')
    const goalToA = cubicOf('goal-a')
    expect(onBoundary(goalBand, goalToA.start), 'nested edge starts on parent band bottom').toBe(true)
    expect(goalToA.start.y).toBeCloseTo(goalBand.y + goalBand.height, 1)
    expect(goalToA.end.y).toBeCloseTo(aBox.y, 1)
    expect(goalToA.start.x).toBeCloseTo(goalToA.end.x, 1)
    expect(goalToA.start.x, 'nested edge stays before sibling span').toBeLessThan(bBox.x)
    expect(contains(goalBox, aBox), 'nested child box is inside its parent box').toBe(true)
    expect(document.querySelector('[data-graph-node="goal"]'), 'root parent has no node rect').toBeNull()

    for (const [edgeId, source, target] of [
      ['goal-a', goalBand, aBox],
      ['a-b', aBox, bBox],
    ] as const) {
      const cubic = cubicOf(edgeId)
      expect(onBoundary(source, cubic.start), `${edgeId} starts on the source boundary`).toBe(true)
      expect(onBoundary(target, cubic.end), `${edgeId} ends on the target boundary`).toBe(true)
      expect(tangentIntoTarget(cubic, target), `${edgeId} arrowhead tangent points into the target`).toBe(true)
      expect(curveEntersInterior(cubic, source), `${edgeId} curve re-enters the source interior`).toBe(false)
      expect(document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('marker-end'))
        .toMatch(/^url\(#dependency-arrow-/)
    }
  })
})

describe('trace task menu', () => {
  it('lists the visible tasks level by level', async () => {
    const user = userEvent.setup()
    const tasks = [
      makeTask({ id: 'root', title: '根任务', order: 0 }),
      makeTask({ id: 'root-b', title: '根任务 B', order: 1 }),
      makeTask({ id: 'step', title: '步骤', parentId: 'root', order: 0 }),
      makeTask({ id: 'sub', title: '子步骤', parentId: 'step', order: 0 }),
    ]
    renderWorkspace({ snapshot: { revision: 0, tasks, dependencies: [], progressEntries: [] } })
    await user.click(taskTrigger('选择追溯任务'))
    const ids = (level: number) => menuItems(level).map((item) => item.dataset.taskId)
    expect(ids(0)).toEqual(['', 'root', 'root-b'])
    await user.hover(menuItems(0)[1])
    expect(ids(1)).toEqual(['step'])
    await user.hover(menuItems(1)[0])
    expect(ids(2)).toEqual(['sub'])
    await user.click(menuItems(2)[0])
    expect(taskTrigger('选择追溯任务')).toHaveTextContent('子步骤')
  })
})

describe('dependency graph progress and status words', () => {
  const statusWords = /可推进|等待中?|阻塞中?|已结束/

  function progressSnapshot(): WorkspaceSnapshot {
    return {
      revision: 0,
      tasks: [
        makeTask({ id: 'parent', title: '有进度的父任务', order: 0, progressCurrent: 2, progressTotal: 4 }),
        makeTask({ id: 'child', parentId: 'parent', title: '有进度的步骤', order: 1, progressCurrent: 3, progressTotal: 5 }),
        makeTask({ id: 'plain', title: '普通任务', order: 2 }),
        makeTask({ id: 'plain-parent', title: '普通父任务', order: 3 }),
        makeTask({ id: 'plain-child', parentId: 'plain-parent', title: '普通步骤', order: 4 }),
      ],
      dependencies: [],
      progressEntries: [],
    }
  }

  it('shows no status words on ready nodes or bands', () => {
    renderWorkspace({ snapshot: progressSnapshot() })
    const targets = Array.from(document.querySelectorAll('[data-graph-target]'))
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) {
      expect(target.textContent ?? '').not.toMatch(statusWords)
      expect(target.getAttribute('aria-label') ?? '').not.toMatch(statusWords)
    }
    expect(document.querySelectorAll('.dependency-graph-band-meta')).toHaveLength(0)
  })

  it('writes 阻塞中 / 等待中 on the node of a blocked or waiting task', () => {
    const blockedSnapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'open', title: '前置任务', order: 0 }),
        makeTask({ id: 'blocked', title: '被阻塞的任务', order: 1 }),
        makeTask({ id: 'waiting', title: '等待中的任务', order: 2, waitingFor: { person: '王检视', since: '2026-12-01', nextFollowUp: null, note: '' } }),
      ],
      dependencies: [{ id: 'open-blocked', predecessorId: 'open', successorId: 'blocked', kind: 'finish-to-start', source: 'human-report', revision: 0 }],
      progressEntries: [],
    }
    renderWorkspace({ snapshot: blockedSnapshot })

    const meta = (id: string) => document.querySelector(`[data-graph-node="${id}"] .dependency-node-meta`)?.textContent
    expect(meta('blocked')).toBe('阻塞中')
    expect(meta('waiting')).toBe('等待中')
    expect(meta('open')).toBe('进行中')
    expect(document.querySelector('[data-graph-node="blocked"]')?.getAttribute('aria-label')).toContain('阻塞中')
  })

  it('draws a progress bar with current/total on a node that has progress', () => {
    renderWorkspace({ snapshot: progressSnapshot() })
    const node = document.querySelector('[data-graph-node="child"]')!
    const fill = node.querySelector('.dependency-progress-fill')!
    const track = node.querySelector('.dependency-progress-track')!
    const text = node.querySelector('.dependency-progress-text')!
    const trackX = Number(track.getAttribute('x'))
    const trackWidth = Number(track.getAttribute('width'))
    // A pill big enough to read, with the fraction centred inside it.
    expect(trackWidth).toBeGreaterThanOrEqual(96)
    expect(Number(track.getAttribute('height'))).toBeGreaterThanOrEqual(14)
    expect(Number(fill.getAttribute('width'))).toBeCloseTo(trackWidth * 0.6, 5)
    expect(text.textContent).toBe('3/5')
    expect(text.getAttribute('text-anchor')).toBe('middle')
    expect(Number(text.getAttribute('x'))).toBeCloseTo(trackX + trackWidth / 2, 5)
    // The bar has its own line under the stage row.
    expect(Number(track.getAttribute('y'))).toBeGreaterThanOrEqual(52)
    // An outline is drawn over the pill so an empty bar stays visible.
    const outline = node.querySelector('.dependency-progress-outline')!
    expect(outline).not.toBeNull()
    for (const attribute of ['x', 'y', 'width', 'height']) {
      expect(outline.getAttribute(attribute)).toBe(track.getAttribute(attribute))
    }
    expect(node.getAttribute('aria-label')).toContain('进度 3/5')
    expect(node.querySelector('.dependency-node-meta')?.textContent).toBe('进行中')
  })

  it('draws a progress bar on a parent band that has progress', () => {
    renderWorkspace({ snapshot: progressSnapshot() })
    const band = document.querySelector('[data-graph-band="parent"]')!
    const fill = band.querySelector('.dependency-progress-fill')!
    const track = band.querySelector('.dependency-progress-track')!
    const text = band.querySelector('.dependency-progress-text')!
    const trackWidth = Number(track.getAttribute('width'))
    expect(trackWidth).toBeGreaterThanOrEqual(72)
    expect(Number(track.getAttribute('height'))).toBeGreaterThanOrEqual(14)
    expect(Number(fill.getAttribute('width'))).toBeCloseTo(trackWidth * 0.5, 5)
    expect(text.textContent).toBe('2/4')
    expect(text.getAttribute('text-anchor')).toBe('middle')
    expect(Number(text.getAttribute('x'))).toBeCloseTo(Number(track.getAttribute('x')) + trackWidth / 2, 5)
    expect(band.getAttribute('aria-label')).toContain('进度 2/4')
  })

  it('shows no keyboard hint text on graph nodes', () => {
    renderWorkspace({ snapshot: progressSnapshot() })
    expect(document.querySelectorAll('.dependency-node-action')).toHaveLength(0)
    for (const node of document.querySelectorAll('[data-graph-node]')) {
      expect(node.textContent ?? '').not.toContain('打开详情编辑器')
      expect(node.getAttribute('aria-label') ?? '').not.toContain('打开详情编辑器')
      expect(node.getAttribute('aria-label') ?? '').not.toContain('点击追溯')
    }
  })

  it('labels a completed task 已完成 instead of its stage', () => {
    const snapshot = progressSnapshot()
    snapshot.tasks = snapshot.tasks.map((task) => (
      task.id === 'plain' || task.id === 'plain-parent'
        ? { ...task, templateId: 'development', stageId: 'acceptance', lifecycle: 'done' }
        : task
    ))
    renderWorkspace({ snapshot })

    const node = document.querySelector('[data-graph-node="plain"]')!
    expect(node.querySelector('.dependency-node-meta')?.textContent).toBe('已完成')
    expect(node.getAttribute('aria-label')).toContain('已完成')
    expect(node.getAttribute('aria-label')).not.toContain('待验收')
    const band = document.querySelector('[data-graph-band="plain-parent"]')!
    expect(band.getAttribute('aria-label')).toContain('已完成')
    expect(band.getAttribute('aria-label')).not.toContain('待验收')
    // An open task still shows its stage.
    expect(document.querySelector('[data-graph-node="plain-child"] .dependency-node-meta')?.textContent).toBe('进行中')
  })

  it('draws no bar for a current value stored without a total', () => {
    const snapshot = progressSnapshot()
    snapshot.tasks = snapshot.tasks.map((task) => (
      task.id === 'plain' ? { ...task, progressCurrent: 3, progressTotal: null } : task
    ))
    renderWorkspace({ snapshot })
    const node = document.querySelector('[data-graph-node="plain"]')!
    expect(node.querySelector('.dependency-progress-track')).toBeNull()
    expect(node.getAttribute('aria-label')).not.toContain('进度')
  })

  it('draws no bar for tasks without progress', () => {
    renderWorkspace({ snapshot: progressSnapshot() })
    for (const selector of ['[data-graph-node="plain"]', '[data-graph-band="plain-parent"]']) {
      const target = document.querySelector(selector)!
      expect(target.querySelector('.dependency-progress-track')).toBeNull()
      expect(target.querySelector('.dependency-progress-fill')).toBeNull()
      expect(target.querySelector('.dependency-progress-outline')).toBeNull()
      expect(target.querySelector('.dependency-progress-text')).toBeNull()
      expect(target.getAttribute('aria-label')).not.toContain('进度')
    }
  })
})

describe('acceptance label in the graph', () => {
  const criteria = (total: number, satisfied: number) =>
    Array.from({ length: total }, (_, index) => ({ id: `c${index}`, text: `条件 ${index}`, required: true, satisfied: index < satisfied }))

  /** Copies of the canvas texts in the layer above the lines, as [href, x, y]. */
  const textCopies = () => [...document.querySelectorAll('.dependency-graph-text-layer use')]
    .map((use) => [use.getAttribute('href'), Number(use.getAttribute('x') ?? 0), Number(use.getAttribute('y') ?? 0)])
  /** The originals: a node's texts carry the node's offset, a band's sit at the origin. */
  const textOriginals = () => [...document.querySelectorAll('svg.dependency-graph-canvas text')].map((text) => {
    const translate = text.parentElement?.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
    return [`#${text.id}`, translate ? Number(translate[1]) : 0, translate ? Number(translate[2]) : 0]
  })

  it('labels a leaf on the right of its second line and a parent left of its progress pill', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '发布个人任务工作台', order: 0, progressCurrent: 3, progressTotal: 5, criteria: criteria(5, 2) }),
        makeTask({ id: 'child', parentId: 'goal', title: '写发布说明', order: 1, criteria: criteria(3, 1) }),
        makeTask({ id: 'plain', title: '订蛋糕', order: 2 }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })

    const nodeText = document.querySelector('[data-graph-node="child"] .dependency-graph-criteria-text')!
    expect(nodeText.textContent).toBe('验收 1/3')
    const nodePill = document.querySelector('[data-graph-node="child"] .dependency-graph-criteria-pill')!
    // Right edge 12px inside the node; on the second line, above the progress pill row.
    expect(Number(nodePill.getAttribute('x')) + Number(nodePill.getAttribute('width'))).toBe(220 - 12)
    expect(Number(nodePill.getAttribute('y'))).toBeGreaterThanOrEqual(30)
    expect(Number(nodePill.getAttribute('y')) + Number(nodePill.getAttribute('height'))).toBeLessThanOrEqual(54)

    expect(document.querySelector('[data-graph-band="goal"] .dependency-graph-criteria-text')!.textContent).toBe('验收 2/5')
    expect(document.querySelector('[data-graph-band="goal"]')).toHaveAttribute('aria-label', expect.stringContaining('验收 2/5'))
    expect(document.querySelector('[data-graph-node="plain"] .dependency-graph-criteria-text')).toBeNull()

    // Hover reads the count as the accessible name does.
    expect(document.querySelector('[data-graph-node="child"] > title')!.textContent).toContain('验收 1/3')
    expect(document.querySelector('[data-graph-band="goal"] > title')!.textContent).toContain('验收 2/5')

    // Every text is painted again above the related lines, copy for copy and offset for offset.
    expect(textCopies()).toEqual(textOriginals())
  })

  it('keeps the label clear of the longest stage label and of a long band title', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '一个特别特别长的父任务标题用来把标题带挤满', order: 0, progressCurrent: 1, progressTotal: 2, criteria: criteria(12, 10) }),
        makeTask({ id: 'review', parentId: 'goal', title: '自查中的任务', order: 1, templateId: 'development', stageId: 'self-review', criteria: criteria(12, 10) }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })

    // 「自查与 AI 代码复查」is the longest stage label there is: 7 wide characters and 4 narrow ones at 11px.
    const pill = document.querySelector('[data-graph-node="review"] .dependency-graph-criteria-pill')!
    expect(document.querySelector('[data-graph-node="review"] .dependency-node-meta')!.textContent).toBe('自查与 AI 代码复查')
    expect(Number(pill.getAttribute('x'))).toBeGreaterThanOrEqual(12 + 7 * 11 + 4 * 11 * 0.58 + 8)
    expect(Number(pill.getAttribute('x')) + Number(pill.getAttribute('width'))).toBe(220 - 12)

    // The band title is fitted to what is left of the criteria pill.
    const band = document.querySelector('[data-graph-band="goal"]')!
    const bandPill = band.querySelector('.dependency-graph-criteria-pill')!
    const title = band.querySelector('.dependency-graph-band-title')!
    expect(Number(title.getAttribute('data-graph-band-title-max-width')))
      .toBeLessThanOrEqual(Number(bandPill.getAttribute('x')) - 8 - Number(title.getAttribute('data-graph-band-title-x')))
  })

  it('follows criteria that are added and removed, and drops the label with the last one', () => {
    const snapshotOf = (childCriteria: ReturnType<typeof criteria>): WorkspaceSnapshot => ({
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '发布个人任务工作台', order: 0, criteria: criteria(5, 2) }),
        makeTask({ id: 'child', parentId: 'goal', title: '写发布说明', order: 1, criteria: childCriteria }),
      ],
      dependencies: [],
      progressEntries: [],
    })
    const view = (snapshot: WorkspaceSnapshot) => (
      <WorkspaceProvider>
        <WorkspaceView snapshot={snapshot} />
      </WorkspaceProvider>
    )
    const { rerender } = render(view(snapshotOf(criteria(3, 1))))
    const node = () => document.querySelector('[data-graph-node="child"]')!
    const label = () => node().querySelector('.dependency-graph-criteria-text')?.textContent ?? null
    expect(label()).toBe('验收 1/3')

    rerender(view(snapshotOf(criteria(4, 1))))
    expect(label()).toBe('验收 1/4')
    rerender(view(snapshotOf(criteria(2, 1))))
    expect(label()).toBe('验收 1/2')
    expect(textCopies()).toEqual(textOriginals())

    rerender(view(snapshotOf([])))
    expect(label()).toBeNull()
    expect(node().querySelector('.dependency-graph-criteria-pill')).toBeNull()
    expect(node()).toHaveAttribute('aria-label', expect.not.stringContaining('验收'))
    expect(textCopies()).toEqual(textOriginals())
  })

  it('drops the band label rather than squeeze the title or leave the box', () => {
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'goal', title: '发布个人任务工作台', order: 0, progressCurrent: 3, progressTotal: 5, criteria: criteria(5, 2) }),
        makeTask({ id: 'child', parentId: 'goal', title: '写发布说明', order: 1 }),
      ],
      dependencies: [],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })
    const band = () => document.querySelector('[data-graph-band="goal"]')!
    const bandTitle = () => band().querySelector('.dependency-graph-band-title')!.textContent!

    // One child makes the narrowest band there is: at 100% the label fits beside a two-character title.
    fireEvent.click(screen.getByRole('button', { name: '重置视图' }))
    expect(band().querySelector('.dependency-graph-criteria-text')!.textContent).toBe('验收 2/5')
    expect(bandTitle()).toMatch(/^.{2,}…$/)

    // Zoomed all the way out the grip alone fills the band: the label goes, the count stays in the tooltip and the name.
    const zoomOut = screen.getByRole('button', { name: '缩小' })
    for (let index = 0; index < 40 && !zoomOut.hasAttribute('disabled'); index += 1) fireEvent.click(zoomOut)
    expect(zoomOut).toBeDisabled()
    expect(band().querySelector('.dependency-graph-criteria-pill')).toBeNull()
    // The copy in the layer above the lines goes with it.
    expect(textCopies()).toEqual(textOriginals())
    expect(bandTitle()).toMatch(/^.{2,}…$/)
    expect(band().querySelector('title')!.textContent).toContain('验收 2/5')
    expect(band()).toHaveAttribute('aria-label', expect.stringContaining('验收 2/5'))
  })
})
