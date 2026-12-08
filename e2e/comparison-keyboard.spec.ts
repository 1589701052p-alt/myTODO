import { openCardAction, openConciseEditor } from './fixtures'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import type { CommandEnvelope } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { GANTT_HEADER_HEIGHT } from '../src/web/view-models/gantt-layout'
import { buildExecutionRows, nestExecutionRows } from '../src/web/view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { applyTaskFilter } from '../src/web/workspace/filter-tasks'
import { DEFAULT_WORKSPACE_VIEW_STATE } from '../src/web/workspace/types'
import { comparisonBrowserSnapshot, comparedMrIds } from './comparison-fixture'

const COMPARISON_CLOCK = new Date('2026-11-19T12:00:00.000Z')

/** j/k expectations come from the same manual-order displayRows source the list registers. */
function expectedConciseRowIds(): string[] {
  const visibleTaskIds = new Set(
    applyTaskFilter(comparisonBrowserSnapshot, DEFAULT_WORKSPACE_VIEW_STATE, COMPARISON_CLOCK).map((task) => task.id),
  )
  const selectors = getSnapshotPerformanceSelectors(comparisonBrowserSnapshot)
  const rows = buildExecutionRows(comparisonBrowserSnapshot, selectors, visibleTaskIds, COMPARISON_CLOCK)
  return nestExecutionRows(rows, []).map((row) => row.item.task.id)
}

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

