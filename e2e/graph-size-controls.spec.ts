import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 依赖图界面大小（放大 / 放大到全屏 / 还原）在真实应用 + 真实 SQLite 一次性库上的自验。
// 设计：docs/superpowers/specs/2026-12-14-graph-size-controls-design.md

interface Box { x: number; y: number; width: number; height: number }
interface View { scale: number; panX: number; panY: number }

async function seed(request: APIRequestContext): Promise<void> {
  const create = (id: string, title: string, parentId: string | null = null) =>
    ({ type: 'task.create', input: { id, title, parentId, nextAction: `推进${title}` } })
  const sequence = (predecessorId: string, successorId: string) =>
    ({ type: 'dependency.add', predecessorId, successorId, kind: 'finish-to-start', role: 'manual', source: 'human-report' })
  const steps = ['第一步', '第二步', '第三步', '第四步', '第五步', '第六步']
  const response = await request.post('/api/commands', {
    data: {
      expectedRevision: 0,
      reason: '界面大小验收',
      operations: [
        create('size-goal', '界面大小验收目标'),
        ...steps.map((title, index) => create(`size-${index + 1}`, title, 'size-goal')),
        ...steps.slice(1).map((_, index) => sequence(`size-${index + 1}`, `size-${index + 2}`)),
      ],
    },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()))
  }))
}

async function openGraph(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?completed=1')
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  await settle(page)
}

const canvas = async (page: Page): Promise<Box> => (await page.locator('.dependency-graph-viewport').boundingBox())!
const panel = async (page: Page): Promise<Box> => (await page.locator('section.dependency-graph').boundingBox())!

async function view(page: Page): Promise<View> {
  return page.locator('svg.dependency-graph-canvas').evaluate((element) => ({
    scale: Number(element.getAttribute('data-scale')),
    panX: Number(element.getAttribute('data-pan-x')),
    panY: Number(element.getAttribute('data-pan-y')),
  }))
}

/** World point under the canvas centre: what a manual zoom is "looking at". */
async function centreWorld(page: Page, box: Box): Promise<{ x: number; y: number }> {
  const current = await view(page)
  return {
    x: (box.width / 2 - current.panX) / current.scale,
    y: (box.height / 2 - current.panY) / current.scale,
  }
}

