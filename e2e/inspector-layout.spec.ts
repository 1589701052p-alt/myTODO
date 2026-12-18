import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { chooseCreateTemplate, openStageForm, openCardAction, openCardMenu, openCardSection, openDynamicsPanel, closeDynamicsPanel, openConciseInspector, revealWorkspaceList } from './fixtures'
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

async function measureCardGeometry(page: Page) {
  return page.evaluate(() => {
    const header = document.querySelector<HTMLElement>('.app-header')!
    const headerBounds = header.getBoundingClientRect()
    const layout = document.querySelector<HTMLElement>('.workspace-layout')!
    const primary = document.querySelector<HTMLElement>('.workspace-primary')!
    const card = document.querySelector<HTMLElement>('.task-card')!
    const bounds = card.getBoundingClientRect()
    const cardStyle = getComputedStyle(card)
    const sections = document.querySelector<HTMLElement>('.task-card-sections')!
    const sectionsStyle = getComputedStyle(sections)
    const content = document.querySelector<HTMLElement>('.inspector-content')!
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      headerBottom: headerBounds.bottom,
      headerHeight: headerBounds.height,
      layoutWidth: layout.getBoundingClientRect().width,
      primaryWidth: primary.getBoundingClientRect().width,
      cardTop: bounds.top,
      cardRight: bounds.right,
      cardBottom: bounds.bottom,
      cardWidth: bounds.width,
      cardClassName: card.className,
      cardComputedWidth: Number.parseFloat(cardStyle.width),
      cardHeight: bounds.height,
      cardMaxHeight: Number.parseFloat(cardStyle.maxHeight),
      cardOverflowY: cardStyle.overflowY,
      cardClientHeight: card.clientHeight,
      cardScrollHeight: card.scrollHeight,
      sectionsMaxHeight: sectionsStyle.maxHeight,
      sectionsOverflowY: sectionsStyle.overflowY,
      sectionsClientHeight: sections.clientHeight,
      sectionsScrollHeight: sections.scrollHeight,
      contentOverflowY: getComputedStyle(content).overflowY,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      dockCount: document.querySelectorAll('.task-inspector-desktop-dock').length,
    }
  })
}

const CARD_POSITION_KEY = 'local-workbench.card.pos'

/** Fresh Playwright contexts are already isolated; this also guards against a reused server-side value. */
async function startWithoutCardPosition(page: Page) {
  await page.addInitScript(() => {
    try {
      if (!sessionStorage.getItem('task2.card.pos.cleared')) {
        localStorage.removeItem('local-workbench.card.pos')
        sessionStorage.setItem('task2.card.pos.cleared', '1')
      }
    } catch { /* privacy mode */ }
  })
}

async function cardBounds(page: Page) {
  return page.locator('.task-card').evaluate((element) => {
    const card = element as HTMLElement
    const bounds = card.getBoundingClientRect()
    return {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      right: bounds.right,
      bottom: bounds.bottom,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      headerBottom: document.querySelector<HTMLElement>('.app-header')!.getBoundingClientRect().bottom,
      inlineLeft: card.style.left,
      inlineTop: card.style.top,
      inlineRight: card.style.right,
      inlinePosition: card.style.position,
      computedPosition: getComputedStyle(card).position,
      className: card.className,
    }
  })
}

async function beginHeroDrag(page: Page, dx: number, dy: number) {
  const title = page.locator('.task-card-hero .task-card-title')
  const box = await title.boundingBox()
  if (!box) throw new Error('Missing hero title')
  const startX = box.x + Math.min(20, box.width / 2)
  const startY = box.y + box.height / 2
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 }
  const endX = Math.max(1, Math.min(startX + dx, viewport.width - 1))
  const endY = Math.max(1, Math.min(startY + dy, viewport.height - 1))
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(endX, endY, { steps: 8 })
  return { endX, endY }
}

async function dragHero(page: Page, dx: number, dy: number) {
  await beginHeroDrag(page, dx, dy)
  await page.mouse.up()
}

async function cancelHeroDrag(page: Page, endX: number, endY: number) {
  await page.locator('.task-card-hero').evaluate((element, coords) => {
    element.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: coords.x,
      clientY: coords.y,
    }))
  }, { x: endX, y: endY })
  // Intentionally do not release the physical mouse: a browser click after
  // pointercancel would consume the guard before the deliberate click under test.
}

async function dragGrip(page: Page, dx: number, dy: number) {
  const grip = page.locator('.task-card-grip')
  const box = await grip.boundingBox()
  if (!box) throw new Error('Missing card grip')
  const startX = box.x + box.width / 2
  const startY = box.y + box.height / 2
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 }
  const endX = Math.max(1, Math.min(startX + dx, viewport.width - 1))
  const endY = Math.max(1, Math.min(startY + dy, viewport.height - 1))
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(endX, endY, { steps: 8 })
  await page.mouse.up()
}

async function dragElement(page: Page, selector: string, dx: number, dy: number) {
  const box = await page.locator(selector).boundingBox()
  if (!box) throw new Error(`Missing ${selector}`)
  const startX = box.x + box.width / 2
  const startY = box.y + box.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + dx, startY + dy, { steps: 8 })
  await page.mouse.up()
}

async function openCreateDialogWithoutClickAway(page: Page) {
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((candidate) => candidate.textContent?.trim() === '新建任务')
    if (!button) throw new Error('Missing create button')
    const root = document.getElementById('root')!
    const stop = (event: MouseEvent) => {
      event.stopPropagation()
      root.removeEventListener('click', stop)
    }
    // React's root listener is registered first; stopping here keeps the
    // deliberate create click from reaching the card's document click-away guard.
    root.addEventListener('click', stop)
    button.click()
  })
  // MIGRATED: 新建任务 opens the template picker; dialog clicks are exempt
  // from the click-away guard that the deliberate trigger click above avoids.
  await chooseCreateTemplate(page)
  await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toBeVisible()
}

