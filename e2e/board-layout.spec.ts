import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { openCardAction, revealWorkspaceList } from './fixtures'
import { populatedBoardSnapshot } from './board-fixture'

async function openWorkspace(page: Page, width: number, height: number) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(populatedBoardSnapshot),
    })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
  await expect(page.locator('.workspace-view-layout')).toBeVisible()
}

async function measureWorkspace(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.concise-row[data-task-id]')]
    const rowIds = rows.map((row) => row.dataset.taskId ?? '')
    const graphNodes = [...document.querySelectorAll<HTMLElement>('[data-graph-target]')]
    const graphIds = graphNodes.map((node) => node.dataset.graphTarget ?? '')
    const child = document.querySelector<HTMLElement>('.concise-row[data-task-id="layout-task-1"]')
    const intersectsViewport = (element: HTMLElement | null | undefined) => {
      if (!element) return false
      const bounds = element.getBoundingClientRect()
      return bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.top < window.innerHeight
        && bounds.right > 0 && bounds.left < window.innerWidth
    }
    const touchTargets = [...document.querySelectorAll<HTMLElement>('.concise-row button, .concise-chip')]
      .filter((control) => control.getClientRects().length > 0)
      .map((control) => {
        const bounds = control.getBoundingClientRect()
        return {
          name: control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName,
          width: bounds.width,
          height: bounds.height,
        }
      })
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      rowCount: rows.length,
      rowIds,
      duplicateRowIds: [...new Set(rowIds.filter((id, index) => rowIds.indexOf(id) !== index))],
      childRowCount: rowIds.filter((id) => id === 'layout-task-1').length,
      childInViewport: intersectsViewport(child),
      graphNodeCount: graphNodes.length,
      duplicateGraphIds: [...new Set(graphIds.filter((id, index) => graphIds.indexOf(id) !== index))],
      touchTargets,
      undersizedTouchTargets: touchTargets.filter((target) => target.width < 44 || target.height < 44),
    }
  })
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  console.log(`${name}:`, JSON.stringify(value))
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

for (const scenario of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const) {
  test(`keeps graph/list scope, geometry and reachable actions in the ${scenario.name} workspace`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openWorkspace(page, scenario.width, scenario.height)

    await expect(page.getByRole('region', { name: '工作台依赖图' })).toBeVisible()
    await expect(page.getByRole('region', { name: '工作台清单' })).toBeVisible()
    await revealWorkspaceList(page)
    const measurements = await measureWorkspace(page)
    await attach(testInfo, `${scenario.name}-workspace-measurements`, measurements)
    await page.screenshot({ path: testInfo.outputPath(`workspace-${scenario.name}-${scenario.width}x${scenario.height}.png`) })

    expect.soft(measurements.rowCount).toBe(19)
    expect.soft(measurements.duplicateRowIds).toEqual([])
    expect.soft(measurements.childRowCount).toBe(1)
    expect.soft(measurements.childInViewport).toBe(true)
    expect.soft(measurements.graphNodeCount).toBeGreaterThanOrEqual(measurements.rowCount)
    expect.soft(measurements.duplicateGraphIds).toEqual([])
    expect.soft(measurements.rootWidth).toBeLessThanOrEqual(scenario.width)
    expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(scenario.width)
    if (scenario.name === 'mobile') expect.soft(measurements.undersizedTouchTargets).toEqual([])
    expect(pageErrors).toEqual([])
  })
}

test('keeps mobile concise-list chips at least 44px and filters through real clicks without writes', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  let commandCount = 0
  await page.route('**/api/commands', async (route) => {
    commandCount += 1
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ result: { revision: 42, changeSetId: 'nav', changedTaskIds: [] }, snapshot: populatedBoardSnapshot }),
    })
  })
  await openWorkspace(page, 390, 844)

  const attention = page.getByRole('button', { name: '需要处理', exact: true })
  const all = page.getByRole('button', { name: '全部', exact: true })
  await expect(attention).toBeVisible()
  const bounds = await attention.boundingBox()
  expect(bounds).not.toBeNull()
  expect(bounds!.width).toBeGreaterThanOrEqual(44)
  expect(bounds!.height).toBeGreaterThanOrEqual(44)
  const initialRows = await page.locator('.concise-row').count()
  expect(initialRows).toBeGreaterThan(0)

  await attention.click()
  await expect(attention).toHaveAttribute('aria-pressed', 'true')
  const filteredRows = await page.locator('.concise-row').count()
  expect(filteredRows).toBeGreaterThan(0)
  expect(filteredRows).toBeLessThanOrEqual(initialRows)
  await page.screenshot({ path: testInfo.outputPath('workspace-attention-chip-390x844.png') })

  await all.click()
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  expect(await page.locator('.concise-row').count()).toBe(initialRows)
  expect(commandCount).toBe(0)
  expect(pageErrors).toEqual([])
})

