import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type { CommandEnvelope } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { comparisonBrowserSnapshot, comparedMrIds } from './comparison-fixture'

async function tabUntil(page: Page, selector: string, maximum = 24) {
  for (let index = 0; index < maximum; index += 1) {
    if (await page.locator(selector).evaluate((element) => element === document.activeElement).catch(() => false)) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`Keyboard focus did not reach ${selector} within ${maximum} Tab stops`)
}

async function activePrimaryTask(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement ? active.dataset.primaryTask ?? null : null
  })
}

async function installRoutedWorkspace(page: Page) {
  let snapshot = structuredClone(comparisonBrowserSnapshot)
  const commands: CommandEnvelope[] = []
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.route('**/api/commands', async (route) => {
    const envelope = route.request().postDataJSON() as CommandEnvelope
    commands.push(envelope)
    await new Promise((resolve) => setTimeout(resolve, 120))
    const changedTaskIds = new Set<string>()
    const tasks = snapshot.tasks.map((task) => {
      let next = task
      for (const operation of envelope.operations) {
        if (operation.type === 'task.update' && operation.taskId === task.id) {
          next = { ...next, ...operation.patch, revision: next.revision + 1 }
          changedTaskIds.add(task.id)
        }
      }
      return next
    })
    snapshot = { ...snapshot, revision: snapshot.revision + 1, tasks }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: {
          revision: snapshot.revision,
          changeSetId: `routed-change-${commands.length}`,
          changedTaskIds: [...changedTaskIds],
        },
        snapshot,
      }),
    })
  })
  await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
  return { commands, getSnapshot: () => snapshot }
}

