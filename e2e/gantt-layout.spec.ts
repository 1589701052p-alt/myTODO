import { resolve } from 'node:path'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { populatedGanttSnapshot } from './gantt-fixture'
import { openCardAction } from './fixtures'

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
    const taskFacts = listRows.map((row) => {
      const opener = row.querySelector<HTMLElement>('.gantt-task-open')
      const title = row.querySelector('.gantt-task-title')?.textContent?.trim() ?? ''
      const dateText = row.querySelector('.gantt-task-dates')?.textContent?.trim() ?? ''
      const accessibleName = opener?.getAttribute('aria-label') ?? ''
      return { taskId: row.dataset.taskId ?? '', title, dateText, accessibleName }
    })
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
    const taskListElement = document.querySelector<HTMLElement>('.gantt-task-list')
    const timelineTaskIds = timelineRows.map((row) => row.dataset.timelineTaskId ?? '')
    const barTaskIds = bars.map((bar) => bar.taskId ?? '')
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      listRowCount: listRows.length,
      timelineRowCount: timelineRows.length,
      listTaskIds: listRows.map((row) => row.dataset.taskId ?? ''),
      duplicateListTaskIds: listRows.map((row) => row.dataset.taskId ?? '').filter((id, index, all) => all.indexOf(id) !== index),
      timelineTaskIds,
      duplicateTimelineTaskIds: timelineTaskIds.filter((id, index, all) => all.indexOf(id) !== index),
      duplicateBarTaskIds: barTaskIds.filter((id, index, all) => all.indexOf(id) !== index),
      incompleteTaskFacts: taskFacts.filter((fact) => !fact.accessibleName.includes(fact.title)
        || !fact.dateText || !fact.accessibleName.includes(fact.dateText)),
      invalidRowHeights: [...listRows, ...timelineRows].flatMap((row) => {
        const height = row.getBoundingClientRect().height
        return height === 64 ? [] : [{ taskId: row.dataset.taskId ?? row.dataset.timelineTaskId ?? '', height }]
      }),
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
      taskList: rect(taskListElement),
      timelineViewportWidth: scroller && taskListElement
        ? scroller.clientWidth - taskListElement.getBoundingClientRect().width
        : null,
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
  { zoom: 'day', button: '按日显示', expectedTick: '11月1日', screenshot: 'task-9-gantt-day-desktop-1440x900.png' },
  { zoom: 'week', button: '按周显示', expectedTick: '10月26日', screenshot: 'task-9-gantt-week-desktop-1440x900.png' },
  { zoom: 'month', button: '按月显示', expectedTick: '11月1日', screenshot: 'task-9-gantt-month-desktop-1440x900.png' },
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

test('shows the execution status of every task row', async ({ page }) => {
  await openGantt(page)
  const statuses = await page.locator('.gantt-task-status').allTextContents()
  expect(statuses.length).toBeGreaterThan(0)
  for (const status of statuses) {
    // The list's word for the task's own status, never the card's.
    expect(status).toMatch(/进行中|等待中|阻塞中/)
    expect(status).not.toMatch(/可推进|已结束/)
  }
  // MIGRATED (2026-12-21): a blocked or waiting row says so; the cross-check with the list is in blocked-waiting-labels.spec.ts.
  expect(statuses.some((status) => status.includes('阻塞中'))).toBe(true)
})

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
  // Cold opens are the clean card; the date editor is the explicit ⋯ action.
  await openCardAction(page, '打开完整编辑器')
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

