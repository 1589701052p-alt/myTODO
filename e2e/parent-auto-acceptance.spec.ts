import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction, openDynamicsPanel } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Task 1 real-SQLite journey: goal › 第一步 (two children) and 第二步 (depends
 * on 第一步, with its own child to prove ancestor-chain inheritance).
 * Completing both children must push 第一步 to 待验收, which hands off to the
 * downstream pair; the owner's final 完成 stays explicit.
 */
const ids = {
  goal: 'auto-goal', first: 'auto-first', prep1: 'auto-prep-1', prep2: 'auto-prep-2',
  second: 'auto-second', exec1: 'auto-exec-1',
} as const
const titles = {
  goal: '自动验收目标', first: '第一步：准备', prep1: '准备1', prep2: '准备2',
  second: '第二步：执行', exec1: '执行1',
} as const
const systemSummary = '子任务全部完成，自动推进至待验收'
const shotDir = resolve('.superpowers/sdd/2026-12-09-parent-auto-acceptance/shots')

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

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path, fullPage: true })
  return path
}

async function captureViewport(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path })
  return path
}

async function seedJourney(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    ...Object.entries(titles).map(([key, title]) => ({
      type: 'task.create' as const,
      input: {
        id: ids[key as keyof typeof ids], title,
        nextAction: `推进${title}`,
        parentId: ['first', 'second'].includes(key) ? ids.goal
          : ['prep1', 'prep2'].includes(key) ? ids.first
            : key === 'exec1' ? ids.second : null,
      },
    })),
    {
      type: 'dependency.add', predecessorId: ids.first, successorId: ids.second,
      role: 'manual', source: 'human-report',
    },
  ], '准备父子任务自动验收旅程')
  // The two leaves must already sit at the owner-completion gate to be completable.
  await apiCommand(request, [
    {
      type: 'task.stage.change', taskId: ids.prep1, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    },
    {
      type: 'task.stage.change', taskId: ids.prep2, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    },
  ], '准备两个叶子任务的验收阶段')
}

async function completeThroughCard(page: Page, id: string, title: string): Promise<void> {
  await page.goto(`/?selected=${id}&inspector=1`)
  const card = page.getByRole('complementary', { name: `任务检查器：${title}` })
  await expect(card).toBeVisible()
  await openCardAction(page, '完成任务')
  const confirm = page.getByRole('button', { name: '确认完成任务', exact: true })
  await expect(confirm).toBeVisible()
  const saved = commandResponse(page)
  await confirm.click()
  const response = await saved
  expect(response.ok(), await response.text()).toBe(true)
  await expect.poll(async () => taskById(await snapshot(page.request), id).lifecycle).toBe('done')
}

