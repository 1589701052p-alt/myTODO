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

async function measureBoard(page: Page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll<HTMLElement>('.board-card[data-task-id]')]
    const cardIds = cards.map((card) => card.dataset.taskId ?? '')
    const duplicateIds = cardIds.filter((id, index) => cardIds.indexOf(id) !== index)
    const controls = [...document.querySelectorAll<HTMLElement>('.board-view button, .board-view select, .board-view summary')]
      .filter((control) => control.getClientRects().length > 0)
      .map((control) => {
        const bounds = control.getBoundingClientRect()
        return {
          name: control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName,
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

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  console.log(`${name}:`, JSON.stringify(value))
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

for (const scenario of [
  { name: 'desktop', width: 1440, height: 900, screenshot: 'task-7-board-desktop-1440x900.png' },
  { name: 'mobile', width: 390, height: 844, screenshot: 'task-7-board-mobile-390x844.png' },
] as const) {
  test(`keeps truthful stage semantics and reachable actions in the ${scenario.name} board`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openBoard(page, scenario.width, scenario.height)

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
    if (scenario.name === 'desktop') {
      expect.soft(measurements.childInViewport).toBe(true)
      expect.soft(measurements.parentRollupInViewport).toBe(true)
    }
    expect.soft(measurements.acceptanceLeafCount).not.toBeNull()
    expect.soft(measurements.implementLeafCount).not.toBeNull()
    expect.soft(measurements.rootWidth).toBeLessThanOrEqual(scenario.width)
    expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(scenario.width)
    expect.soft(measurements.boardScroller?.reachedScrollLeft ?? 0).toBeGreaterThan(0)
    if (scenario.name === 'mobile') expect.soft(measurements.undersizedControls).toEqual([])
    expect(pageErrors).toEqual([])
  })
}
