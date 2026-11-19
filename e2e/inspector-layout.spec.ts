import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { populatedExecutionSnapshot } from './execution-fixture'

async function openWorkspace(
  page: Page,
  width: number,
  height: number,
  url = '/',
  snapshot: typeof populatedExecutionSnapshot = populatedExecutionSnapshot,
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
  await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
}

async function attachMeasurements(testInfo: TestInfo, name: string, measurements: unknown) {
  console.log(`${name}:`, JSON.stringify(measurements))
  await testInfo.attach(name, {
    body: JSON.stringify(measurements, null, 2),
    contentType: 'application/json',
  })
}

async function measureInspector(page: Page) {
  return page.evaluate(() => {
    const inspector = document.querySelector<HTMLElement>('.task-inspector')
    const bounds = inspector?.getBoundingClientRect()
    const controls = inspector
      ? [...inspector.querySelectorAll<HTMLElement>('button, input:not([type="checkbox"]), select, textarea, summary, a[href]')]
        .filter((control) => control.getClientRects().length > 0)
        .map((control) => {
          const rect = control.getBoundingClientRect()
          return {
            name: control.getAttribute('aria-label') ?? control.textContent ?? control.tagName,
            width: rect.width,
            height: rect.height,
          }
        })
      : []
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      inspector: bounds ? {
        x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
        right: bounds.right, bottom: bounds.bottom,
      } : null,
      activeElementLabel: document.activeElement?.getAttribute('aria-label') ?? null,
      visibleExecutionRows: [...document.querySelectorAll<HTMLElement>('.execution-row')].filter((row) => {
        const rect = row.getBoundingClientRect()
        return rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
      }).length,
      minimumControlWidth: controls.length > 0 ? Math.min(...controls.map((control) => control.width)) : null,
      minimumControlHeight: controls.length > 0 ? Math.min(...controls.map((control) => control.height)) : null,
      undersizedControls: controls.filter((control) => control.width < 44 || control.height < 44),
    }
  })
}

test('docks a populated desktop inspector beside execution rows with an active progress form', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900)

  const title = '接口 01：实现批量查询'
  const progress = page.getByRole('button', { name: `记录进展：${title}` })
  await progress.click()
  await expect(page.getByRole('complementary', { name: `任务检查器：${title}` })).toBeVisible()
  await expect(page.getByLabel('汇报说明')).toBeVisible()
  await expect(page.locator('.execution-row[data-task-id="layout-task-1"]')).toBeVisible()

  const measurements = await measureInspector(page)
  await attachMeasurements(testInfo, 'desktop-inspector-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('inspector-desktop-progress-1440x900.png') })

  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect.soft(measurements.inspector?.x ?? 0).toBeGreaterThan(0)
  expect.soft(measurements.inspector?.right ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(1440)
  expect.soft(measurements.inspector?.bottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(900)
  expect.soft(measurements.visibleExecutionRows).toBeGreaterThanOrEqual(6)
  expect(pageErrors).toEqual([])
})

test('uses a genuinely full-screen mobile evidence inspector and returns to the originating row', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 390, 844)

  const title = '接口 01：实现批量查询'
  const evidence = page.getByRole('button', { name: `添加证据：${title}` })
  await evidence.scrollIntoViewIfNeeded()
  await evidence.focus()
  await evidence.click()
  await expect(page.getByLabel('证据来源')).toBeVisible()

  const measurements = await measureInspector(page)
  await attachMeasurements(testInfo, 'mobile-inspector-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('inspector-mobile-evidence-390x844.png') })

  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(390)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(390)
  expect.soft(measurements.inspector).toMatchObject({ x: 0, y: 0, width: 390, height: 844, right: 390, bottom: 844 })
  expect.soft(measurements.undersizedControls).toEqual([])

  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-inspector')).toHaveCount(0)
  await expect(page.getByRole('button', { name: `添加证据：${title}` })).toBeFocused()
  const returnBounds = await page.getByRole('button', { name: `添加证据：${title}` }).boundingBox()
  expect(returnBounds).not.toBeNull()
  expect(returnBounds!.y).toBeGreaterThanOrEqual(0)
  expect(returnBounds!.y + returnBounds!.height).toBeLessThanOrEqual(844)
  expect(pageErrors).toEqual([])
})

test('keeps the narrow desktop dock boundary free of root and body overflow', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1100, 900)
  await page.getByRole('button', { name: '记录进展：接口 01：实现批量查询' }).click()
  await expect(page.getByLabel('汇报说明')).toBeVisible()

  const measurements = await measureInspector(page)
  console.log('narrow-desktop-inspector-measurements:', JSON.stringify(measurements))
  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(1100)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(1100)
  expect.soft(measurements.inspector?.right ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(1100)
  expect(pageErrors).toEqual([])
})

