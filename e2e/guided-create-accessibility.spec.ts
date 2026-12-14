import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from '../tests/factories'
import { chooseCreateTemplate, revealWorkspaceList } from './fixtures'
import { pickTask, taskTrigger } from './task-menu'

const snapshot: WorkspaceSnapshot = {
  revision: 1,
  tasks: [makeTask({ id: 'existing', title: '已有露营任务' })],
  dependencies: [],
  progressEntries: [],
}

async function openCreate(page: Page) {
  await page.route('**/api/snapshot', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) }))
  await page.route('**/api/changesets', (route) => route.fulfill({ contentType: 'application/json', body: '[]' }))
  await page.goto('/')
  await expect(page.getByText('当前快照版本：1，共 1 项任务')).toBeVisible()
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toBeVisible()
}

async function populateDialog(page: Page) {
  await page.getByRole('button', { name: '拆解这个任务', exact: true }).click()
  await page.getByLabel('第 1 步内容').fill('确认日期')
  await page.getByRole('button', { name: '添加一步', exact: true }).click()
  await page.getByLabel('第 2 步内容').fill('准备装备')
  await page.getByRole('button', { name: '连接其他任务', exact: true }).click()
  await pickTask(page, taskTrigger(page, '依赖于'), 'existing')
}

async function axe(page: Page, testInfo: TestInfo, name: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  await testInfo.attach(`${name}-axe`, {
    body: JSON.stringify(results.violations.map((violation) => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.length })), null, 2),
    contentType: 'application/json',
  })
  expect(results.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])
}

test('guided creation keeps every mobile control at least 44px and axe-clean', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openCreate(page)
  await populateDialog(page)

  const measurements = await page.getByRole('dialog', { name: '新建任务', exact: true }).evaluate((dialog) => {
    const targets = [...dialog.querySelectorAll<HTMLElement>('button, input, select, textarea')]
      .filter((element) => element.getClientRects().length > 0 && !element.closest('[hidden], [inert]'))
      .map((element) => {
        const labeled = element.matches('input[type="radio"]') ? element.closest('label') ?? element : element
        const bounds = labeled.getBoundingClientRect()
        return { name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? element.tagName, width: bounds.width, height: bounds.height }
      })
    return {
      targets,
      undersized: targets.filter((target) => target.width < 44 || target.height < 44),
      rootWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
    }
  })
  await testInfo.attach('guided-mobile-controls', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' })
  expect(measurements.targets.length).toBeGreaterThan(12)
  expect(measurements.undersized).toEqual([])
  expect(measurements.rootWidth).toBeLessThanOrEqual(measurements.viewportWidth)
  await axe(page, testInfo, 'guided-mobile')
  await page.screenshot({ path: testInfo.outputPath('guided-create-mobile-390x844.png') })
})

test('guided creation remains scrollable, dismissible and focus-restoring at actual 200% page scale', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openCreate(page)
  await populateDialog(page)
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
  await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(2)

  const cancel = page.getByRole('button', { name: '取消', exact: true })
  await cancel.scrollIntoViewIfNeeded()
  const geometry = await cancel.evaluate((element) => {
    const viewport = visualViewport!
    const bounds = element.getBoundingClientRect()
    return {
      scale: viewport.scale,
      visualWidth: viewport.width,
      layoutWidth: innerWidth,
      rootWidth: document.documentElement.scrollWidth,
      intersects: bounds.right > viewport.offsetLeft && bounds.left < viewport.offsetLeft + viewport.width
        && bounds.bottom > viewport.offsetTop && bounds.top < viewport.offsetTop + viewport.height,
    }
  })
  expect(geometry.scale).toBe(2)
  expect(geometry.visualWidth).toBeLessThan(geometry.layoutWidth)
  expect(geometry.rootWidth).toBeLessThanOrEqual(1440)
  expect(geometry.intersects).toBe(true)
  await axe(page, testInfo, 'guided-page-scale-200')
  await page.screenshot({ path: testInfo.outputPath('guided-create-page-scale-200.png') })

  await page.getByLabel('要做什么？').fill('纯键盘任务')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByLabel('要做什么？').press('Escape')
  await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '新建任务', exact: true })).toBeFocused()
  await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBe(2)
})

test('a create-dialog backdrop click over a task row closes only the dialog', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openCreate(page)
  await revealWorkspaceList(page)
  const rowBox = await page.locator('.concise-row').first().boundingBox()
  expect(rowBox).not.toBeNull()
  const rowPoint = { x: rowBox!.x + rowBox!.width / 2, y: rowBox!.y + 12 }
  await page.mouse.click(rowPoint.x, rowPoint.y)
  await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toHaveCount(0)
  // The point must really have been over a task row, or "no card opens" proves nothing.
  const landedOnRow = await page.evaluate(({ x, y }) =>
    Boolean(document.elementFromPoint(x, y)?.closest('.concise-row')), rowPoint)
  expect(landedOnRow).toBe(true)
  await expect(page.locator('.task-inspector')).toHaveCount(0)
})
