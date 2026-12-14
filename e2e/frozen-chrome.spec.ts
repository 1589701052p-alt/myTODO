import { expect, test } from '@playwright/test'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * 冻结窗口：页面滚动时顶栏和左侧导航必须留在原位，内容在它们下面滚动。
 */
test.describe('frozen top bar and left navigation on real SQLite', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[frozen-chrome] 滚动时顶栏与左侧导航不动，内容在下面滚动', async ({ page, request }) => {
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    const operations = Array.from({ length: 60 }, (_, index) => ({
      type: 'task.create' as const,
      input: { id: `frozen-${index}`, title: `冻结任务 ${index}`, nextAction: '推进' },
    }))
    const seeded = await request.post('/api/commands', {
      data: { expectedRevision: 0, reason: '准备冻结窗口夹具', operations },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    await page.goto('/')
    await expect(page.getByText('共 60 项任务')).toBeVisible()

    const header = page.locator('.app-header')
    const nav = page.locator('.app-nav')
    // The footer line is never virtualised, so it proves the content really moved.
    const summary = page.locator('.snapshot-summary')
    const before = {
      header: (await header.boundingBox())!,
      nav: (await nav.boundingBox())!,
      summary: (await summary.boundingBox())!,
    }
    expect(before.summary.y).toBeGreaterThan(900)
    expect(before.header.y).toBeCloseTo(0, 0)
    expect(before.nav.y).toBeGreaterThanOrEqual(before.header.height)

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300)

    const after = {
      header: (await header.boundingBox())!,
      nav: (await nav.boundingBox())!,
      summary: (await summary.boundingBox())!,
    }
    // The content really moved …
    expect(after.summary.y).toBeLessThan(before.summary.y - 300)
    expect(after.summary.y).toBeLessThan(900)
    // … while the top bar and the left navigation stayed exactly where they were.
    expect(Math.abs(after.header.y - before.header.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(after.nav.y - before.nav.y)).toBeLessThanOrEqual(1)
    expect(after.nav.y).toBeGreaterThanOrEqual(after.header.height)
    expect(after.nav.y + after.nav.height).toBeLessThanOrEqual(900)

    // The frozen bar is still the topmost thing: nothing covers its control.
    const sync = page.getByRole('button', { name: '立即同步' })
    const syncBox = (await sync.boundingBox())!
    const point: [number, number] = [syncBox.x + syncBox.width / 2, syncBox.y + syncBox.height / 2]
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent?.trim() ?? null, point)
    expect(hit).toBe('立即同步')
  })
})