test('measures the real owner completion control in the mobile default reading view', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const acceptanceSnapshot = {
    ...populatedExecutionSnapshot,
    tasks: populatedExecutionSnapshot.tasks.map((task) => task.id === 'layout-task-1'
      ? {
          ...task,
          stageId: 'acceptance',
          criteria: [{ id: 'mobile-required', text: '所有者验收条件', required: true, satisfied: false }],
        }
      : task),
  }
  await openWorkspace(
    page,
    390,
    844,
    '/?selected=layout-task-1&inspector=1',
    acceptanceSnapshot,
  )
  const completion = page.getByRole('button', { name: '确认完成' })
  await completion.scrollIntoViewIfNeeded()
  await expect(completion).toBeVisible()
  const bounds = await completion.boundingBox()
  expect(bounds).not.toBeNull()
  const measurements = {
    viewport: { width: 390, height: 844 },
    completion: bounds,
    rootWidth: await page.evaluate(() => document.documentElement.scrollWidth),
    bodyWidth: await page.evaluate(() => document.body.scrollWidth),
  }
  await attachMeasurements(testInfo, 'mobile-owner-completion-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('inspector-mobile-owner-completion-390x844.png') })
  expect(bounds!.width).toBeGreaterThanOrEqual(44)
  expect(bounds!.height).toBeGreaterThanOrEqual(44)
  expect(measurements.rootWidth).toBeLessThanOrEqual(390)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(390)
  expect(pageErrors).toEqual([])
})

test('gives both sectional editor add buttons 44px mobile targets without overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 390, 844, '/?selected=layout-task-1&inspector=1&action=details')

  const addCriterion = page.getByRole('button', { name: '添加完成条件', exact: true })
  const addChecklistItem = page.getByRole('button', { name: '添加清单项', exact: true })
  await expect(addCriterion).toBeAttached()
  await expect(addChecklistItem).toBeAttached()
  await addChecklistItem.scrollIntoViewIfNeeded()
  const criterionBounds = await addCriterion.boundingBox()
  const checklistBounds = await addChecklistItem.boundingBox()
  expect(criterionBounds).not.toBeNull()
  expect(checklistBounds).not.toBeNull()
  const measurements = {
    viewport: { width: 390, height: 844 },
    addButtons: [
      { name: '添加完成条件', ...criterionBounds },
      { name: '添加清单项', ...checklistBounds },
    ],
    rootWidth: await page.evaluate(() => document.documentElement.scrollWidth),
    bodyWidth: await page.evaluate(() => document.body.scrollWidth),
  }
  await attachMeasurements(testInfo, 'mobile-details-add-button-measurements', measurements)
  await page.screenshot({ path: testInfo.outputPath('inspector-mobile-details-390x844.png') })

  for (const bounds of [criterionBounds!, checklistBounds!]) {
    expect(bounds.width).toBeGreaterThanOrEqual(44)
    expect(bounds.height).toBeGreaterThanOrEqual(44)
  }
  expect(measurements.rootWidth).toBeLessThanOrEqual(390)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(390)
  expect(pageErrors).toEqual([])
})

for (const scenario of [
  { view: '看板', slug: 'board' },
  { view: '任务地图', slug: 'map' },
  { view: '甘特图', slug: 'gantt' },
]) {
  test(`keeps a populated ${scenario.view} default inspector inside the desktop viewport`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openWorkspace(page, 1100, 900, `/?view=${scenario.slug}&selected=layout-task-1&inspector=1`)
    await expect(page.getByRole('heading', { name: '真实进展、执行与验收' })).toBeVisible()

    const measurements = await measureInspector(page)
    const scrolling = await page.locator('.inspector-content').evaluate((content) => {
      const maximum = content.scrollHeight - content.clientHeight
      content.scrollTop = content.scrollHeight
      return {
        clientHeight: content.clientHeight,
        scrollHeight: content.scrollHeight,
        maximum,
        reachedScrollTop: content.scrollTop,
      }
    })
    await attachMeasurements(testInfo, `${scenario.slug}-default-inspector-measurements`, { ...measurements, scrolling })
    if (scenario.slug === 'board') {
      await page.locator('.inspector-content').evaluate((content) => { content.scrollTop = 0 })
      await page.screenshot({ path: testInfo.outputPath('inspector-board-default-1100x900.png') })
    }

    expect.soft(measurements.rootWidth).toBeLessThanOrEqual(1100)
    expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(1100)
    expect.soft(measurements.inspector?.bottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(900)
    expect.soft(scrolling.maximum).toBeGreaterThan(0)
    expect.soft(scrolling.reachedScrollTop).toBe(scrolling.maximum)
    expect(pageErrors).toEqual([])
  })
}

test('restores every URL-selected inspector action after reload', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1&action=progress')
  await expect(page.getByLabel('汇报说明')).toBeVisible()

  for (const scenario of [
    { action: 'evidence', label: '证据来源' },
    { action: 'waiting', label: '等待对象' },
    { action: 'details', label: '任务标题' },
  ]) {
    await page.goto(`/?selected=layout-task-1&inspector=1&action=${scenario.action}`)
    await expect(page.getByLabel(scenario.label)).toBeVisible()
    await page.reload()
    await expect(page.getByLabel(scenario.label)).toBeVisible()
  }
  expect(pageErrors).toEqual([])
})
