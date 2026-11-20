import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { applyTaskFilter } from '../src/web/workspace/filter-tasks'
import { DEFAULT_WORKSPACE_VIEW_STATE } from '../src/web/workspace/types'
import { assertScaleFixture, SCALE_CLOCK, scaleSnapshot } from './seed-scale'

assertScaleFixture()

async function openScale(page: Page, width = 1440, height = 900, path = '/') {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(scaleSnapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date(SCALE_CLOCK) })
  await page.goto(path)
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  await settleVirtualMount(page)
}

async function activeTaskId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement ? active.dataset.primaryTask ?? null : null
  })
}

async function settleVirtualMount(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

test('seeds exactly 120/200/600 with meaningful ready, waiting, blocked, MR, long-title and strict-evidence states', async () => {
  expect(scaleSnapshot.tasks).toHaveLength(120)
  expect(scaleSnapshot.dependencies).toHaveLength(200)
  expect(scaleSnapshot.progressEntries).toHaveLength(600)
  expect(scaleSnapshot.dependencies.filter((dependency) => dependency.source === 'human-report')).toHaveLength(120)
  expect(scaleSnapshot.dependencies.filter((dependency) => dependency.source === 'ai-suggested')).toHaveLength(80)
  expect(scaleSnapshot.tasks.filter((task) => task.waitingFor)).toHaveLength(10)
  expect(scaleSnapshot.tasks.filter((task) => task.blockedPeople.length > 0)).toHaveLength(9)
  expect(scaleSnapshot.tasks.filter((task) => task.title.length > 60).length).toBeGreaterThanOrEqual(10)
  expect(scaleSnapshot.tasks.every((task) => task.externalRefs.length > 0)).toBe(true)
  expect(scaleSnapshot.progressEntries.every((entry) => entry.kind === 'external-evidence' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.observedAt))).toBe(true)
})

test('bounds Execution DOM while keeping 12 fully visible 42px desktop rows and no root overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  const measurements = await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.execution-row')]
    const bounds = rows.map((row) => ({ id: row.dataset.taskId, ...row.getBoundingClientRect().toJSON() }))
    const visible = bounds.filter((row) => row.height > 0 && row.top >= 0 && row.bottom <= innerHeight && row.left >= 0 && row.right <= innerWidth)
    return {
      logicalRows: Number(document.querySelector('.agenda-view')?.getAttribute('data-logical-count')),
      mountedRows: rows.length,
      mountedIds: rows.map((row) => row.dataset.taskId),
      fullyVisibleRows: visible.length,
      visibleIds: visible.map((row) => row.id),
      minimumDesktopHeight: Math.min(...bounds.map((row) => row.height)),
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      offscreen110Absent: !document.querySelector('[data-task-id="scale-task-110"]'),
    }
  })
  await attach(testInfo, 'execution-desktop-scale', measurements)
  await page.screenshot({ path: testInfo.outputPath('scale-execution-1440x900.png') })
  expect(measurements.logicalRows).toBe(120)
  expect(measurements.mountedRows).toBeLessThan(60)
  expect(measurements.fullyVisibleRows).toBeGreaterThanOrEqual(12)
  expect(measurements.minimumDesktopHeight).toBe(42)
  expect(measurements.offscreen110Absent).toBe(true)
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('uses one aligned bounded range for both Gantt sides and preserves full-domain geometry', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page, 1440, 900, '/?view=gantt')
  const measurements = await page.evaluate(() => {
    const left = [...document.querySelectorAll<HTMLElement>('.gantt-task-list-row')]
    const right = [...document.querySelectorAll<HTMLElement>('.gantt-timeline-row')]
    const rightById = new Map(right.map((row) => [row.dataset.timelineTaskId, row]))
    const deltas = left.flatMap((row) => {
      const peer = rightById.get(row.dataset.taskId)
      if (!peer) return []
      return [Math.abs(row.getBoundingClientRect().top - peer.getBoundingClientRect().top)]
    })
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')!
    return {
      logicalRows: Number(document.querySelector('.gantt-task-list-body')?.getAttribute('data-logical-count')),
      leftMounted: left.length,
      rightMounted: right.length,
      maximumAlignmentDelta: deltas.length ? Math.max(...deltas) : null,
      mountedIdsMatch: left.every((row) => rightById.has(row.dataset.taskId)) && left.length === right.length,
      offscreen110Absent: !document.querySelector('[data-task-id="scale-task-110"]') && !document.querySelector('[data-timeline-task-id="scale-task-110"]'),
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      dependencyLines: document.querySelectorAll('[data-dependency-id]').length,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
    }
  })
  await attach(testInfo, 'gantt-desktop-scale', measurements)
  await page.screenshot({ path: testInfo.outputPath('scale-gantt-1440x900.png') })
  expect(measurements.logicalRows).toBe(120)
  expect(measurements.leftMounted).toBeLessThan(40)
  expect(measurements.rightMounted).toBe(measurements.leftMounted)
  expect(measurements.mountedIdsMatch).toBe(true)
  expect(measurements.maximumAlignmentDelta).toBe(0)
  expect(measurements.offscreen110Absent).toBe(true)
  expect(measurements.scrollHeight).toBeGreaterThan(measurements.clientHeight)
  expect(measurements.dependencyLines).toBeGreaterThan(0)
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('moves j/k to far-offscreen logical Execution tasks, compares, opens and returns to the exact origin', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  const first = page.locator('.execution-row').first()
  await first.focus()
  const origin = await activeTaskId(page)
  const initiallyMounted = await page.locator('.execution-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-task-id')))
  for (let index = 0; index < 119; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const far = await activeTaskId(page)
  expect(far).not.toBeNull()
  expect(far).not.toBe(origin)
  expect(initiallyMounted).not.toContain(far)
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await page.keyboard.press('x')
  await expect(page.locator(`[data-primary-task="${far}"] .compare-toggle`)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('complementary', { name: '比较选择' })).toContainText('已选 1 项')
  await page.screenshot({ path: testInfo.outputPath('scale-execution-far-offscreen-keyboard.png') })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await settleVirtualMount(page)
  expect(await activeTaskId(page)).toBe(far)
  await page.keyboard.press('k')
  await settleVirtualMount(page)
  const previous = await activeTaskId(page)
  expect(previous).not.toBeNull()
  expect(previous).not.toBe(far)
  await attach(testInfo, 'execution-offscreen-keyboard', { origin, far, previous, initiallyMountedCount: initiallyMounted.length })
  expect(pageErrors).toEqual([])
})

