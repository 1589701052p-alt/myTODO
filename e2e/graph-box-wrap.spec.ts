import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 父任务的大框贴合子任务：第二行的子任务拖到第一行后，框跟着收成一行。
// 设计：docs/superpowers/specs/2026-12-26-graph-relation-pick-design.md

const mockupDir = resolve('.superpowers/mockups')
/** Root box insets (graphGroupInsets): the box hugs its children with these. */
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

function contains(outer: Box, inner: Box, tolerance = 0.5): boolean {
  return inner.x >= outer.x - tolerance && inner.y >= outer.y - tolerance
    && inner.x + inner.width <= outer.x + outer.width + tolerance
    && inner.y + inner.height <= outer.y + outer.height + tolerance
}

test.describe('a parent box follows its children', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[graph-box] 第二行的子任务拖到第一行：父框跟着收，仍包住所有子任务', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // goal → child-a (own box with grand-a) and child-b (leaf): two rows under the goal.
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'goal', title: '两行父任务' } },
      { type: 'task.create', input: { id: 'child-a', title: '第一行的子任务', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'grand-a', title: '第一行子任务的步骤', parentId: 'child-a' } },
      { type: 'task.create', input: { id: 'child-b', title: '第二行的子任务', parentId: 'goal' } },
    ], '父框贴合种子')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const goalBox = page.locator('[data-group-id="goal"] > rect')
    await expect(goalBox).toBeVisible()
    const childABox = page.locator('[data-graph-band="child-a"] .dependency-graph-band-box')
    const grandA = page.locator('[data-graph-node="grand-a"] > rect')
    const childB = page.locator('[data-graph-node="child-b"] > rect')
    const scaleBefore = await scaleOf(page)
    const before = await box(goalBox)
    mkdirSync(mockupDir, { recursive: true })
    await page.locator('.workspace-graph').screenshot({ path: resolve(mockupDir, 'graph-box-wrap-before.png') })

    // Drag the second-row child by its grip up beside the first row's box.
    const grip = await box(page.locator('[data-graph-grip="child-b"]'))
    const startX = grip.x + grip.width / 2
    const startY = grip.y + grip.height / 2
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX + 260 * scaleBefore, startY - 158 * scaleBefore, { steps: 12 })
    await page.mouse.up()

    const scale = await scaleOf(page)
    const after = await box(goalBox)
    const firstRow = await box(childABox)
    const moved = await box(childB)
    await page.locator('.workspace-graph').screenshot({ path: resolve(mockupDir, 'graph-box-wrap-shrunk.png') })
    await testInfo.attach('graph-box-wrap-shrunk', { path: resolve(mockupDir, 'graph-box-wrap-shrunk.png'), contentType: 'image/png' })

    // The box closes up to one row.
    expect(after.height, 'the box is shorter than before').toBeLessThan(before.height - 50 * scale)
    // Its bottom edge sits on the lowest child; its right edge follows the moved child.
    const lowestChildBottom = Math.max(firstRow.y + firstRow.height, moved.y + moved.height)
    expect(Math.abs(after.y + after.height - lowestChildBottom - ROOT_INSET * scale)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(after.x + after.width - (moved.x + moved.width) - ROOT_INSET * scale)).toBeLessThanOrEqual(1.5)
    // It still wraps every child.
    expect(contains(after, firstRow), 'goal box wraps the first-row box').toBe(true)
    expect(contains(after, await box(grandA)), 'goal box wraps the step inside it').toBe(true)
    expect(contains(after, moved), 'goal box wraps the moved child').toBe(true)
    expect(errors).toEqual([])
  })
})
