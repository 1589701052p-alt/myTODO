// @vitest-environment jsdom
//
// RED-on-17f38c0 fix-wave pins. All assertions use existing public DOM/CSS,
// so this file compiles on FIX_BASE and fails on the reviewed leftovers.

import { cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { crossingFallbackPath } from '../src/web/components/board/DependencyGraph'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

interface Rect { x: number; y: number; width: number; height: number }
interface Point { x: number; y: number }
interface Cubic { start: Point; c1: Point; c2: Point; end: Point }

function relation(id: string, from: string, to: string, kind: Dependency['kind'] = 'finish-to-start'): Dependency {
  return { id, predecessorId: from, successorId: to, kind, source: 'human-report', revision: 0 }
}

/** Descendant IDs sort before the UUID-like ancestor, exposing minimap paint order. */
function fixSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'z-goal', title: '验收目标', order: 0 }),
      makeTask({ id: 'a-first', parentId: 'z-goal', title: '第一步组', order: 1 }),
      makeTask({ id: 'a-grand', parentId: 'a-first', title: '准备材料', order: 2 }),
      makeTask({ id: 'm-second', parentId: 'z-goal', title: '第二步组', order: 3 }),
      makeTask({ id: 'n-grand', parentId: 'm-second', title: '执行联调', order: 4 }),
      makeTask({ id: 'x-sibling', parentId: 'z-goal', title: '同级检查', order: 5 }),
    ],
    dependencies: [
      relation('goal-first', 'z-goal', 'a-first'),
      relation('first-grand', 'a-first', 'a-grand'),
      relation('first-second', 'a-first', 'm-second'),
    ],
    progressEntries: [],
  }
}

const longTitle = '这是一个特别特别特别长的父任务标题用于验证标题带不会覆盖状态标签与拖拽抓握区域'

