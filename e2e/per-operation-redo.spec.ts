import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type APIRequestContext, type Locator, type Page, type Response } from '@playwright/test'
import type { ChangeSet, Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { buildSequenceReorderOperations } from '../src/web/components/create/create-operations'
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

async function captureLocator(locator: Locator, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(shotDir, name)
  await locator.screenshot({ path })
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
    // F2: after a successful per-op undo the entry shows a quiet note instead
    // of the dead 撤销此变更 button (which would always 409).
    await expect(entry.locator('.history-partial-undo-note')).toHaveCount(1)
    await expect(entry).toContainText('已逐条撤销其中部分操作，整条撤销不可用')
    await expect(entry.getByRole('button', { name: '撤销此变更' })).toHaveCount(0)
    await expect(entry.locator('.history-undone-badge')).toHaveCount(0)
    // (b) after undoing ONE operation
    const undoneShot = await capture(page, 'b-after-undoing-one-operation.png')
    const noteShot = await capture(page, 'f2-quiet-partial-undo-note.png')
    const noteClipShot = await captureLocator(entry, 'f2-entry-note-clip.png')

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
    await expect(entry.locator('.history-partial-undo-note')).toHaveCount(0)
    await expect(entry.getByRole('button', { name: '撤销此变更' })).toHaveCount(1)

    // FINAL WAVE (3): per-op undo → Ctrl+Y → the SAME row's 撤销此操作 now works,
    // because the preflight compares entity CONTENT, not just the revision.
    const reUndoRequest = commandRequest(page)
    const reUndoResponse = commandResponse(page)
    await operationButtons.nth(2).click()
    expect((await reUndoRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: batch.id, operationIndex: 2 }])
    expect((await reUndoResponse).status()).toBe(200)
    await expect.poll(() => taskIds(request)).toEqual(['op-a', 'op-b'])
    const reUndoShot = await capture(page, 'f3-reundo-after-redo.png')

    await testInfo.attach('per-op-redo-shots', {
      body: [expandedShot, undoneShot, noteShot, noteClipShot, redoneShot, reUndoShot].join('\n'),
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
    // F5: the strip now LISTS which operations the batch contained.
    await expect(strip.locator('.task-card-undo-count'))
      .toHaveText('含 2 条操作：编辑任务、编辑完成标准')
    // Mobile width: the longer suffix must not cause horizontal page scroll.
    // The card's ARIA role changes with the responsive layout, so use the
    // stable class locator here (a role-based locator races the remount).
    await page.setViewportSize({ width: 390, height: 900 })
    await expect(page.locator('.task-card-undo-count')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(strip.locator('.task-card-undo-count')).toBeVisible()
    // (c1) strip with the quiet suffix
    const stripShot = await capture(page, 'c1-strip-with-operation-count.png')
    const labelsShot = await capture(page, 'f5-strip-listed-labels.png')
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
      body: [stripShot, labelsShot, noticeShot, finalShot].join('\n'),
      contentType: 'text/plain',
    })
    expect(errors).toEqual([])
  })

  test('[per-op-redo] final wave: a step-reorder cycle is rejected honestly, no cycle in the graph', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'reorder-root', title: '重排父任务' } },
      // Creation order gives A=0, B=1, C=2, so the two sequence edges are the
      // complete chain of the display order and the reorder does rewire them.
      { type: 'task.create', input: { id: 'step-a', title: 'A', parentId: 'reorder-root' } },
      { type: 'task.create', input: { id: 'step-b', title: 'B', parentId: 'reorder-root' } },
      { type: 'task.create', input: { id: 'step-c', title: 'C', parentId: 'reorder-root' } },
      {
        type: 'dependency.add', predecessorId: 'step-a', successorId: 'step-b',
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      },
      {
        type: 'dependency.add', predecessorId: 'step-b', successorId: 'step-c',
        kind: 'finish-to-start', role: 'sequence', source: 'human-report',
      },
    ], '准备重排批次')

    // Exactly the batch the card's step drag/nudge submits (buildSequenceReorderOperations).
    const operations = buildSequenceReorderOperations(
      await snapshot(request), 'reorder-root', ['step-b', 'step-a', 'step-c'],
    )
    expect(operations.map((operation) => operation.type)).toEqual([
      'task.move', 'task.move', 'dependency.remove', 'dependency.remove', 'dependency.add', 'dependency.add',
    ])
    await apiCommand(request, operations, '调整步骤顺序')

    await page.goto('/?view=history')
    const entry = page.locator('.history-entry').filter({ hasText: '原因：调整步骤顺序' }).first()
    await expect(entry.locator('.history-operation-row')).toHaveCount(6)
    const before = await snapshot(request)
    const historyBefore = await changeSets(request)

    // Undo of the first 删除依赖 row would restore A→B alongside B→A: a cycle.
    const rejection = commandResponse(page)
    await entry.locator('.history-operation-row').filter({ hasText: '删除依赖' }).first()
      .getByRole('button', { name: /^撤销此操作/ }).click()
    const response = await rejection
    expect(response.status()).toBe(400)
    const body = await response.json() as { error: string }
    expect(body.error).toMatch(/^撤销后依赖关系会形成循环：(?:A → B → A|B → A → B)。请先移除其中一条关系再撤销。$/)
    await expect(page.locator('.history-undo-error')).toContainText('撤销后依赖关系会形成循环')
    await expect(page.locator('.history-undo-error')).toContainText('请先移除其中一条关系再撤销')

    // Nothing was written and the graph is still acyclic.
    const after = await snapshot(request)
    expect(after.revision).toBe(before.revision)
    expect(after.dependencies.map((dependency) =>
      `${dependency.predecessorId}→${dependency.successorId}`))
      .toEqual(['step-b→step-a', 'step-a→step-c'])
    expect(await changeSets(request)).toEqual(historyBefore)
    // (1) honest Chinese rejection on the real app
    const cycleShot = await capture(page, 'f1-cycle-rejection.png')
    await testInfo.attach('per-op-redo-final-wave-shot', {
      body: cycleShot, contentType: 'text/plain',
    })
    expect(errors).toEqual([])
  })
})