async function openGuardedCreationWorkspace(page: Page) {
  await startWithoutCardPosition(page)
  let currentSnapshot: typeof populatedExecutionSnapshot = structuredClone(populatedExecutionSnapshot)
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(currentSnapshot) })
  })
  await page.route('**/api/commands', async (route) => {
    const body = route.request().postDataJSON() as {
      operations: Array<{
        type: string
        input?: { id?: string; title?: string; parentId?: string | null; nextAction?: string }
      }>
    }
    const create = body.operations.find((operation) => operation.type === 'task.create')
    const input = create?.input
    const base = currentSnapshot.tasks.find((task) => task.id === 'layout-task-1')!
    const created = {
      ...base,
      id: input?.id ?? 'created-task',
      title: input?.title ?? '新建任务',
      parentId: input?.parentId ?? null,
      nextAction: input?.nextAction ?? '',
      revision: 43,
    }
    currentSnapshot = {
      ...currentSnapshot,
      revision: 43,
      tasks: [...currentSnapshot.tasks, created],
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: `e2e-create-${created.id}`, changedTaskIds: [created.id] },
        snapshot: currentSnapshot,
      }),
    })
  })
  await page.addInitScript(() => {
    Object.assign(window, { confirmCalls: 0, confirmAccept: false })
    window.confirm = () => {
      const state = window as unknown as { confirmCalls: number; confirmAccept: boolean }
      state.confirmCalls += 1
      return state.confirmAccept
    }
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  await page.goto('/?selected=layout-task-1&inspector=1&action=details')
  await expect(page.getByLabel('任务标题')).toBeVisible()
}

async function measureExpandedReadability(page: Page) {
  return page.evaluate(() => {
    const card = document.querySelector<HTMLElement>('.task-card')!
    const cardWidth = card.getBoundingClientRect().width
    const fact = document.querySelector<HTMLElement>('.card-step-row')!
    const factStyle = getComputedStyle(fact)
    const factList = document.querySelector<HTMLElement>('.card-steps-list')!
    const stepRow = document.querySelector<HTMLElement>('.card-step-row')!
    const stepBounds = stepRow.getBoundingClientRect()
    const grip = stepRow.querySelector<HTMLElement>('.card-step-grip')!
    const gripBounds = grip.getBoundingClientRect()
    const composer = document.querySelector<HTMLElement>('form.card-composer')!
    const composerBounds = composer.getBoundingClientRect()
    return {
      cardWidth,
      factFontSize: Number.parseFloat(factStyle.fontSize),
      factLineHeight: Number.parseFloat(factStyle.lineHeight) / Number.parseFloat(factStyle.fontSize),
      factRowGap: Number.parseFloat(getComputedStyle(factList).rowGap),
      stepRowWidth: stepBounds.width,
      gripAtLeft: gripBounds.left < stepBounds.left + stepBounds.width / 2
        && gripBounds.right <= stepBounds.right,
      composerWidth: composerBounds.width,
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
  await openCardAction(page, '记进展（外部来源）')
  await expect(page.getByLabel('进展来源')).toBeVisible()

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
  await openCardMenu(page)
  const completion = page.getByRole('button', { name: '完成任务', exact: true })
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
    await expect(page.locator('.task-card-section-head')).toHaveCount(4)
    for (const id of ['steps', 'waiting', 'acceptance']) await openCardSection(page, id)
    await openDynamicsPanel(page)
    await expect(page.locator('.card-accept-progress')).toBeVisible()
    // The legacy reading panels are intentionally behind ⋯; reveal them for the viewport-cap scroll pin.
    await openCardMenu(page)

    const measurements = await measureInspector(page)
    const scrolling = await page.locator('.task-card').evaluate((card) => {
      const maximum = card.scrollHeight - card.clientHeight
      card.scrollTop = card.scrollHeight
      return {
        clientHeight: card.clientHeight,
        scrollHeight: card.scrollHeight,
        maximum,
        reachedScrollTop: card.scrollTop,
      }
    })
    await attachMeasurements(testInfo, `${scenario.slug}-default-inspector-measurements`, { ...measurements, scrolling })
    if (scenario.slug === 'workspace') {
      await page.locator('.task-card').evaluate((card) => { card.scrollTop = 0 })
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

test('keeps a constant 620px desktop width at rest / one / two open sections', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.task-card-hero .task-card-status-dot')).toBeAttached()
  await expect(page.locator('.task-card-hero .task-card-title')).toBeVisible()
  await expect(page.locator('.task-card-stage-chip')).toBeVisible()
  await expect(page.locator('.task-card-meta .task-card-more')).toBeVisible()
  await expect(page.locator('.task-card-actions')).toHaveCount(0)

  const card = page.locator('.task-card')
  const heads = page.locator('.task-card-section-head')
  await expect(heads).toHaveCount(4)
  // Real default state: exactly one auto-open section at the constant desktop width.
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)
  const atRest = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'default-card-geometry', atRest)

  // A second open section grows the height, never the width.
  await openCardSection(page, 'waiting')
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(2)
  await expect(page.locator('.task-card-section[data-section-id="steps"] .card-add-form')).toBeVisible()
  expect(await card.getAttribute('class')).not.toContain('is-expanded')
  const expanded = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'two-section-card-geometry', expanded)
  await page.screenshot({ path: testInfo.outputPath('floating-card-desktop-1440x900.png') })

  // Back to one section, then every section collapsed: still the same width.
  await heads.nth(1).click()
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)
  const backAtRest = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'back-to-default-card-geometry', backAtRest)
  await heads.nth(0).click()
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(0)
  const fullyCollapsed = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'fully-collapsed-card-geometry', fullyCollapsed)

  for (const geometry of [atRest, expanded, backAtRest, fullyCollapsed]) {
    // The card overlays the workspace; the primary area still fills the full layout width.
    expect.soft(geometry.primaryWidth).toBeGreaterThanOrEqual(geometry.layoutWidth - 1)
    expect.soft(geometry.cardTop).toBeGreaterThanOrEqual(geometry.headerBottom + 16)
    expect.soft(geometry.cardTop).toBeLessThanOrEqual(geometry.headerBottom + 28)
    expect.soft(1440 - geometry.cardRight).toBeGreaterThanOrEqual(20)
    expect.soft(1440 - geometry.cardRight).toBeLessThanOrEqual(28)
    expect.soft(geometry.cardBottom).toBeLessThanOrEqual(876)
    expect.soft(geometry.cardMaxHeight).toBeGreaterThan(650)
    expect.soft(geometry.cardTop + geometry.cardMaxHeight).toBeGreaterThan(870)
    expect.soft(geometry.cardTop + geometry.cardMaxHeight).toBeLessThanOrEqual(880)
    expect.soft(geometry.cardHeight).toBeLessThanOrEqual(geometry.cardMaxHeight + 2)
    expect.soft(geometry.cardOverflowY).toBe('auto')
    expect.soft(geometry.contentOverflowY).toBe('visible')
    expect.soft(geometry.sectionsMaxHeight).toBe('none')
    expect.soft(geometry.sectionsOverflowY).toBe('visible')
    expect.soft(geometry.sectionsScrollHeight).toBeLessThanOrEqual(geometry.sectionsClientHeight + 2)
    expect.soft(geometry.rootWidth).toBeLessThanOrEqual(1440)
    expect.soft(geometry.bodyWidth).toBeLessThanOrEqual(1440)
    expect.soft(geometry.dockCount).toBe(0)
  }
  for (const geometry of [atRest, expanded, backAtRest, fullyCollapsed]) {
    expect(geometry.cardWidth).toBe(620)
    expect(geometry.cardComputedWidth).toBe(620)
  }
  expect(expanded.cardHeight).toBeGreaterThan(atRest.cardHeight + 80)
  expect(pageErrors).toEqual([])
})

test('uses one discard confirm across the real WorkspaceContext + TaskInspector guard chain', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.assign(window, { confirmCalls: 0, confirmAccept: true })
    window.confirm = () => {
      const state = window as unknown as { confirmCalls: number; confirmAccept: boolean }
      state.confirmCalls += 1
      return state.confirmAccept
    }
  })
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
  await page.locator('.task-card-hero .task-card-title').click()
  await page.getByLabel('卡片标题').fill('未保存的标题草稿')
  // The explicit ⋯ → 打开完整编辑器 is the real action change; cold opens are clean.
  await openCardMenu(page)
  const fullEditor = page.getByRole('button', { name: '打开完整编辑器' })

  const readState = () => page.evaluate(() => {
    const state = window as unknown as { confirmCalls: number }
    return {
      confirmCalls: state.confirmCalls,
      action: new URL(location.href).searchParams.get('action'),
      historyLength: history.length,
      draft: document.querySelector<HTMLInputElement>('input[aria-label="卡片标题"]')?.value ?? null,
    }
  })
  const before = await readState()
  expect(before.confirmCalls).toBe(0)
  expect(before.action).toBeNull()

  await page.evaluate(() => { (window as unknown as { confirmAccept: boolean }).confirmAccept = false })
  await fullEditor.click()
  const canceled = await readState()
  await attachMeasurements(testInfo, 'single-confirm-cancel', { before, canceled })
  expect(canceled.confirmCalls).toBe(1)
  expect(canceled.action).toBeNull()
  expect(canceled.historyLength).toBe(before.historyLength)
  expect(canceled.draft).toBe('未保存的标题草稿')

  await page.evaluate(() => { (window as unknown as { confirmAccept: boolean }).confirmAccept = true })
  await fullEditor.click()
  await expect.poll(() => page.evaluate(() => new URL(location.href).searchParams.get('action'))).toBe('details')
  await expect(page.getByLabel('卡片标题')).toHaveCount(0)
  const accepted = await readState()
  await attachMeasurements(testInfo, 'single-confirm-accept', { before, accepted })
  expect(accepted.confirmCalls).toBe(2)
  expect(accepted.action).toBe('details')
  // The card's action change is a replaceState transition, not a new history entry.
  expect(accepted.historyLength).toBe(before.historyLength)
  expect(accepted.draft).toBeNull()
})

