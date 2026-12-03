import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { openCardAction, openCardMenu, openConciseInspector, revealWorkspaceList } from './fixtures'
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
      visibleExecutionRows: [...document.querySelectorAll<HTMLElement>('.concise-row')].filter((row) => {
        const rect = row.getBoundingClientRect()
        return rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
      }).length,
      minimumControlWidth: controls.length > 0 ? Math.min(...controls.map((control) => control.width)) : null,
      minimumControlHeight: controls.length > 0 ? Math.min(...controls.map((control) => control.height)) : null,
      undersizedControls: controls.filter((control) => control.width < 44 || control.height < 44),
    }
  })
}

async function measureGlobalFilterLayout(page: Page) {
  return page.evaluate(() => {
    const measure = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector)!
      const bounds = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      const textNode = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
      const lineTops = new Set<number>()
      if (textNode) {
        const text = textNode.textContent ?? ''
        for (let index = 0; index < text.length; index += 1) {
          const range = document.createRange()
          range.setStart(textNode, index)
          range.setEnd(textNode, index + 1)
          const rect = range.getBoundingClientRect()
          if (rect.width > 0 && rect.height > 0) lineTops.add(Math.round(rect.top))
        }
      }
      const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
      return {
        text: element.textContent?.trim() ?? '',
        width: bounds.width,
        height: bounds.height,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        lineCount: Math.max(1, lineTops.size),
        whiteSpace: style.whiteSpace,
        pointerOperable: hit === element || element.contains(hit),
      }
    }
    return {
      viewport: window.innerWidth,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      summary: measure('.saved-filters-menu > summary'),
      search: measure('.workspace-search input'),
      clear: measure('.clear-filter-button'),
    }
  })
}

async function expectUsableGlobalFilters(page: Page) {
  const layout = await measureGlobalFilterLayout(page)
  expect.soft(layout.rootWidth).toBeLessThanOrEqual(layout.viewport)
  expect.soft(layout.bodyWidth).toBeLessThanOrEqual(layout.viewport)
  for (const control of [layout.summary, layout.search, layout.clear]) {
    expect.soft(control.pointerOperable, control.text).toBe(true)
  }
  expect.soft(layout.summary.width).toBeGreaterThanOrEqual(140)
  expect.soft(layout.summary.height).toBeLessThanOrEqual(52)
  expect.soft(layout.summary.lineCount).toBe(1)
  expect.soft(layout.search.width).toBeGreaterThanOrEqual(160)
  expect.soft(layout.search.height).toBeLessThanOrEqual(52)
  expect.soft(layout.clear.width).toBeGreaterThanOrEqual(52)
  expect.soft(layout.clear.height).toBeLessThanOrEqual(52)
  expect.soft(layout.clear.lineCount).toBe(1)
  return layout
}

test('floats a populated desktop card over concise rows with an active progress form', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900)
  await revealWorkspaceList(page)

  const title = '接口 01：实现批量查询'
  await openConciseInspector(page, title)
  await openCardAction(page, '记录进展')
  await expect(page.getByRole('complementary', { name: `任务检查器：${title}` })).toBeVisible()
  await expect(page.getByLabel('汇报说明')).toBeVisible()
  await expect(page.locator('.concise-row[data-task-id="layout-task-1"]')).toBeVisible()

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
  await revealWorkspaceList(page)

  const title = '接口 01：实现批量查询'
  const origin = page.getByRole('article', { name: `简洁项：${title}` })
  await openConciseInspector(page, title)
  await expect(page.getByRole('dialog', { name: `任务检查器：${title}` })).toBeVisible()
  await openCardAction(page, '添加证据')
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
  await expect(origin).toBeFocused()
  await origin.scrollIntoViewIfNeeded()
  const returnBounds = await origin.boundingBox()
  expect(returnBounds).not.toBeNull()
  expect(returnBounds!.y).toBeGreaterThanOrEqual(0)
  expect(returnBounds!.y + returnBounds!.height).toBeLessThanOrEqual(844)
  expect(pageErrors).toEqual([])
})