test('graph relation links select traced tasks without writing', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  let commandCount = 0
  await page.route('**/api/commands', async (route) => {
    commandCount += 1
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ result: { revision: 42, changeSetId: 'nav', changedTaskIds: [] }, snapshot: populatedBoardSnapshot }),
    })
  })
  await openWorkspace(page, 1440, 900)
  await page.goto('/?selected=layout-task-1')

  const relationList = page.locator('.dependency-graph-list')
  await expect(relationList).toBeVisible()
  const links = relationList.getByRole('button')
  expect(await links.count()).toBeGreaterThan(0)
  await links.first().click()
  await expect(page.locator('.dependency-graph-target.is-selected')).toHaveCount(1)
  expect(commandCount).toBe(0)
  expect(pageErrors).toEqual([])
})

test('submits the exact stage command from a keyboard-operated inspector stage action', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  let commandPayload: unknown = null
  let commandCount = 0
  const responseSnapshot = structuredClone(populatedBoardSnapshot)
  responseSnapshot.revision = 43
  const changedTask = responseSnapshot.tasks.find((task) => task.id === 'layout-task-1')
  if (!changedTask) throw new Error('Missing decisive workspace fixture task')
  changedTask.stageId = 'verify'
  await page.route('**/api/commands', async (route) => {
    commandCount += 1
    commandPayload = route.request().postDataJSON()
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-inspector-stage', changedTaskIds: ['layout-task-1'] },
        snapshot: responseSnapshot,
      }),
    })
  })
  await openWorkspace(page, 390, 844)

  const row = page.locator('.concise-row[data-task-id="layout-task-1"]')
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: /任务检查器：/ })).toBeVisible()
  const stageAction = page.locator('.task-card-stage-chip')
  // MIGRATED (equal-or-stronger): this fixture sits at the LAST stage, which is
  // the 待验收 owner-completion gate. The chip no longer opens the stage form;
  // it is now the visible completion entry through the same action channel as
  // ⋯ →「完成任务」. Keep the 44px keyboard-target measurement here, then
  // still submit the exact stage command via the folded ⋯「推进阶段」form.
  // Dual-state (gate): 44px measurement target is the label-only 完成任务 chip.
  await expect(stageAction).toHaveText('完成任务')
  await expect(stageAction).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
  const actionBounds = await stageAction.boundingBox()
  await stageAction.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()
  await expect(page.getByRole('button', { name: '确认完成任务' })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('action')).toBe('complete')
  await page.getByRole('button', { name: '取消操作' }).click()
  await openCardAction(page, '推进阶段')
  const stageSelect = page.getByRole('combobox', { name: '调整阶段', exact: true })
  await stageSelect.selectOption('verify')
  // MIGRATED (equal-or-stronger, user ruling): 待验收 → 合入后验证 is an earlier
  // stage, so the exact submit label and command wording are the 退回 variant.
  // The 44px keyboard-target measurement and exact payload assertions stay.
  const submit = page.getByRole('button', { name: '确认退回' })
  await submit.focus()
  await page.screenshot({ path: testInfo.outputPath('workspace-mobile-stage-action-390x844.png') })

  const commandRequest = page.waitForRequest('**/api/commands')
  await page.keyboard.press('Enter')
  await commandRequest
  await expect(page.getByText('当前快照版本：43，共 19 项任务')).toBeVisible()
  await attach(testInfo, 'mobile-stage-command', { payload: commandPayload, commandCount, actionBounds })

  expect(commandPayload).toEqual({
    expectedRevision: 42,
    reason: '人工退回阶段',
    operations: [{
      type: 'task.stage.change',
      taskId: 'layout-task-1',
      stageId: 'verify',
      source: 'human-report',
      summary: '退回至合入后验证',
    }],
  })
  expect(commandCount).toBe(1)
  expect(actionBounds?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect(actionBounds?.height ?? 0).toBeGreaterThanOrEqual(44)
  expect(pageErrors).toEqual([])
})
