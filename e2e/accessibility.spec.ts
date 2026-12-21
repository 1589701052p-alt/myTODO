import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { SCALE_CLOCK, scaleSnapshot } from './seed-scale'
import { openDynamicsPanel, openCardAction } from './fixtures'

const responsiveSnapshot: WorkspaceSnapshot = {
  ...scaleSnapshot,
  tasks: scaleSnapshot.tasks.slice(0, 12),
  dependencies: scaleSnapshot.dependencies.filter((dependency) => (
    scaleSnapshot.tasks.slice(0, 12).some((task) => task.id === dependency.predecessorId)
    && scaleSnapshot.tasks.slice(0, 12).some((task) => task.id === dependency.successorId)
  )),
  progressEntries: scaleSnapshot.progressEntries.filter((entry) => scaleSnapshot.tasks.slice(0, 12).some((task) => task.id === entry.taskId)),
}

const views = [
  { id: 'workspace', label: '任务工作台', selector: '.workspace-view-layout' },
  { id: 'gantt', label: '甘特图', selector: '.gantt-view' },
  { id: 'history', label: '修改历史', selector: '.history-panel' },
] as const

async function routeSnapshot(page: Page, snapshot: WorkspaceSnapshot = scaleSnapshot) {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.clock.install({ time: new Date(SCALE_CLOCK) })
}

async function open(page: Page, width: number, height: number, path = '/', snapshot?: WorkspaceSnapshot) {
  await routeSnapshot(page, snapshot)
  await page.setViewportSize({ width, height })
  await page.goto(path)
  await expect(page.getByText(`当前快照版本：${(snapshot ?? scaleSnapshot).revision}，共 ${(snapshot ?? scaleSnapshot).tasks.length} 项任务`)).toBeVisible()
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

async function axe(page: Page, testInfo: TestInfo, name: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  const serious = results.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))
  await testInfo.attach(`${name}-axe`, {
    body: JSON.stringify({
      seriousCritical: serious,
      allViolations: results.violations.map((violation) => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.length })),
    }, null, 2),
    contentType: 'application/json',
  })
  expect(serious).toEqual([])
}

async function openFirstConciseInspector(page: Page) {
  const row = page.locator('.concise-row').first()
  await row.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('complementary', { name: /任务检查器：/ }).waitFor()
}

async function openFirstConciseEditor(page: Page) {
  await openFirstConciseInspector(page)
  if (await page.getByLabel('任务标题').count() === 0) await openCardAction(page, '打开完整编辑器')
  await page.getByLabel('任务标题').focus()
}

async function layoutAndTouch(page: Page, width: number) {
  return page.evaluate((viewportWidth) => {
    const targets = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex="0"]')]
      // Zoomable SVG graph controls (bands, leaf nodes + ⋮ grips) are reached
      // through the 44px relation-list/toolbar controls; grips also support
      // keyboard nudge. Exclude both from fixed-layout target measurement.
      // The card's progress entry is a desktop control and is not part of the
      // 44px group (用户 2026-12-18：新功能不做 390px 旅程 / 44px 组).
      .filter((element) => element.getClientRects().length > 0
        && !element.matches('[data-graph-target], [data-graph-grip], .task-card-progress-slot')
        && !element.closest('[inert], [hidden], details:not([open])'))
      .map((element) => {
        const labeled = element.matches('input[type="checkbox"], input[type="radio"]') ? element.closest('label') ?? element : element
        const bounds = labeled.getBoundingClientRect()
        return { name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 80) ?? element.tagName, width: bounds.width, height: bounds.height }
      })
    return {
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      minimumTouchWidth: targets.length ? Math.min(...targets.map((target) => target.width)) : null,
      minimumTouchHeight: targets.length ? Math.min(...targets.map((target) => target.height)) : null,
      undersized: viewportWidth <= 800 ? targets.filter((target) => target.width < 44 || target.height < 44) : [],
      targetCount: targets.length,
    }
  }, width)
}