test('keeps real card content read-first at constant width with card-level scrolling at the viewport cap', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')
  const card = page.locator('.task-card')
  const atRest = await card.textContent() ?? ''
  for (const placeholder of ['暂无描述', '截止 未设置', '暂无记录', '暂无等待或阻塞原因', '可选补一句']) {
    expect(atRest).not.toContain(placeholder)
  }
  const badges = await card.locator('.task-card-section-badge').allTextContents()
  // 最近动态 is no longer a stack row: no badge may summarise its log in the main area.
  expect(badges.some((badge) => badge.includes('流水线完成'))).toBe(false)
  expect(badges).toHaveLength(4)
  expect(badges).toContain('0/18 完成')
  await expect(card.locator('.task-card-due')).toHaveCount(0)
  await expect(card.locator('.task-card-stage-chip')).toBeVisible()
  await expect(card.locator('.task-card-section-badge').filter({ hasText: '流水线完成' })).toHaveCount(0)
  // 空字段不占位 ≠ 空字段不可改：＋ 截止是真实入口，复用现有 hero 截止编辑器。
  const addDue = card.locator('.task-card-due-add')
  await expect(addDue).toBeVisible()
  await expect(addDue).toHaveText('＋ 截止')
  await addDue.click()
  await expect(page.getByLabel('截止日期')).toBeVisible()
  await page.getByRole('button', { name: '取消截止' }).click()
  await expect(addDue).toBeVisible()

  // Real default state, never a synthetic fully-collapsed card: one auto-open section at 620px.
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)
  const defaultGeometry = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'default-readability-geometry', defaultGeometry)
  expect(defaultGeometry.cardWidth).toBe(620)

  // Opening a second section grows real content without changing the width.
  await openCardSection(page, 'waiting')
  await expect(card.locator('.task-card-section[data-section-id="steps"] .card-step-row').first()).toBeVisible()
  await expect(card.locator('.task-card-section[data-section-id="steps"] .card-add-form')).toBeVisible()
  const firstExpanded = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'grow-on-expand', { defaultGeometry, firstExpanded })
  expect(firstExpanded.cardWidth).toBe(defaultGeometry.cardWidth)
  expect(firstExpanded.cardComputedWidth).toBe(620)
  // This long goal already fills the viewport cap at rest; more open sections
  // grow scroll height, never the visible card height or its width.
  expect(firstExpanded.cardScrollHeight).toBeGreaterThan(defaultGeometry.cardScrollHeight + 80)
  expect(defaultGeometry.cardHeight).toBeGreaterThanOrEqual(defaultGeometry.cardMaxHeight - 2)
  expect(firstExpanded.cardHeight).toBeGreaterThanOrEqual(firstExpanded.cardMaxHeight - 2)
  expect(firstExpanded.cardBottom).toBeLessThanOrEqual(876)
  expect(firstExpanded.sectionsMaxHeight).toBe('none')
  expect(firstExpanded.sectionsOverflowY).toBe('visible')
  const firstAtViewportCap = firstExpanded.cardHeight >= firstExpanded.cardMaxHeight - 2
  if (firstAtViewportCap) expect(firstExpanded.cardScrollHeight).toBeGreaterThan(firstExpanded.cardClientHeight)
  else expect(firstExpanded.cardScrollHeight).toBeLessThanOrEqual(firstExpanded.cardClientHeight + 2)

  await openDynamicsPanel(page)
  // The parent has no own progress entries: the folded panel must not invent descendant rows.
  await expect(page.locator('.task-card-dynamics-panel .card-empty')).toHaveText('当前没有进展记录。')
  await expect(page.locator('.task-card-dynamics-panel .card-dyn-row')).toHaveCount(0)
  await openCardSection(page, 'acceptance')
  await expect(page.getByLabel('记进展')).toBeVisible()
  await expect(page.locator('.card-section-edit-toggle')).toHaveCount(0)
  await expect(page.locator('.card-step-grip').first()).toBeVisible()
  await expect(page.locator('.card-accept-bar')).toBeVisible()
  const readability = await measureExpandedReadability(page)
  await attachMeasurements(testInfo, 'expanded-card-readability', readability)
  expect(readability.factFontSize).toBeGreaterThanOrEqual(13)
  expect(readability.factLineHeight).toBeGreaterThanOrEqual(1.45)
  expect(readability.factLineHeight).toBeLessThanOrEqual(1.65)
  expect(readability.factRowGap).toBeGreaterThanOrEqual(8)
  expect(readability.stepRowWidth).toBeGreaterThanOrEqual(readability.cardWidth - 44)
  expect(readability.gripAtLeft).toBe(true)
  expect(readability.composerWidth).toBeGreaterThanOrEqual(readability.cardWidth - 4)

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

  await openCardMenu(page)
  await page.setViewportSize({ width: 1440, height: 620 })
  const capped = await measureCardGeometry(page)
  const scrolling = await card.evaluate((element) => {
    const maximum = element.scrollHeight - element.clientHeight
    element.scrollTop = element.scrollHeight
    return { clientHeight: element.clientHeight, scrollHeight: element.scrollHeight, maximum, reachedScrollTop: element.scrollTop }
  })
  await attachMeasurements(testInfo, 'viewport-cap-card-scroll', { ...capped, scrolling })
  expect(capped.cardTop).toBeGreaterThanOrEqual(capped.headerBottom + 16)
  expect(capped.cardHeight).toBeGreaterThanOrEqual(capped.cardMaxHeight - 2)
  expect(capped.cardBottom).toBeLessThanOrEqual(600)
  expect(capped.cardTop + capped.cardMaxHeight).toBeLessThanOrEqual(600)
  expect(capped.cardOverflowY).toBe('auto')
  expect(capped.sectionsMaxHeight).toBe('none')
  expect(capped.sectionsOverflowY).toBe('visible')
  expect(scrolling.maximum).toBeGreaterThan(0)
  expect(scrolling.reachedScrollTop).toBe(scrolling.maximum)
  await page.screenshot({ path: testInfo.outputPath('read-first-grown-card-1440x900.png') })
  // Descendant evidence is still readable in the child's folded panel, not a parent badge.
  await page.goto('/?selected=layout-task-1&inspector=1')
  await openDynamicsPanel(page)
  await expect(page.locator('.task-card-dynamics-panel .card-dyn-list')).toContainText('流水线完成')
  expect(pageErrors).toEqual([])
})

test('auto-expands exactly one section at rest and ⋯ reveals actions but no information panels', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')

  await expect(page.locator('.task-card-hero')).toBeVisible()
  await expect(page.locator('.task-card-actions')).toHaveCount(0)
  await expect(page.locator('.task-card-meta .task-card-more')).toHaveCount(1)
  await expect(page.locator('.task-card-section[data-section-id="relations"] .task-card-section-badge'))
    .toHaveText('上游 0 · 下游 0 · 关联 0')
  await expect(page.locator('.task-card-section-head')).toHaveCount(4)
  await expect(page.locator('.task-card-sections > .task-card-section')).toHaveCount(4)
  await expect(page.locator('.task-card-sections [data-section-id="dynamics"]')).toHaveCount(0)
  await expect(page.locator('.task-card-dynamics-panel')).toHaveCount(1)
  await expect(page.locator('.task-card-dynamics-panel')).toBeHidden()
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)
  await expect(page.locator('.task-card-section[data-section-id="steps"]')).toHaveAttribute('data-section-id', 'steps')
  for (const selector of ['.inspector-overview', '.inspector-more-menu', '.inspector-lifecycle']) {
    await expect(page.locator(selector)).toHaveCount(0)
  }
  // The always-mounted 关系 body is collapsed at rest; ⋯ never adds a reading panel.
  await expect(page.locator('.inspector-relations:visible')).toHaveCount(0)
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')

  await page.locator('.task-card-more').click()
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'true')
  const dynamicsEntry = page.getByRole('button', { name: '最近动态', exact: true })
  await expect(dynamicsEntry).toHaveAttribute('aria-expanded', 'false')
  await expect(dynamicsEntry).toHaveAttribute('aria-controls', /^card-dynamics-/)
  // MIGRATED: ⋯ now holds the action groups, the 最近动态 entry and lifecycle only.
  for (const selector of ['.inspector-overview', '.inspector-more-menu', '.inspector-relations:visible', '.inspector-status-line', '.inspector-availability-reasons', '.inspector-child-summary']) {
    await expect(page.locator(selector), selector).toHaveCount(0)
  }
  await expect(page.locator('.inspector-lifecycle')).toHaveCount(1)
  await expect(page.getByRole('group', { name: '任务操作' })).toBeVisible()
  await expect(page.getByRole('group', { name: '高级操作' })).toBeVisible()
  await expect(page.getByRole('button', { name: '更多任务操作', exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '概览与下一行动' })).toHaveCount(0)
  await expect(page.locator('.task-card-section[data-section-id="relations"]')).toBeVisible()
  await openCardSection(page, 'relations')
  await expect(page.getByRole('region', { name: '任务关系与外部引用' })).toHaveCount(1)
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

  await page.locator('.task-card-desc').click()
  const editor = page.getByLabel('任务描述', { exact: true })
  await expect(editor).toBeVisible()
  await editor.fill('真实浏览器内联描述')
  const saved = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await page.getByRole('button', { name: '保存描述' }).click()
  expect((await saved).ok()).toBe(true)
  await expect(page.locator('.task-card-desc')).toBeVisible()
  await expect(page.locator('.task-card-desc')).toHaveText('真实浏览器内联描述')
  expect(pageErrors).toEqual([])
})

