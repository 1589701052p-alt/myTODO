import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'
import { SCALE_CLOCK, scaleSnapshot } from './seed-scale'

interface CellMeasurement {
  text: string
  clientWidth: number
  scrollWidth: number
  clientHeight: number
  scrollHeight: number
  whiteSpace: string
  textOverflow: string
  contained: boolean
  bounds: { left: number; right: number; top: number; bottom: number }
}

async function routeSnapshot(page: Page, snapshot: WorkspaceSnapshot, clock: string) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.clock.install({ time: new Date(clock) })
}

async function measureCell(row: Locator, selector: string): Promise<CellMeasurement> {
  return row.locator(selector).evaluate((element) => {
    const style = getComputedStyle(element)
    const bounds = element.getBoundingClientRect()
    const rowBounds = element.closest('.execution-row')!.getBoundingClientRect()
    const clientWidth = element.clientWidth
    const clientHeight = element.clientHeight
    const scrollWidth = element.scrollWidth
    const scrollHeight = element.scrollHeight
    return {
      text: element.textContent?.trim() ?? '',
      clientWidth,
      scrollWidth,
      clientHeight,
      scrollHeight,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      contained: scrollWidth <= clientWidth + 1
        && scrollHeight <= clientHeight + 1
        && bounds.left >= rowBounds.left - 1
        && bounds.right <= rowBounds.right + 1
        && bounds.top >= rowBounds.top - 1
        && bounds.bottom <= rowBounds.bottom + 1,
      bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
    }
  })
}

async function measureRows(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.execution-row')]
    const bounds = rows.map((row) => ({ id: row.dataset.taskId, ...row.getBoundingClientRect().toJSON() }))
    const overlaps: Array<{ taskId: string | undefined; pair: string[] }> = []
    for (const row of rows) {
      const cells = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement)
        .map((child) => ({ child, bounds: child.getBoundingClientRect() }))
        .filter(({ bounds }) => bounds.width > 0 && bounds.height > 0)
      for (let first = 0; first < cells.length; first += 1) {
        for (let second = first + 1; second < cells.length; second += 1) {
          const left = cells[first]
          const right = cells[second]
          const horizontal = Math.min(left.bounds.right, right.bounds.right) - Math.max(left.bounds.left, right.bounds.left)
          const vertical = Math.min(left.bounds.bottom, right.bounds.bottom) - Math.max(left.bounds.top, right.bounds.top)
          if (horizontal > 1 && vertical > 1) {
            overlaps.push({
              taskId: row.dataset.taskId,
              pair: [left.child.className, right.child.className],
            })
          }
        }
      }
    }
    return {
      logicalRows: Number(document.querySelector('.agenda-view')?.getAttribute('data-logical-count')),
      mountedRows: rows.length,
      fullyVisibleRows: bounds.filter((row) => row.height > 0 && row.top >= 0 && row.bottom <= innerHeight && row.left >= 0 && row.right <= innerWidth).length,
      minimumRowHeight: Math.min(...bounds.map((row) => row.height)),
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      overlaps,
    }
  })
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

function expectContained(measurement: CellMeasurement, expectedText: string) {
  expect.soft(measurement.text).toBe(expectedText)
  expect.soft(measurement.contained, JSON.stringify(measurement)).toBe(true)
}

async function measureWorkspaceChrome(page: Page) {
  return page.evaluate(() => {
    const measure = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector)!
      const bounds = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        display: style.display,
        width: bounds.width,
        height: bounds.height,
        padding: style.padding,
        marginBottom: style.marginBottom,
        minHeight: style.minHeight,
        columnGap: style.columnGap,
        gridTemplateColumns: style.gridTemplateColumns,
      }
    }
    const layout = (selector: string) => {
      const style = getComputedStyle(document.querySelector<HTMLElement>(selector)!)
      return {
        display: style.display,
        padding: style.padding,
        columnGap: style.columnGap,
        gridTemplateColumns: style.gridTemplateColumns,
      }
    }
    const kicker = measure('.view-kicker')
    return {
      header: measure('.app-header'),
      body: layout('.app-body'),
      navigationWidth: measure('.app-nav').width,
      heading: measure('.view-heading'),
      kicker: { display: kicker.display, height: kicker.height, marginBottom: kicker.marginBottom },
      filters: measure('.filter-bar'),
      search: measure('.workspace-search input'),
      savedFilters: measure('.saved-filters-menu > summary'),
      clearFilters: measure('.clear-filter-button'),
      advancedFilters: measure('.advanced-filters > summary'),
    }
  })
}

