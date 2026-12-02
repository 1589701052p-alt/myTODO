import { expect, test, type Page, type TestInfo } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'

const visualSnapshot = structuredClone(populatedExecutionSnapshot)
for (const task of visualSnapshot.tasks) {
  task.plannedStart = '2026-11-18'
  task.plannedEnd = '2026-11-25'
}

const curatedViews = [
  { id: 'workspace', path: '/', selector: '.workspace-view-layout' },
  { id: 'gantt', path: '/?view=gantt', selector: '.gantt-view' },
  { id: 'history', path: '/?view=history', selector: '.history-panel' },
  { id: 'inspector', path: '/?selected=layout-task-1&inspector=1', selector: '.task-inspector' },
  { id: 'comparison', path: '/?compare=layout-task-1&compare=layout-task-2&compare=layout-task-3', selector: '#task-comparison' },
] as const

function watchErrors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const errors = { pageErrors: [] as string[], consoleErrors: [] as string[] }
  page.on('pageerror', (error) => errors.pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.consoleErrors.push(`${message.text()} @ ${message.location().url}`)
  })
  return errors
}

async function routeReadOnly(page: Page, snapshot: WorkspaceSnapshot = visualSnapshot, installClock = true): Promise<void> {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  if (installClock) await page.clock.install({ time: new Date('2026-11-19T12:00:00.000Z') })
}

async function openCurated(page: Page, width: number, height: number, view: typeof curatedViews[number]): Promise<void> {
  await page.goto(view.path)
  if (view.id === 'comparison') {
    await expect(page.getByText('当前快照版本：42，共 19 项任务')).toBeVisible()
    await page.getByRole('button', { name: '打开比较（3 项）', exact: true }).click()
  }
  await expect(page.locator(view.selector)).toBeVisible()
  const dimensions = await page.evaluate(() => ({
    root: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    viewport: window.innerWidth,
    height: window.innerHeight,
  }))
  expect(dimensions.root).toBeLessThanOrEqual(width)
  expect(dimensions.body).toBeLessThanOrEqual(width)
  expect(dimensions.viewport).toBe(width)
  expect(dimensions.height).toBe(height)
  if (view.id === 'gantt') {
    expect(await page.locator('.gantt-task-list-row').count()).toBeGreaterThan(0)
    expect(await page.locator('.gantt-bar[data-bar-task-id]').count()).toBeGreaterThan(0)
  }
  if (view.id === 'history') {
    await expect(page.getByText('暂无修改历史。')).toBeVisible()
  }
  if (view.id === 'comparison') {
    await expect(page.locator('.comparison-table thead th')).toHaveCount(4)
  }
  if (width <= 800) {
    const dialog = view.id === 'comparison' || view.id === 'inspector' ? page.locator(view.selector) : null
    if (dialog) await expect(dialog).toHaveAttribute('role', 'dialog')
  }
  await expect(page.locator('body')).not.toContainText('Waiting for')
  await expect(page.locator('body')).not.toContainText('Predecessor')
}

async function capture(page: Page, testInfo: TestInfo, name: string, fullPage = true): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage })
}

test.describe('read-only visual acceptance fixtures', () => {
  test.use({ actionTimeout: 10_000 })

  for (const viewport of [{ width: 1440, height: 900, slug: 'desktop' }, { width: 390, height: 844, slug: 'mobile' }] as const) {
    test(`captures all populated workbench surfaces at ${viewport.width}x${viewport.height} without overflow`, async ({ page }, testInfo) => {
      const errors = watchErrors(page)
      await routeReadOnly(page)
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const view of curatedViews) {
        await openCurated(page, viewport.width, viewport.height, view)
        const fullPage = view.id !== 'comparison' && !(view.id === 'inspector' && viewport.width <= 800)
        await capture(page, testInfo, `visual-${view.id}-${viewport.slug}-${viewport.width}x${viewport.height}.png`, fullPage)
      }
      expect(errors.pageErrors).toEqual([])
      expect(errors.consoleErrors).toEqual([])
    })
  }

  test('captures all three views at the 768px tablet boundary with usable geometry', async ({ page }, testInfo) => {
    const errors = watchErrors(page)
    await routeReadOnly(page)
    await page.setViewportSize({ width: 768, height: 1024 })
    for (const view of curatedViews.slice(0, 3)) {
      await openCurated(page, 768, 1024, view)
      await capture(page, testInfo, `visual-${view.id}-tablet-768x1024.png`)
    }
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })

  test('fills wide screens without the legacy 1440px center cap', async ({ page }) => {
    const errors = watchErrors(page)
    await routeReadOnly(page)
    await page.setViewportSize({ width: 2560, height: 1440 })
    await page.goto('/')
    await expect(page.locator('.workspace-view-layout')).toBeVisible()
    const geometry = await page.evaluate(() => {
      const body = document.querySelector('.app-body') as HTMLElement
      return {
        appBodyWidth: body.getBoundingClientRect().width,
        viewport: window.innerWidth,
        root: document.documentElement.scrollWidth,
      }
    })
    expect(geometry.viewport).toBe(2560)
    expect(geometry.appBodyWidth).toBeGreaterThan(1440)
    expect(geometry.appBodyWidth).toBeGreaterThanOrEqual(2560 - 1)
    expect(geometry.root).toBeLessThanOrEqual(2560)
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })

  test('shows first-load progress before releasing the read-only fixture', async ({ page }, testInfo) => {
    const errors = watchErrors(page)
    let release!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/api/snapshot', async (route) => {
      await pending
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(populatedExecutionSnapshot) })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.getByRole('status', { name: '正在加载工作台' })).toBeVisible()
    await capture(page, testInfo, 'state-loading-desktop-1440x900.png')
    release()
    await expect(page.locator('.concise-row').first()).toBeVisible()
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })

  test('distinguishes the empty mobile workspace from a populated no-results filter', async ({ page }, testInfo) => {
    const errors = watchErrors(page)
    await routeReadOnly(page, { revision: 0, tasks: [], dependencies: [], progressEntries: [] })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    await expect(page.getByRole('status', { name: '工作区为空' })).toBeVisible()
    await expect(page.getByRole('button', { name: '新建任务', exact: true })).toBeVisible()
    await capture(page, testInfo, 'state-empty-mobile-390x844.png')

    await page.unroute('**/api/snapshot')
    await routeReadOnly(page, visualSnapshot, false)
    await page.goto('/')
    await page.getByLabel('搜索任务').fill('绝无匹配的真实筛选条件')
    await expect(page.getByRole('status', { name: '没有匹配的任务' })).toBeVisible()
    await expect(page.locator('.concise-row')).toHaveCount(0)
    await capture(page, testInfo, 'state-no-results-mobile-390x844.png')
    await page.getByRole('status', { name: '没有匹配的任务' }).getByRole('button', { name: '清除搜索和筛选', exact: true }).click()
    await expect(page.locator('.concise-row').first()).toBeVisible()
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })

  test('shows an initial load error without rendering false empty content', async ({ page }, testInfo) => {
    const errors = watchErrors(page)
    await page.route('**/api/snapshot', async (route) => {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '模拟首次加载故障' }) })
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByRole('alert', { name: '工作台加载失败' })).toContainText('模拟首次加载故障')
    await expect(page.getByRole('status', { name: '工作区为空' })).toHaveCount(0)
    await capture(page, testInfo, 'state-load-error-desktop-1440x900.png')
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toHaveLength(1)
    expect(errors.consoleErrors[0]).toContain('500')
    expect(errors.consoleErrors[0]).toContain('/api/snapshot')
  })
})
