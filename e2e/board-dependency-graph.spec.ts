import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { makeTask } from '../tests/factories'
import { scaleSnapshot } from './seed-scale'

function graphSnapshot(): WorkspaceSnapshot {
  const tasks = [
    makeTask({ id: 'graph-a', title: '确认日期' }),
    makeTask({ id: 'graph-parent', title: '准备周末露营' }),
    makeTask({ id: 'graph-b', parentId: 'graph-parent', title: '准备装备' }),
    makeTask({ id: 'graph-c', parentId: 'graph-parent', title: '采购食物' }),
    makeTask({ id: 'graph-d', title: '装车出发' }),
    makeTask({ id: 'graph-related', title: '露营清单' }),
  ]
  const dependencies: Dependency[] = [
    { id: 'graph-a-b', predecessorId: 'graph-a', successorId: 'graph-b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'graph-b-c', predecessorId: 'graph-b', successorId: 'graph-c', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'graph-c-d', predecessorId: 'graph-c', successorId: 'graph-d', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'graph-b-related', predecessorId: 'graph-b', successorId: 'graph-related', kind: 'related', source: 'human-report', revision: 0 },
  ]
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

function peerLaneSnapshot(): WorkspaceSnapshot {
  const goal = makeTask({ id: 'peer-goal', title: '验收示例目标', order: 0 })
  const first = makeTask({ id: 'peer-step-1', parentId: goal.id, title: '第一步：准备', order: 1 })
  const second = makeTask({ id: 'peer-step-2', parentId: goal.id, title: '第二步：执行', order: 2 })
  const related = makeTask({ id: 'peer-related', title: '树外关联任务', order: 3 })
  const dependencies: Dependency[] = [
    { id: 'peer-first-second', predecessorId: first.id, successorId: second.id, kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'peer-first-related', predecessorId: first.id, successorId: related.id, kind: 'related', source: 'human-report', revision: 0 },
  ]
  return { revision: 1, tasks: [goal, first, second, related], dependencies, progressEntries: [] }
}

async function routeReadOnlySnapshot(page: Page, snapshot: WorkspaceSnapshot) {
  await page.route('**/api/snapshot', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) }))
  await page.route('**/api/changesets', (route) => route.fulfill({ contentType: 'application/json', body: '[]' }))
}

async function openGraph(page: Page, snapshot = graphSnapshot()) {
  await routeReadOnlySnapshot(page, snapshot)
  await page.goto('/')
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true })
}

async function transform(page: Page) {
  return page.locator('svg.dependency-graph-canvas').evaluate((element) => ({
    scale: Number(element.getAttribute('data-scale')),
    x: Number(element.getAttribute('data-pan-x')),
    y: Number(element.getAttribute('data-pan-y')),
  }))
}

test('dependency overview supports real zoom, pan, minimap, tracing, keyboard and restoration', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await openGraph(page)

  const canvas = page.locator('svg.dependency-graph-canvas')
  await expect(canvas.locator('[data-graph-target]')).toHaveCount(6)
  await expect(canvas.locator('[data-edge-id]')).toHaveCount(4)
  const initialGeometry = await page.evaluate(() => {
    const viewport = document.querySelector('.dependency-graph-viewport')!.getBoundingClientRect()
    return [...document.querySelectorAll('[data-graph-target]')].every((node) => {
      const bounds = node.getBoundingClientRect()
      return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1
        && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1
    })
  })
  expect(initialGeometry).toBe(true)
  await capture(page, testInfo, 'dependency-default-fit-1440x900.png')

  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  const fitted = await transform(page)
  await page.getByRole('button', { name: '放大', exact: true }).click()
  expect((await transform(page)).scale).toBeGreaterThan(fitted.scale)
  await page.getByRole('button', { name: '缩小', exact: true }).click()
  expect((await transform(page)).scale).toBeCloseTo(fitted.scale)

  const viewport = page.getByRole('region', { name: '依赖图画布' })
  await viewport.hover()
  await page.mouse.wheel(0, -120)
  expect((await transform(page)).scale).toBeGreaterThan(fitted.scale)
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  expect((await transform(page)).scale).toBeCloseTo(fitted.scale)

  await viewport.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  const keyboardPan = await transform(page)
  expect(keyboardPan.x).not.toBe(fitted.x)
  expect(keyboardPan.y).not.toBe(fitted.y)

  const bounds = await viewport.boundingBox()
  expect(bounds).not.toBeNull()
  await page.mouse.move(bounds!.x + bounds!.width / 2, bounds!.y + bounds!.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds!.x + bounds!.width / 2 + 70, bounds!.y + bounds!.height / 2 + 25, { steps: 5 })
  await page.mouse.up()
  const pointerPan = await transform(page)
  expect(pointerPan.x).not.toBe(keyboardPan.x)

  const minimap = page.getByRole('button', { name: /小地图/ })
  const minimapBounds = await minimap.boundingBox()
  await minimap.click({ position: { x: minimapBounds!.width * 0.75, y: minimapBounds!.height * 0.6 } })
  expect((await transform(page)).x).not.toBe(pointerPan.x)

  await page.getByRole('button', { name: /图节点：准备装备/ }).click()
  const traceHeading = page.locator('.dependency-graph-list-heading')
  await expect(traceHeading.getByText(/上游 1/)).toBeVisible()
  await expect(traceHeading.getByText(/下游 2/)).toBeVisible()
  await expect(traceHeading.getByText(/关联 1/)).toBeVisible()
  await expect(page.getByRole('button', { name: '全部下游任务：装车出发', exact: true })).toBeVisible()
  await page.getByLabel('追溯范围').selectOption('direct')
  await expect(traceHeading.getByText(/下游 1/)).toBeVisible()
  await capture(page, testInfo, 'dependency-selected-trace-1440x900.png')

  await page.getByRole('button', { name: /图节点：准备装备/ }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: '任务检查器：准备装备' })).toBeVisible()
  await page.getByRole('button', { name: '关闭任务检查器' }).click()

  await page.getByRole('button', { name: '放大', exact: true }).click()
  const restored = await transform(page)
  await page.reload()
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  expect((await transform(page)).scale).toBe(restored.scale)
  expect((await transform(page)).x).toBe(restored.x)

  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await page.goBack()
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  expect((await transform(page)).scale).toBe(restored.scale)

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])
  await capture(page, testInfo, 'dependency-keyboard-restored-1440x900.png')
  expect(errors).toEqual([])
})

