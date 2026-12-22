import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Locator, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 撤销提示悬浮：出现和消失都不移动任何其它内容，只有自己的按钮能点。
// 设计：docs/superpowers/specs/2026-12-22-blur-exit-floating-undo-design.md

const TITLES = { goal: '悬浮目标', a: '步骤甲', b: '步骤乙' } as const
const mockupDir = resolve('.superpowers/mockups')

interface Box { x: number; y: number; width: number; height: number }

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

async function box(locator: Locator): Promise<Box> {
  const value = await locator.boundingBox()
  if (!value) throw new Error(`Missing box: ${locator}`)
  return value
}

function overlaps(left: Box, right: Box): boolean {
  return left.x < right.x + right.width && right.x < left.x + left.width
    && left.y < right.y + right.height && right.y < left.y + left.height
}

function sameTop(left: Box, right: Box): boolean {
  return Math.abs(left.y - right.y) <= 0.5
}

/** An element's top in page coordinates: a page scrolled to reach a button does not count as a move. */
async function pageTop(locator: Locator): Promise<number> {
  return locator.evaluate((element) => element.getBoundingClientRect().top + window.scrollY)
}

function samePageTop(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.5
}

async function positionOf(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).position)
}

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(mockupDir, name)
  await page.screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

/** goal → a、b 两个子任务。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal } },
    { type: 'task.create', input: { id: 'a', title: TITLES.a, parentId: 'goal' } },
    { type: 'task.create', input: { id: 'b', title: TITLES.b, parentId: 'goal' } },
  ], '悬浮种子')
}

async function openWorkspace(page: Page, firstRowId = 'goal'): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(row(page, firstRowId)).toBeVisible()
}

test.describe('undo notices float', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[undo-float] 卡片撤销条：出现前后进度行位置不变，不遮任何控件', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    const card = page.locator('.task-card')
    await row(page, 'a').locator('.concise-title').click()
    await expect(card).toBeVisible()
    const progressRow = card.locator('.task-card-progress')
    const strip = card.locator('.task-card-undo-strip')
    const before = await box(progressRow)

    await card.getByRole('button', { name: '添加进度' }).click()
    await card.getByLabel('进度当前值').fill('3')
    const saved = commandResponse(page)
    await card.getByLabel('进度总数').fill('5')
    await saved
    await card.getByLabel('进度总数').press('Enter')
    await expect(card.getByRole('button', { name: '进度 3/5' })).toBeVisible()
    await expect(strip).toBeVisible()

    // Showing the strip moves nothing.
    expect(sameTop(await box(progressRow), before)).toBe(true)
    expect(await positionOf(card.locator('.task-card-undo-float'))).toBe('absolute')
    expect(await card.locator('.task-card-undo-float').evaluate((element) =>
      (element as HTMLElement).offsetParent === element.closest('.task-inspector'))).toBe(true)

    // It covers none of the card's own controls.
    const stripBox = await box(strip)
    for (const target of [
      card.locator('.task-card-title'),
      card.locator('.task-card-status-pill'),
      card.getByRole('button', { name: '关闭任务检查器' }),
      progressRow,
    ]) {
      expect(overlaps(stripBox, await box(target)), `strip overlaps ${target}`).toBe(false)
    }

    // Only its button takes clicks: a press on the label goes through to the card.
    const labelBox = await box(strip.locator('.task-card-undo-label'))
    const hitsStrip = await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('.task-card-undo-strip') !== null,
    { x: labelBox.x + labelBox.width / 2, y: labelBox.y + labelBox.height / 2 })
    expect(hitsStrip).toBe(false)
    await shot(page, testInfo, 'undo-float-card-strip.png')

    // The button itself works, and the result notice floats too.
    const undone = commandResponse(page)
    await strip.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ }).click()
    await undone
    await expect(card.getByRole('button', { name: '添加进度' })).toBeVisible()
    const notice = card.locator('.task-card-undo-notice')
    await expect(notice).toBeVisible()
    expect(sameTop(await box(progressRow), before)).toBe(true)
    expect(await notice.evaluate((element) => element.closest('.task-card-undo-float') !== null)).toBe(true)
    await shot(page, testInfo, 'undo-float-card-notice.png')

    // A scrolled, overflowing card: the strip scrolls away with the header, so it can
    // never sit over the content the user is working on.
    await card.getByRole('button', { name: '添加进度' }).click()
    await card.getByLabel('进度当前值').fill('2')
    const savedAgain = commandResponse(page)
    await card.getByLabel('进度总数').fill('4')
    await savedAgain
    await card.getByLabel('进度总数').press('Enter')
    await expect(strip).toBeVisible()
    await openCardSection(page, 'steps')
    await page.setViewportSize({ width: 1440, height: 620 })
    const scrolled = await card.evaluate((element) => { element.scrollTop = 200; return element.scrollTop })
    expect(scrolled).toBeGreaterThan(0)
    const cardBox = await box(card)
    const scrolledBox = await box(strip)
    expect(scrolledBox.y + scrolledBox.height).toBeLessThanOrEqual(cardBox.y + 1)
    await page.setViewportSize({ width: 1440, height: 900 })
    // Back at the top of the card: the row is where it was before the strip appeared.
    await card.evaluate((element) => { element.scrollTop = 0 })
    expect(sameTop(await box(progressRow), before)).toBe(true)

    // The longest strip (a multi-operation step), with no notice beside it, still clears
    // the status pill and ✕. A reload drops the earlier notice; the card reopens on its own.
    await page.reload()
    await expect(row(page, 'goal')).toBeVisible()
    if (await card.count() === 0) await row(page, 'a').locator('.concise-title').click()
    await expect(card).toBeVisible()
    await expect(card.locator('.task-card-undo-notice')).toHaveCount(0)
    await apiCommand(request, [
      { type: 'task.update', taskId: 'a', patch: { nextAction: '第一步' } },
      { type: 'task.update', taskId: 'a', patch: { nextAction: '第二步' } },
      { type: 'task.update', taskId: 'a', patch: { nextAction: '第三步' } },
      { type: 'task.update', taskId: 'a', patch: { nextAction: '第四步' } },
    ], '批量写入下一步')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(strip).toContainText('含 4 条操作')
    const longBox = await box(strip)
    for (const target of [
      card.locator('.task-card-status-pill'),
      card.getByRole('button', { name: '关闭任务检查器' }),
      progressRow,
    ]) {
      expect(overlaps(longBox, await box(target)), `long strip overlaps ${target}`).toBe(false)
    }
    expect(sameTop(await box(progressRow), before)).toBe(true)
    await shot(page, testInfo, 'undo-float-card-strip-long.png')

    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 2, progressTotal: 4 })
    expect(errors).toEqual([])
  })

  test('[undo-float] 撤销条与撤销结果提示同时出现：都在头部那一行，不遮标题', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    // A first line long enough to reach the right side of the card, under the floating notices.
    const longTitle = '步骤甲：把这一行标题写得足够长，好让它的第一行一直延伸到卡片右侧'
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'goal', title: TITLES.goal } },
      { type: 'task.create', input: { id: 'a', title: longTitle, parentId: 'goal' } },
    ], '悬浮种子')
    await openWorkspace(page)
    const card = page.locator('.task-card')
    await row(page, 'a').locator('.concise-title').click()
    await expect(card).toBeVisible()
    const title = card.locator('.task-card-title')
    const float = card.locator('.task-card-undo-float')
    const strip = card.locator('.task-card-undo-strip')
    const notice = card.locator('.task-card-undo-notice')
    const editProgress = async (current: string, total: string) => {
      await card.getByRole('button', { name: /添加进度|进度 / }).click()
      await card.getByLabel('进度当前值').fill(current)
      const saved = commandResponse(page)
      await card.getByLabel('进度总数').fill(total)
      await saved
      await card.getByLabel('进度总数').press('Enter')
    }
    const clearOfTitle = async (label: string) => {
      const titleBox = await box(title)
      const floatBox = await box(float)
      expect(floatBox.y + floatBox.height, `${label}: the layer reaches the title`).toBeLessThanOrEqual(titleBox.y + 0.5)
      for (const part of [strip, notice]) {
        if (await part.count() === 0) continue
        expect(overlaps(await box(part), titleBox), `${label}: overlaps the title`).toBe(false)
      }
    }

    await editProgress('3', '5')
    await expect(strip).toBeVisible()
    await clearOfTitle('strip alone')

    const undone = commandResponse(page)
    await strip.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ }).click()
    await undone
    await expect(notice).toBeVisible()
    await expect(strip).toHaveCount(0)
    await clearOfTitle('notice alone')
    await shot(page, testInfo, 'undo-float-card-notice-alone.png')

    // A new change while the notice is still up: both share the header's top row.
    await editProgress('2', '4')
    await expect(strip).toBeVisible()
    await expect(notice).toBeVisible()
    await clearOfTitle('strip and notice together')
    await shot(page, testInfo, 'undo-float-card-strip-and-notice.png')

    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 2, progressTotal: 4 })
    expect(errors).toEqual([])
  })

  test('[undo-float] 卡片关闭后的撤销提示：浮在窗口底部，列表不动', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    const firstRow = page.locator('.concise-row').first()
    const before = await pageTop(firstRow)

    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('3')
    const saved = commandResponse(page)
    await page.getByLabel('进度总数').fill('5')
    await saved
    await page.keyboard.press('Enter')
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('3/5')
    await expect(row(page, 'a').locator('.concise-progress')).toBeFocused()
    const undone = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undone

    const toast = page.locator('.undo-feedback')
    await expect(toast).toBeVisible()
    expect(samePageTop(await pageTop(firstRow), before)).toBe(true)
    expect(await positionOf(toast)).toBe('fixed')
    const toastBox = await box(toast)
    const viewport = page.viewportSize()!
    expect(toastBox.y).toBeGreaterThan(viewport.height / 2)
    expect(toastBox.y + toastBox.height).toBeLessThanOrEqual(viewport.height)
    await shot(page, testInfo, 'undo-float-workspace-toast.png')

    await toast.getByRole('button', { name: '关闭撤销提示' }).click()
    await expect(toast).toHaveCount(0)
    expect(samePageTop(await pageTop(firstRow), before)).toBe(true)
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: null, progressTotal: null })
    expect(errors).toEqual([])
  })

  test('[undo-float] 修改历史的撤销失败提示：浮在窗口底部，列表不动', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'h', title: '历史任务' } },
    ], '建任务')
    await apiCommand(request, [
      { type: 'task.stage.change', taskId: 'h', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
    ], '人工推进阶段')
    await apiCommand(request, [
      { type: 'task.update', taskId: 'h', patch: { nextAction: '冲突后的下一行动' } },
    ], '制造撤销冲突')
    await openWorkspace(page, 'h')
    await page.getByRole('button', { name: '修改历史' }).click()
    const firstEntry = page.locator('.history-list > li').first()
    await expect(firstEntry).toBeVisible()
    const before = await pageTop(firstEntry)

    // The task changed after that step, so undoing it is refused.
    const refused = page.waitForResponse((response) =>
      response.url().endsWith('/api/commands')
      && response.request().method() === 'POST'
      && response.status() === 409)
    await page.locator('.history-list > li', { hasText: '人工推进阶段' })
      .getByRole('button', { name: '撤销此变更' }).click()
    await refused

    const toast = page.locator('.history-undo-error')
    await expect(toast).toBeVisible()
    expect(samePageTop(await pageTop(firstEntry), before)).toBe(true)
    expect(await positionOf(toast)).toBe('fixed')
    await shot(page, testInfo, 'undo-float-history-toast.png')

    await toast.getByRole('button', { name: '关闭' }).click()
    await expect(toast).toHaveCount(0)
    expect(samePageTop(await pageTop(firstEntry), before)).toBe(true)
    expect(taskById(await snapshot(request), 'h')).toMatchObject({ stageId: 'acceptance' })
    expect(errors).toEqual([])
  })
})