async function attach(page: Page, testInfo: TestInfo, name: string) {
  const measurements = await page.evaluate(() => {
    const comparison = document.querySelector<HTMLElement>('.comparison-view')
    const comparisonScroller = document.querySelector<HTMLElement>('.comparison-scroller')
    const ganttScroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')
    const active = document.activeElement
    const activeBounds = active instanceof HTMLElement ? active.getBoundingClientRect() : null
    const close = document.querySelector<HTMLElement>('.comparison-close')
    const closeBounds = close?.getBoundingClientRect()
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      windowScroll: { top: window.scrollY, left: window.scrollX },
      bodyOverflow: document.body.style.overflow,
      documentOverflow: document.documentElement.style.overflow,
      backgroundInert: document.querySelector('.workspace-background')?.hasAttribute('inert') ?? false,
      comparison: comparison ? {
        left: comparison.getBoundingClientRect().left,
        right: comparison.getBoundingClientRect().right,
        top: comparison.getBoundingClientRect().top,
        bottom: comparison.getBoundingClientRect().bottom,
      } : null,
      comparisonScroller: comparisonScroller ? {
        clientWidth: comparisonScroller.clientWidth,
        scrollWidth: comparisonScroller.scrollWidth,
        scrollLeft: comparisonScroller.scrollLeft,
      } : null,
      comparisonClose: closeBounds ? { width: closeBounds.width, height: closeBounds.height } : null,
      ganttScroller: ganttScroller ? { scrollLeft: ganttScroller.scrollLeft, scrollTop: ganttScroller.scrollTop } : null,
      active: active instanceof HTMLElement ? {
        tag: active.tagName,
        primaryTask: active.dataset.primaryTask ?? null,
        label: active.getAttribute('aria-label'),
        text: active.textContent?.trim().slice(0, 100) ?? null,
        outlineStyle: getComputedStyle(active).outlineStyle,
        outlineWidth: getComputedStyle(active).outlineWidth,
        bounds: activeBounds ? { left: activeBounds.left, top: activeBounds.top, right: activeBounds.right, bottom: activeBounds.bottom } : null,
      } : null,
      compareIds: new URL(window.location.href).searchParams.getAll('compare'),
      view: new URL(window.location.href).searchParams.get('view') ?? 'execution',
      search: new URL(window.location.href).searchParams.get('q') ?? '',
      inspector: new URL(window.location.href).searchParams.get('inspector') === '1',
    }
  })
  console.log(`${name}:`, JSON.stringify(measurements))
  await testInfo.attach(name, { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' })
  return measurements
}

test('completes the keyboard-only comparison, routed save, view, reload, and browser-back journey', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const { commands } = await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()

  await page.keyboard.press('/')
  await expect(page.getByLabel('搜索任务')).toBeFocused()
  await page.keyboard.type('MR !103')
  await expect(page.locator('.execution-row')).toHaveCount(1)
  await expect(page.locator('.execution-row')).toHaveAttribute('data-task-id', comparedMrIds[2])
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Tab')
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[1])
  await page.keyboard.press('k')
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[1])
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[2])
  await page.keyboard.press('k')
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[1])

  await page.keyboard.press('/')
  await page.keyboard.press('Control+a')
  await page.keyboard.type('MR !101')
  await expect(page.locator('.execution-row')).toHaveCount(1)
  await page.keyboard.press('Tab')
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[0])
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('任务标题')).toBeFocused()
  expect(new URL(page.url()).searchParams.get('selected')).toBe(comparedMrIds[0])
  expect(new URL(page.url()).searchParams.get('action')).toBe('details')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('任务描述')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('期望结果')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: '下一行动', exact: true })).toBeFocused()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('键盘保存：完成真实路由验收')
  await page.keyboard.press('Control+s')
  await page.keyboard.press('Control+s')
  await expect.poll(() => commands.length).toBe(1)
  await expect(page.getByRole('button', { name: '编辑详情' })).toBeFocused()
  expect(new URL(page.url()).searchParams.get('action')).toBeNull()
  expect(commands[0].operations).toEqual([{
    type: 'task.update', taskId: comparedMrIds[0], patch: { nextAction: '键盘保存：完成真实路由验收' },
  }])
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[0])

  await page.keyboard.press('x')
  for (const [index, query] of ['MR !102', 'MR !103'].entries()) {
    await page.keyboard.press('/')
    await page.keyboard.press('Control+a')
    await page.keyboard.type(query)
    await expect(page.locator('.execution-row')).toHaveCount(1)
    await expect(page.locator('.execution-row')).toHaveAttribute('data-task-id', comparedMrIds[index + 1])
    await page.keyboard.press('Tab')
    await page.keyboard.press('j')
    expect(await activePrimaryTask(page)).toBe(comparedMrIds[index + 1])
    await page.keyboard.press('x')
  }
  expect(new URL(page.url()).searchParams.getAll('compare')).toEqual([...comparedMrIds])
  await page.keyboard.press('/')
  await tabUntil(page, '.comparison-open')
  await page.keyboard.press('Enter')
  const comparison = page.locator('#task-comparison')
  const comparisonClose = page.getByRole('button', { name: '关闭任务比较' })
  const comparisonScroller = page.getByRole('region', { name: '任务比较横向滚动区' })
  await expect(comparison).toBeVisible()
  await expect(comparisonClose).toBeFocused()
  await expect(comparison).toContainText('MR !101：批量查询接口')
  await expect(comparison).toContainText('MR !102：权限检视')
  await expect(comparison).toContainText('MR !103：受保护接口联调')
  await expect(comparison.locator('[data-comparison-row="availability"]')).toContainText('可推进')
  await expect(comparison.locator('[data-comparison-row="availability"]')).toContainText('等待中')
  await expect(comparison.locator('[data-comparison-row="availability"]')).toContainText('已阻塞')
  const desktopMeasurements = await attach(page, testInfo, 'desktop-comparison-measurements')
  await page.screenshot({ path: testInfo.outputPath('comparison-desktop-1440x900.png') })
  expect(desktopMeasurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(desktopMeasurements.bodyWidth).toBeLessThanOrEqual(1440)
  const comparisonAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(comparisonAxe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

  for (let cycle = 0; cycle < 3; cycle += 1) {
    await page.keyboard.press('Tab')
    await expect(comparisonScroller).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(comparisonClose).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(comparisonScroller).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(comparisonClose).toBeFocused()
  }
  await expect(comparison).toHaveAttribute('role', 'dialog')
  await expect(comparison).toHaveAttribute('aria-modal', 'true')
  await expect(page.locator('.workspace-background')).toHaveAttribute('inert', '')
  for (const key of ['/', '2', 'j', 'k', 'x']) {
    await page.keyboard.press(key)
    expect(new URL(page.url()).searchParams.get('view') ?? 'execution').toBe('execution')
    expect(new URL(page.url()).searchParams.getAll('compare')).toEqual([...comparedMrIds])
    await expect(comparison).toBeVisible()
    await expect(comparisonClose).toBeFocused()
    await expect(page.getByLabel('搜索任务')).not.toBeFocused()
  }
  await comparisonClose.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(comparison).toBeVisible()
  await expect(comparisonClose).toBeFocused()
  expect(new URL(page.url()).searchParams.has('panel')).toBe(false)
  await attach(page, testInfo, 'modal-focus-measurements')
  await page.screenshot({ path: testInfo.outputPath('modal-focus-1440x900.png') })
  await page.keyboard.press('Escape')
  await expect(comparison).toHaveCount(0)
  await expect(page.locator('.comparison-open')).toBeFocused()
  await page.keyboard.press('/')
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await attach(page, testInfo, 'keyboard-focus-measurements')
  await page.screenshot({ path: testInfo.outputPath('keyboard-execution-focus-1440x900.png') })

  await page.evaluate(() => window.scrollTo({ top: 420, behavior: 'auto' }))
  await page.keyboard.press('Tab')
  await page.keyboard.press('2')
  await expect(page.locator('.board-stages').first()).toBeVisible()
  await page.evaluate(() => {
    window.scrollTo({ top: 220, behavior: 'auto' })
    const scroller = document.querySelector<HTMLElement>('.board-stages')
    if (scroller) {
      scroller.scrollLeft = 96
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
  })
  await page.keyboard.press('4')
  await expect(page.locator('.gantt-planning-scroll')).toBeVisible()
  await page.keyboard.press('/')
  await tabUntil(page, '.gantt-zoom-controls button:nth-child(2)')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => {
    window.scrollTo({ top: 310, behavior: 'auto' })
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')
    if (scroller) {
      scroller.scrollLeft = 0
      scroller.scrollTop = 64
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
  })
  await page.keyboard.press('2')
  await expect.poll(() => page.locator('.board-stages').first().evaluate((element) => element.scrollLeft)).toBe(96)
  await page.keyboard.press('4')
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollLeft)).toBe(0)
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(64)
  await expect(page.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('j')
  const inspectorOrigin = await activePrimaryTask(page)
  expect(inspectorOrigin).not.toBeNull()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '编辑详情' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  expect(await activePrimaryTask(page)).toBe(inspectorOrigin)
  expect(await page.evaluate(() => window.scrollY)).toBe(310)
  const sceneMeasurements = await attach(page, testInfo, 'scene-restoration-measurements')
  await page.screenshot({ path: testInfo.outputPath('scene-restoration-gantt-1440x900.png') })
  expect(sceneMeasurements.ganttScroller).toEqual({ scrollLeft: 0, scrollTop: 64 })

  await page.reload()
  await expect(page.locator('.gantt-planning-scroll')).toBeVisible()
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollLeft)).toBe(0)
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(64)
  expect(new URL(page.url()).searchParams.getAll('compare')).toEqual([...comparedMrIds])
  expect(new URL(page.url()).searchParams.get('inspector')).toBeNull()
  expect(new URL(page.url()).searchParams.get('q')).toBeNull()
  await expect(page.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#task-comparison')).toHaveCount(0)
  await expect(page.locator(`[data-primary-task="${inspectorOrigin}"]`).first()).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(310)

  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  expect(new URL(page.url()).searchParams.getAll('compare')).toEqual([...comparedMrIds])
  expect(await activePrimaryTask(page)).toBe(inspectorOrigin)
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollLeft)).toBe(0)
  expect(commands).toHaveLength(1)
  expect(pageErrors).toEqual([])
})

