import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { ChangeSet, Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Task 1 real-SQLite journey: a successful card mutation must expose a quiet
 * inline `撤销 (Ctrl+Z)` strip wired to the SOLE `changeset.undo` operation,
 * plus a global shortcut that never steals native text undo. Conflicts are
 * shown honestly, and completing the last child rolls the parent auto-advance
 * back in the same atomic undo.
 */
const ids = {
  stage: 'undo-stage', parent: 'undo-parent', childA: 'undo-child-a', childB: 'undo-child-b',
} as const
const titles = {
  stage: '撤销条阶段任务', parent: '撤销自动验收父', childA: '撤销子任务甲', childB: '撤销子任务乙',
} as const
const shotDir = resolve('.superpowers/sdd/2026-12-10-inline-undo-and-ctrl-z/shots')
const mockupDir = resolve('.superpowers/mockups')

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

function commandResponse(page: Page, status?: number): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && (status === undefined ? response.ok() : response.status() === status))
}

function commandRequest(page: Page): Promise<{ reason?: string; operations: Operation[] }> {
  return page.waitForRequest((request) =>
    request.url().endsWith('/api/commands') && request.method() === 'POST')
    .then((request) => request.postDataJSON() as { reason?: string; operations: Operation[] })
}

/**
 * A late POST from the shortcut would land on the page's event loop AFTER the
 * keypress returns. Await two frames and a real 250ms window before asserting
 * "no extra commands" so the detector can actually observe such a POST;
 * an immediate poll of the counter used to pass on its very first poll.
 */
async function settleCommandWindow(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250)))
  }))
}

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path, fullPage: true })
  copyFileSync(path, resolve(mockupDir, `inline-undo-${name}`))
  return path
}

async function seedStageTask(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [{
    type: 'task.create',
    input: { id: ids.stage, title: titles.stage, nextAction: '推进到待验收' },
  }], '准备撤销条阶段旅程')
}

async function seedParentJourney(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: ids.parent, title: titles.parent, nextAction: '汇总两个子任务' } },
    { type: 'task.create', input: { id: ids.childA, title: titles.childA, parentId: ids.parent } },
    { type: 'task.create', input: { id: ids.childB, title: titles.childB, parentId: ids.parent } },
    ...([ids.childA, ids.childB] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
  ], '准备父子任务自动验收旅程')
  // Only the LAST child completion is driven through the real card below.
  await apiCommand(request, [{ type: 'task.complete', taskId: ids.childA }], '先完成第一个子任务')
}

/** The chip advance asks ONE owner-gate confirm; accept it and wait for the POST. */
async function advanceThroughChip(page: Page): Promise<void> {
  const dialog = page.waitForEvent('dialog').then(async (prompt) => {
    expect(prompt.message()).toContain('待验收')
    await prompt.accept()
  })
  const saved = commandResponse(page)
  await page.locator('.task-card-stage-chip').click()
  await saved
  await dialog
}

async function pressUndoShortcut(page: Page): Promise<Response> {
  // Focus a BUTTON, never an editable control: native text undo must survive.
  await page.locator('.task-card-stage-chip').focus()
  const saved = commandResponse(page)
  await page.keyboard.press('Control+z')
  return saved
}

