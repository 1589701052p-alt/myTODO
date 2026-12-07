import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, revealWorkspaceList } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const IDS = {
  goal: 'list-order-goal',
  first: 'list-order-first',
  second: 'list-order-second',
  third: 'list-order-third',
  rootA: 'list-order-root-a',
  rootB: 'list-order-root-b',
} as const

const initialOrder = [IDS.goal, IDS.first, IDS.second, IDS.third, IDS.rootA, IDS.rootB]

async function commandResponse(page: Page): Promise<void> {
  await page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

async function rowIds(page: Page): Promise<string[]> {
  return page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-task-id') ?? ''))
}

async function seed(request: APIRequestContext): Promise<void> {
  // 第二步 is blocked (an attention-band task created AFTER 第一步). On the base
  // commit the flat attention sort would put it before 第一步 inside one group.
  const response = await request.post('/api/commands', {
    data: {
      expectedRevision: 0,
      reason: '准备清单顺序夹具',
      operations: [
        { type: 'task.create', input: { id: IDS.goal, title: '顺序目标', nextAction: '' } },
        { type: 'task.create', input: { id: IDS.first, parentId: IDS.goal, title: '第一步', nextAction: '推进第一步' } },
        {
          type: 'task.create',
          input: {
            id: IDS.second, parentId: IDS.goal, title: '第二步', nextAction: '推进第二步',
            blockedPeople: ['阻塞者'],
          },
        },
        { type: 'task.create', input: { id: IDS.third, parentId: IDS.goal, title: '第三步', nextAction: '收尾' } },
        { type: 'task.create', input: { id: IDS.rootA, title: '根任务甲', nextAction: '推进甲' } },
        { type: 'task.create', input: { id: IDS.rootB, title: '根任务乙', nextAction: '推进乙' } },
      ],
    },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：1，共 6 项任务')).toBeVisible()
  await revealWorkspaceList(page)
}

function grip(page: Page, taskId: string) {
  return page.locator(`.concise-row[data-task-id="${taskId}"] .concise-row-grip`)
}

async function dropGrip(page: Page, fromTaskId: string, toTaskId: string): Promise<void> {
  await grip(page, fromTaskId).dragTo(page.locator(`.concise-row[data-task-id="${toTaskId}"]`))
}

test.describe('canonical list order and drag reorder on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('canonical siblings, root/child drags, keyboard nudge and reopen persistence', async ({ page, request }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await seed(request)
    await open(page)

    expect(await rowIds(page)).toEqual(initialOrder)
    expect(await page.locator('.concise-row[data-task-id="list-order-first"]').getAttribute('data-attention-band'))
      .toBe('intervention')
    expect(await page.locator('.virtual-task-list').evaluate((element) => element.style.height)).toBe(`${6 * 44}px`)
    await page.screenshot({ path: testInfo.outputPath('list-order-canonical-1440x900.png'), fullPage: true })

    // Root-on-root drop: A below B. The goal group stays contiguous and the
    // canonical sibling sequence is untouched by an unrelated root drag.
    const rootSaved = commandResponse(page)
    await dropGrip(page, IDS.rootA, IDS.rootB)
    await rootSaved
    await expect.poll(() => rowIds(page)).toEqual([
      IDS.goal, IDS.first, IDS.second, IDS.third, IDS.rootB, IDS.rootA,
    ])
    await page.screenshot({ path: testInfo.outputPath('list-order-root-drag-1440x900.png'), fullPage: true })

    // Nested-on-sibling drop: first below third, within the same parentId.
    const childSaved = commandResponse(page)
    await dropGrip(page, IDS.first, IDS.third)
    await childSaved
    await expect.poll(() => rowIds(page)).toEqual([
      IDS.goal, IDS.second, IDS.third, IDS.first, IDS.rootB, IDS.rootA,
    ])

    // Keyboard nudge on the focusable grip uses the same task.move pipeline.
    const keyboardSaved = commandResponse(page)
    await grip(page, IDS.rootA).focus()
    await page.keyboard.press('ArrowUp')
    await keyboardSaved
    const finalOrder = [
      IDS.goal, IDS.second, IDS.third, IDS.first, IDS.rootA, IDS.rootB,
    ]
    await expect.poll(() => rowIds(page)).toEqual(finalOrder)

    // Reopen persistence comes from the saved task.order values, not local state.
    await page.reload()
    await expect(page.getByText('当前快照版本：4，共 6 项任务')).toBeVisible()
    await revealWorkspaceList(page)
    expect(await rowIds(page)).toEqual(finalOrder)
    const snapshot = await (await request.get('/api/snapshot')).json() as WorkspaceSnapshot
    const orderOf = (id: string) => snapshot.tasks.find((task) => task.id === id)!.order
    expect(orderOf(IDS.rootA)).toBe(1)
    expect(orderOf(IDS.rootB)).toBe(2)
    expect(orderOf(IDS.first)).toBe(2)
    expect(orderOf(IDS.second)).toBe(0)
    expect(orderOf(IDS.third)).toBe(1)
    await page.screenshot({ path: testInfo.outputPath('list-order-reopen-persisted-1440x900.png'), fullPage: true })
    expect(pageErrors).toEqual([])
  })

  test('ignores cross-parent drops and keeps the order when a move fails', async ({ page, request }, testInfo) => {
    await seed(request)
    await open(page)
    let commands = 0
    page.on('request', (browserRequest) => {
      if (browserRequest.url().endsWith('/api/commands') && browserRequest.method() === 'POST') commands += 1
    })

    await dropGrip(page, IDS.first, IDS.rootA)
    await page.waitForTimeout(300)
    expect(commands).toBe(0)
    expect(await rowIds(page)).toEqual(initialOrder)

    await page.route('**/api/commands', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: '模拟顺序保存失败' }),
      })
    })
    const failed = commandResponse(page)
    await dropGrip(page, IDS.rootA, IDS.rootB)
    await failed
    await expect(page.getByRole('alert').filter({ hasText: '顺序未保存' })).toBeVisible()
    expect(await rowIds(page)).toEqual(initialOrder)
    await page.unroute('**/api/commands')
    await page.screenshot({ path: testInfo.outputPath('list-order-failed-move-1440x900.png'), fullPage: true })
  })
})