function longTitleSnapshot(): WorkspaceSnapshot {
  return {
    revision: 1,
    tasks: [
      makeTask({ id: 'goal', title: longTitle, order: 0 }),
      makeTask({ id: 'only-child', parentId: 'goal', title: '唯一子步骤', order: 1 }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function renderGraph(snapshot: WorkspaceSnapshot, selectedTaskId: string | null = null) {
  return render(
    <WorkspaceProvider>
      <WorkspaceView snapshot={snapshot} selectedTaskId={selectedTaskId} />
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

function groupBox(taskId: string): Rect {
  return domRect(document.querySelector(`.dependency-graph-group[data-group-id="${taskId}"]`)!)
}

function bandFill(taskId: string): Rect {
  const rect = document.querySelector(`[data-graph-band="${taskId}"] .dependency-graph-band-fill`)!
  const x = Number(rect.getAttribute('x') ?? 0)
  const y = Number(rect.getAttribute('y') ?? 0)
  return { x, y, width: Number(rect.getAttribute('width')), height: Number(rect.getAttribute('height')) }
}

function targetBox(taskId: string): Rect {
  return domRect(document.querySelector(`[data-graph-target="${taskId}"]`)!)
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

describe('I1 minimap readability (RED on 17f38c0)', () => {
  it('paints ancestors before descendants, keeps box markers translucent and the selected marker visible', () => {
    renderGraph(fixSnapshot(), 'a-grand')
    const svg = document.querySelector('.dependency-minimap svg')!
    const markers = [...svg.querySelectorAll<SVGRectElement>('[data-graph-minimap-target]')]
    const order = (id: string) => markers.findIndex((marker) => marker.getAttribute('data-graph-minimap-target') === id)
    expect(markers).toHaveLength(6)
    expect(markers.map((marker) => Number(marker.getAttribute('data-graph-minimap-order'))))
      .toEqual(markers.map((_, index) => index))
    expect(order('z-goal'), 'ancestor group before descendant group').toBeLessThan(order('a-first'))
    expect(order('z-goal'), 'ancestor group before descendant leaf').toBeLessThan(order('a-grand'))
    expect(order('a-first'), 'nested group before its leaf').toBeLessThan(order('a-grand'))
    expect(markers.at(-1)?.getAttribute('data-graph-minimap-target'), 'selected marker paints last').toBe('a-grand')
    expect(markers.at(-1)).toHaveClass('is-selected')
    expect(markers.find((marker) => marker.getAttribute('data-graph-minimap-target') === 'z-goal')).toHaveClass('is-group')

    const children = [...svg.children]
    const groupMarkers = children.filter((child) => child.matches('rect.is-group'))
    const lines = children.filter((child) => child.matches('line[data-minimap-edge-id]'))
    expect(Math.min(...lines.map((line) => children.indexOf(line))), 'internal edge lines paint above group markers')
      .toBeGreaterThan(Math.max(...groupMarkers.map((marker) => children.indexOf(marker))))

    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toContain('.dependency-minimap svg > rect.is-group')
    expect(css).toMatch(/\.dependency-minimap svg > rect\.is-group\s*\{[^}]*fill-opacity:\s*0\.\d+/)
    expect(css).toContain('.dependency-minimap svg > rect.is-selected')
  })
})

describe('M2 nested containment edges (RED on 17f38c0)', () => {
  it('routes parent band bottom → child top without the exterior corridor', () => {
    renderGraph(fixSnapshot())
    const goalBox = groupBox('z-goal')
    const firstBox = groupBox('a-first')
    const secondBox = groupBox('m-second')
    const goalBand = bandFill('z-goal')
    const firstBand = bandFill('a-first')
    const grandBox = targetBox('a-grand')

    const goalFirst = cubicOf('goal-first')
    const goalFirstPath = document.querySelector('[data-edge-id="goal-first"]')!.getAttribute('d')!
    expect(goalFirstPath, 'parent→nested-box uses nearest anchors, not crossing fallback')
      .not.toBe(crossingFallbackPath(goalBox, firstBox))
    expect(onBoundary(goalBand, goalFirst.start), 'start on parent band boundary').toBe(true)
    expect(goalFirst.start.y).toBeCloseTo(goalBand.y + goalBand.height, 1)
    expect(goalFirst.end.y).toBeCloseTo(firstBox.y, 1)
    expect(goalFirst.start.x).toBeCloseTo(goalFirst.end.x, 1)
    expect(goalFirst.start.x).toBeGreaterThanOrEqual(firstBox.x)
    expect(goalFirst.start.x).toBeLessThanOrEqual(firstBox.x + firstBox.width)
    expect(goalFirst.start.x, 'does not cross the sibling span').toBeLessThan(secondBox.x)

    const firstGrand = cubicOf('first-grand')
    const firstGrandPath = document.querySelector('[data-edge-id="first-grand"]')!.getAttribute('d')!
    expect(firstGrandPath, 'parent→leaf uses nearest anchors, not crossing fallback')
      .not.toBe(crossingFallbackPath(firstBox, grandBox))
    expect(onBoundary(firstBand, firstGrand.start), 'start on nested parent band boundary').toBe(true)
    expect(firstGrand.start.y).toBeCloseTo(firstBand.y + firstBand.height, 1)
    expect(firstGrand.end.y).toBeCloseTo(grandBox.y, 1)
    expect(firstGrand.start.x).toBeCloseTo(firstGrand.end.x, 1)
    expect(firstGrand.start.x, 'does not cross the sibling span').toBeLessThan(secondBox.x)
  })
})

describe('M3 band title overflow and M4 CSS duplicate (RED on 17f38c0)', () => {
  it('clamps a long band title to the available strip, keeps a full-title tooltip and avoids the progress bar', () => {
    const input = longTitleSnapshot()
    input.tasks[0] = { ...input.tasks[0], progressCurrent: 12, progressTotal: 345 }
    renderGraph(input)
    const band = document.querySelector('[data-graph-band="goal"]')!
    const title = band.querySelector('.dependency-graph-band-title')!
    expect(band.querySelector('title')?.textContent).toBe(longTitle)
    expect(title.textContent).toContain('…')
    expect(title.textContent!.length).toBeLessThan(longTitle.length)
    expect(band.querySelector('.dependency-graph-band-meta')).toBeNull()

    const titleX = Number(title.getAttribute('data-graph-band-title-x'))
    const titleWidth = Number(title.getAttribute('data-graph-band-title-width'))
    const maxWidth = Number(title.getAttribute('data-graph-band-title-max-width'))
    const barX = Number(band.querySelector('.dependency-progress-track')!.getAttribute('x'))
    expect(Number.isFinite(titleX)).toBe(true)
    expect(Number.isFinite(titleWidth)).toBe(true)
    expect(Number.isFinite(maxWidth)).toBe(true)
    expect(titleWidth).toBeLessThanOrEqual(maxWidth)
    expect(titleX + titleWidth + 8, 'title leaves a gap before the progress bar')
      .toBeLessThanOrEqual(barX)
  })

  it('keeps one .dependency-graph-node.is-dimmed CSS rule', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    expect((css.match(/\.dependency-graph-node\.is-dimmed/g) ?? []).length).toBe(1)
  })
})
