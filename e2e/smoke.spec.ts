import { expect, test } from '@playwright/test'

test('loads the workbench in system Chrome without uncaught page errors', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')

  await expect(page.getByRole('heading', { name: '个人任务工作台', exact: true })).toBeVisible()
  await expect(page.getByLabel('搜索任务')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('workspace-desktop.png'), fullPage: true })
  expect(pageErrors).toEqual([])
})

test('keeps all three views reachable in the mobile shell without body overflow', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  const navigation = page.getByRole('navigation', { name: '主导航' })
  for (const label of ['任务工作台', '甘特图', '修改历史']) {
    const button = navigation.getByRole('button', { name: label, exact: true })
    await expect(button).toBeVisible()
    const bounds = await button.boundingBox()
    expect(bounds).not.toBeNull()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390)
    await button.click()
    await expect(page.getByRole('heading', { name: label, exact: true })).toBeVisible()
    const dimensions = await page.evaluate(() => ({
      bodyWidth: document.body.scrollWidth,
      viewportWidth: window.innerWidth,
    }))
    expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.viewportWidth)
  }
  await navigation.getByRole('button', { name: '任务工作台', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('workspace-mobile-closed.png'), fullPage: true })
  await expect(page.getByRole('link', { name: '导出 JSON' })).toBeHidden()
  await page.getByRole('button', { name: '更多操作' }).click()
  await expect(page.getByRole('link', { name: '导出 JSON' })).toBeVisible()
  await expect(page.getByRole('button', { name: '立即同步' })).toBeVisible()

  const dimensions = await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    viewportWidth: window.innerWidth,
  }))
  expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.viewportWidth)
  await page.screenshot({ path: testInfo.outputPath('workspace-mobile-overflow.png'), fullPage: true })
})

test('keeps the desktop saved-filter library within the viewport', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')

  await page.locator('.saved-filters-menu > summary').click()
  const popover = page.locator('.saved-filter-popover')
  await expect(popover).toBeVisible()
  const popoverBounds = await popover.boundingBox()
  expect(popoverBounds).not.toBeNull()
  const measurements = await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    rootWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
  }))
  const actual = { ...measurements, popover: popoverBounds }
  console.log('Desktop saved-filter measurements:', JSON.stringify(actual))
  await testInfo.attach('desktop-saved-filter-measurements', {
    body: JSON.stringify(actual, null, 2),
    contentType: 'application/json',
  })
  await page.screenshot({ path: testInfo.outputPath('workspace-desktop-filter-open.png'), fullPage: true })

  expect.soft(popoverBounds!.x).toBeGreaterThanOrEqual(0)
  expect.soft(popoverBounds!.x + popoverBounds!.width).toBeLessThanOrEqual(measurements.viewportWidth)
  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(measurements.viewportWidth)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(measurements.viewportWidth)
})

test('gives the mobile advanced-filter disclosure a 44px touch target without overflow', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')

  const summary = page.locator('.advanced-filters > summary')
  await expect(summary).toBeVisible()
  const summaryBounds = await summary.boundingBox()
  expect(summaryBounds).not.toBeNull()
  const measurements = await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    rootWidth: document.documentElement.scrollWidth,
    viewportWidth: window.innerWidth,
  }))
  const actual = { ...measurements, summary: summaryBounds }
  console.log('Mobile advanced-filter measurements:', JSON.stringify(actual))
  await testInfo.attach('mobile-advanced-filter-measurements', {
    body: JSON.stringify(actual, null, 2),
    contentType: 'application/json',
  })
  await page.screenshot({ path: testInfo.outputPath('workspace-mobile-advanced-filter.png'), fullPage: true })

  expect.soft(summaryBounds!.height).toBeGreaterThanOrEqual(44)
  expect.soft(measurements.rootWidth).toBeLessThanOrEqual(measurements.viewportWidth)
  expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(measurements.viewportWidth)
})

test('restores deep-link state and retains it through navigation and browser back', async ({ page }) => {
  await page.goto('/?q=MR-42&selected=task-2&compare=task-1&compare=task-2&inspector=1&action=evidence&mr=1')
  await expect(page.getByLabel('搜索任务')).toHaveValue('MR-42')
  // A real nav button is click-away and clears the floating-card selection; use the keyboard switch.
  await page.keyboard.press('2')

  const navigated = new URL(page.url())
  expect(navigated.searchParams.get('view')).toBe('gantt')
  expect(navigated.searchParams.get('q')).toBe('MR-42')
  expect(navigated.searchParams.get('selected')).toBe('task-2')
  expect(navigated.searchParams.getAll('compare')).toEqual(['task-1', 'task-2'])
  expect(navigated.searchParams.get('inspector')).toBe('1')
  expect(navigated.searchParams.get('action')).toBe('evidence')
  expect(navigated.searchParams.get('mr')).toBe('1')

  await page.goBack()
  await expect(page.getByRole('button', { name: '任务工作台', exact: true })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByLabel('搜索任务')).toHaveValue('MR-42')
  expect(new URL(page.url()).searchParams.getAll('compare')).toEqual(['task-1', 'task-2'])
})

test('maps retired view URLs to the workspace without dropping the scene', async ({ page }) => {
  for (const legacyView of ['execution', 'board', 'map']) {
    await page.goto(`/?view=${legacyView}&q=MR-42&workflow=development`)
    await expect(page.getByRole('heading', { name: '任务工作台', level: 2 })).toBeVisible()
    const url = new URL(page.url())
    expect(url.searchParams.get('view')).toBeNull()
    expect(url.searchParams.get('q')).toBe('MR-42')
    expect(url.searchParams.get('workflow')).toBe('development')
  }
})
