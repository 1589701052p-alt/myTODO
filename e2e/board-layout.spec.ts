import { resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { populatedBoardSnapshot } from './board-fixture'

const evidenceDirectory = resolve('.superpowers', 'sdd', '2026-11-19-developer-workbench-ux-redesign')

async function openBoard(page: Page, width: number, height: number) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(populatedBoardSnapshot),
    })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto('/?view=board')
  await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
  await expect(page.locator('.board-view')).toBeVisible()
  await page.locator('.board-workflow[aria-label="开发流程看板"] .board-stages').evaluate((scroller) => {
    scroller.scrollLeft = scroller.scrollWidth
  })
  await page.evaluate(() => window.scrollTo(0, 180))
}

async function showDecisiveChild(page: Page) {
  const child = page.locator('.board-card[data-task-id="layout-task-1"]')
  await child.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'center' }))
  await expect(child).toBeVisible()
}

async function measureBoard(page: Page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>('.board-card[data-task-id]')]
    const cardIds = cards.map((card) => card.dataset.taskId ?? '')
    const duplicateIds = cardIds.filter((id, index) => cardIds.indexOf(id) !== index)
    const controls = [...document.querySelectorAll<HTMLElement>(
      '.board-view button, .board-view select, .board-view summary, .board-view input, .board-empty-toggle',
    )]
      .filter((control) => control.getClientRects().length > 0)
      .map((control) => {
        const bounds = control.getBoundingClientRect()
        const labelText = control instanceof HTMLInputElement ? control.labels?.[0]?.textContent?.trim() : null
        return {
          name: control.getAttribute('aria-label') || labelText || control.textContent?.trim() || control.tagName,
          width: bounds.width,
          height: bounds.height,
        }
      })
    const acceptance = document.querySelector<HTMLElement>('[aria-label="开发流程：待验收"]')
    const implement = document.querySelector<HTMLElement>('[aria-label="开发流程：实现"]')
    const child = document.querySelector<HTMLElement>('.board-card[data-task-id="layout-task-1"]')
    const parentRollup = document.querySelector<HTMLElement>('.parent-rollup[data-rollup-task-id="layout-goal"]')
    const intersectsViewport = (element: HTMLElement | null | undefined) => {
      if (!element) return false
      const bounds = element.getBoundingClientRect()
      return bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.top < window.innerHeight
        && bounds.right > 0 && bounds.left < window.innerWidth
    }
    const scroller = document.querySelector<HTMLElement>('.board-workflow[aria-label="开发流程看板"] .board-stages')
    const initialScrollLeft = scroller?.scrollLeft ?? null
    let reachedScrollLeft: number | null = null
    if (scroller) {
      scroller.scrollLeft = scroller.scrollWidth
      reachedScrollLeft = scroller.scrollLeft
      scroller.scrollLeft = initialScrollLeft ?? 0
    }
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      cardCount: cards.length,
      cardIds,
      duplicateIds: [...new Set(duplicateIds)],
      childCardCount: cardIds.filter((id) => id === 'layout-task-1').length,
      childInAcceptance: Boolean(child && acceptance?.contains(child)),
      childInImplement: Boolean(child && implement?.contains(child)),
      childInViewport: intersectsViewport(child),
      acceptanceInViewport: intersectsViewport(acceptance),
      parentRollupInViewport: intersectsViewport(parentRollup),
      parentLeafCards: document.querySelectorAll('.board-card[data-task-id="layout-goal"]').length,
      parentRollups: document.querySelectorAll('.parent-rollup[data-rollup-task-id="layout-goal"]').length,
      nestedBoardCards: document.querySelectorAll('.board-card .board-card').length,
      acceptanceLeafCount: acceptance?.getAttribute('data-leaf-count') ?? null,
      implementLeafCount: implement?.getAttribute('data-leaf-count') ?? null,
      controls,
      undersizedControls: controls.filter((control) => control.width < 44 || control.height < 44),
      boardScroller: scroller ? {
        clientWidth: scroller.clientWidth,
        scrollWidth: scroller.scrollWidth,
        reachedScrollLeft,
      } : null,
    }
  })
}

