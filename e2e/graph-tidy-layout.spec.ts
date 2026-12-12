import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// Mandatory real-app self-verify for the tidy-layout wave, on the DISPOSABLE
// e2e SQLite database (never data/workbench.db). Screenshots land in this SDD
// folder's shots/ directory and are referenced from task-1-report.md.

const shotDir = resolve('.superpowers/sdd/2026-12-07-graph-tidy-layout/shots')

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

/** Guided 按顺序执行 create: one goal with three canonical sibling steps. */
async function createGoalWithSiblings(page: Page, goalTitle: string, stepTitles: string[]): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(goalTitle)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(stepTitles[0])
  for (let index = 1; index < stepTitles.length; index += 1) {
    await dialog.getByRole('button', { name: '添加一步', exact: true }).click()
    await dialog.getByLabel(`第 ${index + 1} 步内容`).fill(stepTitles[index])
  }
  await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

interface WorldRect { x: number; y: number; width: number; height: number }

/** Read SVG world-space geometry through the real DOM (not the view-model). */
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
    const nodes: Record<string, ReturnType<typeof rectOf>> = {}
    for (const element of document.querySelectorAll('[data-graph-target]')) {
      nodes[element.getAttribute('data-graph-target')!] = rectOf(element)
    }
    const groups: Record<string, ReturnType<typeof rectOf>> = {}
    for (const element of document.querySelectorAll('.dependency-graph-group[data-group-id]')) {
      groups[element.getAttribute('data-group-id')!] = rectOf(element)
    }
    const stored = window.localStorage.getItem('local-workbench.graph.pos')
    return { nodes, groups, stored }
  })
}

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()))
  }))
}

