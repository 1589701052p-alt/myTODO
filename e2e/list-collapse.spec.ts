import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 右侧清单分级折叠（方案 A）在真实应用 + 真实 SQLite 一次性库上的自验。
// 设计：docs/superpowers/specs/2026-12-15-list-collapse-design.md

const ALL = ['goal', 'sub', 'step-1', 'step-2', 'other']

async function seed(request: APIRequestContext): Promise<void> {
  const create = (id: string, title: string, parentId: string | null = null) =>
    ({ type: 'task.create', input: { id, title, parentId, nextAction: `推进${title}` } })
  const response = await request.post('/api/commands', {
    data: {
      expectedRevision: 0,
      reason: '清单折叠验收',
      operations: [
        create('goal', '折叠目标'),
        create('sub', '子目标', 'goal'),
        create('step-1', '步骤一', 'sub'),
        create('step-2', '步骤二', 'goal'),
        create('other', '别的任务'),
      ],
    },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

async function openWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?completed=1')
  await expect(page.getByRole('region', { name: '简洁清单' })).toBeVisible()
  await expect(page.locator('.concise-row[data-task-id="goal"]')).toBeVisible()
}

async function rowIds(page: Page): Promise<string[]> {
  return page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-task-id') ?? ''))
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator('.workspace-list').screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test.describe('concise list collapse', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('collapses a goal, remembers it across a reload and expands it again', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    expect(await rowIds(page), '首次默认全部展开').toEqual(ALL)

    await page.getByRole('button', { name: '收起下级：折叠目标' }).click()
    expect(await rowIds(page)).toEqual(['goal', 'other'])
    await expect(page.getByRole('button', { name: '展开下级：折叠目标（已收起 3 项）' })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('.concise-row[data-task-id="goal"] .concise-fold-count')).toHaveText('3')
    await shot(page, testInfo, 'list-collapse-1-goal-collapsed.png')

    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="goal"]')).toBeVisible()
    expect(await rowIds(page), '刷新后折叠状态还在').toEqual(['goal', 'other'])

    await page.getByRole('button', { name: '展开下级：折叠目标（已收起 3 项）' }).click()
    expect(await rowIds(page)).toEqual(ALL)
    await shot(page, testInfo, 'list-collapse-2-goal-expanded.png')
    expect(errors).toEqual([])
  })

  test('reveals a hidden step when its node is clicked in the graph', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await page.getByRole('button', { name: '收起下级：折叠目标' }).click()
    expect(await rowIds(page)).toEqual(['goal', 'other'])

    await page.getByRole('button', { name: /^图节点：步骤一/ }).click()
    const row = page.locator('.concise-row[data-task-id="step-1"]')
    await expect(row).toBeVisible()
    await expect(row).toHaveClass(/is-selected/)
    expect(await rowIds(page)).toEqual(ALL)
    await shot(page, testInfo, 'list-collapse-3-revealed-from-graph.png')

    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="step-1"]')).toBeVisible()
    expect(await rowIds(page), '展开被记住').toEqual(ALL)
    expect(errors).toEqual([])
  })

  test('collapses and expands everything, and the choice survives a reload', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)

    await page.getByRole('button', { name: '全部折叠' }).click()
    expect(await rowIds(page)).toEqual(['goal', 'other'])
    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="goal"]')).toBeVisible()
    expect(await rowIds(page)).toEqual(['goal', 'other'])

    await page.getByRole('button', { name: '全部展开' }).click()
    expect(await rowIds(page)).toEqual(ALL)
    await page.reload()
    await expect(page.locator('.concise-row[data-task-id="step-1"]')).toBeVisible()
    expect(await rowIds(page)).toEqual(ALL)
    await shot(page, testInfo, 'list-collapse-4-all-expanded.png')
    expect(errors).toEqual([])
  })

  test('expands a collapsed goal when a step is added to it from the card', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await page.getByRole('button', { name: '收起下级：折叠目标' }).click()
    expect(await rowIds(page)).toEqual(['goal', 'other'])

    await page.locator('.concise-row[data-task-id="goal"] .concise-title').click()
    await expect(page.getByRole('complementary', { name: '任务检查器：折叠目标' })).toBeVisible()
    await openCardSection(page, 'steps')
    const addInput = page.getByLabel('添加步骤')
    await addInput.fill('新步骤')
    const saved = page.waitForResponse((response) =>
      response.url().endsWith('/api/commands') && response.request().method() === 'POST')
    await addInput.press('Enter')
    await saved
    await expect(page.locator('.card-step-row').filter({ hasText: '新步骤' })).toBeVisible()

    await expect.poll(async () => (await rowIds(page)).length).toBe(6)
    await expect(page.locator('.concise-row').filter({ hasText: '新步骤' })).toHaveCount(1)
    expect(await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('local-workbench.workspace-preferences.v1') ?? '{}').collapsedTaskIds))
      .toEqual([])
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await shot(page, testInfo, 'list-collapse-5-expanded-by-new-step.png')
    expect(errors).toEqual([])
  })
})
