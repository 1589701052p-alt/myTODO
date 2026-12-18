import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { chooseCreateTemplate, e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// Mandatory real-app self-verify for the parent-title-band wave. All data lives
// in the DISPOSABLE e2e SQLite database; screenshots land beside the report.
const shotDir = resolve('.superpowers/sdd/2026-12-07-parent-title-band/shots')
mkdirSync(shotDir, { recursive: true })

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

function taskByTitle(current: WorkspaceSnapshot, title: string): Task {
  const task = current.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`Missing real SQLite task: ${title}`)
  return task
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

/** Enter may open the details editor, so use the explicit close control. */
async function closeInspector(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: '关闭任务检查器' })
  if (await close.count() === 0) return
  await close.click()
  await expect(close).toHaveCount(0)
}

async function createGoalWithChildren(page: Page, goalTitle: string, childTitles: string[]): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(goalTitle)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(childTitles[0])
  for (let index = 1; index < childTitles.length; index += 1) {
    await dialog.getByRole('button', { name: '添加一步', exact: true }).click()
    await dialog.getByLabel(`第 ${index + 1} 步内容`).fill(childTitles[index])
  }
  await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

/** Existing task.add-step command only, from the open parent card. */
async function addStep(page: Page, taskId: string, parentTitle: string, stepTitle: string): Promise<void> {
  await page.goto(`/?completed=1&selected=${taskId}&inspector=1`)
  await expect(page.getByRole('complementary', { name: `任务检查器：${parentTitle}` })).toBeVisible()
  await openCardSection(page, 'steps')
  const addInput = page.getByLabel('添加步骤')
  await addInput.fill(stepTitle)
  const saved = commandResponse(page)
  await addInput.press('Enter')
  await saved
  await expect(page.locator('.card-step-row').filter({ hasText: stepTitle })).toBeVisible()
}

interface WorldRect { x: number; y: number; width: number; height: number }

async function worldGeometry(page: Page) {
  return page.evaluate(() => {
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
    const targets: Record<string, ReturnType<typeof rectOf>> = {}
    const targetOrder: string[] = []
    for (const element of document.querySelectorAll('[data-graph-target]')) {
      const id = element.getAttribute('data-graph-target')!
      targetOrder.push(id)
      targets[id] = rectOf(element)
    }
    const groups: Record<string, ReturnType<typeof rectOf>> = {}
    for (const element of document.querySelectorAll('.dependency-graph-group[data-group-id]')) {
      groups[element.getAttribute('data-group-id')!] = rectOf(element)
    }
    return {
      targets,
      groups,
      targetOrder,
      targetOrders: [...document.querySelectorAll('[data-graph-target]')]
        .map((element) => element.getAttribute('data-graph-target-order')),
      stored: window.localStorage.getItem('local-workbench.graph.pos'),
    }
  })
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()))
  }))
}

async function capture(page: Page, name: string): Promise<void> {
  await settle(page)
  await page.screenshot({ path: resolve(shotDir, `${name}-1440x900.png`), fullPage: true })
  await page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, `${name}-graph.png`) })
}