async function measureEmptyStageTarget(page: Page) {
  const label = page.locator('.board-empty-toggle')
  await label.scrollIntoViewIfNeeded()
  return label.evaluate((element) => {
    const labelElement = element as HTMLLabelElement
    const input = labelElement.querySelector<HTMLInputElement>('input[type="checkbox"]')
    const rect = (element: HTMLElement | null) => {
      if (!element) return null
      const bounds = element.getBoundingClientRect()
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    }
    return {
      label: rect(labelElement),
      input: rect(input),
      associated: labelElement.control === input,
    }
  })
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  console.log(`${name}:`, JSON.stringify(value))
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

for (const scenario of [
  { name: 'desktop', width: 1440, height: 900, screenshot: 'task-7-board-desktop-1440x900.png' },
  { name: 'mobile', width: 390, height: 844, screenshot: 'task-7-round-1-board-mobile-stage-leaf-390x844.png' },
] as const) {
  test(`keeps truthful stage semantics and reachable actions in the ${scenario.name} board`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openBoard(page, scenario.width, scenario.height)
    await page.locator('.board-empty-toggle').click()
    await page.locator('.board-workflow[aria-label="开发流程看板"] .board-stages').evaluate((scroller) => {
      scroller.scrollLeft = scroller.scrollWidth
    })
    await page.evaluate(() => window.scrollTo(0, 180))
    if (scenario.name === 'mobile') await showDecisiveChild(page)

    const measurements = await measureBoard(page)
    await attach(testInfo, `${scenario.name}-board-measurements`, measurements)
    await page.screenshot({ path: resolve(evidenceDirectory, scenario.screenshot) })

    expect.soft(measurements.cardCount).toBe(18)
    expect.soft(measurements.duplicateIds).toEqual([])
    expect.soft(measurements.childCardCount).toBe(1)
    expect.soft(measurements.childInAcceptance).toBe(true)
    expect.soft(measurements.childInImplement).toBe(false)
    expect.soft(measurements.parentLeafCards).toBe(0)
    expect.soft(measurements.parentRollups).toBe(1)
    expect.soft(measurements.nestedBoardCards).toBe(0)
    expect.soft(measurements.childInViewport).toBe(true)
    expect.soft(measurements.acceptanceInViewport).toBe(true)
    if (scenario.name === 'desktop') expect.soft(measurements.parentRollupInViewport).toBe(true)
    expect.soft(measurements.acceptanceLeafCount).not.toBeNull()
    expect.soft(measurements.implementLeafCount).not.toBeNull()
    expect.soft(measurements.rootWidth).toBeLessThanOrEqual(scenario.width)
    expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(scenario.width)
    expect.soft(measurements.boardScroller?.reachedScrollLeft ?? 0).toBeGreaterThan(0)
    if (scenario.name === 'mobile') expect.soft(measurements.undersizedControls).toEqual([])
    expect(pageErrors).toEqual([])
  })
}