test('keeps same-view shortcuts and IME Escape from stealing focus or closing editors', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()

  const executionRow = page.locator(`[data-primary-task="${comparedMrIds[0]}"]`)
  await executionRow.focus()
  await page.keyboard.press('1')
  await expect(executionRow).toBeFocused()
  expect(new URL(page.url()).searchParams.get('view') ?? 'execution').toBe('execution')
  await page.keyboard.press('Enter')
  const title = page.getByLabel('任务标题')
  await expect(title).toBeFocused()
  await title.fill('MR !101：批量查询接口输入法')
  await page.evaluate(() => {
    Object.assign(window, {
      compositionConfirmCalls: 0,
      confirm: () => {
        const target = window as unknown as { compositionConfirmCalls: number }
        target.compositionConfirmCalls += 1
        return false
      },
    })
  })
  await title.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true }))
  })
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
  await expect(title).toBeFocused()
  expect(new URL(page.url()).searchParams.get('action')).toBe('details')
  expect(await page.evaluate(() => (window as unknown as { compositionConfirmCalls: number }).compositionConfirmCalls)).toBe(0)
  await title.fill('MR !101：批量查询接口')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '编辑详情' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)

  await page.keyboard.press('2')
  const boardCard = page.locator(`.board-card[data-primary-task="${comparedMrIds[0]}"]`)
  await expect(boardCard).toBeVisible()
  await boardCard.focus()
  await page.keyboard.press('2')
  await expect(boardCard).toBeFocused()
  expect(new URL(page.url()).searchParams.get('view')).toBe('board')
  await attach(page, testInfo, 'redundant-view-key-measurements')
  await page.screenshot({ path: testInfo.outputPath('redundant-view-key-board-1440x900.png') })
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('任务标题')).toBeFocused()
  expect(pageErrors).toEqual([])
})

