import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Task 2 real-SQLite journey: at the 待验收 owner gate the STAGE CHIP itself
 * is the visible completion entry. Chip click must open the same 「确认完成」
 * panel as ⋯ →「完成任务」, complete through the unchanged `task.complete`
 * gate, and leave the acceptance handoff (downstream 可推进) intact. Non-gate
 * chips keep their byte-identical advance label/behavior.
 */
const ids = {
  gate: 'chip-gate', downstream: 'chip-downstream',
  menu: 'chip-menu', work: 'chip-work',
} as const
const titles = {
  gate: '阶段芯片验收', downstream: '下游仍可推进',
  menu: '菜单路径验收', work: '普通阶段芯片',
} as const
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

function commandRequest(page: Page): Promise<{ reason: string; operations: Operation[] }> {
  return page.waitForRequest((request) =>
    request.url().endsWith('/api/commands') && request.method() === 'POST')
    .then((request) => request.postDataJSON() as { reason: string; operations: Operation[] })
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
      input: { id: ids[key as keyof typeof ids], title, nextAction: `推进${title}` },
    })),
    {
      type: 'dependency.add', predecessorId: ids.gate, successorId: ids.downstream,
      role: 'manual', source: 'human-report',
    },
    ...([ids.gate, ids.menu] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
  ], '把两项任务放到验收关口并挂上下游依赖')
}

test.describe('stage chip completion entry on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[stage-chip-complete] chip → 确认完成 → 确认完成任务 → done, downstream 可推进; ⋯ path equivalent; non-gate chip unchanged', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const seeded = await snapshot(request)
    const gate = taskById(seeded, ids.gate)
    const downstream = taskById(seeded, ids.downstream)
    const menu = taskById(seeded, ids.menu)
    const work = taskById(seeded, ids.work)
    expect(gate.stageId).toBe('acceptance')
    expect(getAvailability(seeded, downstream.id).status).toBe('ready')

    // (a) The gate chip is the visible completion entry: one click opens the existing panel.
    await page.goto(`/?selected=${gate.id}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.gate}` })
    await expect(card).toBeVisible()
    const chip = card.locator('.task-card-stage-chip')
    // (a) MIGRATED (label-only): the gate chip visibly says 完成任务, no ▾.
    await expect(chip).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    await expect(chip).toHaveText('完成任务')
    await chip.click()
    await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()
    const confirmButton = page.getByRole('button', { name: '确认完成任务', exact: true })
    await expect(confirmButton).toBeVisible()
    expect(new URL(page.url()).searchParams.get('action')).toBe('complete')
    const chipPanelShot = await captureViewport(page, 'task2-a-chip-opens-completion.png')

    // Standing journey regression (review Important): global Escape with focus
    // OUTSIDE the floating card must click the action's 取消操作 control, never
    // the header chip that carries the same data-inspector-action marker.
    await page.locator('.workspace-search input[type="search"]').focus()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('heading', { name: '确认完成' })).toHaveCount(0)
    expect(new URL(page.url()).searchParams.get('action')).toBeNull()
    await expect(card).toBeVisible()
    // Reopen through the chip: the completion entry itself is unchanged.
    await chip.click()
    await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()

    const chipCommand = commandRequest(page)
    const chipSaved = commandResponse(page)
    await confirmButton.click()
    await chipSaved
    expect((await chipCommand).reason).toBe('确认任务完成')
    expect((await chipCommand).operations).toEqual([{ type: 'task.complete', taskId: gate.id }])
    await expect.poll(async () => taskById(await snapshot(request), gate.id).lifecycle).toBe('done')

    // (b) The done card shows 已结束; the acceptance handoff stays open downstream.
    await page.goto(`/?completed=1&selected=${gate.id}&inspector=1`)
    const doneCard = page.getByRole('complementary', { name: `任务检查器：${titles.gate}` })
    await expect(doneCard).toBeVisible()
    await expect(doneCard.locator('.task-card-status-pill')).toHaveText('已结束')
    // Dual-state (closed static): the done card keeps the exact old span label.
    await expect(doneCard.locator('.task-card-stage-chip')).toHaveText('阶段：待验收 ▾')
    await expect(doneCard.locator('.task-card-stage-chip')).toHaveAttribute('data-static', 'true')
    const doneShot = await captureViewport(page, 'task2-b-done-card-ended.png')
    await page.goto('/')
    const downstreamRow = page.locator(`.concise-row[data-task-id="${downstream.id}"]`)
    await expect(downstreamRow).toContainText('状态：可推进')
    await expect(page.locator(`[data-graph-target="${downstream.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    const completed = await snapshot(request)
    expect(getAvailability(completed, downstream.id)).toEqual({
      status: 'ready', reasons: [], blockingDependencyIds: [],
    })
    const downstreamShot = await capture(page, 'task2-b-downstream-ready.png')

    // Equivalence: ⋯ → 完成任务 opens the SAME panel and sends the SAME command shape.
    await page.goto(`/?selected=${menu.id}&inspector=1`)
    const menuCard = page.getByRole('complementary', { name: `任务检查器：${titles.menu}` })
    await expect(menuCard).toBeVisible()
    await openCardAction(page, '完成任务')
    await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('action')).toBe('complete')
    const menuCommand = commandRequest(page)
    const menuSaved = commandResponse(page)
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await menuSaved
    expect((await menuCommand).reason).toBe('确认任务完成')
    expect((await menuCommand).operations).toEqual([{ type: 'task.complete', taskId: menu.id }])
    await expect.poll(async () => taskById(await snapshot(request), menu.id).lifecycle).toBe('done')

    // (c) A non-gate chip keeps its byte-identical advance label/title/semantics.
    await page.goto(`/?selected=${work.id}&inspector=1`)
    const workCard = page.getByRole('complementary', { name: `任务检查器：${titles.work}` })
    await expect(workCard).toBeVisible()
    const workChip = workCard.locator('.task-card-stage-chip')
    // Dual-state (non-gate): exact advance label and caret, byte-identical.
    await expect(workChip).toHaveText('阶段：执行 ▾')
    await expect(workChip).toHaveAttribute('title', '点击推进到：待验收')
    await expect(workChip).toHaveAttribute('aria-label', '推进阶段：执行 → 待验收')
    await expect(workChip).toHaveAttribute('data-inspector-action', 'stage')
    expect(new URL(page.url()).searchParams.get('action')).toBeNull()
    const nonGateShot = await captureViewport(page, 'task2-c-non-gate-chip.png')
    const dialogs: string[] = []
    page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
    const advanceSaved = commandResponse(page)
    await workChip.click()
    await advanceSaved
    await expect.poll(() => dialogs.length).toBe(1)
    expect(dialogs[0]).toContain('该阶段为验收关口')
    // Dual-state transition: after the advance into the gate, the same chip
    // element now reads 完成任务 while aria-label/title stay unchanged.
    await expect(workChip).toHaveText('完成任务')
    await expect(workChip).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    expect(taskById(await snapshot(request), work.id).stageId).toBe('acceptance')

    await testInfo.attach('stage-chip-completion-evidence', {
      body: JSON.stringify({
        gateTaskId: gate.id, menuTaskId: menu.id, downstreamTaskId: downstream.id,
        gateLifecycle: taskById(await snapshot(request), gate.id).lifecycle,
        downstreamAvailability: getAvailability(await snapshot(request), downstream.id),
        screenshots: [chipPanelShot, doneShot, downstreamShot, nonGateShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