test('keeps the floating card boundary free of root and body overflow', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1100, 900)
  await revealWorkspaceList(page)
  const title = '接口 01：实现批量查询'
  await openConciseInspector(page, title)
  await openCardAction(page, '记录进展')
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
  const completion = page.getByRole('button', { name: '完成', exact: true })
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
  { view: '任务工作台', slug: 'workspace' },
  { view: '甘特图', slug: 'gantt' },
  { view: '修改历史', slug: 'history' },
]) {
  test(`keeps a populated ${scenario.view} default inspector inside the desktop viewport`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openWorkspace(page, 1100, 900, `/?view=${scenario.slug}&selected=layout-task-1&inspector=1`)
    await expect(page.locator('.task-card')).toBeVisible()
    await page.locator('.task-card-section-head').first().click()
    await expect(page.locator('.task-card-section-head').first()).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('heading', { name: '真实进展与验收' })).toBeVisible()
    // The legacy reading panels are intentionally behind ⋯; reveal them for the scroll-capability pin.
    await openCardMenu(page)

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
    if (scenario.slug === 'workspace') {
      await page.locator('.inspector-content').evaluate((content) => { content.scrollTop = 0 })
      // The card overlays the right edge of the full-width workspace; dismiss it before
      // measuring pointer operability of the global filters underneath.
      await page.getByRole('button', { name: '关闭任务检查器' }).click()
      await expect(page.locator('.task-card')).toHaveCount(0)
      const globalFilters = await measureGlobalFilterLayout(page)
      await attachMeasurements(testInfo, 'workspace-docked-filter-layout-1100', globalFilters)
      await page.screenshot({ path: testInfo.outputPath('inspector-workspace-default-1100x900.png') })
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])
      await expectUsableGlobalFilters(page)

      const summary = page.locator('.saved-filters-menu > summary')
      await summary.click()
      await expect(page.locator('.saved-filter-popover')).toBeVisible()
      await summary.click()
      await expect(page.locator('.saved-filter-popover')).not.toBeVisible()
      await page.getByLabel('搜索任务').fill('接口 01')
      await expect(page.getByLabel('搜索任务')).toHaveValue('接口 01')
      await page.locator('.clear-filter-button').click()
      await expect(page.getByLabel('搜索任务')).toHaveValue('')

      for (const width of [1099, 1101, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        const boundaryLayout = await measureGlobalFilterLayout(page)
        await attachMeasurements(testInfo, `workspace-docked-filter-layout-${width}`, boundaryLayout)
        await expectUsableGlobalFilters(page)
      }
    }

    expect.soft(measurements.rootWidth).toBeLessThanOrEqual(1100)
    expect.soft(measurements.bodyWidth).toBeLessThanOrEqual(1100)
    expect.soft(measurements.inspector?.bottom ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(900)
    expect.soft(scrolling.maximum).toBeGreaterThan(0)
    expect.soft(scrolling.reachedScrollTop).toBe(scrolling.maximum)
    expect(pageErrors).toEqual([])
  })
}

test('floats the hero card over a full-width workspace with collapsed sections', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.task-card-hero .task-card-status-dot')).toBeAttached()
  await expect(page.locator('.task-card-hero .task-card-title')).toBeVisible()
  await expect(page.locator('.task-card-hero .task-card-next')).toBeVisible()
  await expect(page.locator('.task-card-actions .task-card-primary')).toBeVisible()
  await expect(page.locator('.task-card-actions .task-card-more')).toBeVisible()

  const heads = page.locator('.task-card-section-head')
  await expect(heads).toHaveCount(4)
  for (const index of [0, 1, 2, 3]) {
    await expect(heads.nth(index)).toHaveAttribute('aria-expanded', 'false')
  }
  await heads.first().click()
  await expect(heads.first()).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('heading', { name: '真实进展与验收' })).toBeVisible()

  const geometry = await page.evaluate(() => {
    const layout = document.querySelector<HTMLElement>('.workspace-layout')!
    const primary = document.querySelector<HTMLElement>('.workspace-primary')!
    const card = document.querySelector<HTMLElement>('.task-card')!
    const layoutBounds = layout.getBoundingClientRect()
    const primaryBounds = primary.getBoundingClientRect()
    const cardBounds = card.getBoundingClientRect()
    return {
      layoutWidth: layoutBounds.width,
      primaryWidth: primaryBounds.width,
      cardWidth: cardBounds.width,
      cardRight: cardBounds.right,
      cardBottom: cardBounds.bottom,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      dockCount: document.querySelectorAll('.task-inspector-desktop-dock').length,
    }
  })
  await attachMeasurements(testInfo, 'floating-card-geometry', geometry)
  expect(geometry.primaryWidth).toBeGreaterThanOrEqual(geometry.layoutWidth - 1)
  expect(geometry.cardWidth).toBeGreaterThanOrEqual(380)
  expect(geometry.cardWidth).toBeLessThanOrEqual(420)
  expect(geometry.cardRight).toBeLessThanOrEqual(1440)
  expect(geometry.cardBottom).toBeLessThanOrEqual(900)
  expect(geometry.rootWidth).toBeLessThanOrEqual(1440)
  expect(geometry.bodyWidth).toBeLessThanOrEqual(1440)
  expect(geometry.dockCount).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('floating-card-desktop-1440x900.png') })
  expect(pageErrors).toEqual([])
})

