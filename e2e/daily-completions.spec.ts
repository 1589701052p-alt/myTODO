import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 每日完成情况在真实应用 + 真实 SQLite 一次性库上的自验。
// 设计：docs/superpowers/specs/2026-12-15-daily-completions-design.md

const TITLES = {
  goal: '每日示例目标', a: '步骤 A', b: '步骤 B', a1: '子步骤 A1',
  parent: '已完成上级', child: '上级的子任务',
} as const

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

/** goal → a（已完成）→ a1（已完成）、goal → b（进行中）。完成 a1 让 a 自动进入待验收。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal, nextAction: `推进${TITLES.goal}` } },
    { type: 'task.create', input: { id: 'a', title: TITLES.a, parentId: 'goal', nextAction: `推进${TITLES.a}` } },
    { type: 'task.create', input: { id: 'b', title: TITLES.b, parentId: 'goal', nextAction: `推进${TITLES.b}` } },
    { type: 'task.create', input: { id: 'a1', title: TITLES.a1, parentId: 'a', nextAction: `推进${TITLES.a1}` } },
    { type: 'task.stage.change', taskId: 'a1', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: 'a1' },
  ], '每日完成情况种子')
  await apiCommand(request, [{ type: 'task.complete', taskId: 'a' }], '完成步骤 A')
}

/** parent（已完成）→ child（已完成）。 */
async function seedParent(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'parent', title: TITLES.parent, nextAction: `推进${TITLES.parent}` } },
    { type: 'task.create', input: { id: 'child', title: TITLES.child, parentId: 'parent', nextAction: `推进${TITLES.child}` } },
    { type: 'task.stage.change', taskId: 'child', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: 'child' },
  ], '每日完成情况上级种子')
  await apiCommand(request, [{ type: 'task.complete', taskId: 'parent' }], '完成上级')
}

async function openDaily(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '每日完成情况' }).click()
  await expect(page.getByRole('region', { name: '每日完成情况内容' })).toBeVisible()
  await expect(page.locator('.daily-day').first()).toBeVisible()
}

function row(page: Page, title: string) {
  return page.locator('.daily-task')
    .filter({ has: page.locator('.daily-task-title', { hasText: new RegExp(`^${title}$`) }) })
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator('.daily-panel').screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test.describe('daily completions', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[daily-completions] the third tab lists today\'s completions by level with indented tasks', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')

    const navLabels = await page.getByRole('navigation', { name: '主导航' }).getByRole('button').allTextContents()
    expect(navLabels).toEqual(['任务工作台', '甘特图', '每日完成情况', '修改历史', '归档'])
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '每日完成情况' }).click()
    const panel = page.getByRole('region', { name: '每日完成情况内容' })
    await expect(panel).toBeVisible()

    const today = page.locator('.daily-day')
    await expect(today).toHaveCount(1)
    await expect(today.locator('.daily-day-count strong')).toHaveText('2')
    await expect(today.locator('.daily-levels li')).toHaveText(['二级 1', '三级 1'])
    await expect(today.locator('.daily-split')).toHaveAttribute('aria-label', '二级 1 个，三级 1 个')
    await expect(row(page, TITLES.a).locator('.daily-task-level')).toHaveText('二级')
    await expect(row(page, TITLES.a).locator('.daily-task-path')).toHaveText(TITLES.goal)
    await expect(row(page, TITLES.a1).locator('.daily-task-level')).toHaveText('三级')
    await expect(row(page, TITLES.a1).locator('.daily-task-path')).toHaveText(`${TITLES.goal} › ${TITLES.a}`)
    // One 24px step per level, on top of the 8px row padding.
    await expect(row(page, TITLES.a)).toHaveCSS('padding-left', '32px')
    await expect(row(page, TITLES.a1)).toHaveCSS('padding-left', '56px')
    await expect(today.locator('.daily-today')).toHaveText('今天')

    const summary = panel.locator('.daily-summary')
    await expect(summary.locator('.daily-hero strong')).toHaveText('2')
    await expect(summary.locator('.daily-levels li')).toHaveText(['二级 1', '三级 1'])
    await expect(summary.locator('.daily-trend-col')).toHaveCount(14)
    await expect(summary.locator('.daily-trend-col.is-today')).toHaveCount(1)
    await shot(page, testInfo, 'daily-1-today-by-level.png')
    expect(errors).toEqual([])
  })

  test('[daily-completions] a reopened task leaves the daily list', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openDaily(page)
    await expect(page.locator('.daily-task')).toHaveCount(2)

    await apiCommand(request, [{ type: 'task.reopen', taskId: 'a' }], '重开步骤 A')
    await page.reload()
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '每日完成情况' }).click()

    await expect(page.locator('.daily-task')).toHaveCount(1)
    await expect(page.locator('.daily-task .daily-task-title')).toHaveText(TITLES.a1)
    await expect(page.locator('.daily-day-count strong')).toHaveText('1')
    await expect(page.locator('.daily-day .daily-levels li')).toHaveText(['三级 1'])
    await shot(page, testInfo, 'daily-2-after-reopen.png')
    expect(errors).toEqual([])
  })

  test('[daily-completions] a completed parent is listed above its completed child', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seedParent(request)
    await openDaily(page)

    const titles = await page.locator('.daily-task .daily-task-title').allTextContents()
    expect(titles).toEqual([TITLES.parent, TITLES.child])
    await expect(page.locator('.daily-day .daily-levels li')).toHaveText(['一级 1', '二级 1'])
    await expect(row(page, TITLES.parent)).toHaveCSS('padding-left', '8px')
    await expect(row(page, TITLES.child)).toHaveCSS('padding-left', '32px')
    await shot(page, testInfo, 'daily-3-parent-above-child.png')
    expect(errors).toEqual([])
  })

  test('[daily-completions] clicking a task opens its card in the workspace', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openDaily(page)

    await row(page, TITLES.a).click()

    await expect(page.getByRole('complementary', { name: `任务检查器：${TITLES.a}` })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('view')).not.toBe('daily')
    expect(errors).toEqual([])
  })
})
