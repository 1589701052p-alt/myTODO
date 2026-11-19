import { resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { populatedGanttSnapshot } from './gantt-fixture'

const evidenceDirectory = resolve('.superpowers', 'sdd', '2026-11-19-developer-workbench-ux-redesign')

async function openGantt(page: Page, width = 1440, height = 900) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(populatedGanttSnapshot) })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto('/?view=gantt')
  await expect(page.getByText('当前快照版本：61，共 19 项任务')).toBeVisible()
  await expect(page.locator('.gantt-view')).toBeVisible()
}

async function measureGantt(page: Page) {
  return page.evaluate(() => {
    const visible = (element: Element) => element.getClientRects().length > 0
    const rect = (element: Element | null) => {
      if (!element) return null
      const bounds = element.getBoundingClientRect()
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, right: bounds.right, bottom: bounds.bottom }
    }
    const tickElements = [...document.querySelectorAll<HTMLElement | SVGElement>('.gantt-axis-label, .gantt-axis-tick text')]
      .filter(visible)
    const ticks = tickElements.map((element, index) => {
      let bounds: DOMRect
      if (element instanceof HTMLElement) {
        const range = document.createRange()
        range.selectNodeContents(element)
        bounds = range.getBoundingClientRect()
      } else {
        bounds = element.getBoundingClientRect()
      }
      return {
        index,
        text: element.textContent?.trim() ?? '',
        left: bounds.left,
        right: bounds.right,
        width: bounds.width,
        top: bounds.top,
        bottom: bounds.bottom,
      }
    }).sort((left, right) => left.left - right.left)
    const overlaps = ticks.slice(1).flatMap((tick, index) => {
      const previous = ticks[index]
      return tick.left < previous.right - 0.5 ? [{ previous: previous.text, current: tick.text, overlap: previous.right - tick.left }] : []
    })
    const bars = [...document.querySelectorAll<HTMLElement | SVGElement>('.gantt-view .gantt-bar')].map((bar) => ({
      taskId: bar.getAttribute('data-bar-task-id') ?? bar.getAttribute('data-task-id'),
      tag: bar.tagName,
      name: bar.getAttribute('aria-label'),
      tabIndex: 'tabIndex' in bar ? Number(bar.tabIndex) : -1,
      bounds: rect(bar),
    }))
    const listRows = [...document.querySelectorAll<HTMLElement>('.gantt-task-list-row')]
    const timelineRows = [...document.querySelectorAll<HTMLElement>('.gantt-timeline-row')]
    const timelineById = new Map(timelineRows.map((row) => [row.dataset.timelineTaskId, row]))
    const rowDeltas = listRows.flatMap((row) => {
      const timeline = timelineById.get(row.dataset.taskId)
      if (!timeline) return []
      return [Math.abs(row.getBoundingClientRect().top - timeline.getBoundingClientRect().top)]
    })
    const controls = [...document.querySelectorAll<HTMLElement>('.gantt-view button, .gantt-view summary')]
      .filter(visible)
      .map((control) => ({
        name: control.getAttribute('aria-label') ?? control.textContent?.trim() ?? control.tagName,
        width: control.getBoundingClientRect().width,
        height: control.getBoundingClientRect().height,
      }))
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      listRowCount: listRows.length,
      timelineRowCount: timelineRows.length,
      listTaskIds: listRows.map((row) => row.dataset.taskId ?? ''),
      duplicateListTaskIds: listRows.map((row) => row.dataset.taskId ?? '').filter((id, index, all) => all.indexOf(id) !== index),
      legacyCardCount: document.querySelectorAll('.gantt-task-row, .gantt-row-list').length,
      scheduledBarCount: document.querySelectorAll('.gantt-bar[data-bar-task-id]').length,
      bars,
      nonFocusableBars: bars.filter((bar) => bar.tabIndex < 0),
      unscheduledTimelineRows: timelineRows.filter((row) => row.dataset.scheduled === 'false').map((row) => row.dataset.timelineTaskId ?? ''),
      tickCount: ticks.length,
      tickTexts: ticks.map((tick) => tick.text),
      tickOverlaps: overlaps,
      maxRowAlignmentDelta: rowDeltas.length ? Math.max(...rowDeltas) : null,
      taskHeader: rect(document.querySelector('.gantt-task-header')),
      timelineHeader: rect(document.querySelector('.gantt-timeline-header')),
      taskList: rect(document.querySelector('.gantt-task-list')),
      scroller: scroller ? {
        ...rect(scroller),
        clientWidth: scroller.clientWidth,
        scrollWidth: scroller.scrollWidth,
        clientHeight: scroller.clientHeight,
        scrollHeight: scroller.scrollHeight,
        scrollLeft: scroller.scrollLeft,
        scrollTop: scroller.scrollTop,
      } : null,
      undersizedControls: controls.filter((control) => control.width < 44 || control.height < 44),
    }
  })
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  console.log(`${name}:`, JSON.stringify(value))
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

async function expectNoSeriousAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(results.violations.filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')).toEqual([])
}

