import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * 全站自动保存与可持久撤销的真实旅程（真实 SQLite + 系统 Chrome）：
 * 逐字输入即存、没有保存键、关卡片 / 刷新都不丢、刷新后 Ctrl+Z / Ctrl+Y 仍然有效。
 * 设计：docs/superpowers/specs/2026-12-18-autosave-undo-progress-design.md（A 节）。
 */

const TITLES = { goal: '逐字保存示例目标', child: '逐字保存示例子任务' } as const
const TYPED = { first: '改名', rest: '后的目标' } as const
const RENAMED = `${TYPED.first}${TYPED.rest}`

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

function taskById(current: WorkspaceSnapshot, id: string): Task {
  const task = current.tasks.find((candidate) => candidate.id === id)
  if (!task) throw new Error(`Missing real SQLite task: ${id}`)
  return task
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

function card(page: Page) {
  return page.locator('.task-card')
}

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.screenshot({ path })
  mkdirSync(mockupDir, { recursive: true })
  copyFileSync(path, resolve(mockupDir, name))
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

async function closeCard(page: Page): Promise<void> {
  if (await card(page).count() > 0) {
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
  }
  await expect(card(page)).toHaveCount(0)
}

async function openCard(page: Page, id: string): Promise<void> {
  await closeCard(page)
  await row(page, id).locator('.concise-title').click()
  await expect(card(page)).toBeVisible()
}

/** Ctrl+Z / Ctrl+Y act only outside editable controls, and only once the persistent stack has loaded. */
async function pressAppShortcut(page: Page, key: 'Control+z' | 'Control+y'): Promise<void> {
  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '任务工作台' }).focus()
  const saved = commandResponse(page)
  await page.keyboard.press(key)
  await saved
}

/** goal + one child, both without progress. */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal } },
    { type: 'task.create', input: { id: 'child', title: TITLES.child, parentId: 'goal' } },
  ], '自动保存种子')
}