test.describe('inline undo strip and Ctrl+Z on the real workbench', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[inline-undo] strip → 撤销 → Ctrl+Z → honest conflict; 修改历史 hint and per-entry undo coexist', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedStageTask(request)

    await page.goto(`/?selected=${ids.stage}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.stage}` })
    await expect(card).toBeVisible()
    await expect(card.locator('.task-card-stage-chip')).toHaveText('阶段：进行中 ▾')

    // (a) A successful card-originated mutation shows the quiet strip.
    await advanceThroughChip(page)
    const strip = card.locator('.task-card-undo-strip')
    await expect(strip).toBeVisible()
    await expect(strip).toHaveAttribute('aria-live', 'polite')
    await expect(strip).toContainText('撤销 (Ctrl+Z)')
    expect(taskById(await snapshot(request), ids.stage).stageId).toBe('acceptance')
    const stripShot = await capture(page, 'a-strip-after-stage-advance.png')
    // ONE axe pass on the new strip surface: zero serious/critical violations.
    const stripAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    await testInfo.attach('inline-undo-strip-axe', {
      body: JSON.stringify(stripAxe.violations.map((violation) => ({
        id: violation.id, impact: violation.impact, nodes: violation.nodes.length,
      })), null, 2),
      contentType: 'application/json',
    })
    expect(stripAxe.violations.filter((violation) =>
      ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

    // Clicking 撤销 submits EXACTLY one changeset.undo operation for the
    // changeSetId the real server returned for this card-originated command.
    const stageSet = (await changeSets(request)).find((set) => set.reason === '人工推进阶段')
    expect(stageSet).toBeDefined()
    const clickRequest = commandRequest(page)
    const undoResponse = commandResponse(page)
    await strip.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ }).click()
    expect((await clickRequest).operations)
      .toEqual([{ type: 'changeset.undo', changeSetId: stageSet!.id, fromStack: 'undo' }])
    await undoResponse
    await expect.poll(async () => taskById(await snapshot(request), ids.stage).stageId).toBe('work')
    await expect(card.locator('.task-card-stage-chip')).toHaveText('阶段：进行中 ▾')
    await expect(strip).toHaveCount(0)
    const revertedShot = await capture(page, 'b-stage-reverted-after-click.png')

    // (c) The global shortcut works outside editable controls.
    await advanceThroughChip(page)
    await expect(strip).toBeVisible()
    await pressUndoShortcut(page)
    await expect.poll(async () => taskById(await snapshot(request), ids.stage).stageId).toBe('work')
    const shortcutShot = await capture(page, 'c-ctrl-z-reverted.png')

    // Native text undo still belongs to the browser inside editable controls.
    let extraCommands = 0
    const countExtra = (response: Response) => {
      if (response.url().endsWith('/api/commands') && response.request().method() === 'POST') extraCommands += 1
    }
    page.on('response', countExtra)
    const search = page.locator('.workspace-search input[type="search"]')
    await search.fill('撤销')
    await page.keyboard.press('Control+z')
    await settleCommandWindow(page)
    expect(extraCommands).toBe(0)
    await search.fill('')
    page.off('response', countExtra)

    // (c) Conflict: a second command on the SAME entity invalidates the inverse.
    await advanceThroughChip(page)
    await expect(strip).toBeVisible()
    await apiCommand(request, [
      { type: 'task.update', taskId: ids.stage, patch: { nextAction: '冲突后的下一行动' } },
    ], '制造撤销冲突')
    const afterConflict = await snapshot(request)
    // This window sees the new snapshot, but its undo target is still the older
    // step: hold the stack read back so the press below really is stale.
    await page.route('**/api/undo-state', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.continue()
    })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(page.getByText(`当前快照版本：${afterConflict.revision}，共 1 项任务`)).toBeVisible()
    await page.locator('.task-card-stage-chip').focus()
    const conflictResponse = commandResponse(page, 409)
    await page.keyboard.press('Control+z')
    await conflictResponse
    await page.unroute('**/api/undo-state')
    // The older step is no longer the top of the persistent stack: the server
    // refuses instead of undoing something else, and says so.
    const notice = card.locator('.task-card-undo-notice')
    await expect(notice).toContainText('撤销记录已变化，请再按一次')
    await expect(strip).toBeVisible()
    expect(taskById(await snapshot(request), ids.stage).stageId).toBe('acceptance')
    const conflictShot = await capture(page, 'c-undo-conflict-notice.png')

    // Static discoverability + the unchanged per-entry undo in 修改历史.
    await page.getByRole('button', { name: '修改历史' }).click()
    await expect(page.getByText('Ctrl+Z 撤销上一步 · Ctrl+Y 重做')).toBeVisible()
    const latestSet = (await changeSets(request))
      .sort((left, right) => right.workspaceRevision - left.workspaceRevision)[0]
    const historyUndo = page.getByRole('button', { name: '撤销此变更' }).first()
    const historyRequest = commandRequest(page)
    const historyResponse = commandResponse(page)
    await historyUndo.click()
    const historyEnvelope = await historyRequest
    expect(historyEnvelope.operations).toHaveLength(1)
    expect(historyEnvelope.operations[0].type).toBe('changeset.undo')
    // The per-entry path still targets a REAL changeset; the shortcut does not
    // replace or intercept it.
    expect((await changeSets(request)).some((set) =>
      'changeSetId' in historyEnvelope.operations[0]
      && set.id === historyEnvelope.operations[0].changeSetId)).toBe(true)
    expect(latestSet.reason).toBe('制造撤销冲突')
    await historyResponse
    await expect(page.getByText(`当前快照版本：${afterConflict.revision + 1}，共 1 项任务`)).toBeVisible()

    await testInfo.attach('inline-undo-shots', {
      body: [stripShot, revertedShot, shortcutShot, conflictShot].join('\n'),
      contentType: 'text/plain',
    })
    expect(errors).toEqual([])
  })

  test('[inline-undo] undoing the last child completion also reverts the parent auto-advance', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedParentJourney(request)
    expect(taskById(await snapshot(request), ids.parent).stageId).toBe('work')

    await page.goto(`/?selected=${ids.childB}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.childB}` })
    await expect(card).toBeVisible()
    await openCardAction(page, '完成任务')
    const confirm = page.getByRole('button', { name: '确认完成任务', exact: true })
    await expect(confirm).toBeVisible()
    const saved = commandResponse(page)
    await confirm.click()
    await saved

    const handedOff = await snapshot(request)
    expect(taskById(handedOff, ids.parent).stageId).toBe('acceptance')
    expect(taskById(handedOff, ids.childB).lifecycle).toBe('done')
    expect(handedOff.progressEntries.filter((entry) => entry.kind === 'system')).toHaveLength(1)
    const strip = card.locator('.task-card-undo-strip')
    await expect(strip).toBeVisible()
    await capture(page, 'd-last-child-completed-strip.png')

    const undoRequest = commandRequest(page)
    const undone = commandResponse(page)
    await strip.getByRole('button', { name: /撤销 \(Ctrl\+Z\)/ }).click()
    expect((await undoRequest).operations).toHaveLength(1)
    await undone
    const reverted = await snapshot(request)
    expect(taskById(reverted, ids.childB).lifecycle).toBe('active')
    expect(taskById(reverted, ids.parent).stageId).toBe('work')
    expect(reverted.progressEntries.filter((entry) => entry.kind === 'system')).toHaveLength(0)
    await capture(page, 'e-auto-advance-reverted.png')
    expect(errors).toEqual([])
  })
})
