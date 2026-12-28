import { expect, test, type Page } from '@playwright/test'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from '../tests/factories'

// RED-on-4962173: grip hit-testing. elementFromPoint at a grip center must return
// the grip (not an underlying node/group rect), the hit area must stay >= 16px
// screen at fit zoom, and Playwright pointer drag / dblclick on the grip must work.

function fixture(): WorkspaceSnapshot {
  const tasks = [
    makeTask({ id: 'goal', title: '抓取验收目标', order: 0 }),
    makeTask({ id: 'step-1', parentId: 'goal', title: '第一步', order: 1 }),
    makeTask({ id: 'step-2', parentId: 'goal', title: '第二步', order: 2 }),
    makeTask({ id: 'step-3', parentId: 'goal', title: '第三步', order: 3 }),
    makeTask({ id: 'related', title: '树外关联', order: 4 }),
  ]
  const dependencies: Dependency[] = [
    { id: 'step-1-step-2', predecessorId: 'step-1', successorId: 'step-2', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'step-2-step-3', predecessorId: 'step-2', successorId: 'step-3', kind: 'finish-to-start', source: 'human-report', revision: 0 },
  ]
  return { revision: 1, tasks, dependencies, progressEntries: [] }
}

async function openGraph(page: Page) {
  const snapshot = fixture()
  await page.route('**/api/snapshot', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(snapshot) }))
  await page.route('**/api/changesets', (route) => route.fulfill({ contentType: 'application/json', body: '[]' }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
}

async function worldNodes(page: Page) {
  return page.evaluate(() => {
    const out: Record<string, { x: number; y: number }> = {}
    for (const element of document.querySelectorAll('[data-graph-target]')) {
      const rect = element.querySelector('rect')!
      const transform = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(element.getAttribute('transform') ?? '')
      out[element.getAttribute('data-graph-target')!] = {
        x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
        y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
      }
    }
    return out
  })
}

interface GripHit {
  id: string
  width: number
  height: number
  topTag: string | null
  topClass: string | null
  topGrip: string | null
}

async function gripHits(page: Page): Promise<GripHit[]> {
  return page.evaluate(() => [...document.querySelectorAll('[data-graph-grip]')].map((grip) => {
    const b = grip.getBoundingClientRect()
    const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
    return {
      id: grip.getAttribute('data-graph-grip')!,
      width: b.width,
      height: b.height,
      topTag: el?.tagName ?? null,
      topClass: el?.getAttribute('class') ?? null,
      topGrip: el?.closest('[data-graph-grip]')?.getAttribute('data-graph-grip') ?? null,
    }
  }))
}

test.describe('graph grip hit-testing (RED on 4962173)', () => {
  test('elementFromPoint at every grip center wins and the hit area is zoom-stable', async ({ page }) => {
    await openGraph(page)
    const hits = await gripHits(page)
    console.log(`gripHits=${JSON.stringify(hits)}`)
    expect(hits).toHaveLength(5)
    for (const hit of hits) {
      expect(hit.topGrip, `${hit.id}: topmost=${hit.topTag}.${hit.topClass}`).toBe(hit.id)
      expect(hit.topTag, `${hit.id}: elementFromPoint tag`).toBe('rect')
      expect(hit.topClass, `${hit.id}: dedicated pointer-events:all hit rect wins`).toBe('dependency-graph-grip-hit')
      expect(hit.width, `${hit.id}: hit area width`).toBeGreaterThanOrEqual(16)
      expect(hit.height, `${hit.id}: hit area height`).toBeGreaterThanOrEqual(16)
    }
  })

  test('pointer drag on a grip moves the subtree, persists, and dblclick on the grip resets', async ({ page }) => {
    await openGraph(page)
    const scale = Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
    expect(scale).toBeGreaterThan(0)
    const auto = await worldNodes(page)
    const grip = page.locator('[data-graph-grip="goal"]')
    const bounds = await grip.boundingBox()
    expect(bounds).not.toBeNull()
    const cx = bounds!.x + bounds!.width / 2
    const cy = bounds!.y + bounds!.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 60, cy + 24, { steps: 8 })
    await page.mouse.up()
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const stored = await page.evaluate(() => JSON.parse(window.localStorage.getItem('local-workbench.graph.pos') ?? 'null') as Record<string, { x: number; y: number }> | null)
    expect(stored?.goal, 'pointer drag must persist a goal offset').toBeTruthy()
    expect(stored!.goal.x).toBeCloseTo(60 / scale, 0)
    expect(stored!.goal.y).toBeCloseTo(24 / scale, 0)
    const dragged = await worldNodes(page)
    const subtree = ['goal', 'step-1', 'step-2', 'step-3']
    for (const id of subtree) {
      expect(dragged[id].x - auto[id].x, `${id} subtree moved`).toBeCloseTo(stored!.goal.x, 0)
      expect(dragged[id].y - auto[id].y, `${id} subtree moved`).toBeCloseTo(stored!.goal.y, 0)
    }
    // MIGRATED 2026-12-28 (B): a related-only peer root is a separate cluster,
    // not part of the dragged subtree; as an auto box it keeps the fixed cluster
    // gap under the dragged box, so it follows it down by the same amount.
    expect(dragged.related.x - auto.related.x).toBeCloseTo(0, 0)
    expect(dragged.related.y - auto.related.y).toBeCloseTo(stored!.goal.y, 0)

    await page.reload()
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    const reloaded = await worldNodes(page)
    for (const id of subtree) {
      expect(reloaded[id].x - auto[id].x, `${id} offset persists`).toBeCloseTo(stored!.goal.x, 0)
    }
    expect(reloaded.related.x - auto.related.x, 'peer x stays 0').toBeCloseTo(0, 0)
    expect(reloaded.related.y - auto.related.y, 'peer keeps following after the reload').toBeCloseTo(stored!.goal.y, 0)

    // MIGRATED O1 PIN: root clusters now stack vertically, so the fitted scale
    // can be < 1 and a wide goal box's grip can leave the clipped viewport after
    // the drag. Re-frame before the actionability-checked dblclick.
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    // Playwright dblclick is actionability-checked: it fails if a node/group rect
    // intercepts the grip, which is exactly the regression being pinned here.
    await page.locator('[data-graph-grip="goal"]').dblclick()
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const reset = await worldNodes(page)
    for (const id of Object.keys(auto)) {
      expect(reset[id].x, `${id} back to auto x`).toBeCloseTo(auto[id].x, 0)
      expect(reset[id].y, `${id} back to auto y`).toBeCloseTo(auto[id].y, 0)
    }
    expect(await page.evaluate(() => window.localStorage.getItem('local-workbench.graph.pos'))).toBeNull()
  })

  test('grip keyboard nudge stays unchanged (16 / Shift 48) and Enter/Space reset', async ({ page }) => {
    await openGraph(page)
    const before = (await worldNodes(page))['step-1'].x
    const grip = page.locator('[data-graph-grip="step-1"]')
    await grip.focus()
    await page.keyboard.press('ArrowRight')
    expect((await worldNodes(page))['step-1'].x - before).toBeCloseTo(16, 0)
    await page.keyboard.press('Shift+ArrowRight')
    expect((await worldNodes(page))['step-1'].x - before).toBeCloseTo(64, 0)
    // role=button activation resets the offset (M5).
    await page.keyboard.press('Enter')
    expect((await worldNodes(page))['step-1'].x - before).toBeCloseTo(0, 0)
    await page.keyboard.press('ArrowRight')
    expect((await worldNodes(page))['step-1'].x - before).toBeCloseTo(16, 0)
    await page.keyboard.press('Space')
    expect((await worldNodes(page))['step-1'].x - before).toBeCloseTo(0, 0)
  })
})
