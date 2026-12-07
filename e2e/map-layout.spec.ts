import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { populatedMapSnapshot } from './map-fixture'

async function openWorkspace(
  page: Page,
  url: string,
  width = 1440,
  height = 900,
  snapshot: typeof populatedMapSnapshot = populatedMapSnapshot,
) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto(url)
  await expect(page.getByText('当前快照版本：52，共 11 项任务')).toBeVisible()
  await expect(page.locator('.workspace-view-layout')).toBeVisible()
}

async function measureWorkspace(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.concise-row[data-task-id]')]
    const rowIds = rows.map((row) => row.dataset.taskId ?? '')
    const graphNodes = [...document.querySelectorAll<HTMLElement>('[data-graph-target]')]
    const graphIds = graphNodes.map((node) => node.dataset.graphTarget ?? '')
    const controls = [...document.querySelectorAll<HTMLElement>('.concise-row button, .concise-chip')]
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
      rowIds,
      graphIds,
      duplicateRowIds: [...new Set(rowIds.filter((id, index) => rowIds.indexOf(id) !== index))],
      duplicateGraphIds: [...new Set(graphIds.filter((id, index) => graphIds.indexOf(id) !== index))],
      selectedGraphId: document.querySelector<HTMLElement>('.dependency-graph-target.is-selected')?.dataset.graphTarget ?? null,
      selectedRowId: document.querySelector<HTMLElement>('.concise-row.is-selected')?.dataset.taskId ?? null,
      controls,
      undersizedControls: controls.filter((control) => control.width < 44 || control.height < 44),
    }
  })
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  console.log(`${name}:`, JSON.stringify(value))
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

test('shows a populated bounded desktop workspace graph and concise list', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, '/')

  await expect(page.getByRole('region', { name: '工作台依赖图' })).toBeVisible()
  await expect(page.getByRole('region', { name: '工作台清单' })).toBeVisible()
  const measurements = await measureWorkspace(page)
  await attach(testInfo, 'desktop-workspace-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('workspace-populated-desktop-1440x900.png'), fullPage: true })

  expect(measurements.rowIds.length).toBeGreaterThan(0)
  expect(measurements.graphIds.length).toBeGreaterThanOrEqual(measurements.rowIds.length)
  expect(measurements.duplicateRowIds).toEqual([])
  expect(measurements.duplicateGraphIds).toEqual([])
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('opens the selected path and performs real dependency navigation without duplicate graph nodes', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, '/?selected=map-blocked&inspector=1')

  await expect(page.getByRole('complementary', { name: '任务检查器：库存接口 MR' })).toBeVisible()
  let measurements = await measureWorkspace(page)
  expect(measurements.selectedGraphId).toBe('map-blocked')
  expect(measurements.selectedRowId).toBe('map-blocked')
  await page.screenshot({ path: testInfo.outputPath('workspace-selected-desktop-1440x900.png'), fullPage: true })

  await page.getByRole('button', { name: '打开阻塞前置：鉴权前置 MR' }).click()
  await expect(page.getByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeVisible()
  measurements = await measureWorkspace(page)
  await attach(testInfo, 'desktop-dependency-workspace-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('workspace-dependency-desktop-1440x900.png'), fullPage: true })

  expect(measurements.selectedGraphId).toBe('map-predecessor')
  expect(measurements.selectedRowId).toBe('map-predecessor')
  expect(measurements.graphIds.filter((id) => id === 'map-predecessor')).toHaveLength(1)
  expect(measurements.duplicateRowIds).toEqual([])
  expect(measurements.duplicateGraphIds).toEqual([])
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)

  // Keyboard view switches preserve the floating-card selection; real nav buttons dismiss it.
  await page.keyboard.press('2')
  await page.keyboard.press('1')
  await expect.poll(() => new URL(page.url()).searchParams.get('selected')).toBe('map-predecessor')
  await expect(page.locator('.dependency-graph-target.is-selected')).toHaveAttribute('data-graph-target', 'map-predecessor')
  expect(new URL(page.url()).searchParams.get('view')).toBeNull()
  expect(pageErrors).toEqual([])
})

test('reveals an accepted sibling selection through shared graph/list state', async ({ page }, testInfo) => {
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
  await openWorkspace(page, '/?selected=map-ready', 1440, 900, siblingSnapshot)

  await page.getByRole('article', { name: '简洁项：订单接口 MR' }).click()
  const measurements = await measureWorkspace(page)
  await attach(testInfo, 'sibling-selection-workspace-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('workspace-sibling-switch-desktop-1440x900.png'), fullPage: true })

  expect(measurements.selectedGraphId).toBe('map-waiting')
  expect(measurements.selectedRowId).toBe('map-waiting')
  expect(new URL(page.url()).searchParams.get('selected')).toBe('map-waiting')
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('keeps selected graph/list state across a same-selection view return', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, '/?selected=map-blocked')

  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await page.getByRole('button', { name: '任务工作台', exact: true }).click()
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const measurements = await measureWorkspace(page)
  await attach(testInfo, 'same-selection-return-workspace-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('workspace-same-selection-view-return-1440x900.png'), fullPage: true })

  expect(measurements.selectedGraphId).toBe('map-blocked')
  expect(measurements.selectedRowId).toBe('map-blocked')
  expect(new URL(page.url()).searchParams.get('selected')).toBe('map-blocked')
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('reveals MR and external-reference searches on a 390px mobile workspace with 44px controls', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, '/', 390, 844)
  await page.screenshot({ path: testInfo.outputPath('workspace-mobile-390x844.png'), fullPage: true })

  await page.getByLabel('搜索任务').fill('MR-581')
  await expect(page.getByRole('article', { name: '简洁项：支付接口 MR' })).toBeVisible()
  await expect(page.locator('[data-graph-target="map-ready"]')).toHaveCount(1)
  await expect(page.getByRole('article', { name: '简洁项：订单接口 MR' })).toHaveCount(0)
  const mrSearch = await measureWorkspace(page)
  await attach(testInfo, 'mobile-mr-search-workspace-measurements', mrSearch)
  await page.screenshot({ path: testInfo.outputPath('workspace-mr-search-mobile-390x844.png'), fullPage: true })
  expect(mrSearch.rowIds).toEqual(['map-ready'])
  expect(mrSearch.duplicateGraphIds).toEqual([])

  await page.getByLabel('搜索任务').fill('REPO-ORDER-77')
  await expect(page.getByRole('article', { name: '简洁项：订单接口 MR' })).toBeVisible()
  await expect(page.locator('[data-graph-target="map-waiting"]')).toHaveCount(1)
  await expect(page.getByRole('article', { name: '简洁项：支付接口 MR' })).toHaveCount(0)
  const externalSearch = await measureWorkspace(page)
  await attach(testInfo, 'mobile-external-search-workspace-measurements', externalSearch)
  await page.screenshot({ path: testInfo.outputPath('workspace-external-search-mobile-390x844.png'), fullPage: true })

  expect(externalSearch.rowIds).toEqual(['map-waiting'])
  expect(externalSearch.duplicateRowIds).toEqual([])
  expect(externalSearch.duplicateGraphIds).toEqual([])
  expect(externalSearch.undersizedControls).toEqual([])
  expect(externalSearch.rootWidth).toBeLessThanOrEqual(390)
  expect(externalSearch.bodyWidth).toBeLessThanOrEqual(390)
  expect(pageErrors).toEqual([])
})