for (const scenario of [
  { zoom: 'day', button: '按日显示', expectedTick: '2026-11-01', screenshot: 'task-9-gantt-day-desktop-1440x900.png' },
  { zoom: 'week', button: '按周显示', expectedTick: '2026-10-26', screenshot: 'task-9-gantt-week-desktop-1440x900.png' },
  { zoom: 'month', button: '按月显示', expectedTick: '2026-11-01', screenshot: 'task-9-gantt-month-desktop-1440x900.png' },
] as const) {
  test(`renders one non-overlapping integrated ${scenario.zoom} timeline at 1440x900`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openGantt(page)
    const baseline = await measureGantt(page)
    await attach(testInfo, `${scenario.zoom}-precontrol-browser-facts`, baseline)
    if (scenario.zoom !== 'day') await page.getByRole('button', { name: scenario.button }).click()
    await expect(page.getByRole('button', { name: scenario.button })).toHaveAttribute('aria-pressed', 'true')

    const measurements = await measureGantt(page)
    await attach(testInfo, `${scenario.zoom}-desktop-gantt-measurements`, measurements)
    await page.screenshot({ path: resolve(evidenceDirectory, scenario.screenshot), fullPage: true })

    expect(measurements.listRowCount).toBe(19)
    expect(measurements.timelineRowCount).toBe(19)
    expect(measurements.duplicateListTaskIds).toEqual([])
    expect(measurements.legacyCardCount).toBe(0)
    expect(measurements.scheduledBarCount).toBe(16)
    expect(measurements.nonFocusableBars).toEqual([])
    expect(measurements.unscheduledTimelineRows).toEqual(['gantt-missing', 'gantt-start-only', 'gantt-invalid'])
    expect(measurements.tickOverlaps).toEqual([])
    expect(measurements.tickTexts).toContain(scenario.expectedTick)
    expect(measurements.maxRowAlignmentDelta).toBe(0)
    expect(measurements.scroller?.height ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(630)
    expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
    expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
    await expectNoSeriousAxeViolations(page)
    expect(pageErrors).toEqual([])
  })
}

test('keeps headers fixed and rows synchronized while scrolling and reuses Inspector navigation and origin focus', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openGantt(page)
  const before = await measureGantt(page)
  const reached = await page.locator('.gantt-planning-scroll').evaluate((scroller) => {
    scroller.scrollLeft = 720
    scroller.scrollTop = 240
    return { scrollLeft: scroller.scrollLeft, scrollTop: scroller.scrollTop }
  })
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((scroller) => scroller.scrollTop)).toBe(240)
  const after = await measureGantt(page)
  await attach(testInfo, 'desktop-gantt-scroll-measurements', { before, after, reached })
  await page.screenshot({ path: resolve(evidenceDirectory, 'task-9-gantt-scrolled-desktop-1440x900.png'), fullPage: true })

  expect(reached.scrollLeft).toBeGreaterThan(0)
  expect(reached.scrollTop).toBe(240)
  expect(after.taskHeader?.x).toBeCloseTo(before.taskHeader!.x, 1)
  expect(after.taskHeader?.y).toBeCloseTo(before.taskHeader!.y, 1)
  expect(after.taskList?.x).toBeCloseTo(before.taskList!.x, 1)
  expect(after.timelineHeader?.y).toBeCloseTo(before.timelineHeader!.y, 1)
  expect(after.maxRowAlignmentDelta).toBe(0)

  const successorBar = page.getByRole('button', { name: /^打开任务条：集成后续 MR/ })
  await successorBar.focus()
  await successorBar.press('Enter')
  await expect(page.getByRole('complementary', { name: '任务检查器：集成后续 MR' })).toBeVisible()
  await expect(page.getByLabel('计划开始', { exact: true })).toHaveValue('2026-11-03')
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(successorBar).toBeFocused()

  await page.getByText(/依赖与冲突导航/).click()
  await page.getByRole('button', { name: '打开前置任务：鉴权前置 MR' }).click()
  await expect(page.getByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeVisible()
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await page.getByRole('button', { name: '打开冲突任务：集成后续 MR' }).click()
  await expect(page.getByRole('complementary', { name: '任务检查器：集成后续 MR' })).toBeVisible()
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expectNoSeriousAxeViolations(page)
  expect(pageErrors).toEqual([])
})

test('keeps the mobile timeline internally reachable with 44px controls and no root overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openGantt(page, 390, 844)
  const before = await measureGantt(page)
  const reachedScrollLeft = await page.locator('.gantt-planning-scroll').evaluate((scroller) => {
    scroller.scrollLeft = 600
    return scroller.scrollLeft
  })
  const after = await measureGantt(page)
  const measurements = { before, after, reachedScrollLeft }
  await attach(testInfo, 'mobile-gantt-measurements', measurements)
  await page.screenshot({ path: resolve(evidenceDirectory, 'task-9-gantt-mobile-390x844.png'), fullPage: true })

  expect(before.listRowCount).toBe(19)
  expect(before.tickOverlaps).toEqual([])
  expect(before.undersizedControls).toEqual([])
  expect(before.scroller?.scrollWidth ?? 0).toBeGreaterThan(before.scroller?.clientWidth ?? Number.MAX_SAFE_INTEGER)
  expect(reachedScrollLeft).toBeGreaterThan(0)
  expect(after.taskList?.x).toBeCloseTo(before.taskList!.x, 1)
  expect(after.taskHeader?.x).toBeCloseTo(before.taskHeader!.x, 1)
  expect(after.maxRowAlignmentDelta).toBe(0)
  expect(after.rootWidth).toBeLessThanOrEqual(390)
  expect(after.bodyWidth).toBeLessThanOrEqual(390)
  for (const button of ['按周显示', '按月显示']) {
    await page.getByRole('button', { name: button }).click()
    const zoomed = await measureGantt(page)
    await attach(testInfo, `mobile-${button}-measurements`, zoomed)
    expect(zoomed.undersizedControls).toEqual([])
    expect(zoomed.tickOverlaps).toEqual([])
    expect(zoomed.rootWidth).toBeLessThanOrEqual(390)
    expect(zoomed.bodyWidth).toBeLessThanOrEqual(390)
  }
  await expectNoSeriousAxeViolations(page)
  expect(pageErrors).toEqual([])
})
