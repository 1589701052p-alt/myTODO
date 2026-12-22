import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 依赖图隐藏已完成节点在真实应用 + 真实 SQLite 一次性库上的自验。
// 设计：docs/superpowers/specs/2026-12-15-graph-hide-completed-design.md

const TITLES = {
  goal: '隐藏示例目标', a: '步骤 A', b: '步骤 B', c: '步骤 C',
  box: '已完成父框', boxDone: '框内已完成步骤', boxOpen: '框内未完成步骤',
} as const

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

/** goal → a（已完成）、b（进行中）、c（已完成）。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal, nextAction: `推进${TITLES.goal}` } },
    ...(['a', 'b', 'c'] as const).map((id) => ({
      type: 'task.create' as const,
      input: { id, title: TITLES[id], parentId: 'goal', nextAction: `推进${TITLES[id]}` },
    })),
    ...(['a', 'c'] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
    { type: 'task.complete', taskId: 'a' },
    { type: 'task.complete', taskId: 'c' },
  ], '依赖图隐藏种子')
}

/** box（已完成）→ box-done（已完成）、box-open（已重开，进行中）。 */
async function seedBox(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'box', title: TITLES.box, nextAction: `推进${TITLES.box}` } },
    { type: 'task.create', input: { id: 'box-done', title: TITLES.boxDone, parentId: 'box', nextAction: `推进${TITLES.boxDone}` } },
    { type: 'task.create', input: { id: 'box-open', title: TITLES.boxOpen, parentId: 'box', nextAction: `推进${TITLES.boxOpen}` } },
    ...(['box', 'box-done', 'box-open'] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
    { type: 'task.complete', taskId: 'box-done' },
    { type: 'task.complete', taskId: 'box-open' },
  ], '依赖图隐藏父框种子')
  // The parent reaches 待验收 on its own once both steps are done.
  await apiCommand(request, [{ type: 'task.complete', taskId: 'box' }], '完成父框')
  await apiCommand(request, [{ type: 'task.reopen', taskId: 'box-open' }], '重开框内步骤')
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

function node(page: Page, id: string) {
  return page.locator(`[data-graph-target="${id}"]`)
}

function hideButton(page: Page, id: string) {
  return page.locator(`[data-graph-hide="${id}"]`)
}

/** The one toolbar control: a real switch. */
function masterSwitch(page: Page) {
  return page.getByRole('switch', { name: '隐藏已完成' })
}

/** The restore control of an individually hidden task: on its own list row. */
function rowUnhide(page: Page, title: string) {
  return page.getByRole('button', { name: `在依赖图里显示：${title}` })
}

