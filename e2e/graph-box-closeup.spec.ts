import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 拖动之后，没被手动拖过的框自动贴到上方最近的框下面，保持固定间隔（父框内 24，顶层 44）。
// 设计：docs/superpowers/specs/2026-12-28-graph-box-closeup-design.md

const mockupDir = resolve('.superpowers/mockups')
/** Fixed vertical gaps between stacked rows (graphStackGap). */
const ROW_GAP = 24
const CLUSTER_GAP = 44
/** Root box bottom inset (graphGroupInsets). */
const ROOT_INSET = 14

interface Box { x: number; y: number; width: number; height: number }

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string): Promise<void> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox()
  if (!value) throw new Error(`Missing box: ${locator}`)
  return value
}

async function scaleOf(page: Page): Promise<number> {
  return Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
}

/** Drag a task by its grip by (dx, dy) model units. */
async function dragGrip(page: Page, taskId: string, dx: number, dy: number): Promise<void> {
  const scale = await scaleOf(page)
  const grip = await box(page.locator(`[data-graph-grip="${taskId}"]`))
  const startX = grip.x + grip.width / 2
  const startY = grip.y + grip.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + dx * scale, startY + dy * scale, { steps: 12 })
  await page.mouse.up()
}

function near(actual: number, expected: number): boolean {
  return Math.abs(actual - expected) <= 1.5
}

test.describe('auto boxes keep the fixed gap to the box above', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[graph-closeup] 第二行拖到第一行：腾出的空位被回收，下面的框贴到固定间隔', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // goal → child-a (own box with grand-a), child-b, child-c: three rows; below → below-step.
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'goal', title: '三行父任务' } },
      { type: 'task.create', input: { id: 'child-a', title: '第一行的子任务', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'grand-a', title: '第一行子任务的步骤', parentId: 'child-a' } },
      { type: 'task.create', input: { id: 'child-b', title: '第二行的子任务', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'child-c', title: '第三行的子任务', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'below', title: '下面的另一个父任务' } },
      { type: 'task.create', input: { id: 'below-step', title: '下面父任务的步骤', parentId: 'below' } },
    ], '空位回收种子')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const goalBox = page.locator('[data-group-id="goal"] > rect')
    await expect(goalBox).toBeVisible()
    mkdirSync(mockupDir, { recursive: true })

    const childABox = await box(page.locator('[data-graph-band="child-a"] .dependency-graph-band-box'))
    const childB = await box(page.locator('[data-graph-node="child-b"] > rect'))
    // dragGrip takes model units; the boxes were measured in screen pixels.
    await dragGrip(page, 'child-b', 260, (childABox.y - childB.y) / await scaleOf(page))

    const scale = await scaleOf(page)
    const goal = await box(goalBox)
    const firstRow = await box(page.locator('[data-graph-band="child-a"] .dependency-graph-band-box'))
    const movedB = await box(page.locator('[data-graph-node="child-b"] > rect'))
    const childC = await box(page.locator('[data-graph-node="child-c"] > rect'))
    const below = await box(page.locator('[data-group-id="below"] > rect'))
    await page.locator('.workspace-graph').screenshot({ path: resolve(mockupDir, 'graph-closeup-after.png') })

    // The freed second row is gone: the third row sits one gap under the first.
    const rowBottom = Math.max(firstRow.y + firstRow.height, movedB.y + movedB.height)
    expect(near(childC.y, rowBottom + ROW_GAP * scale), 'third row sits one row gap under the first row').toBe(true)
    // The parent box hugs it; the cluster below keeps the cluster gap.
    expect(near(goal.y + goal.height, childC.y + childC.height + ROOT_INSET * scale), 'parent box hugs the third row').toBe(true)
    expect(near(below.y, goal.y + goal.height + CLUSTER_GAP * scale), 'the cluster below keeps the cluster gap').toBe(true)
    expect(errors).toEqual([])
  })

  test('[graph-closeup] 一行的子任务往下拖：下面的父任务保持间隔 44', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // goal → left (own box with left-step) → right in one row; below → below-step.
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'goal', title: '一行父任务' } },
      { type: 'task.create', input: { id: 'left', title: '左边的子任务', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'left-step', title: '左边子任务的步骤', parentId: 'left' } },
      { type: 'task.create', input: { id: 'right', title: '右边的子任务', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'below', title: '下面的另一个父任务' } },
      { type: 'task.create', input: { id: 'below-step', title: '下面父任务的步骤', parentId: 'below' } },
      { type: 'dependency.add', predecessorId: 'left', successorId: 'right', kind: 'finish-to-start', source: 'human-report' },
    ], '框变高种子')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const goalBox = page.locator('[data-group-id="goal"] > rect')
    await expect(goalBox).toBeVisible()
    const before = await box(goalBox)

    await dragGrip(page, 'right', 0, 120)

    const scale = await scaleOf(page)
    const goal = await box(goalBox)
    const below = await box(page.locator('[data-group-id="below"] > rect'))
    expect(goal.height, 'the drag really made the box taller').toBeGreaterThan(before.height + 20 * scale)
    expect(near(below.y, goal.y + goal.height + CLUSTER_GAP * scale), 'the cluster below keeps the cluster gap').toBe(true)
    expect(errors).toEqual([])
  })
})