test('toggles a graph node off, closes on Escape and click-away, and clears the highlight', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900)

  const node = page.locator('[data-graph-target="layout-task-1"]')
  await node.click()
  await expect(node).toHaveClass(/is-selected/)
  expect(new URL(page.url()).searchParams.get('selected')).toBe('layout-task-1')
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.task-card-hero')).toContainText('接口 01：实现批量查询')
  await node.click()
  await expect(node).not.toHaveClass(/is-selected/)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()
  await expect(page.locator('.task-card')).toHaveCount(0)

  const otherNode = page.locator('[data-graph-target="layout-task-2"]')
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

test('confirms exactly once before a dirty selection toggle-off discards a fresh draft', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.addInitScript(() => {
    Object.assign(window, { confirmCalls: 0, confirmAccept: true })
    window.confirm = () => {
      const state = window as unknown as { confirmCalls: number; confirmAccept: boolean }
      state.confirmCalls += 1
      return state.confirmAccept
    }
  })
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1&action=details')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await page.getByLabel('任务标题').fill('第一次未保存标题')

  // Accept the close confirm; the clean deselect must not leave a reusable marker.
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)

  const node = page.locator('[data-graph-target="layout-task-1"]')
  await node.click()
  await expect(page.locator('.task-card')).toBeVisible()
  await openCardAction(page, '打开完整编辑器')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await page.getByLabel('任务标题').fill('第二次未保存标题')

  const readState = () => page.evaluate(() => {
    const state = window as unknown as { confirmCalls: number }
    return {
      confirmCalls: state.confirmCalls,
      selected: new URL(location.href).searchParams.get('selected'),
      action: new URL(location.href).searchParams.get('action'),
      card: Boolean(document.querySelector('.task-card')),
      title: document.querySelector<HTMLInputElement>('.section-editor input')?.value ?? null,
    }
  })
  const before = await readState()
  expect(before.confirmCalls).toBe(1)
  expect(before.selected).toBe('layout-task-1')
  expect(before.action).toBe('details')

  // Cancel: one confirm, draft and selection preserved, no stale marker skipped the guard.
  await page.evaluate(() => { (window as unknown as { confirmAccept: boolean }).confirmAccept = false })
  await node.click()
  const canceled = await readState()
  expect(canceled.confirmCalls).toBe(2)
  expect(canceled.selected).toBe('layout-task-1')
  expect(canceled.action).toBe('details')
  expect(canceled.card).toBe(true)
  expect(canceled.title).toBe('第二次未保存标题')

  // Accept: still exactly one more confirm, then the card closes.
  await page.evaluate(() => { (window as unknown as { confirmAccept: boolean }).confirmAccept = true })
  await node.click()
  const accepted = await readState()
  expect(accepted.confirmCalls).toBe(3)
  expect(accepted.selected).toBeNull()
  expect(accepted.card).toBe(false)
  expect(pageErrors).toEqual([])
})

test('restores every URL-selected inspector action after reload', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1&action=progress')
  await expect(page.getByLabel('汇报说明')).toBeVisible()

  for (const scenario of [
    { action: 'evidence', label: '进展来源' },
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

async function captureCardCommands(page: Page, snapshot: typeof populatedExecutionSnapshot) {
  const commands: Array<{ operations: unknown; reason: string }> = []
  await page.route('**/api/commands', async (route) => {
    commands.push(route.request().postDataJSON() as { operations: unknown; reason: string })
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-task-card', changedTaskIds: ['layout-task-1'] },
        snapshot,
      }),
    })
  })
  return commands
}

test('records inline progress with and without a link through the real command path', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const commands = await captureCardCommands(page, populatedExecutionSnapshot)
  const stageId = populatedExecutionSnapshot.tasks.find((task) => task.id === 'layout-task-1')!.stageId

  await openDynamicsPanel(page)
  await expect(page.getByLabel('记进展')).toBeVisible()
  await expect(page.locator('.card-section-edit-toggle')).toHaveCount(0)
  await page.getByLabel('记进展').fill('浏览器内联进展')
  await page.getByRole('button', { name: '提交进展' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].reason).toBe('记进展')
  expect(commands[0].operations).toEqual([{
    type: 'progress.add', taskId: 'layout-task-1', moveToStage: false,
    entry: { kind: 'human-report', summary: '浏览器内联进展', observedStageId: stageId },
  }])
  await expect(page.getByLabel('记进展')).toHaveValue('')

  await page.getByLabel('记进展').fill('浏览器带链接的进展')
  await page.getByLabel('进展链接（可选）').fill('https://example.test/ci/901')
  await page.getByRole('button', { name: '提交进展' }).click()
  await expect.poll(() => commands.length).toBe(2)
  expect(commands[1].operations).toMatchObject([{
    type: 'progress.add', taskId: 'layout-task-1', moveToStage: false,
    entry: {
      kind: 'external-evidence', summary: '浏览器带链接的进展', observedStageId: stageId,
      externalRef: { kind: 'other', label: 'https://example.test/ci/901', url: 'https://example.test/ci/901' },
    },
  }])
  expect(pageErrors).toEqual([])
})

test('saves and clears an external wait inline through the real command path', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const commands = await captureCardCommands(page, populatedExecutionSnapshot)

  await openCardSection(page, 'waiting')
  await expect(page.getByLabel('等待谁（人名）')).toBeVisible()
  await expect(page.locator('.card-section-edit-toggle')).toHaveCount(0)
  await page.getByLabel('等待谁（人名）').fill('王检视')
  await page.getByLabel('跟进日期').fill('2026-12-05')
  await page.getByRole('button', { name: '保存等待' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].operations).toEqual([{
    type: 'task.update', taskId: 'layout-task-1',
    patch: { waitingFor: { person: '王检视', since: expect.any(String), nextFollowUp: '2026-12-05', note: '' } },
  }])

  await page.getByRole('button', { name: '解除等待' }).click()
  await expect.poll(() => commands.length).toBe(2)
  expect(commands[1].operations).toEqual([{ type: 'task.update', taskId: 'layout-task-1', patch: { waitingFor: null } }])
  expect(pageErrors).toEqual([])
})

