import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 并行子任务自动排序在真实应用 + 真实 SQLite 一次性库上的自验。
// 设计：docs/superpowers/specs/2026-12-15-parallel-sibling-auto-order-design.md

const TITLES = { goal: '并行排序目标', a: '步骤 A', b: '步骤 B', c: '步骤 C', fresh: '新步骤' } as const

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

/** goal → a, b, c (parallel, all at the 待验收 gate). */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal, nextAction: `推进${TITLES.goal}` } },
    ...(['a', 'b', 'c'] as const).map((id) => ({
      type: 'task.create' as const,
      input: { id, title: TITLES[id], parentId: 'goal', nextAction: `推进${TITLES[id]}` },
    })),
    ...(['a', 'b', 'c'] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
  ], '并行子任务种子')
}

async function openWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?completed=1')
  await expect(page.locator('.concise-row[data-task-id="goal"]')).toBeVisible()
}

async function rowIds(page: Page): Promise<string[]> {
  return page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-task-id') ?? ''))
}

async function graphY(page: Page, taskId: string): Promise<number> {
  return page.locator(`[data-graph-target="${taskId}"]`).evaluate((element) =>
    Number(element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)?.[2] ?? NaN))
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator('.workspace-list').screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

async function nudgeUp(page: Page, title: string): Promise<void> {
  const grip = page.getByRole('button', { name: `调整清单顺序：${title}` })
  await grip.focus()
  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST' && response.ok())
  await page.keyboard.press('ArrowUp')
  await saved
}

test.describe('parallel sibling auto-order', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('a completed parallel step sinks below its siblings in list and graph', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    expect(await rowIds(page)).toEqual(['goal', 'a', 'b', 'c'])

    await apiCommand(request, [{ type: 'task.complete', taskId: 'b' }], '完成步骤 B')
    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="b"]')).toBeVisible()

    expect(await rowIds(page)).toEqual(['goal', 'a', 'c', 'b'])
    expect(await graphY(page, 'b'), '步骤 B 的行在步骤 C 下面').toBeGreaterThan(await graphY(page, 'c'))
    await expect(page.locator('.concise-row[data-task-id="b"]')).toHaveClass(/is-closed/)
    await shot(page, testInfo, 'parallel-sibling-1-completed-sunk.png')

    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="b"]')).toBeVisible()
    expect(await rowIds(page), '刷新后顺序不变').toEqual(['goal', 'a', 'c', 'b'])
    expect(errors).toEqual([])
  })

  test('a new step lands above the completed one', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await apiCommand(request, [{ type: 'task.complete', taskId: 'b' }], '完成步骤 B')
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'fresh', title: TITLES.fresh, parentId: 'goal', nextAction: '推进新步骤' } },
    ], '新建步骤')
    await openWorkspace(page)

    expect(await rowIds(page)).toEqual(['goal', 'a', 'c', 'fresh', 'b'])
    await shot(page, testInfo, 'parallel-sibling-2-new-above-done.png')
    expect(errors).toEqual([])
  })

  test('a manual move is kept through later completions and creations', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await apiCommand(request, [{ type: 'task.complete', taskId: 'b' }], '完成步骤 B')
    await openWorkspace(page)
    expect(await rowIds(page)).toEqual(['goal', 'a', 'c', 'b'])

    // The user moves the completed step back to the top with the grip.
    await nudgeUp(page, TITLES.b)
    await nudgeUp(page, TITLES.b)
    await expect.poll(async () => (await rowIds(page)).join(',')).toBe('goal,b,a,c')
    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="b"]')).toBeVisible()
    expect(await rowIds(page), '手动顺序刷新后仍在').toEqual(['goal', 'b', 'a', 'c'])

    await apiCommand(request, [
      { type: 'task.create', input: { id: 'fresh', title: TITLES.fresh, parentId: 'goal', nextAction: '推进新步骤' } },
    ], '新建步骤')
    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="fresh"]')).toBeVisible()
    expect(await rowIds(page), '新建不重排手动顺序').toEqual(['goal', 'b', 'a', 'c', 'fresh'])

    await apiCommand(request, [{ type: 'task.complete', taskId: 'c' }], '完成步骤 C')
    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="c"]')).toBeVisible()
    expect(await rowIds(page), '完成只动刚完成的那一个').toEqual(['goal', 'b', 'a', 'fresh', 'c'])
    await shot(page, testInfo, 'parallel-sibling-3-manual-kept.png')
    expect(errors).toEqual([])
  })

  test('undo brings the completed step back to its place', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)

    // Complete 步骤 B through the real card, so the app owns the undo target.
    await page.goto('/?completed=1&selected=b&inspector=1')
    const card = page.getByRole('complementary', { name: `任务检查器：${TITLES.b}` })
    await expect(card).toBeVisible()
    await card.locator('.task-card-stage-chip').click()
    await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()
    const saved = page.waitForResponse((response) =>
      response.url().endsWith('/api/commands') && response.request().method() === 'POST' && response.ok())
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await saved
    await expect.poll(async () => (await rowIds(page)).join(',')).toBe('goal,a,c,b')

    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(card).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(page.locator('.undo-feedback')).toBeVisible()
    await expect.poll(async () => (await rowIds(page)).join(',')).toBe('goal,a,b,c')
    await expect(page.locator('.concise-row[data-task-id="b"]')).not.toHaveClass(/is-closed/)
    await shot(page, testInfo, 'parallel-sibling-4-undone.png')
    expect(errors).toEqual([])
  })
})
