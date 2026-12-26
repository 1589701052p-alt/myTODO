import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 卡片里打开「＋ 添加关系」后，直接点图里的任务就建立关系；多级菜单照常可用。
// 设计：docs/superpowers/specs/2026-12-26-graph-relation-pick-design.md

const TITLES = { a: '任务 A', b: '任务 B', c: '任务 C', d: '任务 D' } as const
const mockupDir = resolve('.superpowers/mockups')

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string): Promise<void> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

function hasDependency(current: WorkspaceSnapshot, predecessorId: string, successorId: string, kind: string): boolean {
  return current.dependencies.some((dependency) =>
    dependency.predecessorId === predecessorId && dependency.successorId === successorId && dependency.kind === kind)
}

function commandResponse(page: Page) {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

test.describe('creating a relation by clicking a task in the graph', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[relation-pick] 打开添加关系后点图里的任务即建立；菜单照常可用；不可选的任务点了没反应', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    let commands = 0
    page.on('request', (candidate) => {
      if (candidate.url().endsWith('/api/commands') && candidate.method() === 'POST') commands += 1
    })
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'a', title: TITLES.a, progressCurrent: 1, progressTotal: 3 } },
      { type: 'task.create', input: { id: 'b', title: TITLES.b, progressCurrent: 2, progressTotal: 5 } },
      { type: 'task.create', input: { id: 'c', title: TITLES.c } },
      { type: 'task.create', input: { id: 'd', title: TITLES.d } },
      { type: 'dependency.add', predecessorId: 'a', successorId: 'c', kind: 'related', source: 'human-report' },
    ], '图上建关系种子')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const card = page.locator('.task-card')
    const graph = page.locator('.dependency-graph')
    const node = (id: string) => page.locator(`[data-graph-node="${id}"]`)
    const addTrigger = page.getByRole('button', { name: '＋ 添加关系' })
    const menuTrigger = page.locator('.inspector-relation-add-form .task-menu-trigger')

    await page.locator(`.concise-row[data-task-id="a"] .concise-title`).click()
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await addTrigger.click()

    // The graph is the picker while the form is open.
    await expect(graph).toHaveClass(/is-picking/)
    await expect(node('a')).toHaveClass(/is-pick-source/)
    // Every task that can be linked is shown in full, text included…
    await expect(node('b')).toHaveCSS('opacity', '1')
    await expect(page.locator('.dependency-graph-text-layer use[href$="-node-title-b"]')).toHaveCSS('opacity', '1')
    // …and one that is already related is out of reach.
    await expect(node('c')).toHaveClass(/is-pick-ineligible/)
    await expect(node('c')).toHaveCSS('opacity', '0.35')
    await expect(page.locator('.dependency-graph-text-layer use[href$="-node-title-c"]')).toHaveCSS('opacity', '0.35')
    // The outline marks the task's box, not its progress pill.
    const pill = (id: string) => page.locator(`[data-graph-node="${id}"] rect.dependency-progress-outline`)
    await expect(pill('a')).toHaveCSS('stroke', 'rgb(138, 147, 160)')
    await expect(pill('a')).toHaveCSS('stroke-width', '1px')

    // Dragging a task by its grip to see the graph better keeps the form open.
    const beforeDrag = await node('c').boundingBox()
    const gripBox = await page.locator('[data-graph-grip="c"]').boundingBox()
    await page.mouse.move(gripBox!.x + gripBox!.width / 2, gripBox!.y + gripBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(gripBox!.x + gripBox!.width / 2 + 60, gripBox!.y + gripBox!.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect(menuTrigger).toBeVisible()
    await expect(graph).toHaveClass(/is-picking/)
    const afterDrag = await node('c').boundingBox()
    expect(afterDrag!.x).toBeGreaterThan(beforeDrag!.x + 20)

    // Over a task that can be linked the band runs from the source's border to that
    // task's border, with a dot on it. Evidence: relation-pick-live.png.
    await node('b').hover()
    // A vertical line has an empty box, so it is pinned by its geometry, not by visibility.
    await expect(page.locator('svg .dependency-graph-pick-band')).toHaveCount(1)
    await expect(page.locator('svg .dependency-graph-pick-dot')).toBeVisible()
    await expect(pill('b')).toHaveCSS('stroke', 'rgb(138, 147, 160)')
    await expect(pill('b')).toHaveCSS('stroke-width', '1px')
    // Measured in the page: a group's own box is not what the eye sees of a node.
    const geometry = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)!.getBoundingClientRect()
        return { top: rect.top, bottom: rect.bottom }
      }
      const bandBox = document.querySelector('.dependency-graph-pick-band')!.getBoundingClientRect()
      return {
        sourceBottom: box('[data-graph-node="a"] rect').bottom,
        targetTop: box('[data-graph-node="b"] rect').top,
        bandTop: bandBox.top,
        bandBottom: bandBox.bottom,
      }
    })
    expect(Math.abs(geometry.bandTop - geometry.sourceBottom)).toBeLessThan(1)
    expect(Math.abs(geometry.bandBottom - geometry.targetTop)).toBeLessThan(1)
    await page.screenshot({ path: resolve(mockupDir, 'relation-pick-live.png') })

    // A click on a task links it at once.
    const linked = commandResponse(page)
    await node('b').click()
    await linked
    expect(hasDependency(await snapshot(request), 'b', 'a', 'finish-to-start')).toBe(true)
    await expect(card.getByRole('button', { name: `依赖于：${TITLES.b}` })).toBeVisible()
    await expect(menuTrigger).toHaveCount(0)
    await expect(graph).not.toHaveClass(/is-picking/)
    await expect(card).toHaveAttribute('aria-label', `任务检查器：${TITLES.a}`)

    // The multi-level menu still works.
    await addTrigger.click()
    await menuTrigger.click()
    const picked = commandResponse(page)
    await page.locator('.task-menu-item[data-task-id="d"]').click()
    await picked
    expect(hasDependency(await snapshot(request), 'd', 'a', 'finish-to-start')).toBe(true)
    await expect(card.getByRole('button', { name: `依赖于：${TITLES.d}` })).toBeVisible()

    // An already related task and the task itself are not links.
    await addTrigger.click()
    const before = commands
    await node('c').click()
    await node('a').click()
    await page.waitForTimeout(1500)
    expect(commands).toBe(before)
    await expect(menuTrigger).toBeVisible()
    await expect(card).toHaveAttribute('aria-label', `任务检查器：${TITLES.a}`)

    // Escape leaves the form; an ordinary click on a task opens its card instead.
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await expect(graph).not.toHaveClass(/is-picking/)
    await node('b').click()
    await expect(card).toHaveAttribute('aria-label', `任务检查器：${TITLES.b}`)
    expect(commands).toBe(before)
    expect(errors).toEqual([])
  })
})