test('shows only legal lifecycle actions in the ⋯ menu and runs the gated archive command', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const commands = await captureCardCommands(page, populatedExecutionSnapshot)

  await page.locator('.task-card-more').click()
  await expect(page.getByRole('button', { name: '管理关系' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
  await expect(page.getByRole('button', { name: '归档任务' })).toBeVisible()
  await expect(page.getByRole('button', { name: '废弃任务' })).toBeVisible()
  await expect(page.getByRole('button', { name: '卡片永久删除' })).toBeVisible()
  await expect(page.getByRole('button', { name: '恢复任务' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '完成任务' })).toHaveCount(0)

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

  await page.getByRole('button', { name: '归档任务' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].operations).toEqual([{ type: 'task.archive', taskId: 'layout-task-1' }])
  expect(pageErrors).toEqual([])
})

test('manages relations from the always-visible 关系 section and keeps related links out of upstream counts', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const snapshot = structuredClone(populatedExecutionSnapshot)
  snapshot.dependencies = [{
    id: 'e2e-related', predecessorId: 'layout-task-1', successorId: 'layout-task-2',
    kind: 'related', source: 'human-report', revision: 0,
  }]
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1', snapshot)
  const commands = await captureCardCommands(page, snapshot)

  const relations = page.locator('.task-card-section[data-section-id="relations"]')
  await expect(relations.locator('.task-card-section-badge')).toContainText('关联 1')
  await expect(relations.locator('.task-card-section-badge')).toContainText('上游 0 · 下游 0')
  await openCardSection(page, 'relations')
  await expect(relations.getByRole('button', { name: '新建前置任务' })).toBeVisible()
  await relations.getByRole('button', { name: '移除关系：关联接口 02：实现批量查询' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].operations).toEqual([{ type: 'dependency.remove', dependencyId: 'e2e-related' }])
  expect(pageErrors).toEqual([])
})

test('drags the hero with a real mouse and clamps the card inside every viewport edge', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const card = page.locator('.task-card')
  const before = await cardBounds(page)
  expect(before.inlineLeft).toBe('')

  const title = page.locator('.task-card-hero .task-card-title')
  const box = await title.boundingBox()
  expect(box).not.toBeNull()
  const startX = box!.x + Math.min(20, box!.width / 2)
  const startY = box!.y + box!.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await expect(card).toHaveClass(/is-dragging/)
  await page.mouse.move(1, 899, { steps: 8 })
  await page.mouse.up()
  await expect(card).not.toHaveClass(/is-dragging/)

  const leftBottom = await cardBounds(page)
  expect(leftBottom.x).toBeLessThan(before.x - 100)
  expect(leftBottom.y).toBeGreaterThan(before.y + 100)
  expect(leftBottom.x).toBeGreaterThanOrEqual(8)
  expect(leftBottom.x).toBeLessThan(20)
  expect(leftBottom.y).toBeGreaterThanOrEqual(8)
  expect(leftBottom.right).toBeLessThanOrEqual(1432)
  expect(leftBottom.bottom).toBeLessThanOrEqual(892)
  expect(892 - leftBottom.bottom).toBeLessThan(2)

  await dragHero(page, 3000, -2000)
  const rightTop = await cardBounds(page)
  expect(rightTop.x).toBeGreaterThanOrEqual(8)
  expect(rightTop.y).toBeGreaterThanOrEqual(8)
  expect(rightTop.y).toBeLessThan(20)
  expect(rightTop.right).toBeLessThanOrEqual(1432)
  expect(1432 - rightTop.right).toBeLessThan(2)
  expect(rightTop.bottom).toBeLessThanOrEqual(892)
  expect(rightTop.inlineRight).toBe('auto')
})

test('restores a dragged position after reload and resets it from ⋯ to the default inset', async ({ page }, testInfo) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const before = await cardBounds(page)
  // Keep the restored position inside the viewport cap even while the v2 card
  // auto-expands one section on mount, so the exact x/y restoration stays pinned.
  await dragHero(page, -260, -40)
  const moved = await cardBounds(page)
  expect(moved.inlineLeft).not.toBe('')
  expect(moved.x).not.toBe(before.x)
  expect(moved.y).not.toBe(before.y)
  expect(await page.evaluate(() => localStorage.getItem('local-workbench.card.pos'))).not.toBeNull()

  await page.reload()
  await expect(page.locator('.task-card')).toBeVisible()
  const restored = await cardBounds(page)
  await attachMeasurements(testInfo, 'drag-restore-measurements', { moved, restored })
  expect(restored.x).toBeCloseTo(moved.x, 0)
  expect(restored.y).toBeCloseTo(moved.y, 0)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('local-workbench.card.pos')!)))
    .toEqual({ x: Math.round(moved.x), y: Math.round(moved.y) })
  expect(restored.bottom).toBeLessThanOrEqual(892)
  expect(restored.inlineLeft).not.toBe('')

  await openCardMenu(page)
  await page.getByRole('button', { name: '重置位置' }).click()
  const inline = await page.locator('.task-card').evaluate((element) => {
    const card = element as HTMLElement
    return { left: card.style.left, top: card.style.top, right: card.style.right, position: card.style.position }
  })
  expect(inline).toEqual({ left: '', top: '', right: '', position: '' })
  expect(await page.evaluate(() => localStorage.getItem('local-workbench.card.pos'))).toBeNull()
  const geometry = await measureCardGeometry(page)
  await attachMeasurements(testInfo, 'drag-reset-default-geometry', geometry)
  expect(geometry.cardTop).toBeGreaterThanOrEqual(geometry.headerBottom + 16)
  expect(geometry.cardTop).toBeLessThanOrEqual(geometry.headerBottom + 28)
  expect(1440 - geometry.cardRight).toBeGreaterThanOrEqual(20)
  expect(1440 - geometry.cardRight).toBeLessThanOrEqual(28)
  expect(geometry.cardWidth).toBe(620)
})

test('re-clamps a dragged card into view when a section expands or the viewport shrinks', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  await dragHero(page, -100, 1000)
  const dragged = await cardBounds(page)
  expect(dragged.bottom).toBeLessThanOrEqual(892)

  // steps is the auto-open default section: opening waiting grows the card
  // height and forces a real re-clamp while its width stays constant.
  await openCardSection(page, 'waiting')
  await expect.poll(async () => (await cardBounds(page)).bottom).toBeLessThanOrEqual(892)
  const expanded = await cardBounds(page)
  expect(expanded.y).toBeGreaterThanOrEqual(8)
  expect(expanded.right).toBeLessThanOrEqual(1432)
  expect(expanded.y).toBeLessThan(dragged.y)

  await page.setViewportSize({ width: 1100, height: 620 })
  // Playwright's setViewportSize does not reliably dispatch the browser's resize event
  // under the installed clock; a real window resize does, so fire it explicitly here.
  await page.evaluate(() => window.dispatchEvent(new Event('resize')))
  await expect.poll(async () => (await cardBounds(page)).right).toBeLessThanOrEqual(1092)
  await expect.poll(async () => (await cardBounds(page)).bottom).toBeLessThanOrEqual(612)
  const shrunk = await cardBounds(page)
  expect(shrunk.x).toBeGreaterThanOrEqual(8)
  expect(shrunk.right).toBeLessThanOrEqual(1092)
  expect(shrunk.y).toBeGreaterThanOrEqual(8)
})

test('keeps drag clicks from closing the card while a later click-away still deselects', async ({ page }) => {
  await startWithoutCardPosition(page)
  await page.addInitScript(() => {
    Object.assign(window, { dragConfirmCalls: 0 })
    window.confirm = () => {
      const state = window as unknown as { dragConfirmCalls: number }
      state.dragConfirmCalls += 1
      return true
    }
  })
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const readState = () => page.evaluate(() => ({
    url: location.href,
    historyLength: history.length,
    confirmCalls: (window as unknown as { dragConfirmCalls: number }).dragConfirmCalls,
  }))
  const before = await readState()
  const dragBefore = await cardBounds(page)
  await dragHero(page, -120, 80)
  const dragAfter = await cardBounds(page)
  expect(dragAfter.inlineLeft).not.toBe('')
  expect(dragAfter.x).not.toBe(dragBefore.x)
  const after = await readState()
  expect(after.url).toBe(before.url)
  expect(after.historyLength).toBe(before.historyLength)
  expect(after.confirmCalls).toBe(0)
  await expect(page.locator('.task-card')).toBeVisible()

  await page.locator('.view-kicker').click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()
})

test('stays axe-clean with the focusable drag grip in the expanded card', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const grip = page.getByRole('button', { name: '拖动卡片' })
  await expect(grip).toBeVisible()
  await grip.focus()
  await expect(grip).toBeFocused()
  const before = await cardBounds(page)
  await page.keyboard.press('ArrowLeft')
  const after = await cardBounds(page)
  expect(after.x).toBeLessThan(before.x)
  expect(await page.evaluate(() => localStorage.getItem('local-workbench.card.pos'))).not.toBeNull()

  await openCardSection(page, 'waiting')
  await openCardMenu(page)
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])
})

