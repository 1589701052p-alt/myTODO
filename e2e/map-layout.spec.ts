import { resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { populatedMapSnapshot } from './map-fixture'

const evidenceDirectory = resolve('.superpowers', 'sdd', '2026-11-19-developer-workbench-ux-redesign')

async function openMap(
  page: Page,
  url: string,
  width = 1440,
  height = 900,
  snapshot: typeof populatedMapSnapshot = populatedMapSnapshot,
) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(snapshot),
    })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto(url)
  await expect(page.getByText('当前快照版本：52，共 11 项任务')).toBeVisible()
  await expect(page.locator('.task-map-view')).toBeVisible()
}

async function measureMap(page: Page) {
  return page.evaluate(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>('.task-map-view [data-task-id]')]
    const visibleNodes = nodes.filter((node) => node.getClientRects().length > 0)
    const nodeIds = nodes.map((node) => node.dataset.taskId ?? '')
    const articleIds = [...document.querySelectorAll<HTMLElement>('.task-map-view .map-node[id]')]
      .map((node) => node.id)
    const controls = [...document.querySelectorAll<HTMLElement>('.task-map-view button')]
      .filter((control) => control.getClientRects().length > 0)
      .map((control) => {
        const bounds = control.getBoundingClientRect()
        return {
          name: control.getAttribute('aria-label') || control.textContent?.trim() || control.tagName,
          width: bounds.width,
          height: bounds.height,
        }
      })
    const selected = document.querySelector<HTMLElement>('.task-map-view .map-node.is-selected')
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      nodeIds,
      visibleTaskIds: visibleNodes.map((node) => node.dataset.taskId ?? ''),
      duplicateTaskIds: [...new Set(nodeIds.filter((id, index) => nodeIds.indexOf(id) !== index))],
      duplicateArticleIds: [...new Set(articleIds.filter((id, index) => articleIds.indexOf(id) !== index))],
      selectedTaskId: selected?.closest<HTMLElement>('[data-task-id]')?.dataset.taskId ?? null,
      controls,
      undersizedControls: controls.filter((control) => control.width < 44 || control.height < 44),
    }
  })
}

async function measureSearchContext(page: Page, matchId: string) {
  return page.evaluate((taskId) => {
    const visible = (element: Element) => element.getClientRects().length > 0
    const contexts = [...document.querySelectorAll<HTMLElement>('.task-map-view [data-filtered-context="true"]')]
      .filter(visible)
    const fullSummaries = [...new Set(contexts.flatMap((context) =>
      [...context.querySelectorAll<HTMLElement>('.goal-summary')].filter(visible)))]
    const nextActions = fullSummaries.flatMap((summary) =>
      [...summary.querySelectorAll<HTMLElement>('.goal-summary-next button')].filter(visible))
    const match = document.querySelector<HTMLElement>(`.task-map-view [data-task-id="${taskId}"] .map-node`)
    const bounds = match?.getBoundingClientRect()
    return {
      matchId: taskId,
      fullSummaryCount: fullSummaries.length,
      fullSummaryTaskIds: fullSummaries.map((summary) => summary.dataset.rollupTaskId ?? ''),
      nextActionCount: nextActions.length,
      matchBounds: bounds ? { top: bounds.top, bottom: bounds.bottom, height: bounds.height } : null,
      matchIntersectsInitialViewport: Boolean(bounds && bounds.bottom > 0 && bounds.top < window.innerHeight),
      viewport: { width: window.innerWidth, height: window.innerHeight },
    }
  }, matchId)
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  console.log(`${name}:`, JSON.stringify(value))
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

test('shows a populated bounded desktop map with collapsed truthful goal summaries', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openMap(page, '/?view=map')

  await expect(page.getByRole('button', { name: '折叠目标：工作台交付目标' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: '展开目标：后端接口组' })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: '展开目标：发布与验证目标' })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('region', { name: '目标汇总：发布与验证目标' })).toContainText('总计 2 项')
  const measurements = await measureMap(page)
  await attach(testInfo, 'desktop-collapsed-map-measurements', measurements)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-collapsed-desktop-1440x900.png'),
    fullPage: true,
  })

  expect(measurements.visibleTaskIds).toEqual([
    'map-goal-a', 'map-branch-a', 'map-goal-b', 'map-suggested', 'map-orphan',
  ])
  expect(measurements.duplicateTaskIds).toEqual([])
  expect(measurements.duplicateArticleIds).toEqual([])
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('opens the selected path and performs real dependency navigation without duplicate nodes', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openMap(page, '/?view=map&selected=map-blocked&inspector=1')

  await expect(page.getByRole('complementary', { name: '任务检查器：库存接口 MR' })).toBeVisible()
  await expect(page.getByRole('button', { name: '折叠目标：工作台交付目标' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: '折叠目标：后端接口组' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: '展开目标：发布与验证目标' })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: '查看任务：库存接口 MR' })).toHaveAttribute('aria-current', 'true')
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-selected-desktop-1440x900.png'),
    fullPage: true,
  })

  await page.getByRole('button', { name: '打开已确认依赖：鉴权前置 MR' }).click()
  await expect(page.getByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeVisible()
  await expect(page.getByRole('button', { name: '折叠目标：发布与验证目标' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: '折叠目标：鉴权前置组' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: '查看任务：鉴权前置 MR' })).toHaveAttribute('aria-current', 'true')
  const measurements = await measureMap(page)
  await attach(testInfo, 'desktop-dependency-map-measurements', measurements)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-dependency-desktop-1440x900.png'),
    fullPage: true,
  })

  expect(measurements.selectedTaskId).toBe('map-predecessor')
  expect(measurements.nodeIds.filter((id) => id === 'map-predecessor')).toHaveLength(1)
  expect(measurements.duplicateTaskIds).toEqual([])
  expect(measurements.duplicateArticleIds).toEqual([])
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)

  await page.getByRole('button', { name: '看板', exact: true }).click()
  await page.getByRole('button', { name: '任务地图', exact: true }).click()
  await expect(page.getByRole('button', { name: '查看任务：鉴权前置 MR' })).toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('button', { name: '折叠目标：鉴权前置组' })).toHaveAttribute('aria-expanded', 'true')
  expect(pageErrors).toEqual([])
})

