import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { openCardMenu, openCardSection, openDynamicsPanel, revealWorkspaceList } from './fixtures'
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

/** Reads the ACTUAL /api/snapshot response the app consumed, not the local fixture object. */
function servedSnapshot(page: Page): Promise<WorkspaceSnapshot> {
  return page.evaluate(async () => (await (await fetch('/api/snapshot')).json()) as WorkspaceSnapshot)
}

async function measureCell(row: Locator, selector: string): Promise<CellMeasurement> {
  return row.locator(selector).evaluate((element) => {
    const style = getComputedStyle(element)
    const bounds = element.getBoundingClientRect()
    return {
      text: element.textContent?.trim() ?? '',
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
    }
  })
}

async function openInspectorFromRow(row: Locator, page: Page) {
  await row.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('complementary', { name: /任务检查器：/ }).waitFor()
  const cancel = page.getByRole('button', { name: '取消编辑', exact: true })
  if (await cancel.isVisible()) await cancel.click()
}

async function measureRows(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.concise-row')]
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
      logicalRows: Number(document.querySelector('.concise-list')?.getAttribute('data-logical-count')),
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

function expectText(measurement: CellMeasurement, expectedText: string) {
  expect.soft(measurement.text).toBe(expectedText)
  expect.soft(measurement.clientWidth).toBeGreaterThan(0)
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

test('aligns the workspace desktop chrome with the other converged tabs', async ({ page }, testInfo) => {
  await routeSnapshot(page, populatedExecutionSnapshot, '2026-11-19T12:00:00.000Z')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
  const workspace = await measureWorkspaceChrome(page)
  await page.screenshot({ path: testInfo.outputPath('workspace-shared-chrome-1440x900.png') })

  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await expect(page.locator('.view-heading h2')).toHaveText('甘特图')
  const gantt = await measureWorkspaceChrome(page)
  await page.screenshot({ path: testInfo.outputPath('gantt-shared-chrome-1440x900.png') })
  await attach(testInfo, 'converged-shared-chrome', { workspace, gantt })

  expect(workspace).toEqual(gantt)
})

for (const scenario of [
  { docked: false, slug: 'desktop' },
  { docked: true, slug: 'docked' },
]) {
  test(`keeps concise facts and inspector evidence visible in the ${scenario.slug} 1440px scene`, async ({ page }, testInfo) => {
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
    await revealWorkspaceList(page)
    const row = page.locator('.concise-row[data-task-id="layout-task-1"]')
    await expect(row).toBeVisible()

    if (!scenario.docked) await openInspectorFromRow(row, page)
    await openDynamicsPanel(page)
    const measurements = {
      rows: await measureRows(page),
      next: await measureCell(row, '.concise-next-action'),
      due: await measureCell(row, '.concise-due'),
      evidence: await page.locator('.task-card-section[data-section-id="dynamics"]').textContent(),
    }
    await attach(testInfo, `concise-${scenario.slug}-geometry`, measurements)
    await page.screenshot({ path: testInfo.outputPath(`concise-${scenario.slug}-1440x900.png`) })

    expectText(measurements.next, '下一行动：完成第 1 个接口的自动化验收')
    expectText(measurements.due, '硬截止：2999-12-31')
    expect(measurements.evidence).toContain('来源：CI #800')
    expect(measurements.evidence).toContain('0 天前')
    expect(measurements.rows.fullyVisibleRows).toBeGreaterThanOrEqual(8)
    expect(measurements.rows.minimumRowHeight).toBeGreaterThanOrEqual(44)
    expect(measurements.rows.rootWidth).toBeLessThanOrEqual(1440)
    expect(measurements.rows.bodyWidth).toBeLessThanOrEqual(1440)
    expect(measurements.rows.overlaps).toEqual([])
    expect(pageErrors).toEqual([])
  })
}

test('keeps 120-task concise facts, virtualization, inspector evidence and waiting facts', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await routeSnapshot(page, scaleSnapshot, SCALE_CLOCK)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  await revealWorkspaceList(page)
  const first = page.locator('.concise-row[data-task-id="scale-task-013"]')
  await expect(first).toBeVisible()
  await openInspectorFromRow(first, page)
  await openDynamicsPanel(page)
  const initial = {
    rows: await measureRows(page),
    next: await measureCell(first, '.concise-next-action'),
    due: await measureCell(first, '.concise-due'),
    evidence: await page.locator('.task-card-section[data-section-id="dynamics"]').textContent(),
  }
  await attach(testInfo, 'concise-scale-geometry', initial)
  await page.screenshot({ path: testInfo.outputPath('scale-concise-1440x900.png') })
  expect.soft(initial.rows.logicalRows).toBe(120)
  expect.soft(initial.rows.mountedRows).toBeLessThan(60)
  expect.soft(initial.rows.fullyVisibleRows).toBeGreaterThanOrEqual(8)
  expect.soft(initial.rows.minimumRowHeight).toBeGreaterThanOrEqual(44)
  expect.soft(initial.rows.rootWidth).toBeLessThanOrEqual(1440)
  expect.soft(initial.rows.bodyWidth).toBeLessThanOrEqual(1440)
  expect.soft(initial.rows.overlaps).toEqual([])
  expectText(initial.next, '下一行动：补充第 13 个接口的自动化验收')
  expectText(initial.due, '计划结束：2026-11-14')
  expect(initial.evidence).toContain('来源：CI #5060')
  expect(initial.evidence).toContain('0 天前')

  await page.goto(`/?q=${encodeURIComponent('规模任务 059')}`)
  await revealWorkspaceList(page)
  const conflict = page.locator('.concise-row[data-task-id="scale-task-059"]')
  await expect(conflict).toBeVisible()
  await openInspectorFromRow(conflict, page)
  await openDynamicsPanel(page)
  const conflictEvidence = await page.locator('.task-card-section[data-section-id="dynamics"]').textContent()
  await attach(testInfo, 'concise-scale-conflict-evidence', { text: conflictEvidence })
  await page.screenshot({ path: testInfo.outputPath('scale-concise-conflict-1440x900.png') })
  expect(conflictEvidence).toContain('来源：CI #5290')
  expect(conflictEvidence).toContain('需人工核对')

  await page.goto(`/?q=${encodeURIComponent('规模任务 011')}`)
  await revealWorkspaceList(page)
  const waitingRow = page.locator('.concise-row[data-task-id="scale-task-011"]')
  await expect(waitingRow).toBeVisible()
  await openInspectorFromRow(waitingRow, page)
  // MIGRATED: cold opens are clean; waiting facts live in the 等待与阻塞 section.
  await openCardMenu(page)
  await openCardSection(page, 'waiting')
  const waitingSection = page.locator('.task-card-section[data-section-id="waiting"]')
  const waitingText = await waitingSection.textContent()
  // REAL SNAPSHOT READ: assert the waiting facts on the served /api/snapshot
  // response the app consumed (route-backed scale data, not a SQLite claim),
  // instead of re-reading this file's local fixture object.
  expect((await servedSnapshot(page)).tasks.find((task) => task.id === 'scale-task-011')!.waitingFor)
    .toMatchObject({ person: '检视人 11', nextFollowUp: '2026-11-20' })
  const rowHeight = await waitingRow.evaluate((element) => element.getBoundingClientRect().height)
  await attach(testInfo, 'concise-scale-waiting-fact', { text: waitingText, rowHeight })
  await page.screenshot({ path: testInfo.outputPath('scale-concise-waiting-1440x900.png') })
  expect(waitingText).toContain('检视人 11')
  expect(waitingText).toContain('2026-11-20')
  expect(rowHeight).toBeGreaterThanOrEqual(44)
  expect(pageErrors).toEqual([])
})

test('keeps concise facts and inspector evidence visible in the docked narrow-desktop range', async ({ page }, testInfo) => {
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
    await revealWorkspaceList(page)
    const row = page.locator('.concise-row[data-task-id="layout-task-1"]')
    await expect(row).toBeVisible()

    await openDynamicsPanel(page)
    const measurements = {
      rows: await measureRows(page),
      next: await measureCell(row, '.concise-next-action'),
      due: await measureCell(row, '.concise-due'),
      evidence: await page.locator('.task-card-section[data-section-id="dynamics"]').textContent(),
    }
    await attach(testInfo, `concise-docked-${width}-geometry`, measurements)
    await page.screenshot({ path: testInfo.outputPath(`concise-docked-${width}x900.png`) })

    expectText(measurements.next, '下一行动：完成第 1 个接口的自动化验收')
    expectText(measurements.due, '硬截止：2999-12-31')
    expect(measurements.evidence).toContain('来源：CI #800')
    expect(measurements.evidence).toContain('0 天前')
    expect(measurements.rows.minimumRowHeight).toBeGreaterThanOrEqual(44)
    expect(measurements.rows.rootWidth).toBeLessThanOrEqual(width)
    expect(measurements.rows.bodyWidth).toBeLessThanOrEqual(width)
    expect(measurements.rows.overlaps).toEqual([])
    expect(pageErrors).toEqual([])
  }
})