test('keeps the populated comparison scannable at 390px with 44px actions and no root overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/?compare=${comparedMrIds.join('&compare=')}`)
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await page.keyboard.press('/')
  await tabUntil(page, '.comparison-open')
  const backgroundBeforeModal = await page.evaluate(() => ({
    scrollY: window.scrollY,
    bodyOverflow: document.body.style.overflow,
    documentOverflow: document.documentElement.style.overflow,
  }))
  await page.keyboard.press('Enter')
  await expect(page.locator('#task-comparison')).toBeVisible()

  const measurements = await attach(page, testInfo, 'mobile-comparison-measurements')
  await page.screenshot({ path: testInfo.outputPath('comparison-mobile-390x844.png') })
  expect(measurements.rootWidth).toBeLessThanOrEqual(390)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(390)
  expect(measurements.comparison?.left).toBeGreaterThanOrEqual(0)
  expect(measurements.comparison?.right).toBeLessThanOrEqual(390)
  expect(measurements.comparisonClose?.width).toBeGreaterThanOrEqual(44)
  expect(measurements.comparisonClose?.height).toBeGreaterThanOrEqual(44)
  expect(measurements.comparisonScroller?.scrollWidth).toBeGreaterThan(measurements.comparisonScroller?.clientWidth ?? 0)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('region', { name: '任务比较横向滚动区' })).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => page.locator('.comparison-scroller').evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
  await page.locator('.comparison-scroller').evaluate((element) => {
    element.scrollLeft = element.scrollWidth
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await expect.poll(() => page.locator('.comparison-scroller').evaluate((element) => element.scrollLeft)).toBeGreaterThan(300)
  const sticky = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('.comparison-scroller')!
    const scrollerBounds = scroller.getBoundingClientRect()
    const bounds = (element: Element) => {
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        text: element.textContent?.trim() ?? '', left: rect.left, right: rect.right, top: rect.top,
        position: style.position, background: style.backgroundColor, zIndex: Number(style.zIndex),
      }
    }
    return {
      scrollLeft: scroller.scrollLeft,
      scroller: { left: scrollerBounds.left, right: scrollerBounds.right },
      corner: bounds(document.querySelector('.comparison-table thead th:first-child')!),
      laterHeader: bounds(document.querySelector('.comparison-table thead th:nth-child(4)')!),
      laterFact: bounds(document.querySelector('[data-comparison-row="next-action"] td:nth-child(4)')!),
      labels: Array.from(document.querySelectorAll('.comparison-table tbody th'), bounds),
    }
  })
  console.log('mobile-comparison-sticky-measurements:', JSON.stringify(sticky))
  await testInfo.attach('mobile-comparison-sticky-measurements', { body: JSON.stringify(sticky, null, 2), contentType: 'application/json' })
  for (const label of sticky.labels) {
    expect(label.text.length).toBeGreaterThan(0)
    expect(label.position).toBe('sticky')
    expect(label.left).toBeGreaterThanOrEqual(sticky.scroller.left - 1)
    expect(label.left).toBeLessThanOrEqual(sticky.scroller.left + 1)
    expect(label.right).toBeLessThanOrEqual(sticky.scroller.right + 1)
    expect(label.background).not.toBe('rgba(0, 0, 0, 0)')
    expect(label.zIndex).toBeGreaterThan(0)
  }
  expect(sticky.corner.text).toBe('比较项目')
  expect(sticky.corner.left).toBeGreaterThanOrEqual(sticky.scroller.left - 1)
  expect(sticky.corner.left).toBeLessThanOrEqual(sticky.scroller.left + 1)
  expect(sticky.corner.zIndex).toBeGreaterThan(sticky.laterHeader.zIndex)
  expect(sticky.laterHeader.text).toContain('MR !103')
  expect(sticky.laterHeader.right).toBeGreaterThan(sticky.labels[0].right)
  expect(sticky.laterHeader.left).toBeLessThan(sticky.scroller.right)
  expect(sticky.laterFact.text).toContain('尚未填写')
  expect(sticky.laterFact.right).toBeGreaterThan(sticky.labels[0].right)
  expect(sticky.laterFact.left).toBeLessThan(sticky.scroller.right)
  await expect(page.locator('body')).toHaveCSS('overflow', 'hidden')
  await expect(page.locator('html')).toHaveCSS('overflow', 'hidden')
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundBeforeModal.scrollY)
  await page.mouse.move(380, 20)
  await page.mouse.wheel(0, 600)
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundBeforeModal.scrollY)
  await page.screenshot({ path: testInfo.outputPath('comparison-mobile-scrolled-390x844.png') })
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(results.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])
  await page.keyboard.press('Escape')
  await expect(page.locator('#task-comparison')).toHaveCount(0)
  expect(await page.evaluate(() => document.body.style.overflow)).toBe(backgroundBeforeModal.bodyOverflow)
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe(backgroundBeforeModal.documentOverflow)
  expect(await page.evaluate(() => window.scrollY)).toBe(backgroundBeforeModal.scrollY)
  await expect(page.locator('.comparison-open')).toBeFocused()
  expect(pageErrors).toEqual([])
})