test('reveals an accepted sibling selection through the same manually collapsed ancestor path', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const siblingSnapshot: typeof populatedMapSnapshot = {
    ...populatedMapSnapshot,
    dependencies: [
      ...populatedMapSnapshot.dependencies,
      {
        id: 'map-sibling-navigation-trigger', predecessorId: 'map-waiting', successorId: 'map-orphan',
        kind: 'finish-to-start', source: 'human-report', revision: 0,
      },
    ],
  }
  await openMap(page, '/?view=map&selected=map-ready', 1440, 900, siblingSnapshot)
  await page.getByRole('button', { name: '折叠目标：后端接口组' }).click()
  await page.getByRole('button', { name: '折叠目标：工作台交付目标' }).click()
  await expect(page.getByRole('button', { name: /目标：工作台交付目标/ })).toHaveAttribute('aria-expanded', 'false')

  await page.getByRole('button', { name: '打开已确认依赖：订单接口 MR' }).click()
  await expect(page.getByRole('complementary', { name: '任务检查器：订单接口 MR' })).toBeVisible()
  const measurements = await measureMap(page)
  await attach(testInfo, 'sibling-selection-map-measurements', measurements)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-sibling-switch-desktop-1440x900.png'),
    fullPage: true,
  })

  expect(measurements.selectedTaskId).toBe('map-waiting')
  await expect(page.getByRole('button', { name: /目标：工作台交付目标/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: /目标：后端接口组/ })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('listitem', { name: '任务：订单接口 MR' })).toBeVisible()
  await expect(page.getByRole('button', { name: '查看任务：订单接口 MR' })).toHaveAttribute('aria-current', 'true')
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('keeps the selected current path collapsed across a same-selection view return', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openMap(page, '/?view=map&selected=map-blocked')
  await page.getByRole('button', { name: '折叠目标：后端接口组' }).click()
  await page.getByRole('button', { name: '折叠目标：工作台交付目标' }).click()
  await page.getByRole('button', { name: '看板', exact: true }).click()
  await page.getByRole('button', { name: '任务地图', exact: true }).click()

  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const measurements = await measureMap(page)
  await attach(testInfo, 'same-selection-return-map-measurements', measurements)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-same-selection-view-return-1440x900.png'),
    fullPage: true,
  })

  expect(measurements.selectedTaskId).toBe('map-blocked')
  await expect(page.getByRole('button', { name: /目标：工作台交付目标/ })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-task-id="map-branch-a"] .map-expansion')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('[data-task-id="map-blocked"]')).not.toBeVisible()
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('reveals MR and external-reference searches on a 390px mobile map with 44px controls', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openMap(page, '/?view=map', 390, 844)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-mobile-390x844.png'),
    fullPage: true,
  })

  await page.getByLabel('搜索任务').fill('MR-581')
  await expect(page.getByRole('listitem', { name: '任务：支付接口 MR' })).toBeVisible()
  await expect(page.getByRole('button', { name: '折叠目标：后端接口组' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('listitem', { name: '任务：订单接口 MR' })).toHaveCount(0)
  await expect(page.getByRole('listitem', { name: '任务：发布与验证目标' })).toHaveCount(0)
  const mrSearch = await measureSearchContext(page, 'map-ready')
  await attach(testInfo, 'mobile-mr-search-context-measurements', mrSearch)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-mr-search-mobile-390x844.png'),
    fullPage: true,
  })
  expect.soft(mrSearch.fullSummaryCount, 'MR search expanded context summary count').toBe(0)
  expect.soft(mrSearch.nextActionCount, 'MR search duplicate next-action count').toBe(0)
  expect.soft(mrSearch.matchIntersectsInitialViewport, 'MR search match initial-viewport intersection').toBe(true)

  await page.getByLabel('搜索任务').fill('REPO-ORDER-77')
  await expect(page.getByRole('listitem', { name: '任务：订单接口 MR' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: '任务：支付接口 MR' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '折叠目标：后端接口组' })).toHaveAttribute('aria-expanded', 'true')
  const measurements = await measureMap(page)
  const externalSearch = await measureSearchContext(page, 'map-waiting')
  await attach(testInfo, 'mobile-search-map-measurements', measurements)
  await attach(testInfo, 'mobile-external-search-context-measurements', externalSearch)
  await page.screenshot({
    path: resolve(evidenceDirectory, 'task-8-map-external-search-mobile-390x844.png'),
    fullPage: true,
  })

  expect(measurements.visibleTaskIds).toEqual(['map-goal-a', 'map-branch-a', 'map-waiting'])
  expect(measurements.duplicateTaskIds).toEqual([])
  expect(measurements.duplicateArticleIds).toEqual([])
  expect(measurements.undersizedControls).toEqual([])
  expect(measurements.rootWidth).toBeLessThanOrEqual(390)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(390)
  expect(externalSearch.fullSummaryCount).toBe(0)
  expect(externalSearch.nextActionCount).toBe(0)
  expect(externalSearch.matchIntersectsInitialViewport).toBe(true)
  expect(pageErrors).toEqual([])
})