async function openPrimaryEditor(page: Page, taskId: string): Promise<void> {
  const primary = page.locator(`[data-primary-task="${taskId}"]`).first()
  await primary.focus()
  await page.keyboard.press('Enter')
  await page.locator('.task-inspector').waitFor()
  if (await page.getByLabel('任务标题').count() === 0) {
    const more = page.locator('.task-card-more')
    if (await more.getAttribute('aria-expanded') !== 'true') await more.click()
    const edit = page.getByRole('button', { name: '打开完整编辑器' })
    await edit.focus()
    await page.keyboard.press('Enter')
  }
  const title = page.getByLabel('任务标题')
  await title.focus()
  await expect(title).toBeFocused()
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

async function installHistoryConfirmDecisions(page: Page) {
  await page.addInitScript(() => {
    const target = window as unknown as {
      historyConfirmCalls: string[]
      historyConfirmDecision: boolean
    }
    target.historyConfirmCalls = []
    target.historyConfirmDecision = false
    window.confirm = (message?: string) => {
      target.historyConfirmCalls.push(String(message ?? ''))
      return target.historyConfirmDecision
    }
  })
}

async function setHistoryConfirmDecision(page: Page, decision: boolean) {
  await page.evaluate((value) => {
    ;(window as unknown as { historyConfirmDecision: boolean }).historyConfirmDecision = value
  }, decision)
}

async function historyDirtyState(page: Page) {
  return page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('.task-inspector .inspector-action-form input')
    return {
      url: window.location.href,
      historyLength: window.history.length,
      confirmCalls: (window as unknown as { historyConfirmCalls: string[] }).historyConfirmCalls.length,
      draft: input?.value ?? null,
      editorMounted: input !== null,
      selected: new URL(window.location.href).searchParams.get('selected'),
      action: new URL(window.location.href).searchParams.get('action'),
    }
  })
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
      view: new URL(window.location.href).searchParams.get('view') ?? 'workspace',
      search: new URL(window.location.href).searchParams.get('q') ?? '',
      inspector: new URL(window.location.href).searchParams.get('inspector') === '1',
    }
  })
  console.log(`${name}:`, JSON.stringify(measurements))
  await testInfo.attach(name, { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' })
  return measurements
}

test('pins j/k navigation against the view-model displayRows order source', async ({ page }) => {
  await page.clock.install({ time: COMPARISON_CLOCK })
  await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()

  const expected = expectedConciseRowIds()
  const rendered = await page.locator('.concise-row[data-task-id]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-task-id')))
  expect(rendered).toEqual(expected)
  await page.locator(`.concise-row[data-primary-task="${expected[0]}"]`).first().focus()
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(expected[1])
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(expected[2])
  await page.keyboard.press('k')
  expect(await activePrimaryTask(page)).toBe(expected[1])
  await page.keyboard.press('k')
  expect(await activePrimaryTask(page)).toBe(expected[0])
})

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
  await expect(page.locator('.concise-row')).toHaveCount(1)
  await expect(page.locator('.concise-row')).toHaveAttribute('data-task-id', comparedMrIds[2])
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Tab')
  const logicalRowIds = expectedConciseRowIds()
  // Parent goals are kept in the list; j/k must follow the view-model order,
  // never expectations re-derived from the DOM that j/k is navigating.
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(logicalRowIds[0])
  await page.keyboard.press('k')
  expect(await activePrimaryTask(page)).toBe(logicalRowIds[0])
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(logicalRowIds[1])
  await page.keyboard.press('k')
  expect(await activePrimaryTask(page)).toBe(logicalRowIds[0])

  await page.keyboard.press('/')
  await page.keyboard.press('Control+a')
  await page.keyboard.type('MR !101')
  await expect(page.locator('.concise-row')).toHaveCount(1)
  await page.keyboard.press('Tab')
  await page.keyboard.press('j')
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[0])
  await openPrimaryEditor(page, comparedMrIds[0])
  expect(new URL(page.url()).searchParams.get('selected')).toBe(comparedMrIds[0])
  expect(new URL(page.url()).searchParams.get('action')).toBe('details')
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('补充说明（可选）')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('textbox', { name: '下一行动', exact: true })).toBeFocused()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('键盘保存：完成真实路由验收')
  await page.keyboard.press('Control+s')
  await page.keyboard.press('Control+s')
  await expect.poll(() => commands.length).toBe(1)
  await expect(page.getByRole('button', { name: '卡片更多操作' })).toBeFocused()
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
    await expect(page.locator('.concise-row')).toHaveCount(1)
    await expect(page.locator('.concise-row')).toHaveAttribute('data-task-id', comparedMrIds[index + 1])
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
  // MIGRATED CHECK: layout-task-4 is at development/review (not 待验收), so the
  // confirmed blocker still legitimately yields 阻塞; Comparison's blocking row
  // is a TITLE list by design and never carries the stage parenthetical.
  await expect(comparison.locator('[data-comparison-row="availability"] td').nth(2)).toHaveText('阻塞差异')
  await expect(comparison.locator('[data-comparison-row="blocking"]')).toContainText('接口 04：实现批量查询')
  await expect(comparison.locator('[data-comparison-row="blocking"]')).not.toContainText('（当前：')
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
    expect(new URL(page.url()).searchParams.get('view') ?? 'workspace').toBe('workspace')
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
  await page.screenshot({ path: testInfo.outputPath('keyboard-workspace-focus-1440x900.png') })

  await page.evaluate(() => window.scrollTo({ top: 420, behavior: 'auto' }))
  await page.keyboard.press('Tab')
  await page.keyboard.press('2')
  await expect(page.locator('.gantt-planning-scroll')).toBeVisible()
  const ganttScroller = page.locator('.gantt-planning-scroll')
  await ganttScroller.focus()
  // Seed the original 64px gantt scene. Full-width focus restoration aligns it to exactly
  // one 44px header row; every checkpoint below pins that exact restored offset (no tolerance).
  const seededGanttScrollTop = 64
  const expectedGanttScrollTop = GANTT_HEADER_HEIGHT
  const ganttMaximumScrollTop = await ganttScroller.evaluate((element) => Math.max(0, element.scrollHeight - element.clientHeight))
  expect(expectedGanttScrollTop).toBeGreaterThan(0)
  expect(expectedGanttScrollTop).toBeLessThan(seededGanttScrollTop)
  expect(ganttMaximumScrollTop).toBeGreaterThanOrEqual(seededGanttScrollTop)
  await page.evaluate((scrollTop) => {
    window.scrollTo({ top: 220, behavior: 'auto' })
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')
    if (scroller) {
      scroller.scrollLeft = 0
      scroller.scrollTop = scrollTop
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
  }, seededGanttScrollTop)
  await page.keyboard.press('/')
  await tabUntil(page, '.gantt-zoom-controls button:nth-child(1)')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: '按日显示' })).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate((scrollTop) => {
    window.scrollTo({ top: 310, behavior: 'auto' })
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')
    if (scroller) {
      scroller.scrollLeft = 0
      scroller.scrollTop = scrollTop
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
  }, seededGanttScrollTop)
  await page.keyboard.press('1')
  await expect(page.locator('.workspace-view-layout')).toBeVisible()
  await page.keyboard.press('2')
  await expect(page.locator('.gantt-planning-scroll')).toBeVisible()
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(expectedGanttScrollTop)
  await expect(page.getByRole('button', { name: '按日显示' })).toHaveAttribute('aria-pressed', 'true')

  await page.keyboard.press('j')
  const inspectorOrigin = await activePrimaryTask(page)
  expect(inspectorOrigin).not.toBeNull()
  await openPrimaryEditor(page, inspectorOrigin!)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '卡片更多操作' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  expect(await activePrimaryTask(page)).toBe(inspectorOrigin)
  expect(await page.evaluate(() => window.scrollY)).toBe(310)
  const sceneMeasurements = await attach(page, testInfo, 'scene-restoration-measurements')
  await page.screenshot({ path: testInfo.outputPath('scene-restoration-gantt-1440x900.png') })
  expect(sceneMeasurements.ganttScroller).toEqual({ scrollLeft: 0, scrollTop: expectedGanttScrollTop })

  await page.reload()
  await expect(page.locator('.gantt-planning-scroll')).toBeVisible()
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(expectedGanttScrollTop)
  expect(new URL(page.url()).searchParams.getAll('compare')).toEqual([...comparedMrIds])
  expect(new URL(page.url()).searchParams.get('inspector')).toBeNull()
  expect(new URL(page.url()).searchParams.get('q')).toBeNull()
  await expect(page.getByRole('button', { name: '按日显示' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#task-comparison')).toHaveCount(0)
  // No selected task survives the reload URL, so keyboard focus returns to the first navigation row.
  await expect(page.locator(`[data-primary-task="${comparedMrIds[2]}"]`).first()).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(310)

  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
  await page.goBack()
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  expect(new URL(page.url()).searchParams.getAll('compare')).toEqual([...comparedMrIds])
  expect(await activePrimaryTask(page)).toBe(comparedMrIds[2])
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(expectedGanttScrollTop)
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

  const workspaceRow = page.locator(`[data-primary-task="${comparedMrIds[0]}"]`)
  await workspaceRow.focus()
  await page.keyboard.press('1')
  await expect(workspaceRow).toBeFocused()
  expect(new URL(page.url()).searchParams.get('view') ?? 'workspace').toBe('workspace')
  await openPrimaryEditor(page, comparedMrIds[0])
  const title = page.getByLabel('任务标题')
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
  await expect(page.getByRole('button', { name: '卡片更多操作' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)

  await page.keyboard.press('2')
  const ganttRow = page.locator(`.gantt-task-open[data-primary-task="${comparedMrIds[0]}"]`)
  await expect(ganttRow).toBeVisible()
  await ganttRow.focus()
  await page.keyboard.press('2')
  await expect(ganttRow).toBeFocused()
  expect(new URL(page.url()).searchParams.get('view')).toBe('gantt')
  await attach(page, testInfo, 'redundant-view-key-measurements')
  await page.screenshot({ path: testInfo.outputPath('redundant-view-key-gantt-1440x900.png') })
  await openPrimaryEditor(page, comparedMrIds[0])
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
  await expect(page.getByRole('button', { name: '下一个比较任务' })).toBeFocused()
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
  expect(sticky.laterFact.text).toContain('下一行动：可选补一句')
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

test('adds durable mobile comparison position, exact task navigation, and accessible focus containment', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installRoutedWorkspace(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/?compare=${comparedMrIds.join('&compare=')}`)
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await page.locator('.comparison-open').click()
  const dialog = page.locator('#task-comparison')
  const scroller = page.getByRole('region', { name: '任务比较横向滚动区' })
  await expect(dialog).toBeVisible()
  await expect(page.getByRole('button', { name: '关闭任务比较' })).toBeFocused()

  // Native keyboard scrolling already works; it must also gain a durable position.
  await scroller.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
  console.log('mobile-comparison-native-scroll-before-navigation:', JSON.stringify({
    scrollLeft: await scroller.evaluate((element) => element.scrollLeft),
    navigationCount: await page.getByRole('navigation', { name: '比较任务位置' }).count(),
  }))
  await scroller.evaluate((element) => {
    element.scrollLeft = 0
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })

  const navigation = page.getByRole('navigation', { name: '比较任务位置' })
  const previous = page.getByRole('button', { name: '上一个比较任务' })
  const next = page.getByRole('button', { name: '下一个比较任务' })
  await expect(navigation).toBeVisible()
  await expect(navigation).toContainText('第 1 / 3 项')
  await expect(previous).toBeDisabled()
  await expect(next).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('comparison-mobile-initial-390x844.png') })

  const headerVisibility = (taskIndex: number) => page.evaluate((index) => {
    const header = document.querySelector<HTMLElement>(`.comparison-table thead th:nth-child(${index + 2})`)!
    const sticky = document.querySelector<HTMLElement>('.comparison-table thead th:first-child')!
    const region = document.querySelector<HTMLElement>('.comparison-scroller')!
    const headerBounds = header.getBoundingClientRect()
    const stickyBounds = sticky.getBoundingClientRect()
    const regionBounds = region.getBoundingClientRect()
    return {
      text: header.textContent?.trim() ?? '',
      visibleWidth: Math.max(0, Math.min(headerBounds.right, regionBounds.right) - Math.max(headerBounds.left, stickyBounds.right)),
      left: headerBounds.left,
      stickyRight: stickyBounds.right,
      regionRight: regionBounds.right,
    }
  }, taskIndex)

  await next.click()
  await expect(navigation).toContainText('第 2 / 3 项')
  expect((await headerVisibility(1)).text).toContain('MR !102')
  expect((await headerVisibility(1)).visibleWidth).toBeGreaterThan(80)
  await page.screenshot({ path: testInfo.outputPath('comparison-mobile-middle-390x844.png') })

  await next.click()
  await expect(navigation).toContainText('第 3 / 3 项')
  await expect(next).toBeDisabled()
  expect((await headerVisibility(2)).text).toContain('MR !103')
  expect((await headerVisibility(2)).visibleWidth).toBeGreaterThan(80)
  await page.screenshot({ path: testInfo.outputPath('comparison-mobile-last-390x844.png') })

  await previous.click()
  await expect(navigation).toContainText('第 2 / 3 项')
  expect((await headerVisibility(1)).text).toContain('MR !102')
  await scroller.evaluate((element) => {
    const lastHeader = element.querySelector<HTMLElement>('.comparison-table thead th:nth-child(4)')!
    const sticky = element.querySelector<HTMLElement>('.comparison-table thead th:first-child')!
    element.scrollLeft = lastHeader.offsetLeft - sticky.offsetWidth
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await expect(navigation).toContainText('第 3 / 3 项')
  await previous.click()
  await expect(navigation).toContainText('第 2 / 3 项')
  expect((await headerVisibility(1)).visibleWidth).toBeGreaterThan(80)

  const close = page.getByRole('button', { name: '关闭任务比较' })
  await close.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(scroller).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(close).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(previous).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(next).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(scroller).toBeFocused()

  const geometry = await page.evaluate(() => ({
    rootWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    targets: [...document.querySelectorAll<HTMLElement>('.comparison-close, .comparison-mobile-navigation button')].map((element) => {
      const bounds = element.getBoundingClientRect()
      return { name: element.getAttribute('aria-label') ?? element.textContent, width: bounds.width, height: bounds.height }
    }),
    compareIds: new URL(window.location.href).searchParams.getAll('compare'),
  }))
  await testInfo.attach('mobile-comparison-navigation-geometry', { body: JSON.stringify(geometry, null, 2), contentType: 'application/json' })
  expect(geometry.rootWidth).toBeLessThanOrEqual(390)
  expect(geometry.bodyWidth).toBeLessThanOrEqual(390)
  expect(geometry.compareIds).toEqual([...comparedMrIds])
  for (const target of geometry.targets) {
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(target.height).toBeGreaterThanOrEqual(44)
  }
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.comparison-open')).toBeFocused()

  for (const count of [2, 4]) {
    const ids = count === 4 ? [...comparedMrIds, 'layout-task-4'] : comparedMrIds.slice(0, count)
    await page.goto(`/?compare=${ids.join('&compare=')}`)
    await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
    await page.locator('.comparison-open').click()
    const countNavigation = page.getByRole('navigation', { name: '比较任务位置' })
    await expect(countNavigation).toContainText(`第 1 / ${count} 项`)
    for (let position = 2; position <= count; position += 1) {
      await page.getByRole('button', { name: '下一个比较任务' }).click()
      await expect(countNavigation).toContainText(`第 ${position} / ${count} 项`)
    }
    await expect(page.getByRole('button', { name: '下一个比较任务' })).toBeDisabled()
    await page.keyboard.press('Escape')
  }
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
  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await expect(page.locator('.gantt-planning-scroll')).toBeVisible()
  await page.locator('.gantt-planning-scroll').evaluate((element) => {
    element.scrollTop = 64
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await page.locator('.comparison-open').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#task-comparison')).toBeVisible()

  await page.goBack()
  expect(new URL(page.url()).searchParams.get('view') ?? 'workspace').toBe('workspace')
  await expect(page.locator('#task-comparison')).toBeVisible()
  await page.goForward()
  expect(new URL(page.url()).searchParams.get('view')).toBe('gantt')
  await expect(page.locator('#task-comparison')).toBeVisible()
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(64)
  await page.keyboard.press('Escape')
  await expect(page.locator('.comparison-open')).toBeFocused()
  await expect(page.locator('.gantt-planning-scroll')).toHaveJSProperty('scrollTop', 64)
  await attach(page, testInfo, 'cross-view-history-measurements')
  await page.screenshot({ path: testInfo.outputPath('cross-view-history-gantt-1440x900.png') })

  await page.goBack()
  expect(new URL(page.url()).searchParams.get('view') ?? 'workspace').toBe('workspace')
  await page.goForward()
  expect(new URL(page.url()).searchParams.get('view')).toBe('gantt')
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(64)
  expect(pageErrors).toEqual([])
})

test('guards a dirty Inspector across real Back cancellation and a later accepted Back', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const { commands } = await installRoutedWorkspace(page)
  await installHistoryConfirmDecisions(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  const originalUrl = page.url()
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const editorUrl = page.url()
  const originalHistoryLength = await page.evaluate(() => window.history.length)
  await page.getByLabel('任务标题').fill('MR !101：批量查询接口：Back 完整草稿')
  const canceledState = {
    url: editorUrl,
    historyLength: originalHistoryLength,
    confirmCalls: 1,
    draft: 'MR !101：批量查询接口：Back 完整草稿',
    editorMounted: true,
    selected: comparedMrIds[0],
    action: 'details',
  }

  await page.goBack()
  // The selection guard's confirm resolves before WorkspaceContext's popstate
  // compensation (window.history.go) returns to the source URL. Waiting on the
  // confirm count alone can start the accepted Back while the browser is still
  // at the destination, queueing the two navigations out of order.
  await expect.poll(() => historyDirtyState(page)).toMatchObject(canceledState)
  const canceled = await historyDirtyState(page)
  console.log('dirty-back-canceled:', JSON.stringify(canceled))
  await testInfo.attach('dirty-back-canceled', { body: JSON.stringify(canceled, null, 2), contentType: 'application/json' })
  expect(canceled.confirmCalls).toBe(1)
  expect(canceled).toMatchObject(canceledState)

  await setHistoryConfirmDecision(page, true)
  await page.goBack()
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  await expect.poll(() => historyDirtyState(page)).toMatchObject({
    url: originalUrl,
    historyLength: originalHistoryLength,
    confirmCalls: 2,
    draft: null,
    editorMounted: false,
    selected: null,
    action: null,
  })
  expect(page.url()).toBe(originalUrl)
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
  expect((await historyDirtyState(page)).confirmCalls).toBe(2)

  await page.goForward()
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await expect.poll(() => historyDirtyState(page)).toMatchObject({
    url: editorUrl,
    historyLength: originalHistoryLength,
    confirmCalls: 2,
    // Forward re-mounts SectionEditor from the TASK, not from the discarded
    // Back draft (SectionEditor.tsx:34); commands stay at 0.
    draft: 'MR !101：批量查询接口',
    editorMounted: true,
    selected: comparedMrIds[0],
    action: 'details',
  })
  expect(page.url()).toBe(editorUrl)
  expect((await historyDirtyState(page)).confirmCalls).toBe(2)
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
  expect(commands).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('guards a dirty Inspector across real Forward cancellation and acceptance into another action and selection', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const { commands } = await installRoutedWorkspace(page)
  await installHistoryConfirmDecisions(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const firstEditorUrl = page.url()
  await openConciseEditor(page, 'MR !102：权限检视')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await openCardAction(page, '记进展（外部来源）')
  await expect(page.getByLabel('进展来源')).toBeVisible()
  const forwardUrl = page.url()
  const originalHistoryLength = await page.evaluate(() => window.history.length)

  await page.goBack()
  await expect(page.getByLabel('任务标题')).toBeVisible()
  expect(page.url()).toBe(firstEditorUrl)
  expect((await historyDirtyState(page)).confirmCalls).toBe(0)
  await page.getByLabel('任务标题').fill('MR !101：批量查询接口：Forward 完整草稿')

  await page.goForward()
  await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
  const canceled = await historyDirtyState(page)
  console.log('dirty-forward-canceled:', JSON.stringify(canceled))
  await testInfo.attach('dirty-forward-canceled', { body: JSON.stringify(canceled, null, 2), contentType: 'application/json' })
  expect(canceled.confirmCalls).toBe(1)
  expect(canceled).toMatchObject({
    url: firstEditorUrl,
    historyLength: originalHistoryLength,
    draft: 'MR !101：批量查询接口：Forward 完整草稿',
    editorMounted: true,
    selected: comparedMrIds[0],
    action: 'details',
  })

  await setHistoryConfirmDecision(page, true)
  await page.goForward()
  await expect(page.getByLabel('进展来源')).toBeVisible()
  expect(page.url()).toBe(forwardUrl)
  expect(new URL(page.url()).searchParams.get('selected')).toBe(comparedMrIds[1])
  expect(new URL(page.url()).searchParams.get('action')).toBe('evidence')
  expect((await historyDirtyState(page)).confirmCalls).toBe(2)
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
  expect(commands).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('guards a dirty Inspector across real Back cancellation into a legacy non-indexed entry', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const { commands } = await installRoutedWorkspace(page)
  await installHistoryConfirmDecisions(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  const originalUrl = page.url()
  await page.evaluate(() => window.history.replaceState(null, '', window.location.href))
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const editorUrl = page.url()
  const originalHistoryLength = await page.evaluate(() => window.history.length)
  await page.getByLabel('任务标题').fill('MR !101：legacy Back 完整草稿')

  await page.goBack()
  await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const canceled = await historyDirtyState(page)
  await testInfo.attach('dirty-legacy-back-canceled', { body: JSON.stringify(canceled, null, 2), contentType: 'application/json' })
  expect(canceled).toMatchObject({
    url: editorUrl,
    historyLength: originalHistoryLength,
    confirmCalls: 1,
    draft: 'MR !101：legacy Back 完整草稿',
    editorMounted: true,
    selected: comparedMrIds[0],
    action: 'details',
  })

  await setHistoryConfirmDecision(page, true)
  await page.goBack()
  await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
  expect(page.url()).toBe(originalUrl)
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
  expect(commands).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('guards a dirty Inspector across real Forward cancellation into a legacy non-indexed entry', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const { commands } = await installRoutedWorkspace(page)
  await installHistoryConfirmDecisions(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const firstEditorUrl = page.url()
  await openConciseEditor(page, 'MR !102：权限检视')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await openCardAction(page, '记进展（外部来源）')
  await expect(page.getByLabel('进展来源')).toBeVisible()
  const forwardUrl = page.url()
  const originalHistoryLength = await page.evaluate(() => window.history.length)
  await page.evaluate(() => window.history.replaceState(null, '', window.location.href))

  await page.goBack()
  await expect(page.getByLabel('任务标题')).toBeVisible()
  expect(page.url()).toBe(firstEditorUrl)
  await page.getByLabel('任务标题').fill('MR !101：legacy Forward 完整草稿')
  await page.goForward()
  await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  const canceled = await historyDirtyState(page)
  console.log('dirty-legacy-forward-canceled:', JSON.stringify(canceled))
  await testInfo.attach('dirty-legacy-forward-canceled', { body: JSON.stringify(canceled, null, 2), contentType: 'application/json' })
  expect(canceled).toMatchObject({
    url: firstEditorUrl,
    historyLength: originalHistoryLength,
    confirmCalls: 1,
    draft: 'MR !101：legacy Forward 完整草稿',
    editorMounted: true,
    selected: comparedMrIds[0],
    action: 'details',
  })

  await setHistoryConfirmDecision(page, true)
  await page.goForward()
  await expect(page.getByLabel('进展来源')).toBeVisible()
  expect(page.url()).toBe(forwardUrl)
  expect(new URL(page.url()).searchParams.get('selected')).toBe(comparedMrIds[1])
  expect(new URL(page.url()).searchParams.get('action')).toBe('evidence')
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
  expect(commands).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

async function acceptLegacyEvidenceAndReplace(page: Page) {
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const firstEditorUrl = page.url()
  await openConciseEditor(page, 'MR !102：权限检视')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await openCardAction(page, '记进展（外部来源）')
  await expect(page.getByLabel('进展来源')).toBeVisible()
  await page.evaluate(() => window.history.replaceState(null, '', window.location.href))

  await page.goBack()
  await expect(page.getByLabel('任务标题')).toBeVisible()
  expect(page.url()).toBe(firstEditorUrl)
  await page.getByLabel('任务标题').fill('MR !101：接受 legacy 的临时草稿')
  await setHistoryConfirmDecision(page, true)
  await page.goForward()
  await expect(page.getByLabel('进展来源')).toBeVisible()
  await setHistoryConfirmDecision(page, false)
  await page.getByLabel('搜索任务').fill('权限')
  await expect(page.getByLabel('进展来源')).toBeVisible()
  return {
    firstEditorUrl,
    evidenceUrl: page.url(),
    historyLength: await page.evaluate(() => window.history.length),
  }
}

for (const navigationApi of ['available', 'unavailable'] as const) {
  for (const direction of ['Back', 'Forward'] as const) {
    test(`guards dirty ${direction} after accepting a legacy entry and replacing its workspace state with Navigation API ${navigationApi}`, async ({ page }, testInfo) => {
      const pageErrors: string[] = []
      page.on('pageerror', (error) => pageErrors.push(error.message))
      if (navigationApi === 'unavailable') {
        await page.addInitScript(() => {
          Object.defineProperty(window, 'navigation', { configurable: true, value: undefined })
        })
      }
      const { commands } = await installRoutedWorkspace(page)
    await installHistoryConfirmDecisions(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    const scene = await acceptLegacyEvidenceAndReplace(page)

    if (direction === 'Back') {
      await page.getByLabel('进展来源').fill('CI legacy replace Back 完整草稿')
    } else {
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toBeVisible()
      expect(page.url()).toBe(scene.firstEditorUrl)
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }))
      await page.getByLabel('任务标题').fill('MR !101：legacy replace Forward 完整草稿')
    }
    const dirtyUrl = page.url()
    const dirtyValue = direction === 'Back' ? 'CI legacy replace Back 完整草稿' : 'MR !101：legacy replace Forward 完整草稿'

    if (direction === 'Back') await page.goBack()
    else await page.goForward()
    await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBeGreaterThanOrEqual(2)
    await page.waitForFunction((expected) => window.location.href === expected, dirtyUrl)
    const canceled = await historyDirtyState(page)
    console.log(`dirty-legacy-replace-${direction.toLowerCase()}-canceled:`, JSON.stringify(canceled))
    await testInfo.attach(`dirty-legacy-replace-${direction.toLowerCase()}-canceled`, { body: JSON.stringify(canceled, null, 2), contentType: 'application/json' })
    expect(canceled).toMatchObject({
      url: dirtyUrl,
      historyLength: scene.historyLength,
      confirmCalls: 2,
      draft: dirtyValue,
      editorMounted: true,
      selected: direction === 'Back' ? comparedMrIds[1] : comparedMrIds[0],
      action: direction === 'Back' ? 'evidence' : 'details',
    })

    await setHistoryConfirmDecision(page, true)
    if (direction === 'Back') {
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toBeVisible()
      expect(page.url()).toBe(scene.firstEditorUrl)
    } else {
      await page.goForward()
      await expect(page.getByLabel('进展来源')).toBeVisible()
      expect(page.url()).toBe(scene.evidenceUrl)
    }
    expect(await page.evaluate(() => window.history.length)).toBe(scene.historyLength)
    expect(commands).toHaveLength(0)
      expect(pageErrors).toEqual([])
    })
  }
}

for (const scenario of ['duplicate', 'canonicalized'] as const) {
  test(`guards dirty Forward into a ${scenario} legacy URL without Navigation API`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.addInitScript(() => {
      Object.defineProperty(window, 'navigation', { configurable: true, value: undefined })
    })
    const { commands } = await installRoutedWorkspace(page)
    await installHistoryConfirmDecisions(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()

    await openConciseEditor(page, 'MR !101：批量查询接口')
    await expect(page.getByLabel('任务标题')).toBeVisible()
    await openConciseEditor(page, 'MR !102：权限检视')
    await expect(page.getByLabel('任务标题')).toBeVisible()
    const dirtyUrl = page.url()
    const targetTitle = scenario === 'duplicate' ? 'MR !101：批量查询接口' : 'MR !103：受保护接口联调'
    await openConciseEditor(page, targetTitle)
    await expect(page.getByLabel('任务标题')).toBeVisible()
    const targetUrl = page.url()
    const originalHistoryLength = await page.evaluate(() => window.history.length)
    await page.evaluate((canonicalized) => {
      const suffix = canonicalized ? '&compare=orphaned-legacy-id' : ''
      window.history.replaceState(null, '', `${window.location.href}${suffix}`)
    }, scenario === 'canonicalized')

    await page.goBack()
    await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
    expect(page.url()).toBe(dirtyUrl)
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    await page.getByLabel('任务标题').fill(`MR !102：${scenario} legacy Forward 完整草稿`)
    await page.goForward()
    await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
    await page.waitForFunction((expected) => window.location.href === expected, dirtyUrl)
    const canceled = await historyDirtyState(page)
    await testInfo.attach(`dirty-${scenario}-legacy-forward-canceled`, { body: JSON.stringify(canceled, null, 2), contentType: 'application/json' })
    expect(canceled).toMatchObject({
      url: dirtyUrl,
      historyLength: originalHistoryLength,
      confirmCalls: 1,
      draft: `MR !102：${scenario} legacy Forward 完整草稿`,
      editorMounted: true,
      selected: comparedMrIds[1],
      action: 'details',
    })

    await setHistoryConfirmDecision(page, true)
    await page.goForward()
    await expect(page.getByLabel('任务标题')).toBeVisible()
    expect(page.url()).toBe(targetUrl)
    expect(new URL(page.url()).searchParams.get('selected')).toBe(scenario === 'duplicate' ? comparedMrIds[0] : comparedMrIds[2])
    expect((await historyDirtyState(page)).confirmCalls).toBe(2)
    expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)

    if (scenario === 'duplicate') {
      await openConciseEditor(page, 'MR !102：权限检视')
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
      const repeatedHistoryLength = await page.evaluate(() => window.history.length)
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
      await page.goForward()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }))
      await page.getByLabel('任务标题').fill('MR !102：重复 legacy 后新 B4 完整草稿')
      await setHistoryConfirmDecision(page, false)
      await page.goBack()
      await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(3)
      await page.waitForFunction((expected) => window.location.href === expected, dirtyUrl)
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：重复 legacy 后新 B4 完整草稿')

      await setHistoryConfirmDecision(page, true)
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
      expect((await historyDirtyState(page)).confirmCalls).toBe(4)
      expect(await page.evaluate(() => window.history.length)).toBe(repeatedHistoryLength)
    }

    expect(commands).toHaveLength(0)
    expect(pageErrors).toEqual([])
  })
}

test('verifies an unknown duplicate source entry before completing dirty Forward compensation', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.addInitScript(() => {
    Object.defineProperty(window, 'navigation', { configurable: true, value: undefined })
  })
  const { commands } = await installRoutedWorkspace(page)
  await installHistoryConfirmDecisions(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()

  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await openConciseEditor(page, 'MR !102：权限检视')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const dirtyUrl = page.url()
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  const duplicateUrl = page.url()
  await page.evaluate(() => window.history.replaceState(null, '', window.location.href))
  await page.goBack()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
  await page.getByLabel('任务标题').fill('MR !102：建立未知 A3 的临时草稿')
  await page.goForward()
  await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
  await page.waitForFunction((expected) => window.location.href === expected, dirtyUrl)
  await setHistoryConfirmDecision(page, true)
  await page.goForward()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')

  await openConciseEditor(page, 'MR !102：权限检视')
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
  const originalHistoryLength = await page.evaluate(() => window.history.length)
  await page.goBack()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
  await page.goBack()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  await page.getByLabel('任务标题').fill('MR !101：未知 A3 Forward 完整草稿')
  const sourceState = await page.evaluate(() => window.history.state)

  await setHistoryConfirmDecision(page, false)
  await page.goForward()
  await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(3)
  await expect.poll(() => page.evaluate(({ url, state }) => (
    window.location.href === url && JSON.stringify(window.history.state) === JSON.stringify(state)
  ), { url: duplicateUrl, state: sourceState })).toBe(true)
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：未知 A3 Forward 完整草稿')

  await setHistoryConfirmDecision(page, true)
  await page.goForward()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
  expect(page.url()).toBe(dirtyUrl)
  expect((await historyDirtyState(page)).confirmCalls).toBe(4)
  expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
  expect(commands).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

for (const direction of ['Forward', 'Back'] as const) {
  test(`guards dirty multi-entry ${direction} with unknown indices and verifies the source entry`, async ({ page }) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.addInitScript(() => {
      Object.defineProperty(window, 'navigation', { configurable: true, value: undefined })
    })
    const { commands } = await installRoutedWorkspace(page)
    await installHistoryConfirmDecisions(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()

    await openConciseEditor(page, 'MR !101：批量查询接口')
    await expect(page.getByLabel('任务标题')).toBeVisible()
    await openConciseEditor(page, 'MR !102：权限检视')
    await expect(page.getByLabel('任务标题')).toBeVisible()
    const temporaryDirtyUrl = page.url()
    await openConciseEditor(page, 'MR !101：批量查询接口')
    await expect(page.getByLabel('任务标题')).toBeVisible()
    await page.evaluate(() => window.history.replaceState(null, '', window.location.href))
    await page.goBack()
    await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    await page.getByLabel('任务标题').fill('MR !102：建立多条目未知索引的临时草稿')
    await page.goForward()
    await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
    await page.waitForFunction((expected) => window.location.href === expected, temporaryDirtyUrl)
    await setHistoryConfirmDecision(page, true)
    await page.goForward()
    await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')

    await openConciseEditor(page, 'MR !102：权限检视')
    await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
    await openConciseEditor(page, 'MR !103：受保护接口联调')
    await expect(page.getByLabel('任务标题')).toHaveValue('MR !103：受保护接口联调')
    const originalHistoryLength = await page.evaluate(() => window.history.length)
    if (direction === 'Forward') {
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
    }
    const sourceTitle = direction === 'Forward' ? 'MR !101：批量查询接口' : 'MR !103：受保护接口联调'
    const destinationTitle = direction === 'Forward' ? 'MR !103：受保护接口联调' : 'MR !101：批量查询接口'
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    const draft = `${sourceTitle}：多条目 ${direction} 完整草稿`
    await page.getByLabel('任务标题').fill(draft)
    const sourceUrl = page.url()
    const sourceState = await page.evaluate(() => window.history.state)
    const delta = direction === 'Forward' ? 2 : -2

    if (direction === 'Forward') {
      await page.evaluate(() => {
        const previousConfirm = window.confirm
        window.confirm = (message?: string) => {
          const decision = previousConfirm(message)
          const calls = (window as unknown as { historyConfirmCalls: string[] }).historyConfirmCalls.length
          if (calls === 3 && !decision) {
            window.setTimeout(() => {
              const input = document.querySelector<HTMLInputElement>('input[aria-label="搜索任务"]')!
              const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
              setter.call(input, '权限')
              input.dispatchEvent(new Event('input', { bubbles: true }))
              input.dispatchEvent(new Event('change', { bubbles: true }))
            }, 0)
          }
          return decision
        }
      })
    }

    await setHistoryConfirmDecision(page, false)
    await page.evaluate((amount) => window.history.go(amount), delta)
    await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(3)
    await expect.poll(() => page.evaluate(({ url, state }) => (
      window.location.href === url && JSON.stringify(window.history.state) === JSON.stringify(state)
    ), { url: sourceUrl, state: sourceState })).toBe(true)
    await expect(page.getByLabel('任务标题')).toHaveValue(draft)
    if (direction === 'Forward') await expect(page.getByLabel('搜索任务')).toHaveValue('')

    await setHistoryConfirmDecision(page, true)
    await page.evaluate((amount) => window.history.go(amount), delta)
    await expect(page.getByLabel('任务标题')).toHaveValue(destinationTitle)
    if (direction === 'Forward') {
      await page.getByLabel('搜索任务').fill('权限')
      await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('权限')
    }
    expect((await historyDirtyState(page)).confirmCalls).toBe(4)
    if (direction === 'Forward') {
      await page.getByLabel('搜索任务').fill('')
      await openConciseEditor(page, '接口 09：实现批量查询')
      await expect(page.getByLabel('任务标题')).toHaveValue('接口 09：实现批量查询')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !103：受保护接口联调')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }))
      const secondDraft = 'MR !101：第二次用户 Back 打断补偿的完整草稿'
      await page.getByLabel('任务标题').fill(secondDraft)
      const secondSourceUrl = page.url()
      const secondSourceState = await page.evaluate(() => window.history.state)
      await page.evaluate(() => {
        const previousConfirm = window.confirm
        window.confirm = (message?: string) => {
          const decision = previousConfirm(message)
          const calls = (window as unknown as { historyConfirmCalls: string[] }).historyConfirmCalls.length
          if (calls === 5 && !decision) window.setTimeout(() => window.history.back(), 0)
          return decision
        }
      })
      await setHistoryConfirmDecision(page, false)
      await page.evaluate(() => window.history.go(3))
      await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(5)
      await expect.poll(() => page.evaluate(({ url, state }) => (
        window.location.href === url && JSON.stringify(window.history.state) === JSON.stringify(state)
      ), { url: secondSourceUrl, state: secondSourceState }), { timeout: 10000 }).toBe(true)
      await expect(page.getByLabel('任务标题')).toHaveValue(secondDraft)

      await setHistoryConfirmDecision(page, true)
      await page.evaluate(() => window.history.go(3))
      await expect(page.getByLabel('任务标题')).toHaveValue('接口 09：实现批量查询')
      expect((await historyDirtyState(page)).confirmCalls).toBe(6)
    }
    expect((await historyDirtyState(page)).confirmCalls).toBe(direction === 'Forward' ? 6 : 4)
    expect(await page.evaluate(() => window.history.length)).toBe(direction === 'Forward' ? originalHistoryLength + 1 : originalHistoryLength)
    expect(commands).toHaveLength(0)
    expect(pageErrors).toEqual([])
  })
}

async function openAcceptedLegacySecondEditor(page: Page) {
  await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
  await openConciseEditor(page, 'MR !101：批量查询接口')
  await expect(page.getByLabel('任务标题')).toBeVisible()
  await openConciseEditor(page, 'MR !102：权限检视')
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
  await page.evaluate(() => window.history.replaceState(null, '', window.location.href))
  await page.goBack()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !101：批量查询接口')
  await page.goForward()
  await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
}

for (const direction of ['Back', 'Forward'] as const) {
  test(`prevents ${direction} compensation from unloading the dirty document at a document boundary`, async ({ page }) => {
    const pageErrors: string[] = []
    const dialogs: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    page.on('dialog', async (dialog) => {
      dialogs.push(dialog.type())
      await dialog.dismiss()
    })
    await page.addInitScript(() => {
      Object.defineProperty(window, 'navigation', { configurable: true, value: undefined })
    })
    await page.route('**/__previous-document', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Previous document</title><p>Previous document</p>' }))
    await page.route('**/__next-document', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Next document</title><p>Next document</p>' }))
    const { commands } = await installRoutedWorkspace(page)
    await installHistoryConfirmDecisions(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    let destinationTitle: string | null = null
    let rootUrl: string | null = null

    if (direction === 'Back') {
      await page.goto('/__previous-document')
      await expect(page.getByText('Previous document')).toBeVisible()
      await page.goto('/')
      rootUrl = page.url()
      await openAcceptedLegacySecondEditor(page)
    } else {
      await page.goto('/')
      await openAcceptedLegacySecondEditor(page)
      await openConciseEditor(page, 'MR !103：受保护接口联调')
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !103：受保护接口联调')
      await openConciseEditor(page, '接口 09：实现批量查询')
      await expect(page.getByLabel('任务标题')).toHaveValue('接口 09：实现批量查询')
      destinationTitle = '接口 09：实现批量查询'
      await page.goto('/__next-document')
      await expect(page.getByText('Next document')).toBeVisible()
      await page.goBack()
      await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
      await expect(page.getByLabel('任务标题')).toHaveValue('接口 09：实现批量查询')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !103：受保护接口联调')
      await page.goBack()
      await expect(page.getByLabel('任务标题')).toHaveValue('MR !102：权限检视')
    }

    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    const draft = `MR !102：文档边界 ${direction} 完整草稿`
    await page.getByLabel('任务标题').fill(draft)
    const sourceUrl = page.url()
    const sourceState = await page.evaluate(() => window.history.state)
    const originalHistoryLength = await page.evaluate(() => window.history.length)
    const delta = direction === 'Back' ? -2 : 2
    await page.evaluate((amount) => window.history.go(amount), delta)
    await expect.poll(async () => (await historyDirtyState(page)).confirmCalls).toBe(1)
    await expect.poll(() => page.evaluate(({ url, state }) => (
      window.location.href === url && JSON.stringify(window.history.state) === JSON.stringify(state)
    ), { url: sourceUrl, state: sourceState }), { timeout: 10000 }).toBe(true)
    await expect(page.getByLabel('任务标题')).toHaveValue(draft)
    if (direction === 'Forward') expect(dialogs.length).toBeGreaterThan(0)

    await setHistoryConfirmDecision(page, true)
    await page.evaluate((amount) => window.history.go(amount), delta)
    if (direction === 'Back') {
      await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
      expect(page.url()).toBe(rootUrl)
    } else {
      await expect(page.getByLabel('任务标题')).toHaveValue(destinationTitle!)
    }
    expect((await historyDirtyState(page)).confirmCalls).toBe(2)
    expect(await page.evaluate(() => window.history.length)).toBe(originalHistoryLength)
    const settledDialogCount = dialogs.length
    await page.goto(direction === 'Back' ? '/__previous-document' : '/__next-document')
    await expect(page.getByText(direction === 'Back' ? 'Previous document' : 'Next document')).toBeVisible()
    expect(dialogs.length).toBe(settledDialogCount)
    expect(commands).toHaveLength(0)
    expect(dialogs.every((type) => type === 'beforeunload')).toBe(true)
    expect(pageErrors).toEqual([])
  })
}

test('keeps comparison navigation exact at every supported mobile width and scroll boundary', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installRoutedWorkspace(page)

  for (const width of [390, 600, 768, 800]) {
    for (const count of [2, 3, 4]) {
      const ids = count === 4 ? [...comparedMrIds, 'layout-task-4'] : comparedMrIds.slice(0, count)
      await page.setViewportSize({ width, height: 844 })
      await page.goto(`/?compare=${ids.join('&compare=')}`)
      await expect(page.getByText('当前快照版本：77，共 19 项任务')).toBeVisible()
      await page.locator('.comparison-open').click()
      const navigation = page.getByRole('navigation', { name: '比较任务位置' })
      const previous = page.getByRole('button', { name: '上一个比较任务' })
      const next = page.getByRole('button', { name: '下一个比较任务' })
      await expect(navigation).toContainText(`第 1 / ${count} 项`)
      await expect(previous).toBeDisabled()

      for (let position = 2; position <= count; position += 1) {
        await next.click()
        await expect(navigation).toContainText(`第 ${position} / ${count} 项`)
        const visibleWidth = await page.locator(`[data-comparison-task-index="${position - 1}"]`).evaluate((header) => {
          const sticky = document.querySelector<HTMLElement>('.comparison-table thead th:first-child')!
          const region = document.querySelector<HTMLElement>('.comparison-scroller')!
          const headerBounds = header.getBoundingClientRect()
          const stickyBounds = sticky.getBoundingClientRect()
          const regionBounds = region.getBoundingClientRect()
          return Math.max(0, Math.min(headerBounds.right, regionBounds.right) - Math.max(headerBounds.left, stickyBounds.right))
        })
        expect(visibleWidth, `${width}px / ${count} items / position ${position}`).toBeGreaterThan(0)
      }
      await expect(next).toBeDisabled()
      if (count === 3 && width >= 600) {
        await page.screenshot({ path: testInfo.outputPath(`comparison-navigation-last-${width}x844.png`) })
      }
      for (let position = count - 1; position >= 1; position -= 1) {
        await previous.click()
        await expect(navigation).toContainText(`第 ${position} / ${count} 项`)
      }
      await expect(previous).toBeDisabled()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.keyboard.press('Escape')
    }
  }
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
  await openPrimaryEditor(page, comparedMrIds[0])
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
        const controls = inspector.locator('button:not([disabled]):visible, input:not([disabled]):visible, textarea:not([disabled]):visible, select:not([disabled]):visible, a[href]:visible, [tabindex="0"]:visible')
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