test('falls back to an enabled task instead of a disabled comparison invoker', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installRoutedWorkspace(page)
  await page.goto(`/?compare=${comparedMrIds[0]}&compare=${comparedMrIds[1]}`)
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await page.locator('.comparison-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#task-comparison')).toBeVisible()
  await page.locator('.comparison-open').evaluate((element: HTMLButtonElement) => {
    Object.assign(window, { disabledInvokerFocusCalls: 0 })
    element.disabled = true
    element.focus = () => {
      const target = window as unknown as { disabledInvokerFocusCalls: number }
      target.disabledInvokerFocusCalls += 1
    }
  })
  await page.keyboard.press('Escape')

  await expect(page.locator('#task-comparison')).toHaveCount(0)
  await expect(page.locator('.comparison-open')).toBeDisabled()
  await expect.poll(() => activePrimaryTask(page)).not.toBeNull()
  expect(await page.evaluate(() => (window as unknown as { disabledInvokerFocusCalls: number }).disabledInvokerFocusCalls)).toBe(0)
  await expect(page.locator('.comparison-open')).not.toBeFocused()
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false)
  expect(pageErrors).toEqual([])
})

test('preserves comparison exit focus and internal scroll across cross-view back and forward history', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/?compare=${comparedMrIds[0]}&compare=${comparedMrIds[1]}`)
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await page.getByRole('button', { name: '看板', exact: true }).click()
  await expect(page.locator('.board-stages').first()).toBeVisible()
  await page.locator('.board-stages').first().evaluate((element) => {
    element.scrollLeft = 96
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await page.locator('.comparison-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#task-comparison')).toBeVisible()

  await page.goBack()
  expect(new URL(page.url()).searchParams.get('view') ?? 'execution').toBe('execution')
  await expect(page.locator('#task-comparison')).toBeVisible()
  await page.goForward()
  expect(new URL(page.url()).searchParams.get('view')).toBe('board')
  await expect(page.locator('#task-comparison')).toBeVisible()
  await expect.poll(() => page.locator('.board-stages').first().evaluate((element) => element.scrollLeft)).toBe(96)
  await page.keyboard.press('Escape')
  await expect(page.locator('.comparison-open')).toBeFocused()
  await expect(page.locator('.board-stages').first()).toHaveJSProperty('scrollLeft', 96)
  await attach(page, testInfo, 'cross-view-history-measurements')
  await page.screenshot({ path: testInfo.outputPath('cross-view-history-board-1440x900.png') })

  await page.goBack()
  expect(new URL(page.url()).searchParams.get('view') ?? 'execution').toBe('execution')
  await page.goForward()
  expect(new URL(page.url()).searchParams.get('view')).toBe('board')
  await expect.poll(() => page.locator('.board-stages').first().evaluate((element) => element.scrollLeft)).toBe(96)
  expect(pageErrors).toEqual([])
})

async function nestedScrollState(page: Page) {
  return page.evaluate(() => ({
    bodyInline: document.body.style.overflow,
    documentInline: document.documentElement.style.overflow,
    bodyComputed: getComputedStyle(document.body).overflow,
    documentComputed: getComputedStyle(document.documentElement).overflow,
    scrollY: window.scrollY,
    rootWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    comparison: document.querySelector('#task-comparison') !== null,
    inspector: document.querySelector('.task-inspector') !== null,
    backgroundInert: document.querySelector('.workspace-background')?.hasAttribute('inert') ?? false,
  }))
}

async function openComparisonThenForwardInspector(page: Page) {
  await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/?compare=${comparedMrIds[0]}&compare=${comparedMrIds[1]}`)
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await page.evaluate(() => {
    document.body.style.overflow = 'auto'
    document.documentElement.style.overflow = 'visible'
    window.scrollTo({ top: 0, behavior: 'auto' })
  })
  const origin = page.locator(`.execution-row[data-task-id="${comparedMrIds[0]}"]`)
  await origin.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('dialog', { name: /任务检查器/ })).toHaveCount(0)

  await page.locator('.comparison-open').click()
  await expect(page.locator('#task-comparison')).toBeVisible()
  await page.goForward()
  await expect(page.locator('#task-comparison')).toBeVisible()
  await expect(page.getByRole('dialog', { name: /任务检查器/ })).toBeAttached()
  await expect(page.locator('.workspace-background')).toHaveAttribute('inert', '')
}