const isInert = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => element.hasAttribute('inert'))

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test.describe('dependency graph size controls', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('enlarges and fullscreens the panel, then restores layout, scroll and view', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openGraph(page)

    const normal = await canvas(page)
    const initial = await view(page)
    // Scroll down first (the toolbar stays visible, so the click itself does not
    // scroll): the page gets shorter while the panel is pinned, so a restore that
    // happens before layout would land on a clamped scroll position.
    await page.evaluate(() => window.scrollTo(0, 200))
    const scrollBefore = await page.evaluate(() => window.scrollY)
    expect(scrollBefore).toBe(200)
    expect(initial.scale, 'the six-step chain is wider than the normal canvas').toBeLessThan(1)
    await shot(page, testInfo, 'graph-size-1-normal.png')

    // 放大：画布同时变宽、变高；面板在顶栏下方、左侧导航右边。
    await page.getByRole('button', { name: '放大界面' }).click()
    await expect.poll(async () => (await canvas(page)).width).toBeGreaterThan(normal.width + 100)
    const enlarged = await canvas(page)
    const enlargedPanel = await panel(page)
    const header = (await page.locator('.app-header').boundingBox())!
    const nav = (await page.locator('.app-nav').boundingBox())!
    expect(enlarged.height, '高也要拉高').toBeGreaterThan(normal.height + 50)
    expect(Math.abs(enlargedPanel.y - (header.y + header.height))).toBeLessThanOrEqual(1)
    expect(enlargedPanel.x).toBeGreaterThanOrEqual(nav.x + nav.width)
    expect(enlargedPanel.x - (nav.x + nav.width)).toBeLessThanOrEqual(32)
    expect(await isInert(page, '.workspace-list')).toBe(true)
    expect(await isInert(page, '.app-header')).toBe(false)
    expect(await isInert(page, '.app-nav')).toBe(false)

    // 适应态按新画布重新适应，整张图都在画布里。
    const enlargedView = await view(page)
    expect(enlargedView.scale).toBeGreaterThan(initial.scale)
    const fits = await page.evaluate(() => {
      const viewport = document.querySelector('.dependency-graph-viewport')!.getBoundingClientRect()
      return [...document.querySelectorAll('[data-graph-target]')].every((node) => {
        const bounds = node.getBoundingClientRect()
        return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1
          && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1
      })
    })
    expect(fits).toBe(true)
    await shot(page, testInfo, 'graph-size-2-enlarged.png')

    // 全屏：铺满应用窗口。
    await page.getByRole('button', { name: '放大到全屏' }).click()
    await expect.poll(async () => (await panel(page)).width).toBeGreaterThan(enlargedPanel.width + 100)
    const full = await panel(page)
    expect(full.x).toBeCloseTo(0, 0)
    expect(full.y).toBeCloseTo(0, 0)
    expect(full.width).toBeCloseTo(1440, 0)
    expect(full.height).toBeCloseTo(900, 0)
    expect(await isInert(page, '.app-header')).toBe(true)
    expect(await isInert(page, '.app-nav')).toBe(true)
    expect((await view(page)).scale).toBeGreaterThan(enlargedView.scale)
    await shot(page, testInfo, 'graph-size-3-fullscreen.png')

    // Esc（焦点还在图里的按钮上）回到正常：布局、滚动位置、缩放都回到放大前。
    await page.keyboard.press('Escape')
    await expect(page.locator('section.dependency-graph')).not.toHaveClass(/is-(enlarged|fullscreen)/)
    const back = await canvas(page)
    expect(back.width).toBeCloseTo(normal.width, 0)
    expect(back.height).toBeCloseTo(normal.height, 0)
    expect(back.x).toBeCloseTo(normal.x, 0)
    const restored = await view(page)
    expect(restored.scale).toBeCloseTo(initial.scale, 6)
    expect(restored.panX).toBeCloseTo(initial.panX, 3)
    expect(restored.panY).toBeCloseTo(initial.panY, 3)
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore)
    expect(await isInert(page, '.workspace-list')).toBe(false)
    expect(await isInert(page, '.app-header')).toBe(false)
    expect(await page.getByRole('button', { name: '还原' })).toBeDisabled()
    expect(errors).toEqual([])
  })

  test('keeps a manual zoom and its centre when the panel grows', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openGraph(page)

    await page.getByRole('button', { name: '放大', exact: true }).click()
    await page.getByRole('button', { name: '放大', exact: true }).click()
    const normal = await canvas(page)
    const before = await view(page)
    const centreBefore = await centreWorld(page, normal)
    expect(before.scale).toBeGreaterThan(0.5)

    await page.getByRole('button', { name: '放大界面' }).click()
    await expect.poll(async () => (await canvas(page)).width).toBeGreaterThan(normal.width + 100)
    const enlarged = await canvas(page)
    const after = await view(page)
    const centreAfter = await centreWorld(page, enlarged)
    expect(after.scale).toBeCloseTo(before.scale, 6)
    expect(centreAfter.x).toBeCloseTo(centreBefore.x, 1)
    expect(centreAfter.y).toBeCloseTo(centreBefore.y, 1)

    await page.getByRole('button', { name: '还原' }).click()
    await expect(page.locator('section.dependency-graph')).not.toHaveClass(/is-(enlarged|fullscreen)/)
    const restored = await view(page)
    expect(restored.scale).toBeCloseTo(before.scale, 6)
    expect(restored.panX).toBeCloseTo(before.panX, 3)
    expect(restored.panY).toBeCloseTo(before.panY, 3)
    expect(errors).toEqual([])
  })

  test('keeps Tab inside the graph and leaves the inspector usable while fullscreen', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openGraph(page)

    // Normal: tabbing past the last control of the graph leaves the graph.
    const minimap = page.getByRole('button', { name: /小地图/ })
    await minimap.focus()
    await page.keyboard.press('Tab')
    const left = await page.evaluate(() => {
      const graph = document.querySelector('section.dependency-graph')!
      return graph.contains(document.activeElement) || document.activeElement === document.body
    })
    expect(left, 'in the normal layout the list follows the graph in the tab order').toBe(false)

    await page.getByRole('button', { name: '放大到全屏' }).click()
    await expect(page.locator('section.dependency-graph')).toHaveClass(/is-fullscreen/)
    const stops = await page.evaluate(() => document.querySelectorAll(
      'section.dependency-graph button:not([disabled]), section.dependency-graph select, section.dependency-graph [tabindex="0"]').length)
    expect(stops).toBeGreaterThan(5)
    await page.getByRole('button', { name: '缩小', exact: true }).focus()
    for (let step = 0; step < stops + 2; step += 1) {
      await page.keyboard.press('Tab')
      const inside = await page.evaluate(() => {
        const graph = document.querySelector('section.dependency-graph')!
        return graph.contains(document.activeElement) || document.activeElement === document.body
      })
      expect(inside, `Tab step ${step + 1} stays in the graph`).toBe(true)
    }

    // The task card still opens above the fullscreen graph and is not inert.
    const card = page.getByRole('complementary', { name: '任务检查器：第一步' })
    if (!(await card.isVisible())) {
      await page.getByRole('button', { name: /图节点：第一步/ }).focus()
      await page.keyboard.press('Space')
    }
    await expect(card).toBeVisible()
    expect(await card.evaluate((element) => element.closest('[inert]') === null)).toBe(true)
    const cardBox = (await card.boundingBox())!
    const full = await panel(page)
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(full.x + full.width + 1)
    await shot(page, testInfo, 'graph-size-4-fullscreen-inspector.png')
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(card).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('enlarges inside a smaller desktop window without leaving it', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    const normal = await canvas(page)

    await page.getByRole('button', { name: '放大界面' }).click()
    await expect.poll(async () => (await canvas(page)).width).toBeGreaterThan(normal.width + 100)
    const enlarged = await canvas(page)
    const box = await panel(page)
    expect(enlarged.height).toBeGreaterThan(normal.height)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(1024)
    expect(box.y + box.height).toBeLessThanOrEqual(768)
    await shot(page, testInfo, 'graph-size-5-enlarged-1024x768.png')
    expect(errors).toEqual([])
  })
})
