import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// User report 2026-12-14: 「同一行的任务图节点位置不要被其他行的任务图节点影响，
// 我看到有一个图节点被上一行的隐形边界推开了，导致隔得很宽」。
// Real app + real SQLite (disposable e2e DB): seed the shapes that exposed the
// bug, open the dependency graph, and measure the rows the user looks at.

interface Rect { x: number; y: number; width: number; height: number }

const SIBLING_GAP = 36

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function seed(request: APIRequestContext, operations: unknown[]): Promise<void> {
  const response = await request.post('/api/commands', {
    data: { expectedRevision: 0, reason: '图行独立验收', operations },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

const create = (id: string, title: string, parentId: string | null = null) =>
  ({ type: 'task.create', input: { id, title, parentId, nextAction: `推进${title}` } })
const sequence = (predecessorId: string, successorId: string) =>
  ({ type: 'dependency.add', predecessorId, successorId, kind: 'finish-to-start', role: 'manual', source: 'human-report' })

async function openGraph(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?completed=1')
  await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
  await page.getByRole('button', { name: '适应画布', exact: true }).click()
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()))
  }))
}

/** World-space rects of every graph target (node rect or group box). */
async function graphTargets(page: Page): Promise<Record<string, Rect>> {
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
    return targets
  })
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

async function graphShot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator('.dependency-graph-viewport').screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test.describe('graph rows are independent of other rows', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('a wide unit in the row above does not push the row below apart', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Row 1: 开始 → 宽子目标(三个串行步骤) → 收尾. Row 2: 并行开始 → 汇合 (also waits for 宽子目标).
    await seed(request, [
      create('rows-goal', '行独立验收目标'),
      create('rows-start', '开始', 'rows-goal'),
      create('rows-wide', '宽子目标', 'rows-goal'),
      create('rows-finish', '收尾', 'rows-goal'),
      create('rows-side', '并行开始', 'rows-goal'),
      create('rows-merge', '汇合', 'rows-goal'),
      create('rows-wide-1', '宽步骤一', 'rows-wide'),
      create('rows-wide-2', '宽步骤二', 'rows-wide'),
      create('rows-wide-3', '宽步骤三', 'rows-wide'),
      sequence('rows-start', 'rows-wide'),
      sequence('rows-wide', 'rows-finish'),
      sequence('rows-side', 'rows-merge'),
      sequence('rows-wide', 'rows-merge'),
      sequence('rows-wide-1', 'rows-wide-2'),
      sequence('rows-wide-2', 'rows-wide-3'),
    ])
    const current = await snapshot(request)
    expect(current.dependencies.filter((dependency) => dependency.kind === 'finish-to-start')).toHaveLength(6)

    await openGraph(page)
    await graphShot(page, testInfo, 'graph-row-wide-above.png')
    const targets = await graphTargets(page)
    const { 'rows-start': start, 'rows-wide': wide, 'rows-side': side, 'rows-merge': merge } = targets

    expect(wide.width, '宽子目标 is a wide box in the row above').toBeGreaterThan(side.width * 3)
    expect(wide.y).toBeLessThan(side.y)
    expect(merge.y, '并行开始 and 汇合 are in one row').toBe(side.y)
    const upperGap = wide.x - (start.x + start.width)
    const lowerGap = merge.x - (side.x + side.width)
    expect(upperGap).toBe(SIBLING_GAP)
    expect(lowerGap, 'the row below is as tight as the row above').toBe(upperGap)

    const leaves = ['rows-start', 'rows-finish', 'rows-side', 'rows-merge', 'rows-wide-1', 'rows-wide-2', 'rows-wide-3']
    const collisions: string[] = []
    for (let left = 0; left < leaves.length; left += 1) {
      for (let right = left + 1; right < leaves.length; right += 1) {
        if (overlaps(targets[leaves[left]], targets[leaves[right]])) collisions.push(`${leaves[left]} ↔ ${leaves[right]}`)
      }
    }
    expect(collisions).toEqual([])
    expect(errors).toEqual([])
  })

  test('a branch that waits on a later step starts its own row at the left edge', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Row 1: 第一步 → 第二步 → 第三步. Row 2: 并行分支 (waits for 第二步 only).
    await seed(request, [
      create('branch-goal', '分支验收目标'),
      create('branch-first', '第一步', 'branch-goal'),
      create('branch-second', '第二步', 'branch-goal'),
      create('branch-third', '第三步', 'branch-goal'),
      create('branch-branch', '并行分支', 'branch-goal'),
      sequence('branch-first', 'branch-second'),
      sequence('branch-second', 'branch-third'),
      sequence('branch-second', 'branch-branch'),
    ])

    await openGraph(page)
    await graphShot(page, testInfo, 'graph-row-branch.png')
    const targets = await graphTargets(page)
    const { 'branch-first': first, 'branch-second': second, 'branch-branch': branch } = targets

    expect(branch.y, '并行分支 is in the row below').toBeGreaterThan(first.y)
    expect(branch.x, 'nothing in its own row pushes it right').toBe(first.x)
    expect(second.x).toBeGreaterThan(branch.x)
    expect(errors).toEqual([])
  })

  test('a branch that waits on the last step of a long row keeps its edge between the rows', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // Row 1: 第一步 → 第二步 → 第三步 → 第四步 → 第五步. Row 2: 末尾分支 (waits for 第四步).
    await seed(request, [
      create('deep-goal', '长行验收目标'),
      create('deep-1', '第一步', 'deep-goal'),
      create('deep-2', '第二步', 'deep-goal'),
      create('deep-3', '第三步', 'deep-goal'),
      create('deep-4', '第四步', 'deep-goal'),
      create('deep-5', '第五步', 'deep-goal'),
      create('deep-branch', '末尾分支', 'deep-goal'),
      sequence('deep-1', 'deep-2'),
      sequence('deep-2', 'deep-3'),
      sequence('deep-3', 'deep-4'),
      sequence('deep-4', 'deep-5'),
      sequence('deep-4', 'deep-branch'),
    ])
    const current = await snapshot(request)
    const edge = current.dependencies.find((dependency) =>
      dependency.predecessorId === 'deep-4' && dependency.successorId === 'deep-branch')
    expect(edge, '第四步 → 末尾分支 exists').toBeTruthy()

    await openGraph(page)
    await graphShot(page, testInfo, 'graph-row-deep-branch.png')
    const targets = await graphTargets(page)
    const first = targets['deep-1']
    const fourth = targets['deep-4']
    const branch = targets['deep-branch']

    expect(branch.x, 'the long row above does not indent it').toBe(first.x)
    expect(branch.y).toBeGreaterThan(fourth.y + fourth.height)
    // The long edge back to the left runs in the corridor between the two rows,
    // never through a node of either row.
    const ys = await page.locator(`[data-edge-id="${edge!.id}"]`).evaluate((element) =>
      (element.getAttribute('d') ?? '').trim().split(/[\s,]+/).map(Number)
        .filter((value) => Number.isFinite(value)).filter((_, index) => index % 2 === 1))
    expect(ys.length).toBeGreaterThan(0)
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(fourth.y + fourth.height - 0.5)
      expect(y).toBeLessThanOrEqual(branch.y + 0.5)
    }
    expect(errors).toEqual([])
  })
})