test.describe('parent auto-advance to acceptance on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[parent-auto-acceptance] both children done → 第一步 待验收 → 第二步/执行1 可推进 → explicit owner completion', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const initial = await snapshot(request)
    expect(initial.tasks).toHaveLength(6)
    expect(taskById(initial, ids.first).stageId).toBe('work')
    expect(taskById(initial, ids.prep1).parentId).toBe(ids.first)
    expect(taskById(initial, ids.exec1).parentId).toBe(ids.second)
    // INVARIANT: the downstream pair and the inherited child start blocked.
    for (const id of [ids.second, ids.exec1]) {
      expect(getAvailability(initial, id).status, `blocked ${id}`).toBe('blocked')
    }
    const secondRow = page.locator(`.concise-row[data-task-id="${ids.second}"]`)
    const exec1Row = page.locator(`.concise-row[data-task-id="${ids.exec1}"]`)
    await expect(secondRow).toContainText('状态：阻塞')
    await expect(exec1Row).toContainText('状态：阻塞')
    await expect(page.locator(`[data-graph-target="${ids.second}"]`)).toHaveAttribute('aria-label', /阻塞/)
    const blockedShot = await capture(page, '0-before-downstream-blocked.png')

    await completeThroughCard(page, ids.prep1, titles.prep1)
    const afterFirstChild = await snapshot(request)
    expect(taskById(afterFirstChild, ids.first).stageId).toBe('work')
    expect(afterFirstChild.progressEntries.filter((entry) => entry.kind === 'system')).toEqual([])

    await completeThroughCard(page, ids.prep2, titles.prep2)
    const handedOff = await snapshot(request)
    expect(taskById(handedOff, ids.first)).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    const systemEntries = handedOff.progressEntries.filter((entry) => entry.kind === 'system')
    expect(systemEntries).toHaveLength(1)
    expect(systemEntries[0]).toMatchObject({
      taskId: ids.first, kind: 'system', summary: systemSummary,
      observedStageId: 'acceptance', conflict: false,
    })
    // Same atomic changeset as the child completion (undo reverts both).
    const triggerSet = handedOff.revision
    const changeSetsResponse = await request.get('/api/changesets')
    expect(changeSetsResponse.ok()).toBe(true)
    const changeSets = await changeSetsResponse.json() as Array<{
      workspaceRevision: number; changes: Array<{ entityType: string; entityId: string; after: unknown }>
    }>
    const completionSet = changeSets.find((set) => set.workspaceRevision === triggerSet)!
    expect(completionSet.changes.some((change) =>
      change.entityType === 'task' && change.entityId === ids.first)).toBe(true)
    expect(completionSet.changes.some((change) =>
      change.entityType === 'progress-entry'
      && (change.after as { kind?: string } | null)?.kind === 'system')).toBe(true)

    // (a) The parent chip plus the system entry, visible in the card dynamics.
    await page.goto(`/?selected=${ids.first}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.first}` })
    await expect(card).toBeVisible()
    // MIGRATED (label-only): the parent is at the 待验收 gate, so its chip
    // visibly says 完成任务 and drops the ▾ that implied a dropdown.
    await expect(card.locator('.task-card-stage-chip')).toHaveText('完成任务')
    const chipOnlyShot = await captureViewport(page, 'a1-parent-chip-acceptance.png')
    await openDynamicsPanel(page)
    const dynamics = page.locator('.task-card-dynamics-panel')
    const systemLine = dynamics.locator('.card-dyn-summary')
    await expect(systemLine).toHaveText(systemSummary)
    await systemLine.scrollIntoViewIfNeeded()
    await expect(systemLine).toBeVisible()
    const chipShot = await captureViewport(page, 'a-parent-acceptance-with-system-entry.png')

    // 「系统自动」 is the honest provenance label in the change history.
    await page.goto('/?view=history')
    const historyRegion = page.getByRole('region', { name: '修改历史内容' })
    await expect(historyRegion.getByText('修改后：系统自动')).toBeVisible()
    await expect(page.getByText(systemSummary)).toBeVisible()
    const systemChange = page.locator('.history-entry').filter({ hasText: '修改后：系统自动' })
    await systemChange.scrollIntoViewIfNeeded()
    mkdirSync(shotDir, { recursive: true })
    const historyShot = resolve(shotDir, 'a2-history-system-label.png')
    await systemChange.screenshot({ path: historyShot })

    // (b) Acceptance handoff unlocks 第二步 and its inherited child.
    await page.goto('/')
    await expect(secondRow).toContainText('状态：可推进')
    await expect(exec1Row).toContainText('状态：可推进')
    await expect(page.locator(`[data-graph-target="${ids.second}"]`)).toHaveAttribute('aria-label', /可推进/)
    await expect(page.locator(`[data-graph-target="${ids.exec1}"]`)).toHaveAttribute('aria-label', /可推进/)
    expect(getAvailability(handedOff, ids.second).status).toBe('ready')
    expect(getAvailability(handedOff, ids.exec1).status).toBe('ready')
    const readyShot = await capture(page, 'b-downstream-ready.png')

    // (c) The final 完成 remains an explicit owner action.
    await completeThroughCard(page, ids.first, titles.first)
    const completed = await snapshot(request)
    expect(taskById(completed, ids.first)).toMatchObject({ stageId: 'acceptance', lifecycle: 'done' })
    expect(completed.progressEntries.filter((entry) => entry.kind === 'system')).toHaveLength(1)
    await page.goto('/')
    await expect(secondRow).toContainText('状态：可推进')
    await expect(exec1Row).toContainText('状态：可推进')
    expect(getAvailability(completed, ids.second).status).toBe('ready')
    expect(getAvailability(completed, ids.exec1).status).toBe('ready')
    const completedShot = await capture(page, 'c-parent-completed-downstream-ready.png')
    // MIGRATED (Task 3): done cards are visible by default; this keeps proving
    // that the legacy ?completed=1 include URL still opens one.
    await page.goto(`/?completed=1&selected=${ids.first}&inspector=1`)
    const doneCard = page.getByRole('complementary', { name: `任务检查器：${titles.first}` })
    await expect(doneCard).toBeVisible()
    await expect(doneCard.locator('.task-card-status-pill')).toHaveAttribute('data-status', 'inactive')
    // Dual-state (closed static): a done task keeps the byte-identical static
    // span label, caret included — no completion entry, no ▾ removal.
    await expect(doneCard.locator('.task-card-stage-chip')).toHaveText('阶段：待验收 ▾')
    await expect(doneCard.locator('.task-card-stage-chip')).toHaveAttribute('data-static', 'true')
    const doneCardShot = await captureViewport(page, 'c2-parent-done-card.png')

    await testInfo.attach('parent-auto-acceptance-evidence', {
      body: JSON.stringify({
        taskIds: ids,
        parentStage: taskById(completed, ids.first).stageId,
        parentLifecycle: taskById(completed, ids.first).lifecycle,
        systemEntries: completed.progressEntries.filter((entry) => entry.kind === 'system'),
        downstream: [getAvailability(completed, ids.second), getAvailability(completed, ids.exec1)],
        screenshots: [blockedShot, chipOnlyShot, chipShot, historyShot, readyShot, completedShot, doneCardShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