test('keeps the card collapsed at rest and reveals legacy panels only through ⋯', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')

  await expect(page.locator('.task-card-hero')).toBeVisible()
  await expect(page.locator('.task-card-actions button')).toHaveCount(2)
  await expect(page.locator('.task-card-relations')).toContainText('关系见左侧图')
  await expect(page.locator('.task-card-section-head')).toHaveCount(4)
  for (const selector of ['.inspector-overview', '.inspector-relations', '.inspector-more-menu', '.inspector-lifecycle']) {
    await expect(page.locator(selector)).toHaveCount(0)
  }
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')

  await page.locator('.task-card-more').click()
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'true')
  for (const selector of ['.inspector-overview', '.inspector-relations', '.inspector-more-menu', '.inspector-lifecycle']) {
    await expect(page.locator(selector)).toHaveCount(1)
  }
  expect(pageErrors).toEqual([])
})

test('edits the hero description inline through the real command path', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const updated = structuredClone(populatedExecutionSnapshot)
  updated.revision = 43
  updated.tasks = updated.tasks.map((candidate) => candidate.id === 'layout-goal'
    ? { ...candidate, description: '真实浏览器内联描述' }
    : candidate)
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')
  await page.route('**/api/commands', async (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      operations: [{ type: 'task.update', taskId: 'layout-goal', patch: { description: '真实浏览器内联描述' } }],
    })
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-card-description', changedTaskIds: ['layout-goal'] },
        snapshot: updated,
      }),
    })
  })

  await page.getByRole('button', { name: /编辑描述/ }).click()
  const editor = page.getByLabel('任务描述')
  await expect(editor).toBeVisible()
  await editor.fill('真实浏览器内联描述')
  const saved = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await page.getByRole('button', { name: '保存描述' }).click()
  expect((await saved).ok()).toBe(true)
  await expect(page.getByRole('button', { name: /编辑描述：真实浏览器内联描述/ })).toBeVisible()
  expect(pageErrors).toEqual([])
})

test('toggles a graph node off, closes on Escape and click-away, and clears the highlight', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900)

  const node = page.locator('[data-graph-node="layout-task-1"]')
  await node.click()
  await expect(node).toHaveClass(/is-selected/)
  expect(new URL(page.url()).searchParams.get('selected')).toBe('layout-task-1')
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.task-card-hero')).toContainText('接口 01：实现批量查询')
  await node.click()
  await expect(node).not.toHaveClass(/is-selected/)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()
  await expect(page.locator('.task-card')).toHaveCount(0)

  const otherNode = page.locator('[data-graph-node="layout-task-2"]')
  await otherNode.click()
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.task-card-hero')).toContainText('接口 02：实现批量查询')
  await node.click()
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.task-card-hero')).toContainText('接口 01：实现批量查询')

  await page.goto('/?selected=layout-task-1&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()

  await page.goto('/?selected=layout-task-1&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  await page.locator('.view-kicker').click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()

  await page.goto('/?selected=layout-task-1&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()
  expect(pageErrors).toEqual([])
})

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