async function expectWheelRemainsLocked(page: Page) {
  const before = await page.evaluate(() => window.scrollY)
  await page.mouse.move(380, 800)
  await page.mouse.wheel(0, 360)
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
}

async function expectWheelUnlocksWindow(page: Page) {
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'auto' }))
  const before = await page.evaluate(() => window.scrollY)
  await page.mouse.move(200, 760)
  await page.mouse.wheel(0, 360)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before)
  return { before, after: await page.evaluate(() => window.scrollY) }
}

test.describe('nested mobile history scroll locks', () => {
  for (const closeFirst of ['comparison', 'inspector'] as const) {
    test(`restores real scrolling when ${closeFirst} closes first at 390px`, async ({ page }, testInfo) => {
      const pageErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      await openComparisonThenForwardInspector(page)
      const overlap = await nestedScrollState(page)
      expect(overlap).toMatchObject({
        bodyInline: 'hidden', documentInline: 'hidden', bodyComputed: 'hidden', documentComputed: 'hidden',
        comparison: true, inspector: true, backgroundInert: true,
      })
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

      if (closeFirst === 'comparison') {
        await page.getByRole('button', { name: '关闭任务比较' }).click()
        await expect(page.locator('#task-comparison')).toHaveCount(0)
        await expect(page.getByRole('dialog', { name: /任务检查器/ })).toBeVisible()
        const survivingFocus = await page.evaluate(() => ({
          activeTag: document.activeElement?.tagName ?? null,
          activeLabel: document.activeElement?.getAttribute('aria-label') ?? null,
          insideInspector: document.querySelector('.task-inspector')?.contains(document.activeElement) ?? false,
          bodyFocused: document.activeElement === document.body,
        }))
        await testInfo.attach('surviving-inspector-focus', { body: JSON.stringify(survivingFocus, null, 2), contentType: 'application/json' })
        expect(survivingFocus).toMatchObject({ insideInspector: true, bodyFocused: false })
        const inspector = page.getByRole('dialog', { name: /任务检查器/ })
        const controls = inspector.locator('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]')
        const first = controls.first()
        const last = controls.last()
        for (let cycle = 0; cycle < 2; cycle += 1) {
          await last.focus()
          await page.keyboard.press('Tab')
          await expect(first).toBeFocused()
          await page.keyboard.press('Shift+Tab')
          await expect(last).toBeFocused()
        }
      } else {
        await page.goBack()
        await expect(page.getByRole('dialog', { name: /任务检查器/ })).toHaveCount(0)
        await expect(page.locator('#task-comparison')).toBeVisible()
      }

      const intermediate = await nestedScrollState(page)
      console.log(`nested-${closeFirst}-first-intermediate:`, JSON.stringify(intermediate))
      await testInfo.attach(`nested-${closeFirst}-first-intermediate`, { body: JSON.stringify(intermediate, null, 2), contentType: 'application/json' })
      expect(intermediate).toMatchObject({
        bodyInline: 'hidden',
        documentInline: closeFirst === 'comparison' ? 'visible' : 'hidden',
        bodyComputed: 'hidden',
        documentComputed: closeFirst === 'comparison' ? 'visible' : 'hidden',
        comparison: closeFirst === 'inspector',
        inspector: closeFirst === 'comparison',
        backgroundInert: true,
      })
      expect(intermediate.rootWidth).toBeLessThanOrEqual(390)
      expect(intermediate.bodyWidth).toBeLessThanOrEqual(390)
      const remainingClose = closeFirst === 'comparison'
        ? page.getByRole('button', { name: '关闭任务检查器' })
        : page.getByRole('button', { name: '关闭任务比较' })
      const closeBounds = await remainingClose.boundingBox()
      expect(closeBounds?.width).toBeGreaterThanOrEqual(44)
      expect(closeBounds?.height).toBeGreaterThanOrEqual(44)
      await page.screenshot({ path: testInfo.outputPath(`nested-${closeFirst}-first-intermediate-390x844.png`) })
      await expectWheelRemainsLocked(page)
      await remainingClose.click()

      await expect(page.locator('#task-comparison')).toHaveCount(0)
      await expect(page.getByRole('dialog', { name: /任务检查器/ })).toHaveCount(0)
      const unlocked = await nestedScrollState(page)
      expect(unlocked).toMatchObject({
        bodyInline: 'auto', documentInline: 'visible', bodyComputed: 'auto', documentComputed: 'visible',
        comparison: false, inspector: false, backgroundInert: false,
      })
      expect(unlocked.rootWidth).toBeLessThanOrEqual(390)
      expect(unlocked.bodyWidth).toBeLessThanOrEqual(390)
      const wheel = await expectWheelUnlocksWindow(page)
      const finalMeasurements = { ...unlocked, wheel }
      console.log(`nested-${closeFirst}-first-unlocked:`, JSON.stringify(finalMeasurements))
      await testInfo.attach(`nested-${closeFirst}-first-unlocked`, { body: JSON.stringify(finalMeasurements, null, 2), contentType: 'application/json' })
      await page.screenshot({ path: testInfo.outputPath(`nested-${closeFirst}-first-unlocked-390x844.png`) })
      if (closeFirst === 'comparison') expect(await activePrimaryTask(page)).toBe(comparedMrIds[0])
      else await expect(page.locator('.comparison-open')).toBeFocused()
      expect(pageErrors).toEqual([])
    })
  }
})