test('keeps the mobile sheet inert to dragging and ignores a saved card position', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('local-workbench.card.pos', JSON.stringify({ x: 120, y: 140 })) } catch { /* privacy mode */ }
  })
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const desktop = await cardBounds(page)
  expect(desktop.inlineLeft).toBe('120px')
  await expect(page.getByRole('button', { name: '拖动卡片' })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog', { name: /任务检查器/ })).toBeVisible()
  const sheet = await cardBounds(page)
  expect(sheet).toMatchObject({ x: 0, y: 0, width: 390, height: 844, right: 390, bottom: 844 })
  await expect(page.getByRole('button', { name: '拖动卡片' })).toHaveCount(0)
  expect(sheet.inlineLeft).toBe('')
  expect(sheet.inlineTop).toBe('')
  expect(sheet.inlinePosition).toBe('')

  await dragHero(page, -100, 200)
  const after = await cardBounds(page)
  expect(after.x).toBe(sheet.x)
  expect(after.y).toBe(sheet.y)
  expect(after.width).toBe(sheet.width)
  expect(after.height).toBe(sheet.height)
  expect(after.inlineLeft).toBe('')
  await expect(page.locator('.task-card')).not.toHaveClass(/is-dragging/)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  expect(await page.evaluate(() => localStorage.getItem('local-workbench.card.pos'))).toBe(JSON.stringify({ x: 120, y: 140 }))
})

test('re-clamps again when a second section grows the dragged card', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 1400, '/?selected=layout-task-1&inspector=1')
  await dragHero(page, -100, 1000)
  const dragged = await cardBounds(page)
  expect(dragged.bottom).toBeLessThanOrEqual(1392)
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)

  // steps is auto-open at rest; waiting is the second section and acceptance
  // is the third. Both growth steps must re-clamp strictly.
  const heads = page.locator('.task-card-section-head')
  await openCardSection(page, 'waiting')
  await expect.poll(async () => (await cardBounds(page)).bottom).toBeLessThanOrEqual(1392)
  const first = await cardBounds(page)
  const firstScroll = await page.locator('.task-card').evaluate((element) => element.scrollHeight)

  await heads.nth(2).click()
  await expect(heads.nth(2)).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(async () => (await cardBounds(page)).bottom).toBeLessThanOrEqual(1392)
  const second = await cardBounds(page)
  const secondScroll = await page.locator('.task-card').evaluate((element) => element.scrollHeight)
  expect(secondScroll).toBeGreaterThan(firstScroll)
  expect(second.height).toBeGreaterThan(first.height)
  expect(second.y).toBeLessThan(first.y)
  expect(second.bottom).toBeLessThanOrEqual(1392)
})

test('clears the drag-click guard after pointercancel so a later background click deselects', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const { endX, endY } = await beginHeroDrag(page, -60, 40)
  const moved = await cardBounds(page)
  expect(moved.inlineLeft).not.toBe('')
  await cancelHeroDrag(page, endX, endY)

  // No pointerdown: a programmatic/keyboard-originated click must not be eaten.
  await page.evaluate(() => document.querySelector<HTMLElement>('.view-kicker')!.click())
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()
})

test('does not swallow a keyboard-activated background control after a cancelled drag', async ({ page }) => {
  await startWithoutCardPosition(page)
  await page.addInitScript(() => { Object.assign(window, { keyboardBackgroundActivated: false }) })
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const { endX, endY } = await beginHeroDrag(page, -60, 40)
  const moved = await cardBounds(page)
  expect(moved.inlineLeft).not.toBe('')
  await cancelHeroDrag(page, endX, endY)

  await page.evaluate(() => {
    const background = document.querySelector<HTMLElement>('.workspace-background')!
    const button = document.createElement('button')
    button.type = 'button'
    button.id = 'keyboard-background-control'
    button.textContent = '键盘背景控件'
    button.addEventListener('click', () => { Object.assign(window, { keyboardBackgroundActivated: true }) })
    background.appendChild(button)
    button.focus()
  })
  await page.keyboard.press('Enter')
  expect(await page.evaluate(() => (window as unknown as { keyboardBackgroundActivated: boolean }).keyboardBackgroundActivated)).toBe(true)
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('selected')).toBeNull()
})

test('drags from the visible grip while other hero buttons stay inert', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  await dragElement(page, '.task-card-more', -60, 40)
  expect((await cardBounds(page)).inlineLeft).toBe('')

  await dragGrip(page, -120, 80)
  const moved = await cardBounds(page)
  expect(moved.inlineLeft).not.toBe('')
  expect(moved.x).toBeLessThan(1440 - 620 - 24)
})

test('gives the desktop hero touch-action none and leaves the mobile sheet scrollable', async ({ page }) => {
  await startWithoutCardPosition(page)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const desktop = await page.locator('.task-card-hero').evaluate((element) => getComputedStyle(element).touchAction)
  expect(desktop).toBe('none')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('dialog', { name: /任务检查器/ })).toBeVisible()
  const mobile = await page.locator('.task-card-hero').evaluate((element) => getComputedStyle(element).touchAction)
  expect(mobile).toBe('auto')
})

test('keeps the hero description black and multiline without ellipsis alongside the ⋯ stage editor', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')

  const description = page.locator('.task-card-desc')
  await expect(description).toBeVisible()
  expect(await description.evaluate((element) => getComputedStyle(element).color)).toBe('rgb(31, 41, 55)')
  expect(await description.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('pre-wrap')
  expect(await description.evaluate((element) => getComputedStyle(element).textOverflow)).toBe('clip')
  await expect(page.locator('.task-card-hero .task-card-next')).toHaveCount(0)
  await expect(page.locator('.task-card-actions')).toHaveCount(0)
  await expect(page.locator('.task-card-desc-add')).toHaveCount(0)

  // ready → 步骤 auto-expands; the first unfinished step is the only highlighted row.
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)
  await expect(page.locator('.task-card-section[data-section-id="steps"] .task-card-section-head'))
    .toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.card-step-row.is-blocker')).toHaveAttribute('data-highlight', 'ready')
  await expect(page.locator('.is-blocker')).toHaveCount(1)

  await openStageForm(page)
  await expect(page.getByRole('combobox', { name: '调整阶段', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '取消操作', exact: true }).click()
  await expect(page.locator('.task-card-stage-chip')).toBeVisible()
  expect(pageErrors).toEqual([])
})

test('pins single relative time, hidden empty description and an inline empty-wait add row', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')

  await expect(page.locator('.task-card-desc')).toHaveCount(0)
  const addDescription = page.locator('.task-card-desc-add')
  await expect(addDescription).toBeVisible()
  await expect(addDescription).toHaveText('＋ 添加描述')
  await addDescription.click()
  await expect(page.getByLabel('任务描述', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '取消描述' }).click()
  await expect(addDescription).toBeVisible()
  await expect(page.locator('.task-card-section[data-section-id="waiting"] .task-card-section-badge'))
    .toHaveText('＋ 添加')
  await openCardSection(page, 'waiting')
  await expect(page.getByLabel('等待谁（人名）')).toBeVisible()
  await expect(page.getByLabel('跟进日期')).toBeVisible()
  await expect(page.locator('.card-section-edit-toggle')).toHaveCount(0)

  await openDynamicsPanel(page)
  const timeCounts = await page.evaluate(() => Array.from(document.querySelectorAll('.card-dyn-row'))
    .map((row) => row.querySelectorAll('time').length))
  expect(timeCounts.length).toBeGreaterThan(0)
  expect(timeCounts.every((count) => count === 1)).toBe(true)
  const exactTimes = await page.locator('.card-dyn-time').evaluateAll((times) => times.map((time) => time.getAttribute('title')))
  expect(exactTimes.every((value) => value && /^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/.test(value))).toBe(true)
  await expect(page.locator('.task-card-section[data-section-id="dynamics"]')).not.toContainText('2026-11-19T08:00:00.000Z')
  expect(pageErrors).toEqual([])
})