for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  test(`keeps all three views semantic, focused, axe-clean and overflow-free at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
    test.setTimeout(180_000)
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await open(page, viewport.width, viewport.height, '/', responsiveSnapshot)
    const measurements: unknown[] = []
    for (const view of views) {
      await page.getByRole('button', { name: view.label, exact: true }).click()
      await expect(page.locator(view.selector)).toBeVisible()
      await page.keyboard.press('/')
      const search = page.getByLabel('搜索任务')
      await expect(search).toBeFocused()
      const focus = await search.evaluate((element) => {
        const style = getComputedStyle(element)
        return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth }
      })
      expect(focus.outlineStyle).not.toBe('none')
      expect(Number.parseFloat(focus.outlineWidth)).toBeGreaterThan(0)
      const layout = await layoutAndTouch(page, viewport.width)
      await axe(page, testInfo, `${view.id}-${viewport.width}`)
      await page.screenshot({ path: testInfo.outputPath(`${view.id}-${viewport.width}x${viewport.height}.png`) })
      measurements.push({ view: view.id, focus, ...layout })
      expect(layout.rootWidth).toBeLessThanOrEqual(viewport.width)
      expect(layout.bodyWidth).toBeLessThanOrEqual(viewport.width)
      expect(layout.undersized).toEqual([])
      expect(await page.locator('body').textContent()).not.toContain('Waiting for')
      expect(await page.locator('body').textContent()).not.toContain('Predecessor')
      if (view.id === 'workspace') await expect(page.locator('.concise-row').first()).toHaveAttribute('aria-label', /^简洁项：/)
    }
    await testInfo.attach(`responsive-${viewport.width}`, { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' })
    expect(pageErrors).toEqual([])
  })
}

test('contains the mobile Inspector as a modal and isolates background focus, shortcuts and scrolling', async ({ page }, testInfo) => {
  await open(page, 390, 844)
  const origin = page.locator('.concise-row').first()
  await origin.focus()
  const originId = await origin.getAttribute('data-task-id')
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: /任务检查器：/ })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('aria-modal', 'true')
  await expect(page.locator('.workspace-background')).toHaveAttribute('inert', '')
  await expect(page.locator('body')).toHaveCSS('overflow', 'hidden')
  await page.getByRole('button', { name: '关闭任务检查器' }).focus()
  for (const key of ['2', 'j', 'k', 'x', '/']) {
    await page.keyboard.press(key)
    await expect(page.locator('.workspace-view-layout')).toHaveCount(1)
    expect(new URL(page.url()).searchParams.get('view')).toBeNull()
    await expect(page.getByRole('button', { name: '关闭任务检查器' })).toBeFocused()
  }
  const close = page.getByRole('button', { name: '关闭任务检查器' })
  const controls = dialog.locator('button:not([disabled]):visible, input:not([disabled]):visible, textarea:not([disabled]):visible, select:not([disabled]):visible, a[href]:visible, [tabindex="0"]:visible')
  const last = controls.last()
  await last.focus()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(last).toBeFocused()
  await axe(page, testInfo, 'mobile-inspector-modal')
  await page.screenshot({ path: testInfo.outputPath('mobile-inspector-modal-390x844.png') })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator(`[data-primary-task="${originId}"]`)).toBeFocused()
  await expect(page.locator('.workspace-background')).not.toHaveAttribute('inert')
})

test('keeps an expanded task-card section and its add row axe-clean', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const selectedId = responsiveSnapshot.tasks[0].id
  await open(page, 390, 844, `/?selected=${selectedId}&inspector=1`, responsiveSnapshot)
  await page.getByRole('dialog', { name: /任务检查器：/ }).waitFor()
  await openDynamicsPanel(page)
  await expect(page.locator('.card-section-edit-toggle')).toHaveCount(0)
  await expect(page.getByLabel('记进展', { exact: true })).toBeVisible()
  await expect(page.getByLabel('记进展', { exact: true })).toHaveValue('')
  await page.getByLabel('记进展', { exact: true }).fill('未提交的进展草稿')
  await expect(page.getByLabel('记进展', { exact: true })).toHaveValue('未提交的进展草稿')
  await axe(page, testInfo, 'expanded-task-card-section')
  const layout = await layoutAndTouch(page, 390)
  await attach(testInfo, 'expanded-task-card-touch', layout)
  expect(layout.undersized).toEqual([])
  expect(pageErrors).toEqual([])
})

test('preserves exact dirty sectional and quick-action DOM state across live desktop/mobile transitions', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await open(page, 1440, 900, '/', responsiveSnapshot)
  await openFirstConciseEditor(page)
  await page.getByLabel('任务标题').fill('跨断点浏览器详情草稿')
  await page.getByLabel('完成条件 1').fill('跨断点浏览器条件')
  await page.getByRole('textbox', { name: '清单项 1', exact: true }).fill('跨断点浏览器清单')
  await page.evaluate(() => Object.assign(window, { liveEditorForm: document.querySelector('.task-inspector form.inspector-action-form') }))
  const readDetails = () => page.evaluate(() => ({
    title: (document.querySelector('.section-editor input[required]') as HTMLInputElement | null)?.value,
    values: [...document.querySelectorAll<HTMLInputElement>('.section-editor input')].map((input) => ({ label: input.closest('label')?.textContent?.trim() ?? '', value: input.value })),
    sameForm: (window as unknown as { liveEditorForm?: HTMLFormElement }).liveEditorForm === document.querySelector('.task-inspector form.inspector-action-form'),
    role: document.querySelector('.task-inspector')?.getAttribute('role'),
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.task-inspector')).toHaveAttribute('role', 'dialog')
  const detailsMobile = await readDetails()
  await page.screenshot({ path: testInfo.outputPath('live-details-mobile-390x844.png') })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('.task-inspector')).not.toHaveAttribute('role', 'dialog')
  const detailsDesktop = await readDetails()
  for (const state of [detailsMobile, detailsDesktop]) {
    expect(state.sameForm).toBe(true)
    expect(state.title).toBe('跨断点浏览器详情草稿')
    expect(state.values.find((item) => item.label.startsWith('完成条件 1'))?.value).toBe('跨断点浏览器条件')
    expect(state.values.find((item) => item.label.startsWith('清单项 1'))?.value).toBe('跨断点浏览器清单')
  }
  expect(detailsMobile.role).toBe('dialog')
  expect(detailsDesktop.role).toBeNull()

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.reload()
  await expect(page.locator('.concise-row').first()).toBeVisible()
  await openFirstConciseInspector(page)
  await openCardAction(page, '记进展（外部来源）')
  await page.getByLabel('进展说明').fill('跨断点浏览器证据')
  await page.getByLabel('进展来源').fill('CI 跨断点 #200')
  await page.getByLabel('进展记录时间').fill('2030-01-02T03:04')
  await page.evaluate(() => Object.assign(window, { liveEditorForm: document.querySelector('.task-inspector form.inspector-action-form') }))
  const readEvidence = () => page.evaluate(() => ({
    summary: document.querySelector<HTMLTextAreaElement>('.inspector-action-form textarea')?.value,
    source: document.querySelector<HTMLInputElement>('.inspector-action-form input[required]:not([type="datetime-local"])')?.value,
    observedAt: document.querySelector<HTMLInputElement>('.inspector-action-form input[type="datetime-local"]')?.value,
    sameForm: (window as unknown as { liveEditorForm?: HTMLFormElement }).liveEditorForm === document.querySelector('.task-inspector form.inspector-action-form'),
    role: document.querySelector('.task-inspector')?.getAttribute('role'),
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.task-inspector')).toHaveAttribute('role', 'dialog')
  const evidenceMobile = await readEvidence()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator('.task-inspector')).not.toHaveAttribute('role', 'dialog')
  const evidenceDesktop = await readEvidence()
  await attach(testInfo, 'live-responsive-editor-state', { detailsMobile, detailsDesktop, evidenceMobile, evidenceDesktop })
  for (const state of [evidenceMobile, evidenceDesktop]) {
    expect(state).toMatchObject({
      summary: '跨断点浏览器证据', source: 'CI 跨断点 #200', observedAt: '2030-01-02T03:04', sameForm: true,
    })
  }
  expect(evidenceMobile.role).toBe('dialog')
  expect(evidenceDesktop.role).toBeNull()
  expect(pageErrors).toEqual([])
})

test('uses actual CDP 200% page scale with intersecting primary actions and no root horizontal scrolling', async ({ page }, testInfo) => {
  await open(page, 1440, 900)
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
  await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(2)
  const actionMeasurement = (selector: string) => page.locator(selector).evaluate((element) => {
    const viewport = visualViewport!
    const bounds = element.getBoundingClientRect()
    const visibleLeft = viewport.offsetLeft
    const visibleTop = viewport.offsetTop
    const visibleRight = visibleLeft + viewport.width
    const visibleBottom = visibleTop + viewport.height
    return {
      pageScale: viewport.scale,
      visualWidth: viewport.width,
      visualHeight: viewport.height,
      layoutWidth: innerWidth,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      rootScrollLeft: document.documentElement.scrollLeft,
      bodyScrollLeft: document.body.scrollLeft,
      bounds: { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom },
      intersectsVisualViewport: bounds.right > visibleLeft && bounds.left < visibleRight && bounds.bottom > visibleTop && bounds.top < visibleBottom,
      fullyInsideVisualViewport: bounds.left >= visibleLeft && bounds.right <= visibleRight && bounds.top >= visibleTop && bounds.bottom <= visibleBottom,
    }
  })
  const scale = await page.evaluate(() => {
    const viewport = visualViewport!
    return {
      pageScale: viewport.scale,
      visualWidth: viewport.width,
      visualHeight: viewport.height,
      layoutWidth: innerWidth,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      rootScrollLeft: document.documentElement.scrollLeft,
      bodyScrollLeft: document.body.scrollLeft,
    }
  })
  expect(scale.pageScale).toBe(2)
  expect(scale.visualWidth).toBeLessThan(scale.layoutWidth)
  expect(scale.rootWidth).toBeLessThanOrEqual(1440)
  expect(scale.bodyWidth).toBeLessThanOrEqual(1440)
  const searchBefore = await actionMeasurement('.workspace-search input')
  await page.keyboard.press('/')
  await page.getByLabel('搜索任务').fill('批量查询')
  await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', '40')
  await page.locator('.concise-row').first().focus()
  await page.keyboard.press('Enter')
  const inspector = page.locator('.task-inspector')
  await expect(inspector).toBeVisible()
  await expect(inspector).toHaveClass(/is-mobile/)
  const close = page.getByRole('button', { name: '关闭任务检查器' })
  const closeBefore = await actionMeasurement('.task-inspector .inspector-close')
  await axe(page, testInfo, 'page-scale-200')
  await page.screenshot({ path: testInfo.outputPath('workspace-page-scale-200.png') })
  await testInfo.attach('actual-page-scale', { body: JSON.stringify({ scale, searchBefore, closeBefore }, null, 2), contentType: 'application/json' })
  expect(searchBefore.intersectsVisualViewport).toBe(true)
  expect(closeBefore.intersectsVisualViewport).toBe(true)
  expect(closeBefore.fullyInsideVisualViewport).toBe(true)
  const closePoint = await close.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const viewport = visualViewport!
    return {
      x: bounds.left + bounds.width / 2 - viewport.offsetLeft,
      y: bounds.top + bounds.height / 2 - viewport.offsetTop,
    }
  })
  await page.mouse.click(closePoint.x, closePoint.y)
  await expect(inspector).toHaveCount(0)
  const afterClose = await page.evaluate(() => ({
    rootScrollLeft: document.documentElement.scrollLeft,
    bodyScrollLeft: document.body.scrollLeft,
    rootWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }))
  expect(afterClose).toEqual({ rootScrollLeft: 0, bodyScrollLeft: 0, rootWidth: 1440, bodyWidth: 1440 })
  await session.send('Emulation.resetPageScaleFactor', {})
})

test('suppresses computed motion and smooth scrolling under reduced-motion while preserving filtering and views', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, 1440, 900)
  const motion = await page.locator('.primary-button').first().evaluate((element) => {
    const style = getComputedStyle(element)
    const rootStyle = getComputedStyle(document.documentElement)
    return {
      transitionDuration: style.transitionDuration,
      animationDuration: style.animationDuration,
      animationIterationCount: style.animationIterationCount,
      scrollBehavior: rootStyle.scrollBehavior,
      mediaMatches: matchMedia('(prefers-reduced-motion: reduce)').matches,
    }
  })
  expect(motion.mediaMatches).toBe(true)
  expect(motion.scrollBehavior).toBe('auto')
  for (const value of motion.transitionDuration.split(',')) expect(Number.parseFloat(value)).toBe(0)
  for (const value of motion.animationDuration.split(',')) expect(Number.parseFloat(value)).toBe(0)
  await page.getByLabel('搜索任务').fill('批量查询')
  await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', '40')
  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await expect(page.locator('.gantt-view')).toBeVisible()
  await page.getByRole('button', { name: '任务工作台', exact: true }).click()
  await expect(page.locator('.workspace-view-layout')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('reduced-motion-workspace-1440x900.png') })
  await testInfo.attach('reduced-motion-computed', { body: JSON.stringify(motion, null, 2), contentType: 'application/json' })
})

test('bounds long concise-row titles while retaining the full accessible title', async ({ page }, testInfo) => {
  const snapshot = structuredClone(scaleSnapshot)
  const longTitle = '超长简洁清单标题：鉴权、搜索、审计、灰度、回滚、证据与验收全链路交付'
  snapshot.tasks[1].parentId = snapshot.tasks[0].id
  snapshot.tasks[1].title = longTitle
  await open(page, 390, 844, '/', snapshot)
  await page.getByLabel('搜索任务').fill('超长简洁清单标题')
  const row = page.getByRole('article', { name: `简洁项：${longTitle}` })
  await expect(row).toBeVisible()
  const title = row.locator('.concise-title')
  const measurement = await title.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    title: element.getAttribute('title'),
    text: element.textContent,
  }))
  expect(measurement.height).toBeLessThanOrEqual(24)
  expect(measurement.title).toBe(longTitle)
  expect(measurement.text).toBe(longTitle)
  await page.screenshot({ path: testInfo.outputPath('bounded-concise-title-390x844.png') })
  await testInfo.attach('bounded-concise-title', { body: JSON.stringify(measurement, null, 2), contentType: 'application/json' })
})