async function openWorkspace(page: Page, readyId = 'goal'): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(row(page, readyId)).toBeVisible()
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator('.workspace-view-layout').screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test.describe('dependency graph hides completed nodes', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[graph-hide] hiding a completed node removes it from the graph only', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await expect(node(page, 'a')).toBeVisible()
    await expect(masterSwitch(page)).toHaveAttribute('aria-checked', 'false')
    await expect(page.locator('.dependency-graph-help')).toHaveCount(0)
    await expect(rowUnhide(page, TITLES.a)).toHaveCount(0)

    await hideButton(page, 'a').click()

    await expect(node(page, 'a')).toHaveCount(0)
    await expect(node(page, 'b')).toBeVisible()
    await expect(node(page, 'c')).toBeVisible()
    await expect(row(page, 'a')).toBeVisible()
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
    // The way back sits on the task's own list row, not above the graph.
    await expect(rowUnhide(page, TITLES.a)).toBeVisible()
    await expect(page.getByText(/已单独隐藏/)).toHaveCount(0)
    await shot(page, testInfo, 'graph-hide-1-node-hidden.png')

    await page.reload()
    await expect(row(page, 'goal')).toBeVisible()
    await expect(node(page, 'a')).toHaveCount(0)
    await expect(node(page, 'c')).toBeVisible()
    await expect(rowUnhide(page, TITLES.a)).toBeVisible()
    expect(errors).toEqual([])
  })

  test('[graph-hide] the master switch hides every completed node and keeps the hidden one', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await hideButton(page, 'a').click()
    await expect(node(page, 'a')).toHaveCount(0)

    await masterSwitch(page).click()
    await expect(masterSwitch(page)).toHaveAttribute('aria-checked', 'true')
    await expect(node(page, 'c')).toHaveCount(0)
    await expect(node(page, 'b')).toBeVisible()
    await expect(node(page, 'goal')).toBeVisible()
    await expect(rowUnhide(page, TITLES.a)).toBeVisible()
    await shot(page, testInfo, 'graph-hide-2-master-on.png')

    await masterSwitch(page).click()
    await expect(masterSwitch(page)).toHaveAttribute('aria-checked', 'false')
    await expect(node(page, 'c')).toBeVisible()
    await expect(node(page, 'a')).toHaveCount(0)
    await expect(rowUnhide(page, TITLES.a)).toBeVisible()

    await page.reload()
    await expect(row(page, 'goal')).toBeVisible()
    await expect(node(page, 'c')).toBeVisible()
    await expect(node(page, 'a')).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('[graph-hide] the list row restores an individually hidden node', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await hideButton(page, 'a').click()
    await expect(node(page, 'a')).toHaveCount(0)

    await rowUnhide(page, TITLES.a).click()

    await expect(node(page, 'a')).toBeVisible()
    await expect(rowUnhide(page, TITLES.a)).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
    await shot(page, testInfo, 'graph-hide-3-row-restored.png')
    expect(errors).toEqual([])
  })

  test('[graph-hide] reopening a hidden task brings its node back', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await hideButton(page, 'a').click()
    await expect(node(page, 'a')).toHaveCount(0)

    await apiCommand(request, [{ type: 'task.reopen', taskId: 'a' }], '重开步骤 A')
    await page.reload()

    await expect(row(page, 'a')).toBeVisible()
    await expect(node(page, 'a')).toBeVisible()
    await expect(rowUnhide(page, TITLES.a)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('[graph-hide] hiding a completed parent hides its completed steps but keeps unfinished ones', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seedBox(request)
    await openWorkspace(page, 'box')
    await expect(node(page, 'box')).toBeVisible()
    await expect(node(page, 'box-done')).toBeVisible()
    await expect(node(page, 'box-open')).toBeVisible()

    await hideButton(page, 'box').click()

    await expect(node(page, 'box')).toHaveCount(0)
    await expect(node(page, 'box-done')).toHaveCount(0)
    await expect(node(page, 'box-open')).toBeVisible()
    await expect(row(page, 'box')).toBeVisible()
    await expect(row(page, 'box-open')).toBeVisible()
    // The steps come back with their box, so only the box's row offers the way back.
    await expect(rowUnhide(page, TITLES.box)).toBeVisible()
    await expect(rowUnhide(page, TITLES.boxDone)).toHaveCount(0)
    await shot(page, testInfo, 'graph-hide-4-parent-hidden.png')

    await rowUnhide(page, TITLES.box).click()
    await expect(node(page, 'box')).toBeVisible()
    await expect(node(page, 'box-done')).toBeVisible()
    await expect(rowUnhide(page, TITLES.box)).toHaveCount(0)
    expect(errors).toEqual([])
  })

  test('[graph-hide] a task created later in the same session can be hidden once it is completed', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    /** Creates a parent (optionally with one step) through the real dialog; returns the ids. */
    const create = async (title: string, stepTitle?: string) => {
      await page.getByRole('button', { name: /^新建任务$/ }).click()
      await chooseCreateTemplate(page, '简单流程')
      const dialog = page.locator('.guided-create-dialog')
      await dialog.getByLabel('要做什么？').fill(title)
      if (stepTitle) {
        await dialog.getByRole('button', { name: '拆解这个任务' }).click()
        await dialog.getByLabel('第 1 步内容').fill(stepTitle)
      }
      const created = page.waitForResponse((response) =>
        response.url().endsWith('/api/commands')
        && response.request().method() === 'POST'
        && response.ok())
      await dialog.getByRole('button', { name: '创建并查看' }).click()
      await created
      await expect(page.getByRole('complementary', { name: `任务检查器：${title}` })).toBeVisible()
      const now = await snapshot(request)
      const root = now.tasks.find((task) => task.title === title)
      if (!root) throw new Error(`Missing created task: ${title}`)
      const children = now.tasks.filter((task) => task.parentId === root.id).map((task) => task.id)
      await page.getByRole('button', { name: '关闭任务检查器' }).click()
      return { root: root.id, children }
    }

    await create('第一次创建')
    const second = await create('第二次创建', '第二次的步骤')

    // The second task and its step are completed.
    for (const id of [...second.children, second.root]) {
      await apiCommand(request, [
        { type: 'task.stage.change', taskId: id, stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
        { type: 'task.complete', taskId: id },
      ], '完成第二次创建的任务')
    }
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(row(page, second.root).locator('.concise-lifecycle-pill')).toHaveText('已完成')
    await expect(hideButton(page, second.root)).toBeVisible()

    // Its own 隐 button hides it, and keeps it hidden (settled, not just for a frame).
    await hideButton(page, second.root).click()
    await page.waitForTimeout(700)
    await expect(node(page, second.root)).toHaveCount(0)
    await expect(rowUnhide(page, '第二次创建')).toBeVisible()

    // The master switch stays on and hides it too.
    await masterSwitch(page).click()
    await page.waitForTimeout(700)
    await expect(masterSwitch(page)).toHaveAttribute('aria-checked', 'true')
    await expect(node(page, second.root)).toHaveCount(0)
    await expect(node(page, second.children[0])).toHaveCount(0)

    // The second creation was revealed in the graph just like the first.
    await expect(page.locator('svg.dependency-graph-canvas')).toHaveAttribute('data-revealed-task', second.root)
    expect(errors).toEqual([])
  })
})