for (const width of [390, 320] as const) {
  for (const scenario of [
    { zoom: 'day', button: '按日显示', expectedTick: '11月1日' },
    { zoom: 'week', button: '按周显示', expectedTick: '10月26日' },
    { zoom: 'month', button: '按月显示', expectedTick: '11月1日' },
  ] as const) {
    test(`keeps the ${scenario.zoom} timeline usable and navigable at ${width}x844`, async ({ page }, testInfo) => {
      const pageErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      await openGantt(page, width, 844)
      if (scenario.zoom !== 'day') await page.getByRole('button', { name: scenario.button }).click()
      await expect(page.getByRole('button', { name: scenario.button })).toHaveAttribute('aria-pressed', 'true')

      const before = await measureGantt(page)
      const evidencePrefix = process.env.GANTT_EVIDENCE_PREFIX ?? 'task-9-r1'
      await attach(testInfo, `${evidencePrefix}-${scenario.zoom}-mobile-${width}x844-measurements`, before)
      await page.screenshot({
        path: resolve(evidenceDirectory, `${evidencePrefix}-gantt-${scenario.zoom}-mobile-${width}x844.png`),
        fullPage: true,
      })

      expect(before.listRowCount).toBe(19)
      expect(before.timelineRowCount).toBe(19)
      expect(before.duplicateListTaskIds).toEqual([])
      expect(before.duplicateTimelineTaskIds).toEqual([])
      expect(before.duplicateBarTaskIds).toEqual([])
      expect(before.listTaskIds).toEqual(before.timelineTaskIds)
      expect(before.legacyCardCount).toBe(0)
      expect(before.scheduledBarCount).toBe(16)
      expect(before.nonFocusableBars).toEqual([])
      expect(before.unscheduledTimelineRows).toEqual(['gantt-missing', 'gantt-start-only', 'gantt-invalid'])
      expect(before.incompleteTaskFacts).toEqual([])
      expect(before.invalidRowHeights).toEqual([])
      expect(before.tickOverlaps).toEqual([])
      expect(before.tickTexts).toContain(scenario.expectedTick)
      expect(before.maxRowAlignmentDelta).toBe(0)
      expect(before.undersizedControls).toEqual([])
      expect(before.rootWidth).toBe(width)
      expect(before.bodyWidth).toBe(width)
      expect(before.scroller?.scrollWidth ?? 0).toBeGreaterThan(before.scroller?.clientWidth ?? Number.MAX_SAFE_INTEGER)
      // The sticky task presentation must leave a genuinely readable timeline, not a sliver.
      expect.soft(before.timelineViewportWidth ?? 0).toBeGreaterThanOrEqual(width === 390 ? 144 : 112)

      const reached = await page.locator('.gantt-planning-scroll').evaluate((scroller) => {
        scroller.scrollLeft = scroller.scrollWidth
        scroller.scrollTop = 240
        return {
          scrollLeft: scroller.scrollLeft,
          scrollTop: scroller.scrollTop,
        }
      })
      const after = await measureGantt(page)
      await attach(testInfo, `${evidencePrefix}-${scenario.zoom}-mobile-${width}x844-scrolled`, { reached, after })
      expect(reached.scrollLeft).toBeGreaterThan(0)
      expect(after.scroller?.scrollLeft).toBe(reached.scrollLeft)
      expect(reached.scrollTop).toBe(240)
      expect(after.taskList?.x).toBeCloseTo(before.taskList!.x, 1)
      expect(after.taskHeader?.x).toBeCloseTo(before.taskHeader!.x, 1)
      expect(after.taskHeader?.y).toBeCloseTo(before.taskHeader!.y, 1)
      expect(after.timelineHeader?.y).toBeCloseTo(before.timelineHeader!.y, 1)
      expect(after.maxRowAlignmentDelta).toBe(0)
      expect(after.invalidRowHeights).toEqual([])
      expect(after.rootWidth).toBe(width)
      expect(after.bodyWidth).toBe(width)

      const successorBar = page.getByRole('button', { name: /^打开任务条：集成后续 MR/ })
      await successorBar.focus()
      await successorBar.press('Enter')
      await expect(page.getByRole('dialog', { name: '任务检查器：集成后续 MR' })).toBeVisible()
      await openCardAction(page, '打开完整编辑器')
      await expect(page.getByLabel('计划开始', { exact: true })).toHaveValue('2026-11-03')
      await page.getByRole('button', { name: '关闭任务检查器' }).press('Enter')
      await expect(successorBar).toBeFocused()
      await expectNoSeriousAxeViolations(page)
      expect(pageErrors).toEqual([])
    })
  }
}
