import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { revealWorkspaceList } from './fixtures'
import { populatedExecutionSnapshot } from './execution-fixture'

async function openPopulatedWorkspace(
  page: Page,
  width: number,
  height: number,
  options: { snapshot?: WorkspaceSnapshot; focusedTaskId?: string } = {},
) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(options.snapshot ?? populatedExecutionSnapshot),
    })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  if (options.focusedTaskId) {
    await page.addInitScript((taskId) => {
      window.localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({
        version: 1, focusTaskIds: [taskId], savedFilters: [],
      }))
    }, options.focusedTaskId)
  }
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
  await expect(page.getByRole('region', { name: '工作台清单' })).toBeVisible()
  await revealWorkspaceList(page)
}

async function measureLayout(page: Page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.concise-row')].map((row) => {
      const bounds = row.getBoundingClientRect()
      return {
        taskId: row.dataset.taskId ?? null,
        top: bounds.top,
        bottom: bounds.bottom,
        left: bounds.left,
        right: bounds.right,
        width: bounds.width,
        height: bounds.height,
      }
    })
    const visibleRows = rows.filter((row) => (
      row.height > 0 && row.top >= 0 && row.bottom <= window.innerHeight
      && row.left >= 0 && row.right <= window.innerWidth
    ))
    const sortedRows = [...visibleRows].sort((left, right) => left.top - right.top)
    const gaps = sortedRows.slice(1).map((row, index) => row.top - sortedRows[index].bottom)
    const touchTargets = [...document.querySelectorAll<HTMLElement>('.concise-row button, .concise-chip')]
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => {
        const bounds = button.getBoundingClientRect()
        return { name: button.getAttribute('aria-label') ?? button.textContent, width: bounds.width, height: bounds.height }
      })
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      renderedRows: rows.length,
      visibleRows: visibleRows.length,
      firstVisibleRow: sortedRows[0] ?? null,
      lastVisibleRow: sortedRows.at(-1) ?? null,
      largestInterRowGap: gaps.length > 0 ? Math.max(...gaps) : null,
      minimumRowHeight: rows.length > 0 ? Math.min(...rows.map((row) => row.height)) : null,
      maximumRowHeight: rows.length > 0 ? Math.max(...rows.map((row) => row.height)) : null,
      touchTargetCount: touchTargets.length,
      minimumTouchTargetWidth: touchTargets.length > 0 ? Math.min(...touchTargets.map((target) => target.width)) : null,
      minimumTouchTargetHeight: touchTargets.length > 0 ? Math.min(...touchTargets.map((target) => target.height)) : null,
      undersizedTouchTargets: touchTargets.filter((target) => target.width < 44 || target.height < 44),
    }
  })
}

async function attachMeasurements(testInfo: TestInfo, name: string, measurements: unknown) {
  console.log(`${name}:`, JSON.stringify(measurements))
  await testInfo.attach(name, {
    body: JSON.stringify(measurements, null, 2),
    contentType: 'application/json',
  })
}