test('moves keyboard focus through far-offscreen Gantt rows without diverging either side', async ({ page }, testInfo) => {
  await openScale(page, 1440, 900, '/?view=gantt')
  const first = page.locator('.gantt-task-open').first()
  await first.focus()
  const origin = await activeTaskId(page)
  const initiallyMounted = await page.locator('.gantt-task-open').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-primary-task')))
  for (let index = 0; index < 119; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const far = await activeTaskId(page)
  expect(far).not.toBe(origin)
  expect(initiallyMounted).not.toContain(far)
  expect(await page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const alignment = await page.locator(`[data-task-id="${far}"]`).evaluate((row) => {
    const peer = document.querySelector<HTMLElement>(`[data-timeline-task-id="${row.getAttribute('data-task-id')}"]`)
    return peer ? Math.abs(row.getBoundingClientRect().top - peer.getBoundingClientRect().top) : null
  })
  expect(alignment).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('scale-gantt-far-offscreen-keyboard.png') })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await settleVirtualMount(page)
  expect(await activeTaskId(page)).toBe(far)
  await attach(testInfo, 'gantt-offscreen-keyboard', { origin, far, alignment, initiallyMountedCount: initiallyMounted.length })
})

test('measures each real-Chrome input-to-painted-results filter update below 100ms without dropping domain facts', async ({ page }, testInfo) => {
  await openScale(page)
  await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', '120')
  const searches = ['批量查询', '等待评审 第', 'MR !1120', '没有匹配']
  const measurements: Array<{ query: string; results: number; inputAt: number; paintedAt: number; durationMs: number }> = []
  for (const query of searches) {
    const results = applyTaskFilter(scaleSnapshot, { ...DEFAULT_WORKSPACE_VIEW_STATE, search: query }, new Date(SCALE_CLOCK)).length
    await page.evaluate(({ expected }) => {
      const view = document.querySelector<HTMLElement>('.workspace-view')!
      const input = document.querySelector<HTMLInputElement>('.workspace-search input')!
      const result = new Promise<{ inputAt: number; paintedAt: number; durationMs: number }>((resolve) => {
        let inputAt: number | null = null
        const finish = () => {
          const startedAt = inputAt
          if (startedAt === null || Number(view.dataset.resultCount) !== expected) return
          requestAnimationFrame(() => {
            const paintedAt = performance.now()
            observer.disconnect()
            resolve({ inputAt: startedAt, paintedAt, durationMs: paintedAt - startedAt })
          })
        }
        const observer = new MutationObserver(finish)
        observer.observe(view, { attributes: true, attributeFilter: ['data-result-count'] })
        input.addEventListener('input', () => {
          inputAt = performance.now()
          finish()
        }, { once: true })
      })
      Object.assign(window, { scaleFilterMeasurement: result })
    }, { expected: results })
    await page.getByLabel('搜索任务').fill(query)
    const timing = await page.evaluate(() => (window as unknown as { scaleFilterMeasurement: Promise<{ inputAt: number; paintedAt: number; durationMs: number }> }).scaleFilterMeasurement)
    measurements.push({ query, results, ...timing })
    await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', String(results))
  }
  await attach(testInfo, 'real-chrome-filter-timings', { measurements, worstMs: Math.max(...measurements.map((item) => item.durationMs)) })
  for (const measurement of measurements) expect(measurement.durationMs, measurement.query).toBeLessThan(100)
  expect(await page.locator('.snapshot-summary').textContent()).toContain('共 120 项任务')
  expect(scaleSnapshot.dependencies).toHaveLength(200)
  expect(scaleSnapshot.progressEntries).toHaveLength(600)
})
