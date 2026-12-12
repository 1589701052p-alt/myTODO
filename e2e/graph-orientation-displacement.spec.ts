import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// Mandatory real-app self-verify for O1/O2 on the DISPOSABLE e2e SQLite DB
// (never data/workbench.db). Screenshots land in this SDD folder's shots/.

const shotDir = resolve('.superpowers/sdd/2026-12-07-orientation-displacement/shots')
mkdirSync(shotDir, { recursive: true })

interface Rect { x: number; y: number; width: number; height: number }
interface GraphGeometry {
  targets: Record<string, Rect>
  groups: Record<string, Rect>
  members: Record<string, string[]>
  stored: Record<string, { x: number; y: number }> | null
}

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

function taskByTitle(current: WorkspaceSnapshot, title: string): Task {
  const task = current.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`Missing real SQLite task: ${title}`)
  return task
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

/** Guided create: 按顺序执行 makes role=sequence links; 可以并行 makes none. */
async function createGoal(page: Page, title: string, steps: string[], sequential: boolean): Promise<void> {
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
  await page.goto('/?completed=1')
}

async function createRoot(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(title)
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
  await page.goto('/?completed=1')
}

async function freshWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
}

async function openGraph(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?completed=1')
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  await settle(page)
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()))
  }))
}

async function graphGeometry(page: Page): Promise<GraphGeometry> {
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

function intersects(left: Rect, right: Rect): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height
}

/** DOM-rect zero-overlap proof, excluding ancestor boxes that must wrap the drag. */
function foreignCollisions(geometry: GraphGeometry, draggedIds: string[]): string[] {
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

function shot(page: Page, name: string) {
  return page.screenshot({ path: resolve(shotDir, name), fullPage: true })
}

function graphShot(page: Page, name: string) {
  return page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, name) })
}