test('retains full extreme waiting facts in the inspector without dense-row placeholders', async ({ page }, testInfo) => {
  const snapshot = structuredClone(scaleSnapshot)
  const waitingTask = snapshot.tasks.find((task) => task.id === 'scale-task-011')!
  const longPerson = `检视人-${'X'.repeat(320)}`
  waitingTask.waitingFor = { ...waitingTask.waitingFor!, person: longPerson }
  await routeSnapshot(page, snapshot, SCALE_CLOCK)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/?q=${encodeURIComponent('规模任务 011')}`)
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  const row = page.locator('.concise-row[data-task-id="scale-task-011"]')
  await expect(row).toBeVisible()
  await openInspectorFromRow(row, page)
  // MIGRATED: the extreme name is pinned in the visible waiting section, not a ⋯ panel.
  await openCardMenu(page)
  await openCardSection(page, 'waiting')
  const waitingSection = page.locator('.task-card-section[data-section-id="waiting"]')
  const waitingText = await waitingSection.textContent()
  const rowHeight = await row.evaluate((element) => element.getBoundingClientRect().height)
  await attach(testInfo, 'concise-extreme-waiting-fact', { text: waitingText, rowHeight })
  expect(waitingText).toContain(longPerson)
  expect(waitingText).not.toContain('未提供')
  await expect(waitingSection.getByLabel('等待谁（人名）')).toHaveValue(longPerson)
  expect(rowHeight).toBeGreaterThanOrEqual(44)
})
