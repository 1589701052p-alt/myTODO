import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 甘特图按层级分图：默认一级，按钮切换，只画同级任务和它们之间的依赖。
// 设计：docs/superpowers/specs/2026-12-17-progress-dates-gantt-levels-design.md

const TITLES = {
  r1: '根任务一', r2: '根任务二', c1: '二级甲', c2: '二级乙', g1: '三级任务',
} as const

const mockupDir = resolve('.superpowers/mockups')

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

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.screenshot({ path })
  mkdirSync(mockupDir, { recursive: true })
  copyFileSync(path, resolve(mockupDir, name))
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

/** r1、r2（一级）；c1、c2（r1 的子任务，二级）；g1（c1 的子任务，三级）。依赖：r1→c1 跨级，c1→c2 同级。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'r1', title: TITLES.r1, plannedStart: '2026-11-01', plannedEnd: '2026-11-03' } },
    { type: 'task.create', input: { id: 'r2', title: TITLES.r2, plannedStart: '2026-11-10', plannedEnd: '2026-11-12' } },
    { type: 'task.create', input: { id: 'c1', title: TITLES.c1, parentId: 'r1', plannedStart: '2026-11-01', plannedEnd: '2026-11-02' } },
    { type: 'task.create', input: { id: 'c2', title: TITLES.c2, parentId: 'r1', plannedStart: '2026-11-03', plannedEnd: '2026-11-04' } },
    { type: 'task.create', input: { id: 'g1', title: TITLES.g1, parentId: 'c1', plannedStart: '2026-11-01', plannedEnd: '2026-11-01' } },
    { type: 'dependency.add', predecessorId: 'r1', successorId: 'c1', source: 'human-report' },
    { type: 'dependency.add', predecessorId: 'c1', successorId: 'c2', source: 'human-report' },
  ], '甘特分级种子')
}

async function rowLabels(list: Locator): Promise<Array<string | null>> {
  await expect(list.getByRole('listitem').first()).toBeVisible()
  return list.getByRole('listitem').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))
}

test.describe('Gantt chart split by level', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[gantt-levels] 默认一级，按钮切换，跨级依赖不画', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/?view=gantt')

    const levels = page.getByRole('group', { name: '任务层级' })
    const list = page.getByRole('list', { name: '甘特任务列表' })
    await expect(levels.getByRole('button')).toHaveText(['一级', '二级', '三级'])
    await expect(levels.getByRole('button', { name: '一级' })).toHaveAttribute('aria-pressed', 'true')
    expect(await rowLabels(list)).toEqual([`甘特任务：${TITLES.r1}`, `甘特任务：${TITLES.r2}`])
    // r1 → c1 crosses levels: level one draws no dependency line at all.
    await expect(page.locator('[data-dependency-id]')).toHaveCount(0)
    await shot(page, testInfo, 'gantt-levels-1-level-one.png')

    await levels.getByRole('button', { name: '二级' }).click()
    await expect(levels.getByRole('button', { name: '二级' })).toHaveAttribute('aria-pressed', 'true')
    await expect(levels.getByRole('button', { name: '一级' })).toHaveAttribute('aria-pressed', 'false')
    expect(await rowLabels(list)).toEqual([`甘特任务：${TITLES.c1}`, `甘特任务：${TITLES.c2}`])
    // Only the same-level c1 → c2 link is drawn.
    await expect(page.locator('[data-dependency-id]')).toHaveCount(1)
    await shot(page, testInfo, 'gantt-levels-2-level-two.png')

    await levels.getByRole('button', { name: '三级' }).click()
    expect(await rowLabels(list)).toEqual([`甘特任务：${TITLES.g1}`])
    await expect(page.locator('[data-dependency-id]')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('[gantt-levels] 已结束的任务不出现在甘特图里', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await apiCommand(request, [
      { type: 'task.stage.change', taskId: 'r2', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
      { type: 'task.complete', taskId: 'r2' },
    ], '完成根任务二')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/?view=gantt')

    const levels = page.getByRole('group', { name: '任务层级' })
    const list = page.getByRole('list', { name: '甘特任务列表' })
    await expect(levels.getByRole('button')).toHaveText(['一级', '二级', '三级'])
    expect(await rowLabels(list)).toEqual([`甘特任务：${TITLES.r1}`])
    expect(errors).toEqual([])
  })
})