test('a related-only root stacks below every parent-group rectangle in one column', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const input = peerLaneSnapshot()
  await openGraph(page, input)

  // Mirror expectNoForeignNodeInGroups: membership comes from the view-model
  // group.taskIds, never from a hardcoded fixture id prefix.
  const model = buildDependencyGraph(input)
  const groupMembers = Object.fromEntries(model.groups.map((group) => [group.taskId, group.taskIds]))
  const geometry = await page.evaluate((groupMembers: Record<string, string[]>) => {
    interface Rect { x: number; y: number; width: number; height: number }
    const rectOf = (element: Element): Rect => {
      const rect = element.querySelector('rect')!
      const transform = element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
      return {
        x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
        y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
        width: Number(rect.getAttribute('width')),
        height: Number(rect.getAttribute('height')),
      }
    }
    const nodes = [...document.querySelectorAll('[data-graph-target]')].map((element) => ({
      id: element.getAttribute('data-graph-target')!, rect: rectOf(element),
    }))
    const groups = [...document.querySelectorAll('.dependency-graph-group[data-group-id]')].map((element) => ({
      id: element.getAttribute('data-group-id')!, rect: rectOf(element),
    }))
    const intersects = (a: Rect, b: Rect) =>
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    const related = nodes.find((node) => node.id === 'peer-related')!
    return {
      goal: nodes.find((node) => node.id === 'peer-goal')!.rect,
      related: related.rect,
      groups,
      groupIds: groups.map((group) => group.id),
      foreignIntersections: groups.flatMap((group) => nodes
        .filter((node) => !(groupMembers[group.id] ?? []).includes(node.id))
        .filter((node) => intersects(node.rect, group.rect))
        .map((node) => `${node.id} in ${group.id}`)),
      relatedDashed: document.querySelector('[data-edge-id="peer-first-related"]')?.getAttribute('stroke-dasharray') ?? null,
    }
  }, groupMembers)

  expect(geometry.groups).toHaveLength(model.groups.length)
  expect(geometry.groupIds).toEqual(model.groups.map((group) => group.taskId))
  expect(Object.keys(groupMembers)).toEqual(model.groups.map((group) => group.taskId))
  // MIGRATED O1 PIN: unrelated root clusters share one x and stack vertically,
  // so the related-only root sits BELOW the goal box, not in a right-hand lane.
  expect(geometry.related.x).toBe(geometry.goal.x)
  expect(geometry.related.y).toBeGreaterThanOrEqual(geometry.goal.y + geometry.goal.height)
  expect(geometry.groups).toHaveLength(1)
  expect(geometry.foreignIntersections).toEqual([])
  expect(geometry.relatedDashed).toBe('6 4')
  await capture(page, testInfo, 'dependency-peer-lanes-1440x900.png')
})

test('initially fits every node in a narrower desktop viewport without manual fit', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 })
  await openGraph(page)

  const initialGeometry = await page.evaluate(() => {
    const viewport = document.querySelector('.dependency-graph-viewport')!.getBoundingClientRect()
    return [...document.querySelectorAll('[data-graph-target]')].every((node) => {
      const bounds = node.getBoundingClientRect()
      return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1
        && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1
    })
  })
  expect(initialGeometry).toBe(true)
})

test('120 tasks and 200 dependencies remain inside the PC viewport', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await openGraph(page, scaleSnapshot)
  await page.getByRole('button', { name: '适应画布', exact: true }).click()

  await expect(page.locator('[data-graph-target]')).toHaveCount(120)
  await expect(page.locator('[data-edge-id]')).toHaveCount(200)
  expect((await transform(page)).scale).toBeGreaterThan(0)
  const geometry = await page.evaluate(() => ({
    rootWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    viewportWidth: innerWidth,
    canvasWidth: document.querySelector('.dependency-graph-viewport')?.clientWidth ?? 0,
  }))
  expect(geometry.rootWidth).toBeLessThanOrEqual(geometry.viewportWidth)
  expect(geometry.bodyWidth).toBeLessThanOrEqual(geometry.viewportWidth)
  expect(geometry.canvasWidth).toBeGreaterThan(500)
  await capture(page, testInfo, 'dependency-scale-120-200-1440x900.png')
  expect(errors).toEqual([])
})