test.describe('graph tidy layout real-app self-verify', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('siblings side by side, nearest anchors, drag+reload persist, dblclick/重置布局 reset', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '并排兄弟验收目标'
    const stepTitles = ['第一步：准备材料', '第二步：执行联调', '第三步：核对验收']
    await createGoalWithSiblings(page, goalTitle, stepTitles)
    const current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const steps = stepTitles.map((title) => taskByTitle(current, title))
    const sequence = current.dependencies.find((candidate) =>
      candidate.predecessorId === steps[0].id && candidate.successorId === steps[1].id)
    expect(sequence, 'guided 按顺序执行 must join the first two siblings').toBeTruthy()

    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await expect(page.locator('[data-graph-target]')).toHaveCount(4)
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    await page.screenshot({ path: resolve(shotDir, 'siblings-side-by-side-1440x900.png'), fullPage: true })
    await page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, 'nearest-anchors-graph.png') })

    const auto = await worldGeometry(page)
    const ids = { goal: goal.id, steps: steps.map((step) => step.id) }
    const stepRects = ids.steps.map((id) => auto.nodes[id])
    const siblingYs = stepRects.map((rect: WorldRect) => rect.y)
    const siblingXs = stepRects.map((rect: WorldRect) => rect.x)
    const spanCenter = (Math.min(...stepRects.map((r: WorldRect) => r.x))
      + Math.max(...stepRects.map((r: WorldRect) => r.x + r.width))) / 2
    const rootBox = auto.groups[ids.goal]
    expect(new Set(siblingYs).size, 'siblings share one level').toBe(1)
    expect(siblingXs).toEqual([...siblingXs].sort((a, b) => a - b))
    expect(auto.nodes[ids.goal].y).toBeLessThan(siblingYs[0])
    expect(rootBox.x + rootBox.width / 2).toBeCloseTo(spanCenter, 1)

    // Fix-wave real-app proof: elementFromPoint at every grip center resolves to
    // the grip's dedicated hit rect, with a zoom-stable >=16px target.
    const gripHits = await page.evaluate(() => [...document.querySelectorAll('[data-graph-grip]')].map((grip) => {
      const b = grip.getBoundingClientRect()
      const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
      return {
        id: grip.getAttribute('data-graph-grip')!,
        width: b.width, height: b.height,
        topClass: el?.getAttribute('class') ?? null,
        topGrip: el?.closest('[data-graph-grip]')?.getAttribute('data-graph-grip') ?? null,
      }
    }))
    for (const hit of gripHits) {
      expect(hit.topGrip, `${hit.id}: elementFromPoint wins`).toBe(hit.id)
      expect(hit.topClass, `${hit.id}: dedicated hit rect`).toBe('dependency-graph-grip-hit')
      expect(hit.width).toBeGreaterThanOrEqual(16)
      expect(hit.height).toBeGreaterThanOrEqual(16)
    }

    // L3 nearest-anchor DOM proof on the real sequence edge.
    const anchors = await page.evaluate(({ edgeId, fromId, toId }) => {
      interface Point { x: number; y: number }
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
      const nodeRect = (id: string) => rectOf(document.querySelector(`[data-graph-target="${id}"]`)!)
      const closestPerimeter = (r: ReturnType<typeof rectOf>, p: Point): Point => {
        const right = r.x + r.width, bottom = r.y + r.height
        const cx = Math.min(right, Math.max(r.x, p.x)), cy = Math.min(bottom, Math.max(r.y, p.y))
        if (p.x < r.x || p.x > right || p.y < r.y || p.y > bottom) return { x: cx, y: cy }
        const d = [p.x - r.x, right - p.x, p.y - r.y, bottom - p.y]
        const nearest = Math.min(...d)
        if (nearest === d[0]) return { x: r.x, y: p.y }
        if (nearest === d[1]) return { x: right, y: p.y }
        if (nearest === d[2]) return { x: p.x, y: r.y }
        return { x: p.x, y: bottom }
      }
      const d = document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('d')!
      const m = d.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
      if (!m) throw new Error(`Unexpected edge path: ${d}`)
      const start = { x: Number(m[1]), y: Number(m[2]) } as Point
      const c2 = { x: Number(m[5]), y: Number(m[6]) } as Point
      const end = { x: Number(m[7]), y: Number(m[8]) } as Point
      const from = nodeRect(fromId), to = nodeRect(toId)
      const closestStart = closestPerimeter(from, end)
      const closestEnd = closestPerimeter(to, start)
      const tangent = { x: end.x - c2.x, y: end.y - c2.y }
      const inward = { x: to.x + to.width / 2 - end.x, y: to.y + to.height / 2 - end.y }
      return {
        path: d,
        startIsClosest: Math.abs(start.x - closestStart.x) < 0.01 && Math.abs(start.y - closestStart.y) < 0.01,
        endIsClosest: Math.abs(end.x - closestEnd.x) < 0.01 && Math.abs(end.y - closestEnd.y) < 0.01,
        sharedY: Math.abs(start.y - end.y) < 0.01,
        tangentIntoTarget: tangent.x * inward.x + tangent.y * inward.y > 0,
        dashedRelated: document.querySelector('[data-edge-id]')?.getAttribute('stroke-dasharray') ?? null,
      }
    }, { edgeId: sequence!.id, fromId: ids.steps[0], toId: ids.steps[1] })
    expect(anchors.startIsClosest, `start nearest perimeter point: ${anchors.path}`).toBe(true)
    expect(anchors.endIsClosest, `end nearest perimeter point: ${anchors.path}`).toBe(true)
    expect(anchors.sharedY).toBe(true)
    expect(anchors.tangentIntoTarget).toBe(true)

    // L4: keep the fitted view (all content visible). Convert the client drag
    // delta to world coordinates with the live scale rather than forcing a 1:1
    // view that clips the right-hand boxes off the viewport.
    const scale = Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
    expect(scale).toBeGreaterThan(0)
    const grip = page.locator(`[data-graph-grip="${ids.goal}"]`)
    await expect(grip).toHaveAttribute('tabindex', '0')
    await grip.hover()
    const bounds = await grip.boundingBox()
    expect(bounds).not.toBeNull()
    const dragClientX = 60
    const dragClientY = 24
    await page.mouse.down()
    await page.mouse.move(bounds!.x + bounds!.width / 2 + dragClientX, bounds!.y + bounds!.height / 2 + dragClientY, { steps: 8 })
    await page.mouse.up()
    await settle(page)
    const dragged = await worldGeometry(page)
    const allIds = [ids.goal, ...ids.steps]
    const goalOffset = JSON.parse(dragged.stored ?? 'null')?.[ids.goal] as { x: number; y: number } | undefined
    expect(goalOffset, 'pointer drag must persist an offset for the dragged box').toBeTruthy()
    expect(goalOffset!.x).toBeCloseTo(dragClientX / scale, 0)
    expect(goalOffset!.y).toBeCloseTo(dragClientY / scale, 0)
    const deltas = allIds.map((id) => ({
      id,
      dx: dragged.nodes[id].x - auto.nodes[id].x,
      dy: dragged.nodes[id].y - auto.nodes[id].y,
    }))
    for (const delta of deltas) {
      expect(delta.dx, `${delta.id} subtree moved rigidly in x`).toBeCloseTo(goalOffset!.x, 0)
      expect(delta.dy, `${delta.id} subtree moved rigidly in y`).toBeCloseTo(goalOffset!.y, 0)
    }
    expect(dragged.groups[ids.goal].x - rootBox.x).toBeCloseTo(goalOffset!.x, 0)
    await page.screenshot({ path: resolve(shotDir, 'drag-subtree-1440x900.png'), fullPage: true })

    // Reload: the manual offset is restored from localStorage.
    await page.reload()
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    const reloaded = await worldGeometry(page)
    for (const id of allIds) {
      expect(reloaded.nodes[id].x - auto.nodes[id].x, `${id} offset persists across reload`).toBeCloseTo(goalOffset!.x, 0)
      expect(reloaded.nodes[id].y - auto.nodes[id].y, `${id} offset persists across reload`).toBeCloseTo(goalOffset!.y, 0)
    }
    await page.screenshot({ path: resolve(shotDir, 'drag-persist-reload-1440x900.png'), fullPage: true })

    // Toolbar 重置布局 clears ALL offsets.
    await page.getByRole('button', { name: '重置布局', exact: true }).click()
    await settle(page)
    const resetAll = await worldGeometry(page)
    for (const id of allIds) {
      expect(resetAll.nodes[id].x).toBeCloseTo(auto.nodes[id].x, 0)
      expect(resetAll.nodes[id].y).toBeCloseTo(auto.nodes[id].y, 0)
    }
    expect(resetAll.stored).toBeNull()

    // Grip keyboard nudge: Arrow 16, Shift 48.
    const stepGrip = page.locator(`[data-graph-grip="${ids.steps[0]}"]`)
    await stepGrip.focus()
    await page.keyboard.press('ArrowRight')
    await settle(page)
    const nudged16 = await worldGeometry(page)
    expect(nudged16.nodes[ids.steps[0]].x - auto.nodes[ids.steps[0]].x).toBeCloseTo(16, 0)
    await page.keyboard.press('Shift+ArrowRight')
    await settle(page)
    const nudged64 = await worldGeometry(page)
    expect(nudged64.nodes[ids.steps[0]].x - auto.nodes[ids.steps[0]].x).toBeCloseTo(64, 0)

    // Double-click a NODE resets just its own offset (original L4 behavior).
    await page.locator(`[data-graph-target="${ids.steps[0]}"]`).dblclick()
    await settle(page)
    const dblReset = await worldGeometry(page)
    expect(dblReset.nodes[ids.steps[0]].x).toBeCloseTo(auto.nodes[ids.steps[0]].x, 0)

    // Fix-wave: double-click the GRIP itself (Playwright actionability-checked)
    // must also reset, proving grip hit-testing wins in its own area.
    const step2Grip = page.locator(`[data-graph-grip="${ids.steps[1]}"]`)
    await step2Grip.focus()
    await page.keyboard.press('ArrowRight')
    await settle(page)
    expect((await worldGeometry(page)).nodes[ids.steps[1]].x - auto.nodes[ids.steps[1]].x).toBeCloseTo(16, 0)
    await step2Grip.dblclick()
    await settle(page)
    expect((await worldGeometry(page)).nodes[ids.steps[1]].x).toBeCloseTo(auto.nodes[ids.steps[1]].x, 0)

    await page.getByRole('button', { name: '重置布局', exact: true }).click()
    await settle(page)
    await page.screenshot({ path: resolve(shotDir, 'reset-layout-restored-1440x900.png'), fullPage: true })

    await testInfo.attach('tidy-layout-self-verify', {
      body: JSON.stringify({
        taskIds: ids, sequenceEdgeId: sequence!.id,
        siblingYs, siblingXs, spanCenter, parentBoxCenterX: rootBox.x + rootBox.width / 2,
        anchors, gripHits, deltas, persistedOffset: JSON.parse(dragged.stored ?? 'null'),
        reloaded: allIds.map((id) => ({ id, x: reloaded.nodes[id].x, y: reloaded.nodes[id].y })),
        nudged16X: nudged16.nodes[ids.steps[0]].x, nudged64X: nudged64.nodes[ids.steps[0]].x,
        dblResetX: dblReset.nodes[ids.steps[0]].x, pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