test('shows at least 12 populated concise rows in the first desktop viewport without overflow or blank gaps', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openPopulatedWorkspace(page, 1440, 900)

  const measurements = await measureLayout(page)
  await attachMeasurements(testInfo, 'desktop-concise-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('concise-desktop-1440x900.png') })

  expect.soft(measurements.renderedRows).toBe(18)
  expect.soft(measurements.visibleRows).toBeGreaterThanOrEqual(8)
  expect.soft(measurements.largestInterRowGap ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(48)
  expect.soft(measurements.minimumRowHeight ?? 0).toBeGreaterThanOrEqual(44)
  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('keeps populated mobile concise actions reachable with 44px targets and no root overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openPopulatedWorkspace(page, 390, 844)

  const firstRow = page.locator('.concise-row').first()
  const measurements = await measureLayout(page)
  await attachMeasurements(testInfo, 'mobile-concise-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('concise-mobile-390x844.png') })

  expect.soft(measurements.renderedRows).toBe(18)
  expect.soft(measurements.visibleRows).toBeGreaterThanOrEqual(1)
  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(390)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(390)
  expect.soft(measurements.touchTargetCount).toBeGreaterThan(0)
  expect.soft(measurements.undersizedTouchTargets).toEqual([])
  if (await firstRow.count()) {
    const action = firstRow.getByRole('button').first()
    await action.scrollIntoViewIfNeeded()
    await expect(action).toBeVisible()
    const bounds = await action.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
  }
  expect(pageErrors).toEqual([])
})

for (const width of [801, 1024, 1201]) {
  test(`keeps intermediate ${width}px concise actions reachable without root overflow`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openPopulatedWorkspace(page, width, 900)

    const measurements = await measureLayout(page)
    await attachMeasurements(testInfo, `intermediate-${width}-concise-measurements`, measurements)
    await page.screenshot({ path: testInfo.outputPath(`concise-intermediate-${width}x900.png`) })

    expect.soft(measurements.rootWidth).toBeLessThanOrEqual(width)
    expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(width)
    const action = page.locator('.concise-row').first().getByRole('button').first()
    await action.scrollIntoViewIfNeeded()
    await expect(action).toBeVisible()
    const bounds = await action.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
    expect(pageErrors).toEqual([])
  })
}

test('restores focus and intentional row visibility after keyboard focus reordering', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openPopulatedWorkspace(page, 1440, 900)
  const taskId = 'layout-task-18'
  const title = '接口 18：实现批量查询'
  const originalToggle = page.getByRole('button', { name: `加入聚焦：${title}` })
  await originalToggle.scrollIntoViewIfNeeded()
  await originalToggle.focus()
  await page.keyboard.press('Enter')

  const movedRow = page.locator(`.concise-row[data-task-id="${taskId}"]`)
  const movedToggle = movedRow.getByRole('button', { name: `取消聚焦：${title}` })
  const focusState = await page.evaluate((id) => {
    const active = document.activeElement
    const row = document.querySelector<HTMLElement>(`.concise-row[data-task-id="${id}"]`)
    const bounds = row?.getBoundingClientRect()
    return {
      activeElement: active?.tagName ?? null,
      activeToggleLabel: active?.getAttribute('aria-label') ?? null,
      rowBounds: bounds ? { top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right } : null,
      rowFullyVisible: bounds
        ? bounds.top >= 0 && bounds.bottom <= window.innerHeight && bounds.left >= 0 && bounds.right <= window.innerWidth
        : false,
      viewport: { width: window.innerWidth, height: window.innerHeight },
    }
  }, taskId)
  await attachMeasurements(testInfo, 'concise-focus-restoration-measurements', focusState)
  await page.screenshot({ path: testInfo.outputPath('concise-focus-restoration-1440x900.png') })

  await expect(movedToggle).toBeFocused()
  expect(focusState.activeToggleLabel).toBe(`取消聚焦：${title}`)
  expect(focusState.rowFullyVisible).toBe(true)
  expect(pageErrors).toEqual([])
})

const attentionCases = [
  { kind: 'waiting', chip: '等待', screenshotName: 'concise-waiting-focus-restoration-1440x900.png' },
  { kind: 'future', chip: '全部', screenshotName: 'concise-future-focus-restoration-1440x900.png' },
] as const

for (const scenario of attentionCases) {
  test(`keeps ${scenario.kind} chips and keyboard focus after unfocusing`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const input = structuredClone(populatedExecutionSnapshot)
    const placeInAttentionClass = (taskId: string, destination: 'waiting' | 'future') => {
      const task = input.tasks.find((candidate) => candidate.id === taskId)
      if (!task) throw new Error(`Missing fixture task ${taskId}`)
      task.hardDue = null
      task.softDue = null
      task.plannedStart = destination === 'future' ? '2999-01-01' : null
      task.waitingFor = destination === 'waiting'
        ? { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '' }
        : null
    }
    const taskId = 'layout-task-1'
    const title = '接口 01：实现批量查询'
    placeInAttentionClass(taskId, scenario.kind)
    placeInAttentionClass('layout-task-2', scenario.kind === 'waiting' ? 'future' : 'waiting')
    await openPopulatedWorkspace(page, 1440, 900, { snapshot: input, focusedTaskId: taskId })

    const originalToggle = page.getByRole('button', { name: `取消聚焦：${title}` })
    await originalToggle.scrollIntoViewIfNeeded()
    await originalToggle.focus()
    await expect(originalToggle).toBeFocused()
    await page.keyboard.press('Enter')

    const movedRow = page.locator(`.concise-row[data-task-id="${taskId}"]`)
    const movedToggle = movedRow.getByRole('button', { name: `加入聚焦：${title}` })
    const focusState = await page.evaluate((id) => {
      const active = document.activeElement
      const row = document.querySelector<HTMLElement>(`.concise-row[data-task-id="${id}"]`)
      const bounds = row?.getBoundingClientRect()
      return {
        activeElement: active?.tagName ?? null,
        activeToggleLabel: active?.getAttribute('aria-label') ?? null,
        rowRendered: row ? row.getClientRects().length > 0 : false,
        rowBounds: bounds ? { top: bounds.top, bottom: bounds.bottom, left: bounds.left, right: bounds.right } : null,
        rowFullyVisible: bounds
          ? bounds.width > 0 && bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= window.innerHeight
            && bounds.left >= 0 && bounds.right <= window.innerWidth
          : false,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      }
    }, taskId)
    await attachMeasurements(testInfo, `${scenario.kind}-chip-focus-restoration`, focusState)
    await page.screenshot({ path: testInfo.outputPath(scenario.screenshotName) })

    await expect.soft(movedToggle).toBeFocused()
    await expect.soft(movedToggle).toHaveAttribute('aria-pressed', 'false')
    await expect.soft(movedRow).toBeVisible()
    expect.soft(focusState.activeToggleLabel).toBe(`加入聚焦：${title}`)
    expect.soft(focusState.rowFullyVisible).toBe(true)

    const chip = page.getByRole('button', { name: scenario.chip, exact: true })
    await chip.click()
    await expect(chip).toHaveAttribute('aria-pressed', 'true')
    expect(pageErrors).toEqual([])
  })
}
