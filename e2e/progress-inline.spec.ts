import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 用户自己填的进度：清单行状态词 → 就地填 3/5 → 进度条 → 刷新仍在 → 撤销 → 回到状态词。
// 设计：docs/superpowers/specs/2026-12-17-progress-dates-gantt-levels-design.md

const TITLES = {
  goal: '进度示例目标', a: '步骤甲', b: '步骤乙', c: '步骤丙', d: '步骤丁',
} as const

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

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator('.workspace-view-layout').screenshot({ path })
  mkdirSync(mockupDir, { recursive: true })
  copyFileSync(path, resolve(mockupDir, name))
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

/** goal (2/4) → a（可推进）、b（被 a 阻塞）、c（等待王检视）、d（已完成）。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal, progressCurrent: 2, progressTotal: 4 } },
    { type: 'task.create', input: { id: 'a', title: TITLES.a, parentId: 'goal' } },
    { type: 'task.create', input: { id: 'b', title: TITLES.b, parentId: 'goal' } },
    {
      type: 'task.create',
      input: {
        id: 'c', title: TITLES.c, parentId: 'goal',
        waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' },
      },
    },
    { type: 'task.create', input: { id: 'd', title: TITLES.d, parentId: 'goal' } },
    { type: 'dependency.add', predecessorId: 'a', successorId: 'b', source: 'human-report' },
    { type: 'task.stage.change', taskId: 'd', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: 'd' },
  ], '进度种子')
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

function node(page: Page, id: string) {
  return page.locator(`[data-graph-target="${id}"]`)
}

async function openWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(row(page, 'goal')).toBeVisible()
}

test.describe('user-entered progress on list rows and graph nodes', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[progress] 状态词 → 就地填 3/5 → 进度条 → 刷新仍在 → 撤销 → 回到状态词', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)

    // Status words stand in for progress the user has not entered.
    await expect(row(page, 'a').locator('.concise-progress-status')).toHaveText('进行中')
    await expect(row(page, 'b').locator('.concise-progress-status')).toHaveText('阻塞中')
    await expect(row(page, 'c').locator('.concise-progress-status')).toHaveText('等待中')
    // The status word reads as an empty slot to fill: a dashed pill that says so on hover.
    const wordStyle = await row(page, 'a').locator('.concise-progress-status').evaluate((el) => {
      const style = getComputedStyle(el)
      return { borderStyle: style.borderTopStyle, radius: style.borderTopLeftRadius }
    })
    expect(wordStyle).toMatchObject({ borderStyle: 'dashed' })
    await expect(row(page, 'a').locator('.concise-progress')).toHaveAttribute('title', '点击填写进度')
    await expect(row(page, 'd').locator('.concise-progress')).toHaveCount(0)
    await expect(row(page, 'd').locator('.concise-lifecycle-pill')).toHaveText('已完成')
    await expect(page.locator('.concise-row', { hasText: '下一行动' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /聚焦/ })).toHaveCount(0)
    await expect(page.getByText('当前聚焦')).toHaveCount(0)
    await expect(page.getByLabel('WIP 上限')).toHaveCount(0)

    // Type 3 / 5 in place: each edit is saved as it is made; Enter only closes the editor.
    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('3')
    const saved = commandResponse(page)
    await page.getByLabel('进度总数').fill('5')
    await saved
    await page.keyboard.press('Enter')
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('3/5')
    // The fraction sits inside a bar big enough to read at a glance.
    const barBox = await row(page, 'a').locator('.concise-progress-bar').boundingBox()
    const textBox = await row(page, 'a').locator('.concise-progress-text').boundingBox()
    expect(barBox!.width).toBeGreaterThanOrEqual(96)
    expect(barBox!.height).toBeGreaterThanOrEqual(16)
    expect(textBox!.x).toBeGreaterThanOrEqual(barBox!.x)
    expect(textBox!.x + textBox!.width).toBeLessThanOrEqual(barBox!.x + barBox!.width + 1)
    expect(textBox!.y).toBeGreaterThanOrEqual(barBox!.y)
    expect(textBox!.y + textBox!.height).toBeLessThanOrEqual(barBox!.y + barBox!.height + 1)
    await expect(page.getByLabel('进度当前值')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })
    await shot(page, testInfo, 'progress-1-row-bar.png')

    // Ctrl+Z undoes this session's change and brings the status word back.
    await expect(row(page, 'a').locator('.concise-progress')).toBeFocused()
    const undone = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undone
    await expect(row(page, 'a').locator('.concise-progress-status')).toHaveText('进行中')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: null, progressTotal: null })

    // Type it again; it survives a reload.
    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('3')
    const savedAgain = commandResponse(page)
    await page.getByLabel('进度总数').fill('5')
    await savedAgain
    await page.keyboard.press('Enter')
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('3/5')
    await page.reload()
    await expect(row(page, 'goal')).toBeVisible()
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('3/5')

    // The graph draws the bar (node and parent band) and none of the card's status words; a
    // completed task is labelled 已完成, not with the stage it was completed at.
    await expect(node(page, 'a').locator('.dependency-progress-fill')).toBeVisible()
    await expect(node(page, 'a').locator('.dependency-progress-text')).toHaveText('3/5')
    await expect(page.locator('[data-graph-band="goal"] .dependency-progress-text')).toHaveText('2/4')
    const targetTexts = await page.locator('[data-graph-target]').evaluateAll((targets) => targets
      .map((target) => `${target.textContent ?? ''} ${target.getAttribute('aria-label') ?? ''}`))
    expect(targetTexts.length).toBeGreaterThan(0)
    for (const text of targetTexts) {
      expect(text).not.toMatch(/可推进|已结束/)
    }
    // MIGRATED (2026-12-21): a blocked or waiting node carries the list's word; a ready one shows its stage.
    await expect(node(page, 'a').locator('.dependency-node-meta')).toHaveText('进行中')
    await expect(node(page, 'b').locator('.dependency-node-meta')).toHaveText('阻塞中')
    await expect(node(page, 'c').locator('.dependency-node-meta')).toHaveText('等待中')
    await expect(node(page, 'd').locator('.dependency-node-meta')).toHaveText('已完成')
    // The graph bar is a pill with the fraction inside it, and the keyboard hint is gone.
    const nodeTrack = await node(page, 'a').locator('.dependency-progress-track').boundingBox()
    const nodeText = await node(page, 'a').locator('.dependency-progress-text').boundingBox()
    expect(nodeTrack!.height).toBeGreaterThanOrEqual(14)
    expect(nodeText!.x).toBeGreaterThanOrEqual(nodeTrack!.x)
    expect(nodeText!.x + nodeText!.width).toBeLessThanOrEqual(nodeTrack!.x + nodeTrack!.width + 1)
    // The node's own outline colors must not paint over the pill.
    const pillColors = await node(page, 'a').evaluate((el) => {
      const read = (selector: string) => {
        const style = getComputedStyle(el.querySelector(selector)!)
        return { fill: style.fill, stroke: style.stroke }
      }
      return { track: read('.dependency-progress-track'), fill: read('.dependency-progress-fill') }
    })
    expect(pillColors.fill.fill).not.toBe(pillColors.track.fill)
    expect(pillColors.track.stroke).toBe('none')
    expect(pillColors.fill.stroke).toBe('none')
    // The pill keeps a visible outline, so a bar at zero is still a bar.
    const outlineStrokes = await node(page, 'a').locator('.dependency-progress-outline').evaluateAll((els) => els.map((el) => getComputedStyle(el).stroke))
    expect(outlineStrokes).toEqual(['rgb(138, 147, 160)'])
    await expect(row(page, 'goal').locator('.concise-progress-bar')).toHaveCSS('outline-color', 'rgb(138, 147, 160)')
    await expect(row(page, 'goal').locator('.concise-progress-bar')).toHaveCSS('outline-style', 'solid')
    const bandTrack = await page.locator('[data-graph-band="goal"] .dependency-progress-track').boundingBox()
    // The graph is fitted to its canvas, so the band pill measures a hair under its 14 units.
    expect(bandTrack!.height).toBeGreaterThanOrEqual(12)
    await expect(page.locator('.dependency-node-action')).toHaveCount(0)
    await expect(node(page, 'a')).not.toContainText('打开详情编辑器')

    // Escape only closes the editor: what was typed was already saved.
    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('4')
    const escaped = commandResponse(page)
    await page.getByLabel('进度总数').fill('6')
    await escaped
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('进度当前值')).toHaveCount(0)
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('4/6')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 4, progressTotal: 6 })

    // A current on its own shows no bar and is kept; filling in the total brings it back.
    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('7')
    const kept = commandResponse(page)
    await page.getByLabel('进度总数').fill('')
    await kept
    await page.keyboard.press('Enter')
    await expect(row(page, 'a').locator('.concise-progress-status')).toHaveText('进行中')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 7, progressTotal: null })

    await row(page, 'a').locator('.concise-progress').click()
    await expect(page.getByLabel('进度当前值')).toHaveValue('7')
    const filled = commandResponse(page)
    await page.getByLabel('进度总数').fill('6')
    await filled
    await page.keyboard.press('Enter')
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('7/6')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 7, progressTotal: 6 })

    // A total on its own shows zero.
    await row(page, 'b').locator('.concise-progress').click()
    const zeroed = commandResponse(page)
    await page.getByLabel('进度总数').fill('5')
    await zeroed
    await page.keyboard.press('Enter')
    await expect(row(page, 'b').locator('.concise-progress-text')).toHaveText('0/5')
    expect(taskById(await snapshot(request), 'b')).toMatchObject({ progressCurrent: 0, progressTotal: 5 })

    // Clearing both fields removes the progress.
    await row(page, 'a').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('')
    const cleared = commandResponse(page)
    await page.getByLabel('进度总数').fill('')
    await cleared
    await page.keyboard.press('Enter')
    await expect(row(page, 'a').locator('.concise-progress-status')).toHaveText('进行中')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: null, progressTotal: null })

    // The task card carries the same two fields.
    await row(page, 'a').locator('.concise-title').click()
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
    await openCardAction(page, '打开完整编辑器')
    const editor = page.getByRole('region', { name: `编辑任务：${TITLES.a}` })
    await expect(editor).toBeVisible()
    await editor.getByLabel('进度当前值').fill('1')
    const cardSaved = commandResponse(page)
    await editor.getByLabel('进度总数').fill('4')
    await cardSaved
    await expect(row(page, 'a').locator('.concise-progress-text')).toHaveText('1/4')
    await shot(page, testInfo, 'progress-2-card-saved.png')

    // Text a number input cannot parse is hinted, not saved as empty.
    await editor.getByLabel('进度当前值').pressSequentially('e')
    await expect(editor.getByRole('alert')).toContainText('请输入非负整数')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 1, progressTotal: 4 })
    expect(errors).toEqual([])
  })

  test('[card-progress] 卡片里添加进度 → 进度条 → 关卡片后仍在 → 修改 → Ctrl+Z', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    const card = page.locator('.task-card')
    const openCard = async () => {
      await row(page, 'a').locator('.concise-title').click()
      await expect(card).toBeVisible()
    }

    await openCard()
    await card.getByRole('button', { name: '添加进度' }).click()
    await card.getByLabel('进度当前值').fill('3')
    const saved = commandResponse(page)
    await card.getByLabel('进度总数').fill('5')
    await saved
    await card.getByLabel('进度总数').press('Enter')
    await expect(card.getByRole('button', { name: '进度 3/5' })).toBeVisible()
    await page.screenshot({ path: resolve(mockupDir, 'progress-3-card-bar.png') })
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(card).toHaveCount(0)
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'a')
      return `${task.progressCurrent}|${task.progressTotal}`
    }).toBe('3|5')

    await openCard()
    await card.getByRole('button', { name: '进度 3/5' }).click()
    const changed = commandResponse(page)
    await card.getByLabel('进度当前值').fill('4')
    await changed
    await card.getByLabel('进度当前值').press('Enter')
    await expect(card.getByRole('button', { name: '进度 4/5' })).toBeVisible()

    // Focus is on the slot (a button), so Ctrl+Z is the workbench's undo.
    await card.getByRole('button', { name: '进度 4/5' }).focus()
    const undone = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undone
    await expect(card.getByRole('button', { name: '进度 3/5' })).toBeVisible()
    expect(errors).toEqual([])
  })

  test('[progress] 卡片打开时 Esc 只关进度编辑；无法解析的输入不会清掉进度', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)

    // With the card open, Escape closes the innermost thing: the editor, not the card.
    await row(page, 'a').locator('.concise-title').click()
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
    // The card floats over the row's progress slot, so the editor is opened from the keyboard.
    await row(page, 'a').locator('.concise-progress').focus()
    await page.keyboard.press('Enter')
    await page.keyboard.type('4')
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('进度当前值')).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toBeVisible()
    await expect(row(page, 'a').locator('.concise-progress-status')).toHaveText('进行中')
    // A second Escape now closes the card. The typed current value was saved; with no total there is no bar.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)
    await expect.poll(async () => {
      const task = taskById(await snapshot(request), 'a')
      return `${task.progressCurrent}|${task.progressTotal}`
    }).toBe('4|null')

    // Text a number input cannot parse reads as empty there; Enter must report
    // the pair error instead of treating that as "clear the progress".
    await row(page, 'goal').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').pressSequentially('e')
    await page.getByLabel('进度总数').pressSequentially('e')
    for (const label of ['进度当前值', '进度总数']) {
      await expect.poll(() => page.getByLabel(label).evaluate((input: HTMLInputElement) => input.validity.badInput)).toBe(true)
    }
    // The hint shows while the unparsable text is there; Enter only closes the editor.
    await expect(row(page, 'goal').getByRole('alert')).toContainText('请输入非负整数')
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('进度当前值')).toHaveCount(0)
    await expect(row(page, 'goal').locator('.concise-progress-text')).toHaveText('2/4')
    expect(taskById(await snapshot(request), 'goal')).toMatchObject({ progressCurrent: 2, progressTotal: 4 })
    expect(errors).toEqual([])
  })
})