test('routes guided creation success through the dirty-draft selection guard once', async ({ page }) => {
  await openGuardedCreationWorkspace(page)
  await page.getByLabel('任务标题').fill('任务 A 未保存草稿')
  const readState = () => page.evaluate(() => ({
    confirmCalls: (window as unknown as { confirmCalls: number }).confirmCalls,
    confirmAccept: (window as unknown as { confirmAccept: boolean }).confirmAccept,
    selected: new URL(location.href).searchParams.get('selected'),
    action: new URL(location.href).searchParams.get('action'),
    draft: document.querySelector<HTMLInputElement>('.section-editor input')?.value ?? null,
    historyLength: history.length,
  }))
  const before = await readState()
  expect(before.confirmCalls).toBe(0)
  expect(before.selected).toBe('layout-task-1')

  await page.evaluate(() => { (window as unknown as { confirmAccept: boolean }).confirmAccept = false })
  await openCreateDialogWithoutClickAway(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await dialog.getByLabel('要做什么？').fill('创建任务 B')
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await readState()).confirmCalls).toBe(1)
  const canceled = await readState()
  expect(canceled.selected).toBe('layout-task-1')
  expect(canceled.action).toBe('details')
  expect(canceled.draft).toBe('任务 A 未保存草稿')
  expect(canceled.historyLength).toBe(before.historyLength)

  await page.evaluate(() => { (window as unknown as { confirmAccept: boolean }).confirmAccept = true })
  await openCreateDialogWithoutClickAway(page)
  await dialog.getByLabel('要做什么？').fill('创建任务 C')
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await readState()).confirmCalls).toBe(2)
  await expect.poll(async () => (await readState()).selected).not.toBe('layout-task-1')
  const accepted = await readState()
  expect(accepted.selected).not.toBeNull()
  expect(accepted.draft).toBeNull()
  expect(accepted.historyLength).toBe(before.historyLength + 1)
})

test('a confirmed discard empties inline section drafts and leaves the card clean', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.assign(window, { discardConfirmCalls: 0 })
    window.confirm = () => {
      const state = window as unknown as { discardConfirmCalls: number }
      state.discardConfirmCalls += 1
      return true
    }
  })
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const confirmCalls = () => page.evaluate(() => (window as unknown as { discardConfirmCalls: number }).discardConfirmCalls)
  await openDynamicsPanel(page)
  const note = page.getByLabel('记进展')
  const waitingDraft = page.locator('.task-card-section[data-section-id="waiting"]')
  await note.fill('未保存的进展草稿')
  await expect(note).toHaveValue('未保存的进展草稿')
  await expect(page.locator('form.card-composer[data-composer-dirty="true"]')).toHaveCount(1)
  await attachMeasurements(testInfo, 'discard-before', { draft: await note.inputValue() })

  // Switching into the ⋯ full editor is a guarded action: accepting its discard must
  // remount the inline composers, not merely flip the dirty flag.
  await openCardAction(page, '打开完整编辑器')
  await expect.poll(confirmCalls).toBe(1)
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await expect(page.getByLabel('记进展')).toHaveValue('')
  await expect(page.locator('form.card-composer[data-composer-dirty="true"]')).toHaveCount(0)
  expect(await waitingDraft.count()).toBe(1)
  await attachMeasurements(testInfo, 'discard-after', {
    draft: await page.getByLabel('记进展').inputValue(),
    dirtyComposers: await page.locator('form.card-composer[data-composer-dirty="true"]').count(),
  })

  // sectionsDirty is genuinely false: closing the card must not raise a second confirm.
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(await confirmCalls()).toBe(1)
})

test.describe('mobile sheet tap-to-edit', () => {
  test.use({ hasTouch: true })

  test('taps the title, empty description and empty due to open their inline editors', async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    // layout-task-2 has neither a description nor any due date: both add affordances render.
    await openWorkspace(page, 390, 844, '/?selected=layout-task-2&inspector=1')
    const card = page.locator('.task-card')
    await expect(page.getByRole('dialog', { name: /任务检查器/ })).toBeVisible()
    await expect(card).toHaveClass(/is-mobile/)
    await expect(card).not.toHaveClass(/is-dragging/)
    // Every tap target on the sheet stays at least 44px, including the two new add affordances.
    const targets = await page.evaluate(() => ['.task-card-title', '.task-card-desc-add', '.task-card-due-add']
      .map((selector) => {
        const element = document.querySelector<HTMLElement>(selector)!
        const bounds = element.getBoundingClientRect()
        return { selector, width: bounds.width, height: bounds.height }
      }))
    for (const target of targets) {
      expect(target.width).toBeGreaterThanOrEqual(44)
      expect(target.height).toBeGreaterThanOrEqual(44)
    }

    await page.locator('.task-card-title').tap()
    await expect(page.getByLabel('卡片标题')).toBeVisible()
    await page.getByRole('button', { name: '取消标题' }).click()
    await expect(page.locator('.task-card-title')).toBeVisible()

    await page.locator('.task-card-desc-add').tap()
    await expect(page.getByLabel('任务描述', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '取消描述' }).click()
    await expect(page.locator('.task-card-desc-add')).toBeVisible()

    await page.locator('.task-card-due-add').tap()
    await expect(page.getByLabel('截止日期')).toBeVisible()
    await page.getByRole('button', { name: '取消截止' }).click()
    await expect(page.locator('.task-card-due-add')).toBeVisible()
    await expect(card).not.toHaveClass(/is-dragging/)
    expect(pageErrors).toEqual([])
  })
})

test('protects an unsaved hero description draft with one confirm when another hero field opens', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { heroConfirmCalls: 0, heroConfirmAccept: false })
    window.confirm = () => {
      const state = window as unknown as { heroConfirmCalls: number; heroConfirmAccept: boolean }
      state.heroConfirmCalls += 1
      return state.heroConfirmAccept
    }
  })
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')
  const confirmCalls = () => page.evaluate(() => (window as unknown as { heroConfirmCalls: number }).heroConfirmCalls)
  await page.locator('.task-card-desc-trigger').click()
  await page.getByLabel('任务描述', { exact: true }).fill('未保存的描述草稿')

  // layout-goal has no due date, so ＋ 截止 is the other hero field.
  await page.locator('.task-card-due-add').click()
  expect(await confirmCalls()).toBe(1)
  await expect(page.getByLabel('任务描述', { exact: true })).toHaveValue('未保存的描述草稿')
  await expect(page.getByLabel('截止日期')).toHaveCount(0)

  await page.evaluate(() => { (window as unknown as { heroConfirmAccept: boolean }).heroConfirmAccept = true })
  await page.locator('.task-card-due-add').click()
  expect(await confirmCalls()).toBe(2)
  await expect(page.getByLabel('截止日期')).toBeVisible()
  await expect(page.getByLabel('任务描述', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('截止日期')).toHaveValue('')
})

test('a failed inline add keeps the typed draft and shows the real save-failure banner', async ({ page }) => {
  await openWorkspace(page, 1440, 900, '/?selected=layout-goal&inspector=1')
  let calls = 0
  await page.route('**/api/commands', async (route) => {
    calls += 1
    if (calls === 1) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '模拟保存故障，草稿必须保留' }) })
      return
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-retained-draft', changedTaskIds: ['layout-goal'] },
        snapshot: { ...populatedExecutionSnapshot, revision: 43 },
      }),
    })
  })
  const input = page.getByLabel('添加步骤')
  await input.fill('失败后保留的步骤')
  await input.press('Enter')
  await expect(page.locator('.inspector-command-error')).toContainText('草稿和当前数据已保留')
  await expect(page.locator('.inspector-command-error')).toContainText('模拟保存故障，草稿必须保留')
  await expect(input).toHaveValue('失败后保留的步骤')
  await expect(page.locator('form.card-composer[data-composer-dirty="true"]')).toHaveCount(1)

  // A saving-disabled input must not strand focus: the retry affordance stays
  // keyboard-reachable so retry needs no extra click.
  await expect(input).toBeFocused()
  // Retrying with the retained draft succeeds; only then is the composer emptied.
  await page.keyboard.press('Enter')
  await expect.poll(() => calls).toBe(2)
  await expect(input).toHaveValue('')
  await expect(page.locator('form.card-composer[data-composer-dirty="true"]')).toHaveCount(0)
})