test('aligns the Execution desktop chrome with the other workspace tabs', async ({ page }, testInfo) => {
  await routeSnapshot(page, populatedExecutionSnapshot, '2026-11-19T12:00:00.000Z')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
  const execution = await measureWorkspaceChrome(page)
  await page.screenshot({ path: testInfo.outputPath('execution-shared-chrome-1440x900.png') })

  await page.getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.locator('.view-heading h2')).toHaveText('看板')
  const board = await measureWorkspaceChrome(page)
  await page.screenshot({ path: testInfo.outputPath('board-shared-chrome-1440x900.png') })
  await attach(testInfo, 'workspace-shared-chrome', { execution, board })

  expect(execution).toEqual(board)
})

for (const scenario of [
  { docked: false, slug: 'desktop' },
  { docked: true, slug: 'docked' },
]) {
  test(`keeps populated Execution operational facts visible in the ${scenario.slug} 1440px scene`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const snapshot = structuredClone(populatedExecutionSnapshot)
    for (const task of snapshot.tasks) {
      task.plannedStart = '2026-11-18'
      task.plannedEnd = '2026-11-25'
    }
    await routeSnapshot(page, snapshot, '2026-11-19T12:00:00.000Z')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(scenario.docked ? '/?selected=layout-task-1&inspector=1' : '/')
    await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
    const row = page.locator('.execution-row[data-task-id="layout-task-1"]')
    await expect(row).toBeVisible()

    const measurements = {
      rows: await measureRows(page),
      next: await measureCell(row, '.execution-next-cell > span'),
      evidence: await measureCell(row, '.execution-evidence-cell'),
      due: await measureCell(row, '.execution-due-cell'),
    }
    await attach(testInfo, `execution-${scenario.slug}-operational-geometry`, measurements)
    console.log(`execution-${scenario.slug}-operational-geometry:`, JSON.stringify(measurements))
    await page.screenshot({ path: testInfo.outputPath(`execution-${scenario.slug}-1440x900.png`) })

    expectContained(measurements.next, '下一行动：完成第 1 个接口的自动化验收')
    expectContained(measurements.evidence, 'CI #800 · 0 天前')
    expectContained(measurements.due, '硬截止：2999-12-31')
    expect(measurements.rows.fullyVisibleRows).toBeGreaterThanOrEqual(12)
    expect(measurements.rows.minimumRowHeight).toBe(42)
    expect(measurements.rows.rootWidth).toBeLessThanOrEqual(1440)
    expect(measurements.rows.bodyWidth).toBeLessThanOrEqual(1440)
    expect(measurements.rows.overlaps).toEqual([])
    expect(pageErrors).toEqual([])
  })
}

test('keeps 120-task Execution facts scannable without weakening virtual density, waiting, or conflict evidence', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await routeSnapshot(page, scaleSnapshot, SCALE_CLOCK)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  const first = page.locator('.execution-row[data-task-id="scale-task-001"]')
  await expect(first).toBeVisible()
  const initial = {
    rows: await measureRows(page),
    next: await measureCell(first, '.execution-next-cell > span'),
    evidence: await measureCell(first, '.execution-evidence-cell'),
    due: await measureCell(first, '.execution-due-cell'),
  }
  await attach(testInfo, 'execution-scale-operational-geometry', initial)
  console.log('execution-scale-operational-geometry:', JSON.stringify(initial))
  await page.screenshot({ path: testInfo.outputPath('scale-execution-1440x900.png') })
  expect.soft(initial.rows.logicalRows).toBe(120)
  expect.soft(initial.rows.mountedRows).toBeLessThan(60)
  expect.soft(initial.rows.fullyVisibleRows).toBeGreaterThanOrEqual(12)
  expect.soft(initial.rows.minimumRowHeight).toBe(42)
  expect.soft(initial.rows.rootWidth).toBeLessThanOrEqual(1440)
  expect.soft(initial.rows.bodyWidth).toBeLessThanOrEqual(1440)
  expect.soft(initial.rows.overlaps).toEqual([])
  expectContained(initial.next, '下一行动：补充第 1 个接口的自动化验收')
  expectContained(initial.evidence, 'CI #5000 · 0 天前')
  expectContained(initial.due, '计划结束：2026-11-02')

  await page.goto(`/?q=${encodeURIComponent('规模任务 059')}`)
  const conflict = page.locator('.execution-row[data-task-id="scale-task-059"]')
  await expect(conflict).toBeVisible()
  const conflictEvidence = await measureCell(conflict, '.execution-evidence-cell')
  await attach(testInfo, 'execution-scale-conflict-evidence', conflictEvidence)
  console.log('execution-scale-conflict-evidence:', JSON.stringify(conflictEvidence))
  await page.screenshot({ path: testInfo.outputPath('scale-execution-conflict-1440x900.png') })
  expectContained(conflictEvidence, 'CI #5290 · 0 天前 · 需人工核对')

  await page.goto('/')
  await page.getByRole('region', { name: '等待与受阻工作' }).locator('summary').click()
  const waitingRow = page.locator('.execution-row[data-task-id="scale-task-011"]')
  await waitingRow.scrollIntoViewIfNeeded()
  const waiting = await waitingRow.locator('.execution-status-details').evaluate((region) => {
    const followUp = [...region.querySelectorAll<HTMLElement>('small')].find((candidate) => candidate.textContent?.includes('下次跟进'))!
    const regionBounds = region.getBoundingClientRect()
    const factBounds = followUp.getBoundingClientRect()
    return {
      text: region.textContent?.trim() ?? '',
      followUp: followUp.textContent?.trim() ?? '',
      clientWidth: region.clientWidth,
      scrollWidth: region.scrollWidth,
      clientHeight: region.clientHeight,
      scrollHeight: region.scrollHeight,
      factWithinRegion: factBounds.left >= regionBounds.left - 1
        && factBounds.right <= regionBounds.right + 1
        && factBounds.top >= regionBounds.top - 1
        && factBounds.bottom <= regionBounds.bottom + 1,
      regionContained: region.scrollWidth <= region.clientWidth + 1 && region.scrollHeight <= region.clientHeight + 1,
    }
  })
  await attach(testInfo, 'execution-scale-waiting-geometry', waiting)
  console.log('execution-scale-waiting-geometry:', JSON.stringify(waiting))
  await page.screenshot({ path: testInfo.outputPath('scale-execution-waiting-1440x900.png') })
  expect(waiting.text).toContain('等待 检视人 11')
  expect(waiting.followUp).toBe('下次跟进：2026-11-20')
  expect(waiting.factWithinRegion).toBe(true)
  expect(waiting.regionContained).toBe(true)
  await expect(waitingRow).toHaveCSS('height', '42px')
  expect(pageErrors).toEqual([])
})

