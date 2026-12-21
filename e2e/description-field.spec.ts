import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Standing journey for 「描述显示原貌 + 就地编辑」: a real long multiline note
 * scrolls, its scrollbar is draggable, text is selectable without opening the
 * editor, a click puts the caret at the clicked character, Ctrl+Enter saves
 * without losing line breaks, a selected range is carried into the editor,
 * Escape discards, and a short multiline note renders byte-for-byte.
 */
const ids = { short: 'desc-field-short', long: 'desc-field-long' } as const
const titles = { short: '描述字段：短多行', long: '描述字段：长笔记' } as const
const shortDescription = '第一行：接口联调\n第二行：等检视意见\n\n第四行：回滚预案'
const longDescription = Array.from({ length: 40 }, (_, index) =>
  `第 ${index + 1} 行：任务细节与笔记 ${index + 1}`).join('\n')
const shotDir = resolve('.superpowers/sdd/2026-12-12-step-sequence-and-relation-adjust/shots')
const mockupDir = resolve('.superpowers/mockups')

// Playwright hides scrollbars by default; the standing journey drags a real thumb.
// The display's aria-label is longer than 任务描述, so editor locators must be exact.
test.use({
  timezoneId: 'UTC',
  actionTimeout: 15_000,
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
})

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

function taskById(current: WorkspaceSnapshot, id: string): Task {
  const task = current.tasks.find((candidate) => candidate.id === id)
  if (!task) throw new Error(`Missing real SQLite task: ${id}`)
  return task
}

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string): Promise<void> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

async function seedJourney(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    {
      type: 'task.create',
      input: { id: ids.short, title: titles.short, description: shortDescription, nextAction: '核对描述换行' },
    },
    {
      type: 'task.create',
      input: { id: ids.long, title: titles.long, description: longDescription, nextAction: '整理长笔记' },
    },
  ], '准备描述字段旅程：一段短多行描述和约 40 行的长描述')
}

function commandResponse(page: Page) {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

/** A late POST would land after the key returns; observe a real settle window. */
async function settleCommandWindow(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 250)))
  }))
}

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path })
  copyFileSync(path, resolve(mockupDir, name))
  return path
}

/** Client (viewport) geometry; a fullPage screenshot can shift the card's own scrollbar. */
async function geometry(display: ReturnType<Page['locator']>) {
  return display.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return {
      left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      clientWidth: element.clientWidth, clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    }
  })
}

async function selection(page: Page) {
  return page.evaluate(() => {
    const current = window.getSelection()
    const display = document.querySelector('.task-card-desc')
    return {
      collapsed: current?.isCollapsed ?? true,
      text: current?.toString() ?? '',
      inside: Boolean(current && display
        && current.anchorNode && current.focusNode
        && display.contains(current.anchorNode) && display.contains(current.focusNode)),
    }
  })
}