test('writes a displayed soft reminder back to softDue only, through the real command path', async ({ page }) => {
  const snapshot = structuredClone(populatedExecutionSnapshot)
  const task = snapshot.tasks.find((candidate) => candidate.id === 'layout-task-1')!
  task.hardDue = null
  task.softDue = '2026-12-06'
  task.plannedStart = null
  task.plannedEnd = null
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1', snapshot)
  const commands: Array<{ operations: Array<{ type: string; taskId?: string; patch?: Record<string, unknown> }> }> = []
  await page.route('**/api/commands', async (route) => {
    commands.push(route.request().postDataJSON())
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-soft-due', changedTaskIds: ['layout-task-1'] },
        snapshot: { ...snapshot, revision: 43 },
      }),
    })
  })
  await expect(page.locator('.task-card-due')).toHaveText('软提醒 12月6日')
  await page.locator('.task-card-due').click()
  await expect(page.getByLabel('截止日期')).toHaveValue('2026-12-06')
  await page.getByLabel('截止日期').fill('2026-12-20')
  await page.getByRole('button', { name: '保存截止' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].operations).toEqual([{
    type: 'task.update', taskId: 'layout-task-1', patch: { softDue: '2026-12-20' },
  }])
  expect(commands[0].operations[0].patch?.hardDue).toBeUndefined()
})

test('writes a displayed 跟进 date back to waitingFor.nextFollowUp and clears only that field', async ({ page }) => {
  const snapshot = structuredClone(populatedExecutionSnapshot)
  const task = snapshot.tasks.find((candidate) => candidate.id === 'layout-task-1')!
  task.hardDue = null
  task.softDue = null
  task.plannedStart = null
  task.plannedEnd = null
  task.waitingFor = { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-06', note: '第二轮意见' }
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1', snapshot)
  const commands: Array<{ operations: Array<{ type: string; patch?: Record<string, unknown> }> }> = []
  await page.route('**/api/commands', async (route) => {
    commands.push(route.request().postDataJSON())
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: 43, changeSetId: 'e2e-follow-up', changedTaskIds: ['layout-task-1'] },
        snapshot: { ...snapshot, revision: 43 },
      }),
    })
  })
  await expect(page.locator('.task-card-due')).toHaveText('跟进 12月6日')
  await page.locator('.task-card-due').click()
  await expect(page.getByLabel('截止日期')).toHaveValue('2026-12-06')
  await page.getByLabel('截止日期').fill('2026-12-20')
  await page.getByRole('button', { name: '保存截止' }).click()
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].operations[0].patch).toEqual({
    waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-20', note: '第二轮意见' },
  })

  await page.locator('.task-card-due').click()
  await page.getByLabel('截止日期').fill('')
  await page.getByRole('button', { name: '保存截止' }).click()
  await expect.poll(() => commands.length).toBe(2)
  expect(commands[1].operations[0].patch).toEqual({
    waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '第二轮意见' },
  })
  expect(commands[1].operations[0].patch?.hardDue).toBeUndefined()
})

test('folds 最近动态 behind ⋯ and never auto-opens it for a closed/inactive task', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const closed = structuredClone(populatedExecutionSnapshot)
  closed.tasks.find((task) => task.id === 'layout-task-1')!.lifecycle = 'done'
  await openWorkspace(page, 1440, 900, '/?completed=1&selected=layout-task-1&inspector=1', closed)

  await expect(page.locator('.task-card-sections > .task-card-section')).toHaveCount(4)
  await expect(page.locator('.task-card-sections .task-card-section-name'))
    .toHaveText(['步骤', '等待与阻塞', '验收', '关系'])
  await expect(page.locator('.task-card-sections [data-section-id="dynamics"]')).toHaveCount(0)
  await expect(page.locator('.task-card-dynamics-panel')).toHaveCount(1)
  await expect(page.locator('.task-card-dynamics-panel')).toBeHidden()
  await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)
  await expect(page.locator('.task-card-section[data-section-id="steps"] .task-card-section-head'))
    .toHaveAttribute('aria-expanded', 'true')

  await openCardMenu(page)
  const entry = page.getByRole('button', { name: '最近动态', exact: true })
  await expect(entry).toHaveAttribute('aria-expanded', 'false')
  await expect(entry).toHaveAttribute('aria-controls', /^card-dynamics-/)
  await openDynamicsPanel(page)
  await expect(entry).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.task-card-dynamics-panel .card-dyn-list')).toContainText('流水线完成')
  await expect(page.getByLabel('记进展')).toBeVisible()
  await closeDynamicsPanel(page)
  await expect(entry).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.task-card-dynamics-panel')).toBeHidden()
  expect(pageErrors).toEqual([])
})

test('keeps a folded dynamics draft through collapse, Ctrl+S and one close confirm', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { foldedConfirmCalls: 0 })
    window.confirm = () => {
      const state = window as unknown as { foldedConfirmCalls: number }
      state.foldedConfirmCalls += 1
      return true
    }
  })
  const confirmCalls = () => page.evaluate(() => (window as unknown as { foldedConfirmCalls: number }).foldedConfirmCalls)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const commands = await captureCardCommands(page, populatedExecutionSnapshot)
  await openDynamicsPanel(page)
  const note = page.getByLabel('记进展')
  await note.fill('折叠后仍保留的草稿')

  await closeDynamicsPanel(page)
  await expect(note).toBeHidden()
  await expect(note).toHaveValue('折叠后仍保留的草稿')
  await openDynamicsPanel(page)
  await expect(note).toHaveValue('折叠后仍保留的草稿')

  await note.press('Control+s')
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].reason).toBe('记进展')
  expect(commands[0].operations).toEqual([{
    type: 'progress.add', taskId: 'layout-task-1', moveToStage: false,
    entry: { kind: 'human-report', summary: '折叠后仍保留的草稿', observedStageId: 'review' },
  }])
  await expect(note).toHaveValue('')

  await note.fill('关闭前的未保存草稿')
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect.poll(confirmCalls).toBe(1)
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(await confirmCalls()).toBe(1)
})

test('Ctrl+S reaches collapsed stack drafts but not collapsed dynamics drafts', async ({ page }) => {
  await page.addInitScript(() => {
    Object.assign(window, { m1ConfirmCalls: 0 })
    window.confirm = () => {
      const state = window as unknown as { m1ConfirmCalls: number }
      state.m1ConfirmCalls += 1
      return true
    }
  })
  const confirmCalls = () => page.evaluate(() => (window as unknown as { m1ConfirmCalls: number }).m1ConfirmCalls)
  await openWorkspace(page, 1440, 900, '/?selected=layout-task-1&inspector=1')
  const commands = await captureCardCommands(page, populatedExecutionSnapshot)

  await openCardSection(page, 'acceptance')
  const criterion = page.getByLabel('添加验收条件')
  await criterion.fill('折叠栈分区草稿')
  const acceptanceHead = page.locator('.task-card-section[data-section-id="acceptance"] .task-card-section-head')
  await acceptanceHead.click()
  await expect(acceptanceHead).toHaveAttribute('aria-expanded', 'false')
  await expect(criterion).toBeHidden()
  await page.locator('.task-card').focus()
  await page.keyboard.press('Control+s')
  await expect.poll(() => commands.length).toBe(1)
  expect(commands[0].reason).toBe('添加验收条件')

  await openDynamicsPanel(page)
  const note = page.getByLabel('记进展')
  await note.fill('折叠动态草稿')
  await closeDynamicsPanel(page)
  await expect(note).toBeHidden()
  // A keydown targeted at the hidden dynamics input must not save that draft.
  await page.evaluate(() => {
    const hidden = document.querySelector<HTMLElement>('input[aria-label="记进展"]')
    hidden?.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }))
  })
  expect(commands).toHaveLength(1)
  await expect(note).toHaveValue('折叠动态草稿')

  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect.poll(confirmCalls).toBe(1)
  await expect(page.locator('.task-card')).toHaveCount(0)
  expect(await confirmCalls()).toBe(1)
})