test('keeps populated Execution operational facts visible in the docked narrow-desktop card range', async ({ page }, testInfo) => {
  for (const width of [1281, 1349]) {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const snapshot = structuredClone(populatedExecutionSnapshot)
    for (const task of snapshot.tasks) {
      task.plannedStart = '2026-11-18'
      task.plannedEnd = '2026-11-25'
    }
    await routeSnapshot(page, snapshot, '2026-11-19T12:00:00.000Z')
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/?selected=layout-task-1&inspector=1')
    await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
    const row = page.locator('.execution-row[data-task-id="layout-task-1"]')
    await expect(row).toBeVisible()

    const measurements = {
      rows: await measureRows(page),
      next: await measureCell(row, '.execution-next-cell > span'),
      evidence: await measureCell(row, '.execution-evidence-cell'),
      due: await measureCell(row, '.execution-due-cell'),
    }
    await attach(testInfo, `execution-docked-${width}-operational-geometry`, measurements)
    console.log(`execution-docked-${width}-operational-geometry:`, JSON.stringify(measurements))
    await page.screenshot({ path: testInfo.outputPath(`execution-docked-${width}x900.png`) })

    expectContained(measurements.next, '下一行动：完成第 1 个接口的自动化验收')
    expectContained(measurements.evidence, 'CI #800 · 0 天前')
    expectContained(measurements.due, '硬截止：2999-12-31')
    expect(measurements.rows.minimumRowHeight).toBeGreaterThanOrEqual(42)
    expect(measurements.rows.rootWidth).toBeLessThanOrEqual(width)
    expect(measurements.rows.bodyWidth).toBeLessThanOrEqual(width)
    expect(measurements.rows.overlaps).toEqual([])
    expect(pageErrors).toEqual([])
  }
})

test('retains real keyboard scrolling for extreme unbroken waiting facts', async ({ page }, testInfo) => {
  const snapshot = structuredClone(scaleSnapshot)
  const waitingTask = snapshot.tasks.find((task) => task.id === 'scale-task-011')!
  waitingTask.waitingFor = { ...waitingTask.waitingFor!, person: `检视人-${'X'.repeat(320)}` }
  await routeSnapshot(page, snapshot, SCALE_CLOCK)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  await page.getByRole('region', { name: '等待与受阻工作' }).locator('summary').click()
  const row = page.locator('.execution-row[data-task-id="scale-task-011"]')
  const region = row.locator('.execution-status-details')
  await expect(region).toBeVisible()
  const before = await region.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
    scrollLeft: element.scrollLeft,
  }))
  expect(before.scrollWidth).toBeGreaterThan(before.clientWidth)
  await region.focus()
  for (let index = 0; index < 8; index += 1) await page.keyboard.press('ArrowRight')
  await attach(testInfo, 'execution-extreme-waiting-keyboard-scroll-before', { before })
  await expect.poll(() => region.evaluate((element) => element.scrollLeft)).toBeGreaterThan(before.scrollLeft)
  const after = await region.evaluate((element) => ({ scrollLeft: element.scrollLeft }))
  await attach(testInfo, 'execution-extreme-waiting-keyboard-scroll', { before, after })
  await expect(row).toHaveCSS('height', '42px')
})
