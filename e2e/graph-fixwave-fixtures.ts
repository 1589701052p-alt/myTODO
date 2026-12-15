import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate } from './fixtures'

// Shared real-app helpers for the fix-wave e2e pins. All data lives on the
// disposable e2e SQLite DB; screenshots land in the SDD fix-wave shots folder.

export const fixwaveShotDir = resolve('.superpowers/sdd/2026-12-07-orientation-displacement/fixwave-shots')
mkdirSync(fixwaveShotDir, { recursive: true })

export interface Rect { x: number; y: number; width: number; height: number }
export interface GraphGeometry {
  targets: Record<string, Rect>
  groups: Record<string, Rect>
  members: Record<string, string[]>
  stored: Record<string, { x: number; y: number }> | null
}

export async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

export function taskByTitle(current: WorkspaceSnapshot, title: string): Task {
  const task = current.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`Missing real SQLite task: ${title}`)
  return task
}

export function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

export async function freshWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
}

export async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()))
  }))
}

/** Guided create: 按顺序执行 makes role=sequence links; 可以并行 makes none. */
export async function createGoalWithChildren(
  page: Page,
  title: string,
  steps: string[],
  sequential = true,
): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(title)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(steps[0])
  for (let index = 1; index < steps.length; index += 1) {
    await dialog.getByRole('button', { name: '添加一步', exact: true }).click()
    await dialog.getByLabel(`第 ${index + 1} 步内容`).fill(steps[index])
  }
  if (sequential) await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  else await dialog.getByLabel('可以并行').check()
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

/** Plain root task (no children) — a leaf node in the graph. */
export async function createRoot(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(title)
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

export async function openGraph(page: Page): Promise<void> {
  await page.goto('/?completed=1')
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  await settle(page)
}

export async function graphGeometry(page: Page): Promise<GraphGeometry> {
  return page.evaluate(() => {
    const rectOf = (element: Element) => {
      const rect = element.querySelector('rect')!
      const transform = element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
      return {
        x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
        y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
        width: Number(rect.getAttribute('width')),
        height: Number(rect.getAttribute('height')),
      }
    }
    const targets: Record<string, ReturnType<typeof rectOf>> = {}
    for (const element of document.querySelectorAll('[data-graph-target]')) {
      targets[element.getAttribute('data-graph-target')!] = rectOf(element)
    }
    const groups: Record<string, ReturnType<typeof rectOf>> = {}
    const members: Record<string, string[]> = {}
    for (const element of document.querySelectorAll('.dependency-graph-group[data-group-id]')) {
      const id = element.getAttribute('data-group-id')!
      groups[id] = rectOf(element)
      members[id] = (element.getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean)
    }
    const raw = window.localStorage.getItem('local-workbench.graph.pos')
    return { targets, groups, members, stored: raw ? JSON.parse(raw) : null }
  })
}

export function intersects(left: Rect, right: Rect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

export function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

/** Ancestor boxes legitimately contain the dragged subtree; all others must be disjoint. */
export function foreignCollisions(geometry: GraphGeometry, draggedIds: string[]): string[] {
  const ancestors = new Set(Object.entries(geometry.members)
    .filter(([, ids]) => draggedIds.some((id) => ids.includes(id)))
    .map(([id]) => id))
  const own = draggedIds.flatMap((id) => [geometry.targets[id], geometry.groups[id]]).filter((rect): rect is Rect => Boolean(rect))
  const foreign = [...Object.entries(geometry.targets), ...Object.entries(geometry.groups)]
    .filter(([id]) => !draggedIds.includes(id) && !ancestors.has(id))
  const collisions: string[] = []
  for (const [index, rect] of own.entries()) {
    for (const [id, other] of foreign) {
      if (intersects(rect, other)) collisions.push(`${id} ↔ dragged[${index}]`)
    }
  }
  return collisions
}

/** Drag a grip by WORLD pixels using the live fit scale. */
export async function dragGripWorld(page: Page, taskId: string, worldDx: number, worldDy: number): Promise<number> {
  const scale = Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
  expect(scale).toBeGreaterThan(0)
  const grip = page.locator(`[data-graph-grip="${taskId}"]`)
  await grip.hover()
  const bounds = await grip.boundingBox()
  expect(bounds).not.toBeNull()
  const cx = bounds!.x + bounds!.width / 2
  const cy = bounds!.y + bounds!.height / 2
  // Press exactly where the delta is measured from. When the viewport edge
  // clips the grip, hover() lands on a visible point that is NOT the centre,
  // and a drag from there to (cx + dx, cy) carries a stray vertical delta
  // (0.06px was enough to fail "no vertical teleport").
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx + worldDx * scale, cy + worldDy * scale, { steps: 8 })
  await page.mouse.up()
  await settle(page)
  return scale
}

export function shot(page: Page, name: string) {
  return page.screenshot({ path: resolve(fixwaveShotDir, name), fullPage: true })
}

export function graphShot(page: Page, name: string) {
  return page.locator('.dependency-graph-viewport').screenshot({ path: resolve(fixwaveShotDir, name) })
}