test.describe('O1/O2 orientation + displacement real-app self-verify', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('sequence-horizontal: role=sequence siblings share y in link order', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const goalTitle = '串行横排验收目标'
    const stepTitles = ['串行第一步', '串行第二步', '串行第三步']
    await createGoal(page, goalTitle, stepTitles, true)
    const current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const steps = stepTitles.map((title) => taskByTitle(current, title))
    const sequenceEdges = current.dependencies.filter((dependency) =>
      dependency.kind === 'finish-to-start' && dependency.role === 'sequence'
      && steps.some((step) => step.id === dependency.predecessorId)
      && steps.some((step) => step.id === dependency.successorId))
    expect(sequenceEdges, 'guided 按顺序执行 produced real sequence links').toHaveLength(2)

    await openGraph(page)
    await shot(page, '01-sequence-horizontal-1440x900.png')
    await graphShot(page, '01-sequence-horizontal-graph.png')
    const geometry = await graphGeometry(page)
    const rects = steps.map((step) => geometry.targets[step.id])
    expect(new Set(rects.map((rect) => rect.y)).size, 'sequence siblings share one y').toBe(1)
    expect(rects.map((rect) => rect.x)).toEqual([...rects.map((rect) => rect.x)].sort((a, b) => a - b))
    expect(geometry.groups[goal.id].width, 'chain makes a wide parent box').toBeGreaterThan(rects[0].width * 2)
    for (const step of steps) {
      expect(contains(geometry.groups[goal.id], geometry.targets[step.id]), `goal box wraps ${step.title}`).toBe(true)
    }
    await testInfo.attach('sequence-horizontal', {
      body: JSON.stringify({ ids: { goal: goal.id, steps: steps.map((step) => step.id) }, sequenceEdges, rects, group: geometry.groups[goal.id], errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  test('parallel-vertical: siblings with no sequence link share x and stack', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const goalTitle = '并行纵排验收目标'
    const stepTitles = ['并行第一步', '并行第二步', '并行第三步']
    await createGoal(page, goalTitle, stepTitles, false)
    const current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const steps = stepTitles.map((title) => taskByTitle(current, title))
    expect(current.dependencies.filter((dependency) => dependency.kind === 'finish-to-start'), 'parallel create has no sequence links').toEqual([])

    await openGraph(page)
    await shot(page, '02-parallel-vertical-1440x900.png')
    await graphShot(page, '02-parallel-vertical-graph.png')
    const geometry = await graphGeometry(page)
    const rects = steps.map((step) => geometry.targets[step.id])
    expect(new Set(rects.map((rect) => rect.x)).size, 'parallel siblings share one x').toBe(1)
    expect(rects.map((rect) => rect.y)).toEqual([...rects.map((rect) => rect.y)].sort((a, b) => a - b))
    expect(geometry.groups[goal.id].height, 'parallel stack makes a tall parent box').toBeGreaterThan(rects[0].height * 2)
    for (const step of steps) {
      expect(contains(geometry.groups[goal.id], geometry.targets[step.id]), `goal box wraps ${step.title}`).toBe(true)
    }
    await testInfo.attach('parallel-vertical', {
      body: JSON.stringify({ ids: { goal: goal.id, steps: steps.map((step) => step.id) }, rects, group: geometry.groups[goal.id], errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  test('unrelated-roots-vertical: disconnected roots share x and stack', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const titles = ['无关联根 A', '无关联根 B', '无关联根 C']
    for (const title of titles) await createRoot(page, title)
    const current = await snapshot(request)
    const roots = titles.map((title) => taskByTitle(current, title))
    expect(current.dependencies).toEqual([])

    await openGraph(page)
    await shot(page, '03-unrelated-roots-vertical-1440x900.png')
    await graphShot(page, '03-unrelated-roots-vertical-graph.png')
    const geometry = await graphGeometry(page)
    const rects = roots.map((root) => geometry.targets[root.id])
    expect(new Set(rects.map((rect) => rect.x)).size, 'unrelated roots share one x').toBe(1)
    expect(rects.map((rect) => rect.y)).toEqual([...rects.map((rect) => rect.y)].sort((a, b) => a - b))
    expect(rects[1].y).toBeGreaterThanOrEqual(rects[0].y + rects[0].height)
    expect(rects[2].y).toBeGreaterThanOrEqual(rects[1].y + rects[1].height)
    await testInfo.attach('unrelated-roots-vertical', {
      body: JSON.stringify({ ids: roots.map((root) => root.id), rects, errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  test('drag-push: non-descendant is pushed + persists across reload + 重置布局 restores', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const aTitle = '被拖串行簇'
    const bTitle = '非后代并行簇'
    await createGoal(page, aTitle, ['被拖第一步', '被拖第二步'], true)
    await createGoal(page, bTitle, ['并行子 A', '并行子 B'], false)
    const current = await snapshot(request)
    const goalA = taskByTitle(current, aTitle)
    const goalB = taskByTitle(current, bTitle)
    const membersA = current.tasks.filter((task) => task.parentId === goalA.id).map((task) => task.id)
    const membersB = current.tasks.filter((task) => task.parentId === goalB.id).map((task) => task.id)
    expect(membersA).toHaveLength(2)
    expect(membersB).toHaveLength(2)

    await openGraph(page)
    const auto = await graphGeometry(page)
    expect(auto.targets[goalA.id].x).toBe(auto.targets[goalB.id].x)
    expect(auto.targets[goalB.id].y).toBeGreaterThan(auto.targets[goalA.id].y)
    expect(foreignCollisions(auto, [goalA.id, ...membersA])).toEqual([])
    await shot(page, '04-before-drag-1440x900.png')

    // 4× Shift+ArrowDown = 192 world px: the dragged cluster intersects B.
    const grip = page.locator(`[data-graph-grip="${goalA.id}"]`)
    await grip.focus()
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press('Shift+ArrowDown')
      await settle(page)
    }
    const dragged = await graphGeometry(page)
    expect(dragged.stored?.[goalA.id], 'dragged offset persisted').toBeTruthy()
    expect(dragged.stored?.[goalA.id].y).toBeCloseTo(192, 0)
    expect(dragged.stored?.[goalB.id], 'pushed non-descendant offset persisted').toBeTruthy()
    expect(dragged.stored![goalB.id].y).toBeGreaterThan(0)
    expect(dragged.targets[goalB.id].y, 'pushed cluster moved down').toBeGreaterThan(auto.targets[goalB.id].y)
    expect(foreignCollisions(dragged, [goalA.id, ...membersA]), 'zero DOM overlap after settle').toEqual([])
    for (const id of [goalA.id, ...membersA]) {
      expect(contains(dragged.groups[goalA.id], dragged.targets[id]), `dragged parent wraps ${id}`).toBe(true)
    }
    // Re-frame so the pushed cluster is fully visible in the evidence shot.
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    await shot(page, '05-drag-pushed-1440x900.png')
    await graphShot(page, '05-drag-pushed-graph.png')

    await page.reload()
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    const reloaded = await graphGeometry(page)
    expect(reloaded.stored?.[goalB.id], 'pushed offset persists across reload').toEqual(dragged.stored![goalB.id])
    expect(reloaded.targets[goalB.id].y).toBeCloseTo(dragged.targets[goalB.id].y, 0)
    expect(foreignCollisions(reloaded, [goalA.id, ...membersA]), 'zero overlap after reload').toEqual([])
    await shot(page, '06-reload-persisted-1440x900.png')

    await page.getByRole('button', { name: '重置布局', exact: true }).click()
    await settle(page)
    const reset = await graphGeometry(page)
    expect(reset.stored, '重置布局 clears dragged AND pushed offsets').toBeNull()
    expect(reset.targets[goalA.id].y).toBeCloseTo(auto.targets[goalA.id].y, 0)
    expect(reset.targets[goalB.id].y).toBeCloseTo(auto.targets[goalB.id].y, 0)
    expect(foreignCollisions(reset, [goalA.id, ...membersA])).toEqual([])
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    await shot(page, '07-reset-restored-1440x900.png')
    await graphShot(page, '07-reset-restored-graph.png')

    await testInfo.attach('drag-push-self-verify', {
      body: JSON.stringify({
        ids: { goalA: goalA.id, membersA, goalB: goalB.id, membersB },
        autoTargets: auto.targets, draggedOffsets: dragged.stored,
        pushedB: dragged.targets[goalB.id].y - auto.targets[goalB.id].y,
        reloadedOffsets: reloaded.stored, resetStored: reset.stored, errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