test('keeps the mobile empty-stage label and checkbox at least 44px and reverses hiding through real clicks', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openBoard(page, 390, 844)

  const target = await measureEmptyStageTarget(page)
  await attach(testInfo, 'mobile-empty-stage-target', target)
  const toggleLabel = page.locator('.board-empty-toggle')
  const checkbox = page.getByRole('checkbox', { name: '隐藏空阶段' })
  const emptyStage = page.getByRole('region', { name: '开发流程：明确目标与拆分', exact: true })
  const populatedStage = page.getByRole('region', { name: '开发流程：待验收', exact: true })
  await expect(checkbox).toBeChecked()
  await expect(emptyStage).toHaveCount(0)
  await expect(populatedStage).toHaveCount(1)
  await page.screenshot({ path: resolve(evidenceDirectory, 'task-7-round-1-mobile-empty-stage-hidden-390x844.png') })

  await toggleLabel.click()
  await expect(checkbox).not.toBeChecked()
  await expect(emptyStage).toHaveCount(1)
  await expect(populatedStage).toHaveCount(1)
  await page.screenshot({ path: resolve(evidenceDirectory, 'task-7-round-1-mobile-empty-stage-390x844.png') })

  await checkbox.click()
  await expect(checkbox).toBeChecked()
  await expect(emptyStage).toHaveCount(0)
  await expect(populatedStage).toHaveCount(1)

  expect.soft(target.associated).toBe(true)
  expect.soft(target.label?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect.soft(target.label?.height ?? 0).toBeGreaterThanOrEqual(44)
  expect.soft(target.input?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect.soft(target.input?.height ?? 0).toBeGreaterThanOrEqual(44)
  expect(pageErrors).toEqual([])
})

test('stage navigator lists only visible columns and jumps without writing', async ({ page }) => {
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
  await openBoard(page, 1440, 900)
  await page.locator('.board-empty-toggle').click()
  const scroller = page.locator('.board-workflow[aria-label="开发流程看板"] .board-stages')
  const nav = page.locator('.board-workflow[aria-label="开发流程看板"] .board-stage-nav')
  await expect(nav).toBeVisible()
  const columnCount = await scroller.locator('.board-column').count()
  await expect(nav.getByRole('button')).toHaveCount(columnCount)
  await scroller.evaluate((element) => { element.scrollLeft = element.scrollWidth })
  const before = await scroller.evaluate((element) => element.scrollLeft)
  await nav.getByRole('button', { name: '明确目标与拆分', exact: true }).click()
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeLessThan(before)
  expect(commandCount).toBe(0)
  expect(pageErrors).toEqual([])
})

test('submits the exact stage command from a keyboard-operated mobile stage menu through a routed response', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  let commandPayload: unknown = null
  let commandCount = 0
  const responseSnapshot = structuredClone(populatedBoardSnapshot)
  responseSnapshot.revision = 43
  const changedTask = responseSnapshot.tasks.find((task) => task.id === 'layout-task-1')
  if (!changedTask) throw new Error('Missing decisive board fixture task')
  changedTask.stageId = 'verify'
  await page.route('**/api/commands', async (route) => {
    commandCount += 1
    commandPayload = route.request().postDataJSON()
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-board-stage-menu', changedTaskIds: ['layout-task-1'] },
        snapshot: responseSnapshot,
      }),
    })
  })
  await openBoard(page, 390, 844)
  await showDecisiveChild(page)

  const card = page.locator('.board-card[data-task-id="layout-task-1"]')
  const stageMenu = card.getByRole('combobox', { name: '调整阶段：验收子任务：所有者确认真实接口结果', exact: true })
  await stageMenu.scrollIntoViewIfNeeded()
  await stageMenu.focus()
  await expect(stageMenu).toBeFocused()
  const menuBounds = await stageMenu.boundingBox()
  await page.screenshot({ path: resolve(evidenceDirectory, 'task-7-round-1-mobile-stage-menu-390x844.png') })

  const commandRequest = page.waitForRequest('**/api/commands')
  await page.keyboard.press('ArrowUp')
  await commandRequest
  await expect(page.getByText('当前快照版本：43，共 19 项任务')).toBeVisible()
  await expect(page.locator('.board-card[data-task-id="layout-task-1"]')).toHaveCount(1)
  const updatedMenu = page.locator('.board-card[data-task-id="layout-task-1"]')
    .getByRole('combobox', { name: '调整阶段：验收子任务：所有者确认真实接口结果', exact: true })
  await updatedMenu.scrollIntoViewIfNeeded()
  await updatedMenu.focus()
  await page.screenshot({ path: resolve(evidenceDirectory, 'task-7-round-1-mobile-stage-menu-command-390x844.png') })
  await attach(testInfo, 'mobile-stage-menu-command', { payload: commandPayload, commandCount, menuBounds })

  expect(commandPayload).toEqual({
    expectedRevision: 42,
    reason: '看板调整任务阶段',
    operations: [{
      type: 'task.stage.change',
      taskId: 'layout-task-1',
      stageId: 'verify',
      source: 'human-report',
      summary: '看板移动至合入后验证',
    }],
  })
  expect(commandCount).toBe(1)
  expect(menuBounds?.width ?? 0).toBeGreaterThanOrEqual(44)
  expect(menuBounds?.height ?? 0).toBeGreaterThanOrEqual(44)
  expect(pageErrors).toEqual([])
})
