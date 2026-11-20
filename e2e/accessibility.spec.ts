import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { SCALE_CLOCK, scaleSnapshot } from './seed-scale'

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
  { id: 'execution', label: '执行清单', selector: '.agenda-view' },
  { id: 'board', label: '看板', selector: '.board-view' },
  { id: 'map', label: '任务地图', selector: '.task-map-view' },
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

async function layoutAndTouch(page: Page, width: number) {
  return page.evaluate((viewportWidth) => {
    const targets = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex="0"]')]
      .filter((element) => element.getClientRects().length > 0 && !element.closest('[inert], [hidden], details:not([open])'))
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
  test(`keeps all five views semantic, focused, axe-clean and overflow-free at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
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
      if (view.id === 'execution') await expect(page.locator('.execution-row').first()).toHaveAttribute('aria-label', /^执行项：/)
    }
    await testInfo.attach(`responsive-${viewport.width}`, { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' })
    expect(pageErrors).toEqual([])
  })
}

test('contains the mobile Inspector as a modal and isolates background focus, shortcuts and scrolling', async ({ page }, testInfo) => {
  await open(page, 390, 844)
  const origin = page.locator('.execution-row').first()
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
    await expect(page.locator('.board-view')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '关闭任务检查器' })).toBeFocused()
  }
  const close = page.getByRole('button', { name: '关闭任务检查器' })
  const controls = dialog.locator('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]')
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

test('uses actual CDP 200% page scale with reachable primary actions and no root horizontal scrolling', async ({ page }, testInfo) => {
  await open(page, 1440, 900)
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
  await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(2)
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
  await page.keyboard.press('/')
  await page.getByLabel('搜索任务').fill('批量查询')
  await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', '40')
  await page.locator('.execution-row').first().focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '关闭任务检查器' })).toBeVisible()
  await axe(page, testInfo, 'page-scale-200')
  await page.screenshot({ path: testInfo.outputPath('execution-page-scale-200.png') })
  await testInfo.attach('actual-page-scale', { body: JSON.stringify(scale, null, 2), contentType: 'application/json' })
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
  await page.getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.locator('.board-view')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('reduced-motion-board-1440x900.png') })
  await testInfo.attach('reduced-motion-computed', { body: JSON.stringify(motion, null, 2), contentType: 'application/json' })
})

test('bounds long parent-rollup headings while retaining the full accessible title', async ({ page }, testInfo) => {
  const snapshot = structuredClone(scaleSnapshot)
  snapshot.tasks[0].title = '超长父目标汇总标题：鉴权、搜索、审计、灰度、回滚、证据与验收全链路交付'
  snapshot.tasks[1].parentId = snapshot.tasks[0].id
  await open(page, 390, 844, '/?view=board', snapshot)
  const heading = page.locator('.parent-rollup-heading h4').first()
  await expect(heading).toBeVisible()
  const measurement = await heading.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    title: element.getAttribute('title'),
    text: element.textContent,
  }))
  expect(measurement.height).toBeLessThanOrEqual(48)
  expect(measurement.title).toBe(snapshot.tasks[0].title)
  expect(measurement.text).toBe(snapshot.tasks[0].title)
  await page.screenshot({ path: testInfo.outputPath('bounded-parent-rollup-390x844.png') })
  await testInfo.attach('bounded-parent-heading', { body: JSON.stringify(measurement, null, 2), contentType: 'application/json' })
})
