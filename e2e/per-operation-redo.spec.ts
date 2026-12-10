import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { ChangeSet, Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Real-app journey on the disposable e2e SQLite DB: an attributed multi-op batch
 * is expanded in 修改历史, ONE operation is undone, Ctrl+Y redoes it, and Z↔Y
 * alternate. A second journey pins the card strip's 含 N 条操作 suffix and the
 * post-undo 重做 (Ctrl+Y) notice. Screenshots are copied into .superpowers/mockups.
 */
const shotDir = resolve('.superpowers/sdd/2026-12-10-per-operation-undo-and-redo/shots')
const mockupDir = resolve('.superpowers/mockups')

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function changeSets(request: APIRequestContext): Promise<ChangeSet[]> {
  const response = await request.get('/api/changesets')
  expect(response.ok()).toBe(true)
  return await response.json() as ChangeSet[]
}

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string): Promise<void> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

function commandRequest(page: Page): Promise<{ reason?: string; operations: Operation[] }> {
  return page.waitForRequest((request) =>
    request.url().endsWith('/api/commands') && request.method() === 'POST')
    .then((request) => request.postDataJSON() as { reason?: string; operations: Operation[] })
}

async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path, fullPage: true })
  copyFileSync(path, resolve(mockupDir, `per-op-redo-${name}`))
  return path
}

async function taskIds(request: APIRequestContext): Promise<string[]> {
  return (await snapshot(request)).tasks.map((task) => task.id)
}

/** Focus a non-editable heading so neither Ctrl+Z nor Ctrl+Y belongs to native text undo. */
async function focusHeading(page: Page): Promise<void> {
  await page.locator('.view-heading h2').focus()
}