test.describe('card description field on real SQLite', () => {
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[description-field] 原貌显示 → 滚动/滚动条/拖选 → 点击定位光标 → Ctrl+Enter → 选区带入 → Esc → 短多行逐字', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    let commandCount = 0
    page.on('request', (candidate) => {
      if (candidate.url().endsWith('/api/commands') && candidate.method() === 'POST') commandCount += 1
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const seeded = await snapshot(request)
    expect(taskById(seeded, ids.short).description).toBe(shortDescription)
    expect(taskById(seeded, ids.long).description).toBe(longDescription)

    await page.goto(`/?selected=${ids.long}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.long}` })
    await expect(card).toBeVisible()
    const display = page.locator('.task-card-desc')
    await expect(display).toBeVisible()
    expect(await display.evaluate((element) => getComputedStyle(element).whiteSpace)).toBe('pre-wrap')
    const initial = await geometry(display)
    expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight)
    const displayStyle = await display.evaluate((element) => {
      const style = getComputedStyle(element)
      return { fontSize: style.fontSize, lineHeight: style.lineHeight }
    })
    await capture(page, 'description-field-a-long-display.png')

    // (1) Wheel scrolls inside the description; overscroll-behavior contains it.
    await display.hover()
    await page.mouse.wheel(0, 180)
    await expect.poll(() => display.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    const wheelTop = await display.evaluate((element) => element.scrollTop)
    expect(wheelTop).toBeGreaterThan(0)

    // (2) The real scrollbar thumb is draggable with a mouse, and no editor opens.
    await display.evaluate((element) => { element.scrollTop = 0 })
    const scrollBox = await geometry(display)
    const thumbX = scrollBox.right - 6
    await page.mouse.move(thumbX, scrollBox.top + 40)
    await page.mouse.down()
    await page.mouse.move(thumbX, scrollBox.top + 190, { steps: 10 })
    await page.mouse.up()
    expect(await display.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    await expect(page.getByLabel('任务描述', { exact: true })).toHaveCount(0)

    // (3) Drag-selecting text is for copying: the editor stays closed.
    await display.evaluate((element) => { element.scrollTop = 0 })
    const textBox = await geometry(display)
    const textX = textBox.left + 11
    const lineY = textBox.top + 20
    await page.mouse.move(textX, lineY)
    await page.mouse.down()
    await page.mouse.move(textX + 180, lineY, { steps: 10 })
    await page.mouse.up()
    const dragged = await selection(page)
    expect(dragged.collapsed).toBe(false)
    expect(dragged.text.length).toBeGreaterThan(0)
    expect(dragged.inside).toBe(true)
    await expect(page.getByLabel('任务描述', { exact: true })).toHaveCount(0)
    await capture(page, 'description-field-b-drag-selection.png')
    expect(errors).toEqual([])

    // (4) A fresh click lands the caret at the clicked character.
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    await display.evaluate((element) => { element.scrollTop = 0 })
    const clickBox = await geometry(display)
    await page.mouse.click(clickBox.left + 111, clickBox.top + 20)
    const editor = page.getByLabel('任务描述', { exact: true })
    await expect(editor).toBeVisible()
    const caret = await editor.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement
      return { start: textarea.selectionStart, end: textarea.selectionEnd }
    })
    expect(caret.start).toBeGreaterThan(0)
    // A fallback-to-end would also be > 0: the caret must sit inside the first line.
    expect(caret.start).toBeLessThan(longDescription.split('\n')[0].length)
    expect(caret.start).toBe(caret.end)

    // (4b) The editor really is capped and shares the display's text metrics.
    const editorBox = await editor.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement
      const style = getComputedStyle(textarea)
      const rect = textarea.getBoundingClientRect()
      return {
        maxHeight: style.maxHeight, fontSize: style.fontSize, lineHeight: style.lineHeight,
        clientHeight: textarea.clientHeight, scrollHeight: textarea.scrollHeight,
        right: rect.right, top: rect.top,
      }
    })
    expect(editorBox.maxHeight).not.toBe('none')
    expect(editorBox.clientHeight).toBeLessThanOrEqual(321)
    expect(editorBox.fontSize).toBe(displayStyle.fontSize)
    expect(editorBox.lineHeight).toBe(displayStyle.lineHeight)
    expect(editorBox.scrollHeight).toBeGreaterThan(editorBox.clientHeight)

    // (4c) A real mouse drag on the textarea's native thumb scrolls it.
    await editor.evaluate((element) => { (element as HTMLTextAreaElement).scrollTop = 0 })
    const editorThumbX = editorBox.right - 6
    await page.mouse.move(editorThumbX, editorBox.top + 40)
    await page.mouse.down()
    await page.mouse.move(editorThumbX, editorBox.top + 190, { steps: 10 })
    await page.mouse.up()
    const editorScrollTop = await editor.evaluate((element) => (element as HTMLTextAreaElement).scrollTop)
    expect(editorScrollTop).toBeGreaterThan(0)
    await capture(page, 'description-field-c-click-caret.png')

    // (5) Every keystroke is saved through the existing task.update command; line
    //     breaks stay, and Ctrl+Enter only closes the editor.
    await expect(editor).toBeFocused()
    await editor.pressSequentially('【插入内容】')
    await expect.poll(async () => taskById(await snapshot(request), ids.long).description).toContain('【插入内容】')
    const commandsAfterTyping = commandCount
    expect(commandsAfterTyping).toBeGreaterThanOrEqual(1)
    await page.keyboard.press('Control+Enter')
    await expect(editor).toHaveCount(0)
    expect(commandCount).toBe(commandsAfterTyping)
    const afterSave = await snapshot(request)
    const savedDescription = taskById(afterSave, ids.long).description
    expect(savedDescription).toContain('【插入内容】')
    expect(savedDescription).toContain('\n')
    expect(savedDescription.split('\n')).toHaveLength(longDescription.split('\n').length)
    await expect(display).toBeVisible()
    // Leaving the editor keeps the note where the user was reading it.
    expect(await display.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(editorScrollTop).toBeGreaterThan(0)

    // (6) Select a range, then click again: the range is carried into the editor.
    await display.evaluate((element) => { element.scrollTop = 0 })
    const rangeBox = await geometry(display)
    await page.mouse.move(rangeBox.left + 11, rangeBox.top + 20)
    await page.mouse.down()
    await page.mouse.move(rangeBox.left + 191, rangeBox.top + 20, { steps: 10 })
    await page.mouse.up()
    const draggedRange = await selection(page)
    expect(draggedRange.collapsed).toBe(false)
    // Open the editor from a scrolled display so the offset can come back after Esc.
    await display.evaluate((element) => { element.scrollTop = 240 })
    await page.mouse.click(rangeBox.left + 111, rangeBox.top + 20)
    const editorAgain = page.getByLabel('任务描述', { exact: true })
    await expect(editorAgain).toBeVisible()
    const range = await editorAgain.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement
      return { start: textarea.selectionStart, end: textarea.selectionEnd }
    })
    expect(range.start).toBeLessThan(range.end)
    expect(range.end - range.start).toBe(draggedRange.text.length)

    // (7) Escape closes the editor without issuing a command (nothing was typed),
    //     keeps the offset and returns focus.
    await page.keyboard.press('Escape')
    await expect(editorAgain).toHaveCount(0)
    expect(await display.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.activeElement?.classList.contains('task-card-desc'))).toBe(true)
    await settleCommandWindow(page)
    expect(commandCount).toBe(commandsAfterTyping)
    expect(taskById(await snapshot(request), ids.long).description).toBe(savedDescription)

    // (8) The short description is displayed exactly as written, newlines included.
    await page.goto(`/?selected=${ids.short}&inspector=1`)
    await expect(page.getByRole('complementary', { name: `任务检查器：${titles.short}` })).toBeVisible()
    await expect(display).toBeVisible()
    expect(await display.textContent()).toBe(shortDescription)
    await capture(page, 'description-field-d-short-multiline.png')
    expect(errors).toEqual([])
  })

  test('[fixwave] Ctrl+Z and / work while the read-only description display has focus', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)
    expect((await snapshot(request)).tasks).toHaveLength(2)

    await page.goto(`/?selected=${ids.short}&inspector=1`)
    await expect(page.getByRole('complementary', { name: `任务检查器：${titles.short}` })).toBeVisible()
    const display = page.locator('.task-card-desc')
    await expect(display).toHaveAttribute('role', 'textbox')
    await expect(display).toHaveAttribute('aria-readonly', 'true')
    await display.focus()
    await expect(display).toBeFocused()

    await page.keyboard.press('/')
    await expect(page.locator('.workspace-search input[type="search"]')).toBeFocused()

    // One real UI command gives the session an undo target, and focus lands
    // back on the read-only display after the save (the X1 bug's exact path).
    await display.focus()
    await display.click()
    const editor = page.getByLabel('任务描述', { exact: true })
    await editor.pressSequentially('【临时补充】')
    const saved = commandResponse(page)
    await page.keyboard.press('Control+Enter')
    await saved
    await expect(editor).toHaveCount(0)
    await expect(display).toBeFocused()
    expect(taskById(await snapshot(request), ids.short).description).toContain('【临时补充】')

    const undone = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undone
    await expect.poll(async () => taskById(await snapshot(request), ids.short).description).toBe(shortDescription)
  })
})