test.describe('parent title band real-app self-verify', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('band-only nesting, clean card, keyboard, drag+reload and reset', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '标题带层级目标'
    const firstTitle = '第一步：准备组'
    const secondTitle = '第二步：执行组'
    const grandFirst = '准备材料'
    const grandSecond = '执行联调'
    await createGoalWithChildren(page, goalTitle, [firstTitle, secondTitle])
    let current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const first = taskByTitle(current, firstTitle)
    const second = taskByTitle(current, secondTitle)
    await addStep(page, first.id, firstTitle, grandFirst)
    await addStep(page, second.id, secondTitle, grandSecond)
    current = await snapshot(request)
    const grandA = taskByTitle(current, grandFirst)
    const grandB = taskByTitle(current, grandSecond)

    // Existing dependency.add command only: make two real parent→child edges
    // visible so the nested containment route can be measured and screenshotted.
    const wantedNestedDependencies = [
      { predecessorId: goal.id, successorId: first.id },
      { predecessorId: first.id, successorId: grandA.id },
    ]
    const nestedOperations = wantedNestedDependencies
      .filter(({ predecessorId, successorId }) => !current.dependencies.some((candidate) =>
        candidate.predecessorId === predecessorId && candidate.successorId === successorId))
      .map(({ predecessorId, successorId }) => ({
        type: 'dependency.add', predecessorId, successorId, kind: 'finish-to-start', role: 'manual', source: 'human-report',
      }))
    if (nestedOperations.length > 0) {
      const nestedSaved = await request.post('/api/commands', {
        data: { expectedRevision: current.revision, reason: '验证父框标题带到子框顶部的嵌套连线', operations: nestedOperations },
      })
      expect(nestedSaved.ok(), await nestedSaved.text()).toBe(true)
      current = await snapshot(request)
    }
    const goalToFirstEdge = current.dependencies.find((candidate) =>
      candidate.predecessorId === goal.id && candidate.successorId === first.id)!
    const firstToGrandAEdge = current.dependencies.find((candidate) =>
      candidate.predecessorId === first.id && candidate.successorId === grandA.id)!
    expect(goalToFirstEdge, 'goal→first nested edge exists').toBeTruthy()
    expect(firstToGrandAEdge, 'first→grandchild nested edge exists').toBeTruthy()
    const model = buildDependencyGraph(current)
    const parentIds = model.groups.map((group) => group.taskId)
    const leafIds = model.nodes.map((node) => node.taskId)
    const allIds = [goal.id, first.id, second.id, grandA.id, grandB.id]

    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    await capture(page, '01-parent-band-only-nesting')

    const bandOnly = await page.evaluate(() => {
      const groupTitles = [...document.querySelectorAll('[data-graph-band] .dependency-graph-band-title')]
        .map((element) => element.textContent?.trim() ?? '')
      const nodeTitles = [...document.querySelectorAll('[data-graph-node] > title')]
        .map((element) => element.textContent?.trim() ?? '')
      const parentIds = [...document.querySelectorAll('[data-graph-band]')]
        .map((element) => element.getAttribute('data-graph-band')!)
      const titleCounts = groupTitles.map((title) => ({
        title,
        count: [...document.querySelectorAll('.dependency-graph-canvas text')]
          .filter((element) => element.textContent?.trim() === title).length,
      }))
      const bandTitleLayout = [...document.querySelectorAll('[data-graph-band]')].map((band) => {
        const title = band.querySelector('.dependency-graph-band-title')!
        const box = band.querySelector('.dependency-graph-band-box')!
        const titleX = Number(title.getAttribute('data-graph-band-title-x'))
        const titleWidth = Number(title.getAttribute('data-graph-band-title-width'))
        const maxWidth = Number(title.getAttribute('data-graph-band-title-max-width'))
        const boxRight = Number(box.getAttribute('x')) + Number(box.getAttribute('width'))
        return {
          tooltip: band.querySelector('title')?.textContent?.trim() ?? '',
          widthWithinMax: titleWidth <= maxWidth,
          titleWithinBand: titleX + titleWidth <= boxRight,
          hasStatusLabel: band.querySelector('.dependency-graph-band-meta') !== null,
        }
      })
      return {
        groupTitles,
        duplicateNodeTitles: nodeTitles.filter((title) => groupTitles.includes(title)),
        parentNodeRects: parentIds.filter((id) => Boolean(document.querySelector(`[data-graph-node="${id}"]`))),
        titleCounts,
        bandCount: parentIds.length,
        nodeCount: document.querySelectorAll('[data-graph-node]').length,
        targetCount: document.querySelectorAll('[data-graph-target]').length,
        targetOrders: [...document.querySelectorAll('[data-graph-target]')]
          .map((element) => element.getAttribute('data-graph-target-order')),
        bandTitleLayout,
      }
    })
    expect(new Set(bandOnly.groupTitles)).toEqual(new Set([goalTitle, firstTitle, secondTitle]))
    expect(bandOnly.duplicateNodeTitles).toEqual([])
    expect(bandOnly.parentNodeRects).toEqual([])
    expect(bandOnly.titleCounts.every((entry) => entry.count === 1)).toBe(true)
    expect(bandOnly.bandCount).toBe(parentIds.length)
    expect(bandOnly.nodeCount).toBe(leafIds.length)
    expect(bandOnly.targetCount).toBe(parentIds.length + leafIds.length)
    expect(bandOnly.targetOrders).toEqual(bandOnly.targetOrders.map((_, index) => String(index)))
    expect(bandOnly.bandTitleLayout.every((entry) => entry.tooltip.length > 0), 'every band has a full-title tooltip').toBe(true)
    expect(bandOnly.bandTitleLayout.every((entry) => entry.widthWithinMax && entry.titleWithinBand && !entry.hasStatusLabel), 'band titles stay inside their band and no status label is drawn').toBe(true)

    // Minimap readability: ancestor boxes paint before descendants, are translucent,
    // edge lines paint above them, and the selected leaf marker remains visible.
    await page.locator(`[data-graph-target="${grandA.id}"]`).click()
    await settle(page)
    const minimapReport = await page.evaluate(({ goalId, firstId, grandAId, secondId }) => {
      const svg = document.querySelector('.dependency-minimap svg')!
      const markers = [...svg.querySelectorAll<SVGRectElement>('[data-graph-minimap-target]')]
      const order = (id: string) => markers.findIndex((marker) => marker.getAttribute('data-graph-minimap-target') === id)
      const groupMarker = markers.find((marker) => marker.getAttribute('data-graph-minimap-target') === goalId)!
      const selectedMarker = markers[markers.length - 1]
      const children = [...svg.children]
      const groupMarkers = children.filter((child) => child.matches('rect.is-group'))
      const edgeLines = children.filter((child) => child.matches('line[data-minimap-edge-id]'))
      return {
        markerCount: markers.length,
        ancestorBeforeNestedGroup: order(goalId) < order(firstId),
        ancestorBeforeDescendantLeaf: order(goalId) < order(grandAId),
        nestedGroupBeforeLeaf: order(firstId) < order(grandAId),
        siblingGroupBeforeLeaf: order(secondId) < order(grandAId),
        selectedLast: selectedMarker?.getAttribute('data-graph-minimap-target') === grandAId,
        selectedClass: selectedMarker?.classList.contains('is-selected') ?? false,
        groupFillOpacity: Number(getComputedStyle(groupMarker).fillOpacity),
        edgesAboveGroups: Math.min(...edgeLines.map((line) => children.indexOf(line)))
          > Math.max(...groupMarkers.map((marker) => children.indexOf(marker))),
        markerOrders: markers.map((marker) => Number(marker.getAttribute('data-graph-minimap-order'))),
      }
    }, { goalId: goal.id, firstId: first.id, grandAId: grandA.id, secondId: second.id })
    expect(minimapReport.ancestorBeforeNestedGroup).toBe(true)
    expect(minimapReport.ancestorBeforeDescendantLeaf).toBe(true)
    expect(minimapReport.nestedGroupBeforeLeaf).toBe(true)
    expect(minimapReport.siblingGroupBeforeLeaf).toBe(true)
    expect(minimapReport.selectedLast).toBe(true)
    expect(minimapReport.selectedClass).toBe(true)
    expect(minimapReport.groupFillOpacity).toBeLessThan(1)
    expect(minimapReport.edgesAboveGroups).toBe(true)
    expect(minimapReport.markerOrders).toEqual(minimapReport.markerOrders.map((_, index) => index))
    await settle(page)
    await page.screenshot({ path: resolve(shotDir, '06-minimap-readable-full-1440x900.png'), fullPage: true })
    await page.locator('.dependency-minimap').screenshot({ path: resolve(shotDir, '06-minimap-readable.png') })

    // Nested containment edges: parent band bottom → child top, with no exterior corridor.
    const nestedEdges = await page.evaluate(({ goalId, firstId, secondId, grandAId, edgeIds }) => {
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
      const bandRect = (id: string): Rect => {
        const rect = document.querySelector(`[data-graph-band="${id}"] .dependency-graph-band-fill`)!
        return {
          x: Number(rect.getAttribute('x') ?? 0), y: Number(rect.getAttribute('y') ?? 0),
          width: Number(rect.getAttribute('width')), height: Number(rect.getAttribute('height')),
        }
      }
      const targetRect = (id: string) => rectOf(document.querySelector(`[data-graph-target="${id}"]`)!)
      const groupRect = (id: string) => rectOf(document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!)
      const points = (id: string) => {
        const d = document.querySelector(`[data-edge-id="${id}"]`)!.getAttribute('d')!
        const m = d.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
        if (!m) throw new Error(`Unexpected nested edge path: ${d}`)
        return { start: { x: Number(m[1]), y: Number(m[2]) }, end: { x: Number(m[7]), y: Number(m[8]) } }
      }
      const secondBox = groupRect(secondId)
      const measure = (edgeId: string, parentId: string, childId: string) => {
        const band = bandRect(parentId)
        const child = targetRect(childId)
        const { start, end } = points(edgeId)
        return {
          path: document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('d')!,
          startOnBandBottom: Math.abs(start.y - (band.y + band.height)) < 0.01,
          endOnChildTop: Math.abs(end.y - child.y) < 0.01,
          sharedX: Math.abs(start.x - end.x) < 0.01,
          downward: start.y < end.y,
          withinChildX: start.x >= child.x && start.x <= child.x + child.width,
          beforeSiblingSpan: start.x < secondBox.x,
          markerEnd: document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('marker-end'),
        }
      }
      return {
        goalToFirst: measure(edgeIds.goalToFirst, goalId, firstId),
        firstToGrandA: measure(edgeIds.firstToGrandA, firstId, grandAId),
      }
    }, {
      goalId: goal.id, firstId: first.id, secondId: second.id, grandAId: grandA.id,
      edgeIds: { goalToFirst: goalToFirstEdge.id, firstToGrandA: firstToGrandAEdge.id },
    })
    for (const [name, measurement] of Object.entries(nestedEdges)) {
      expect(measurement.startOnBandBottom, `${name} starts on parent band bottom`).toBe(true)
      expect(measurement.endOnChildTop, `${name} ends on child top`).toBe(true)
      expect(measurement.sharedX, `${name} uses mutual nearest-perimeter x`).toBe(true)
      expect(measurement.downward, `${name} points downward`).toBe(true)
      expect(measurement.withinChildX, `${name} stays inside child span`).toBe(true)
      expect(measurement.beforeSiblingSpan, `${name} does not cross sibling span`).toBe(true)
      expect(measurement.markerEnd).toMatch(/^url\(#dependency-arrow-/)
    }
    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    await capture(page, '07-nested-containment-edges')

    const goalBand = page.locator(`[data-graph-band="${goal.id}"]`)
    const goalBandFill = goalBand.locator('.dependency-graph-band-fill')
    await expect(goalBand).toHaveAttribute('role', 'button')
    await expect(goalBand).toHaveAttribute('tabindex', '0')
    await expect(goalBand).toHaveAttribute('aria-label', /图节点：标题带层级目标/)

    // Band click must use the same cold, clean parent-open path as the old node.
    await goalBandFill.click()
    const card = page.getByRole('complementary', { name: `任务检查器：${goalTitle}` })
    await expect(card).toBeVisible()
    await expect(page.locator('.section-editor')).toHaveCount(0)
    await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
    expect(new URL(page.url()).searchParams.get('action')).not.toBe('details')
    await capture(page, '02-band-click-clean-card')
    await closeInspector(page)

    // Enter retains the explicit details semantics; Arrow nudges the whole band subtree.
    await goalBand.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('complementary', { name: `任务检查器：${goalTitle}` })).toBeVisible()
    await closeInspector(page)
    const keyboardAuto = await worldGeometry(page)
    await goalBand.focus()
    await page.keyboard.press('ArrowRight')
    await settle(page)
    const nudged = await worldGeometry(page)
    expect(nudged.groups[goal.id].x - keyboardAuto.groups[goal.id].x).toBeCloseTo(16, 0)
    for (const id of allIds) {
      expect(nudged.targets[id].x - keyboardAuto.targets[id].x, `${id} band arrow nudge`).toBeCloseTo(16, 0)
    }
    await page.getByRole('button', { name: '重置布局', exact: true }).click()
    await settle(page)
    const auto = await worldGeometry(page)
    expect(auto.stored).toBeNull()

    // Drag the title-band grip; the whole subtree offset persists across reload.
    const scale = Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
    expect(scale).toBeGreaterThan(0)
    const grip = page.locator(`[data-graph-grip="${goal.id}"]`)
    await grip.hover()
    const bounds = await grip.boundingBox()
    expect(bounds).not.toBeNull()
    const dragX = 60
    const dragY = 24
    await page.mouse.down()
    await page.mouse.move(bounds!.x + bounds!.width / 2 + dragX, bounds!.y + bounds!.height / 2 + dragY, { steps: 8 })
    await page.mouse.up()
    await settle(page)
    const dragged = await worldGeometry(page)
    const offset = JSON.parse(dragged.stored ?? 'null')?.[goal.id] as { x: number; y: number } | undefined
    expect(offset, 'band grip drag persists the goal offset').toBeTruthy()
    expect(offset!.x).toBeCloseTo(dragX / scale, 0)
    expect(offset!.y).toBeCloseTo(dragY / scale, 0)
    for (const id of allIds) {
      expect(dragged.targets[id].x - auto.targets[id].x, `${id} subtree x`).toBeCloseTo(offset!.x, 0)
      expect(dragged.targets[id].y - auto.targets[id].y, `${id} subtree y`).toBeCloseTo(offset!.y, 0)
    }
    expect(dragged.groups[goal.id].x - auto.groups[goal.id].x).toBeCloseTo(offset!.x, 0)
    await capture(page, '03-band-drag-persisted')

    await page.reload()
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    const reloaded = await worldGeometry(page)
    for (const id of allIds) {
      expect(reloaded.targets[id].x - auto.targets[id].x, `${id} offset persists`).toBeCloseTo(offset!.x, 0)
      expect(reloaded.targets[id].y - auto.targets[id].y, `${id} offset persists`).toBeCloseTo(offset!.y, 0)
    }
    await capture(page, '04-band-drag-reload')

    // Double-click the band itself resets its own offset; the toolbar clears all.
    await goalBandFill.dblclick()
    await closeInspector(page)
    await settle(page)
    const bandReset = await worldGeometry(page)
    expect(bandReset.stored).toBeNull()
    for (const id of allIds) {
      expect(bandReset.targets[id].x).toBeCloseTo(auto.targets[id].x, 0)
      expect(bandReset.targets[id].y).toBeCloseTo(auto.targets[id].y, 0)
    }
    await page.getByRole('button', { name: '重置布局', exact: true }).click()
    await settle(page)
    await capture(page, '05-band-reset')

    await testInfo.attach('parent-title-band-self-verify', {
      body: JSON.stringify({
        taskIds: { goal: goal.id, first: first.id, second: second.id, grandA: grandA.id, grandB: grandB.id },
        modelGroups: model.groups,
        bandOnly,
        minimapReport,
        nestedEdges,
        nestedEdgeIds: { goalToFirst: goalToFirstEdge.id, firstToGrandA: firstToGrandAEdge.id },
        auto: { groups: auto.groups, targets: auto.targets },
        offset,
        reloaded: { groups: reloaded.groups, targets: reloaded.targets },
        resetStored: bandReset.stored,
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