test.describe('per-operation undo and Ctrl+Y redo on the real workbench', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[per-op-redo] history expands a 3-operation batch, undoes ONE operation and redoes it', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'op-a', title: '逐条甲' } },
      { type: 'task.create', input: { id: 'op-b', title: '逐条乙' } },
      { type: 'task.create', input: { id: 'op-c', title: '逐条丙' } },
    ], '准备逐条撤销批次')

    await page.goto('/?view=history')
    await expect(page.getByText('Ctrl+Z 撤销上一步 · Ctrl+Y 重做')).toBeVisible()
    const entry = page.locator('.history-entry').filter({ hasText: '原因：准备逐条撤销批次' }).first()
    await expect(entry).toContainText('原子批次，共 3 项操作')
    await expect(entry.locator('.history-operation-row')).toHaveCount(3)
    await expect(entry.getByText('创建任务')).toHaveCount(3)
    const operationButtons = entry.getByRole('button', { name: /^撤销此操作/ })
    await expect(operationButtons).toHaveCount(3)
    const batch = (await changeSets(request)).find((set) => set.reason === '准备逐条撤销批次')!
    expect(batch.changes.every((change) => Array.isArray(change.operationIndexes))).toBe(true)
    // (a) history entry expanded with per-operation rows
    const expandedShot = await capture(page, 'a-history-per-operation-rows.png')

    // Undo ONLY operation 2 (the third create).
    const undoRequest = commandRequest(page)
    const undoResponse = commandResponse(page)
    await operationButtons.nth(2).click()
    expect((await undoRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: batch.id, operationIndex: 2 }])
    expect((await undoResponse).ok()).toBe(true)
    await expect.poll(() => taskIds(request)).toEqual(['op-a', 'op-b'])
    const undoSet = (await changeSets(request)).find((set) => set.undoOperationIndex === 2)!
    expect(undoSet.undoOf).toBe(batch.id)
    await expect(page.getByText('已撤销 · 重做 (Ctrl+Y)')).toBeVisible()
    await expect(operationButtons).toHaveCount(2)
    await expect(entry).toContainText('已撤销此操作')
    // (b) after undoing ONE operation
    const undoneShot = await capture(page, 'b-after-undoing-one-operation.png')

    // Ctrl+Y redoes it by undoing the record the undo just created.
    await focusHeading(page)
    const redoRequest = commandRequest(page)
    const redoResponse = commandResponse(page)
    await page.keyboard.press('Control+y')
    expect((await redoRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: undoSet.id }])
    const redoBody = await (await redoResponse).json() as { result: { changeSetId: string } }
    await expect.poll(() => taskIds(request)).toEqual(['op-a', 'op-b', 'op-c'])
    await expect(page.getByText('已重做')).toBeVisible()
    // (d) after Ctrl+Y
    const redoneShot = await capture(page, 'd-after-ctrl-y-redo.png')

    // FIX I1: the redo makes the original operation LIVE again. No false
    // 已撤销 state and all per-operation buttons are available once more.
    await expect(entry.locator('.history-undone-badge')).toHaveCount(0)
    await expect(entry).not.toContainText('已撤销此操作')
    await expect(operationButtons).toHaveCount(3)

    // Z↔Y alternation: Ctrl+Z undoes the redo, Ctrl+Y redoes that undo.
    await focusHeading(page)
    const secondUndoRequest = commandRequest(page)
    const secondUndoResponse = commandResponse(page)
    await page.keyboard.press('Control+z')
    expect((await secondUndoRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: redoBody.result.changeSetId }])
    const secondUndoBody = await (await secondUndoResponse).json() as { result: { changeSetId: string } }
    await expect.poll(() => taskIds(request)).toEqual(['op-a', 'op-b'])
    // FIX round 2: odd chain C1,R1,C2 → the compensated operation is retired
    // again, no stale badge, exactly 2 undoable rows and 1 retired row.
    await expect(entry.locator('.history-undone-badge')).toHaveCount(0)
    await expect(entry.locator('.history-operation-undone')).toHaveCount(1)
    await expect(entry).toContainText('已撤销此操作')
    await expect(operationButtons).toHaveCount(2)
    await focusHeading(page)
    const secondRedoRequest = commandRequest(page)
    await page.keyboard.press('Control+y')
    expect((await secondRedoRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: secondUndoBody.result.changeSetId }])
    await expect.poll(() => taskIds(request)).toEqual(['op-a', 'op-b', 'op-c'])
    // A longer Z↔Y chain must not accumulate stale compensation state either.
    await expect(entry.locator('.history-undone-badge')).toHaveCount(0)
    await expect(entry).not.toContainText('已撤销此操作')
    await expect(operationButtons).toHaveCount(3)

    await testInfo.attach('per-op-redo-shots', {
      body: [expandedShot, undoneShot, redoneShot].join('\n'),
      contentType: 'text/plain',
    })
    expect(errors).toEqual([])
  })

  test('[per-op-redo] strip carries 含 N 条操作 and the post-undo 重做 (Ctrl+Y) notice', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'strip-task', title: '撤销条批量' } },
    ], '准备撤销条任务')

    await page.goto('/?selected=strip-task&inspector=1')
    const card = page.getByRole('complementary', { name: '任务检查器：撤销条批量' })
    await expect(card).toBeVisible()
    await openCardAction(page, '打开完整编辑器')
    await page.getByLabel('任务标题').fill('撤销条批量（已编辑）')
    await page.getByRole('button', { name: '添加完成条件' }).click()
    await page.getByLabel('完成条件 1').fill('完成条件甲')
    const saved = commandResponse(page)
    await page.getByRole('button', { name: '保存修改' }).click()
    expect((await saved).ok()).toBe(true)
    const editSet = (await changeSets(request))
      .sort((left, right) => right.workspaceRevision - left.workspaceRevision)[0]
    expect(editSet.operations.length).toBeGreaterThan(1)

    const strip = card.locator('.task-card-undo-strip')
    await expect(strip).toBeVisible()
    await expect(strip).toContainText('含 2 条操作')
    // (c1) strip with the quiet 含 N 条操作 suffix
    const stripShot = await capture(page, 'c1-strip-with-operation-count.png')
    // m1: the axe gate now covers the suffix state, including color-contrast.
    const stripAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    await testInfo.attach('per-op-redo-strip-axe', {
      body: JSON.stringify(stripAxe.violations.map((violation) => ({
        id: violation.id, impact: violation.impact, nodes: violation.nodes.length,
      })), null, 2),
      contentType: 'application/json',
    })
    expect(stripAxe.violations.filter((violation) =>
      ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

    const undoRequest = commandRequest(page)
    const undoResponse = commandResponse(page)
    await strip.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ }).click()
    expect((await undoRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: editSet.id }])
    expect((await undoResponse).ok()).toBe(true)
    await expect(card.locator('.task-card-undo-notice'))
      .toContainText('已撤销 · 重做 (Ctrl+Y)')
    await expect(strip).toHaveCount(0)
    // (c2) post-undo discoverability notice
    const noticeShot = await capture(page, 'c2-post-undo-redo-notice.png')

    await focusHeading(page)
    const redoRequest = commandRequest(page)
    const redoResponse = commandResponse(page)
    await page.keyboard.press('Control+y')
    expect((await redoRequest).operations).toHaveLength(1)
    expect((await redoRequest).operations[0].type).toBe('changeset.undo')
    expect((await redoResponse).ok()).toBe(true)
    await expect.poll(async () => {
      const task = (await snapshot(request)).tasks.find((candidate) => candidate.id === 'strip-task')
      return task?.title ?? null
    }).toBe('撤销条批量（已编辑）')
    const finalShot = await capture(page, 'c3-after-ctrl-y-redo-strip.png')

    // FIX I1 (whole-undo case): redoing a whole undo restores the original
    // entry's buttons; no stale 已撤销 badge hides it forever.
    await page.getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: '修改历史', exact: true }).click()
    const originalEntry = page.locator('.history-entry')
      .filter({ hasText: '原因：编辑任务' }).first()
    await expect(originalEntry.locator('.history-undone-badge')).toHaveCount(0)
    await expect(originalEntry.getByRole('button', { name: '撤销此变更' })).toBeVisible()

    await testInfo.attach('per-op-redo-strip-shots', {
      body: [stripShot, noticeShot, finalShot].join('\n'),
      contentType: 'text/plain',
    })
    expect(errors).toEqual([])
  })
})