test.describe('autosave everywhere and persistent undo', () => {
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[autosave] 逐字输入即存 → 无保存键 → 刷新仍在 → Ctrl+Z / Ctrl+Y → 刷新后仍可撤销', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    const dialogs: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('dialog', async (prompt) => { dialogs.push(prompt.message()); await prompt.dismiss() })
    await seed(request)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(row(page, 'goal')).toBeVisible()

    // 1. 标题逐字输入：没有保存键，每个字都落库，清单行同步更新。
    await openCard(page, 'goal')
    await page.locator('.task-card-hero .task-card-title').click()
    const title = page.getByLabel('卡片标题')
    await expect(title).toBeVisible()
    await expect(page.getByRole('button', { name: '保存标题' })).toHaveCount(0)
    await title.selectText()
    await title.pressSequentially(TYPED.first)
    // Halfway through the title the list row already shows the typed characters.
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(TYPED.first)
    await title.pressSequentially(TYPED.rest)
    await expect.poll(async () => taskById(await snapshot(request), 'goal').title).toBe(RENAMED)
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(RENAMED)
    await shot(page, testInfo, 'autosave-1-title-typed.png')
    await closeCard(page)

    let undoStateLoaded = page.waitForResponse((response) =>
      response.url().endsWith('/api/undo-state') && response.ok())
    await page.reload()
    await undoStateLoaded
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(RENAMED)

    // 2. 焦点在输入框之外：Ctrl+Z 回到输入前，Ctrl+Y 又回来；刷新后再 Ctrl+Z 仍然撤销成功。
    await pressAppShortcut(page, 'Control+z')
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(TITLES.goal)
    await expect.poll(async () => taskById(await snapshot(request), 'goal').title).toBe(TITLES.goal)
    await pressAppShortcut(page, 'Control+y')
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(RENAMED)
    await expect.poll(async () => taskById(await snapshot(request), 'goal').title).toBe(RENAMED)

    undoStateLoaded = page.waitForResponse((response) =>
      response.url().endsWith('/api/undo-state') && response.ok())
    await page.reload()
    await undoStateLoaded
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(RENAMED)
    await pressAppShortcut(page, 'Control+z')
    await expect(row(page, 'goal').locator('.concise-title')).toContainText(TITLES.goal)
    await expect.poll(async () => taskById(await snapshot(request), 'goal').title).toBe(TITLES.goal)

    // 3. 完整编辑器：改优先级、计划开始，没有保存键；关闭后刷新，值已保存。
    await openCard(page, 'child')
    await openCardAction(page, '打开完整编辑器')
    const editor = page.getByRole('region', { name: `编辑任务：${TITLES.child}` })
    await expect(editor).toBeVisible()
    await expect(editor.getByRole('button', { name: '保存修改' })).toHaveCount(0)
    await editor.getByLabel('优先级').selectOption('urgent')
    await editor.getByLabel('计划开始', { exact: true }).fill('2026-12-20')
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'child')
      return `${task.priority}|${task.plannedStart}`
    }).toBe('urgent|2026-12-20')
    await editor.getByRole('button', { name: '关闭编辑器' }).click()
    await expect(editor).toHaveCount(0)
    await closeCard(page)

    await page.reload()
    await openCard(page, 'child')
    await openCardAction(page, '打开完整编辑器')
    const reopened = page.getByRole('region', { name: `编辑任务：${TITLES.child}` })
    await expect(reopened.getByLabel('优先级')).toHaveValue('urgent')
    await expect(reopened.getByLabel('计划开始', { exact: true })).toHaveValue('2026-12-20')
    await reopened.getByRole('button', { name: '关闭编辑器' }).click()
    await closeCard(page)

    // 4. 清单行进度：只填分子 → 无进度条；填上分母 → 0/N；分子大于分母 → 满格。
    const slot = row(page, 'child').locator('.concise-progress')
    await slot.click()
    await page.getByLabel('进度当前值').fill('2')
    await page.keyboard.press('Escape')
    await expect(row(page, 'child').locator('.concise-progress-bar')).toHaveCount(0)
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'child')
      return `${task.progressCurrent}|${task.progressTotal}`
    }).toBe('2|null')

    await slot.click()
    await page.getByLabel('进度当前值').fill('')
    await page.getByLabel('进度总数').fill('5')
    await page.keyboard.press('Escape')
    await expect(row(page, 'child').locator('.concise-progress-text')).toHaveText('0/5')
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'child')
      return `${task.progressCurrent}|${task.progressTotal}`
    }).toBe('0|5')

    await slot.click()
    await page.getByLabel('进度当前值').fill('7')
    await page.keyboard.press('Escape')
    await expect(row(page, 'child').locator('.concise-progress-text')).toHaveText('7/5')
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'child')
      return `${task.progressCurrent}|${task.progressTotal}`
    }).toBe('7|5')
    expect(await row(page, 'child').locator('.concise-progress-fill').evaluate((element: HTMLElement) => element.style.width)).toBe('100%')
    await shot(page, testInfo, 'autosave-2-progress-full.png')

    // 5. 等待与阻塞：填等待谁立即保存；关卡片再打开还在；解除等待后清空。
    await openCard(page, 'child')
    await openCardSection(page, 'waiting')
    await page.getByLabel('等待谁（人名）').fill('王检视')
    await expect.poll(async () => taskById(await snapshot(request), 'child').waitingFor?.person ?? null).toBe('王检视')
    await closeCard(page)
    await openCard(page, 'child')
    await openCardSection(page, 'waiting')
    await expect(page.getByLabel('等待谁（人名）')).toHaveValue('王检视')
    await page.getByRole('button', { name: '解除等待' }).click()
    await expect(page.getByLabel('等待谁（人名）')).toHaveValue('')
    await expect.poll(async () => taskById(await snapshot(request), 'child').waitingFor).toBeNull()

    // 6. 全程没有页面错误，也没有任何「要不要保存」的确认框。
    expect(dialogs).toEqual([])
    expect(errors).toEqual([])
  })

  test('[autosave] 响应还在途时关掉页面：排队的编辑仍然落库', async ({ page, request }) => {
    test.setTimeout(90_000)
    await seed(request)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(row(page, 'goal')).toBeVisible()
    await openCard(page, 'child')
    await openCardAction(page, '打开完整编辑器')
    const editor = page.getByRole('region', { name: `编辑任务：${TITLES.child}` })
    await expect(editor).toBeVisible()

    // A route that never matches keeps interception on: removing the last route
    // would release the request that is being held.
    await page.route('**/api/__hold__', (route) => route.abort())
    // The first save reaches the server, but its answer is held back: the page
    // still waits for it while the next edit queues up behind it.
    let held = false
    await page.route('**/api/commands', async (route) => {
      if (held || route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      held = true
      const response = await route.fetch()
      // Everything after it, the last-chance batch included, goes straight to the server.
      await page.unroute('**/api/commands')
      await new Promise((resolve) => { setTimeout(resolve, 8_000) })
      await route.fulfill({ response }).catch(() => {})
    })
    const before = (await snapshot(request)).revision
    await editor.getByLabel('优先级').selectOption('urgent')
    await expect.poll(async () => taskById(await snapshot(request), 'child').priority).toBe('urgent')
    await editor.getByLabel('计划开始', { exact: true }).fill('2026-12-20')

    // The refresh a window focus triggers (the 3 s poll does the same) shows the
    // page the saved revision; the answer to the first save is still held.
    const undoStateRefreshed = page.waitForResponse((response) =>
      response.url().endsWith('/api/undo-state') && response.ok())
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    await undoStateRefreshed

    await page.close()

    await expect.poll(
      async () => taskById(await snapshot(request), 'child').plannedStart,
      { timeout: 15_000 },
    ).toBe('2026-12-20')
  })

  test('[autosave] 被服务器拒绝的修改标「未保存」并提示，后面的编辑照常保存', async ({ page, request }, testInfo) => {
    test.setTimeout(90_000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(row(page, 'goal')).toBeVisible()
    await openCard(page, 'child')
    await openCardAction(page, '打开完整编辑器')
    const editor = page.getByRole('region', { name: `编辑任务：${TITLES.child}` })
    await expect(editor).toBeVisible()

    // The server refuses exactly one save, the way it refuses a planned start after the planned end.
    let refused = false
    await page.route('**/api/commands', async (route) => {
      if (refused || route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      refused = true
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'plannedStart must be on or before plannedEnd' }),
      })
    })

    // A label wrapping a <select> reads with its options' text: match by substring.
    const priorityField = editor.locator('.editor-field', { has: page.getByLabel('优先级') })
    await editor.getByLabel('优先级').selectOption('urgent')
    await expect(priorityField.getByRole('status')).toHaveText('未保存')
    await expect(page.locator('.inspector-command-error')).toContainText('服务器未接受这次修改')
    await shot(page, testInfo, 'autosave-3-refused.png')

    // The refused edit is not sent again and holds nothing back: the next field saves at once.
    await editor.getByLabel('计划开始', { exact: true }).fill('2026-12-20')
    await expect.poll(
      async () => taskById(await snapshot(request), 'child').plannedStart,
      { timeout: 8_000 },
    ).toBe('2026-12-20')

    // A value the server takes clears both the mark and the notice.
    await editor.getByLabel('优先级').selectOption('high')
    await expect.poll(async () => taskById(await snapshot(request), 'child').priority).toBe('high')
    await expect(priorityField.getByRole('status')).toHaveCount(0)
    await expect(page.locator('.inspector-command-error')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
