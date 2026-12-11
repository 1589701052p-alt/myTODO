import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Standing journey for the user's ruling 「选阶段和完成任务两个都保留」:
 * at the 待验收 owner gate BOTH entries are on the card; the stage form can
 * honestly regress to an earlier stage, downstream work is blocked again,
 * undo restores the gate, and a non-adjacent regression is recorded truthfully.
 */
const ids = {
  gate: 'gate-regress-gate',
  downstream: 'gate-regress-downstream',
  dev: 'gate-regress-dev',
} as const
const titles = {
  gate: '关口双入口任务', downstream: '关口下游任务', dev: '跨阶段退回任务',
} as const
const shotDir = resolve('.superpowers/sdd/2026-12-11-gate-stage-regress/shots')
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

function commandRequest(page: Page): Promise<{ reason?: string; operations: Operation[] }> {
  return page.waitForRequest((request) =>
    request.url().endsWith('/api/commands') && request.method() === 'POST')
    .then((request) => request.postDataJSON() as { reason?: string; operations: Operation[] })
}

/** A late POST would land after the click returns; observe a real settle window. */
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
  copyFileSync(path, resolve(mockupDir, name))
  return path
}

async function seedJourney(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: ids.gate, title: titles.gate, nextAction: '核对结果' } },
    { type: 'task.create', input: { id: ids.downstream, title: titles.downstream, nextAction: '接手后续' } },
    { type: 'task.create', input: { id: ids.dev, title: titles.dev, templateId: 'development', nextAction: '实现后再验' } },
    {
      type: 'dependency.add', predecessorId: ids.gate, successorId: ids.downstream,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    },
    ...([ids.gate, ids.dev] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
  ], '把两项任务放到验收关口并挂上下游依赖')
}

test.describe('gate stage picker and honest regression on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[gate-regress] two entries → Escape → unchanged → 退回至执行 → downstream blocked → undo → non-adjacent 退回至实现', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const seeded = await snapshot(request)
    expect(taskById(seeded, ids.gate).stageId).toBe('acceptance')
    expect(taskById(seeded, ids.dev).stageId).toBe('acceptance')
    expect(getAvailability(seeded, ids.downstream).status).toBe('ready')

    // (1) The gate card keeps BOTH entries, with exactly one chip.
    await page.goto(`/?selected=${ids.gate}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.gate}` })
    await expect(card).toBeVisible()
    await expect(card.locator('.task-card-stage-chip')).toHaveCount(1)
    await expect(card.locator('.task-card-stage-chip')).toHaveText('完成任务')
    const picker = card.locator('.task-card-stage-picker')
    await expect(picker).toHaveCount(1)
    await expect(picker).toHaveText('阶段：待验收 ▾')
    await expect(picker).toHaveAttribute('title', '点击选择阶段（可退回更早阶段）')
    await expect(picker).toHaveAttribute('aria-label', '选择阶段：待验收（可退回更早阶段）')
    await expect(picker).toHaveAttribute('data-inspector-action', 'stage')
    const twoEntriesShot = await capture(page, 'gate-regress-a-two-entries.png')

    // (1b) FIX ROUND F2: the quiet picker keeps the shared 44px mobile chip
    // target, and the mobile card never gains horizontal scroll. Measure the
    // real DOM rect like e2e/board-layout.spec.ts measures actionBounds.
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileCard = page.locator('.task-card')
    await expect(mobileCard).toHaveClass(/is-mobile/)
    const mobilePicker = mobileCard.locator('.task-card-stage-picker')
    await expect(mobilePicker).toBeVisible()
    const pickerBounds = await mobilePicker.boundingBox()
    expect(pickerBounds?.width ?? 0).toBeGreaterThanOrEqual(44)
    expect(pickerBounds?.height ?? 0).toBeGreaterThanOrEqual(44)
    const mobileGeometry = await mobileCard.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewportWidth: window.innerWidth,
    }))
    expect(mobileGeometry.scrollWidth).toBeLessThanOrEqual(mobileGeometry.clientWidth)
    expect(mobileGeometry.rootWidth).toBeLessThanOrEqual(mobileGeometry.viewportWidth)
    expect(mobileGeometry.bodyWidth).toBeLessThanOrEqual(mobileGeometry.viewportWidth)
    const mobileShot = await capture(page, 'gate-regress-c-mobile-picker.png')
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(card).toBeVisible()
    await expect(mobileCard).not.toHaveClass(/is-mobile/)

    // (2) The picker opens the neutral stage form; Escape from outside the card
    // cancels ONLY that form, never clicks an entry button or opens another panel.
    await picker.click()
    await expect(page.getByRole('combobox', { name: '调整阶段', exact: true })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('action')).toBe('stage')
    await page.locator('.workspace-search input[type="search"]').focus()
    await page.keyboard.press('Escape')
    await expect(page.getByLabel('调整阶段')).toHaveCount(0)
    expect(new URL(page.url()).searchParams.get('action')).toBeNull()
    await expect(card).toBeVisible()
    await expect(page.getByRole('heading', { name: '确认完成' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: '调整阶段' })).toHaveCount(0)
    await picker.click()
    await expect(page.getByRole('combobox', { name: '调整阶段', exact: true })).toBeVisible()

    // (3) An unchanged selection writes nothing at all.
    let commandPosts = 0
    const countPosts = (request: import('@playwright/test').Request) => {
      if (request.url().endsWith('/api/commands') && request.method() === 'POST') commandPosts += 1
    }
    page.on('request', countPosts)
    await page.getByRole('button', { name: '确认推进', exact: true }).click()
    await expect(page.getByText('阶段未变化，无需推进。')).toBeVisible()
    await settleCommandWindow(page)
    expect(commandPosts).toBe(0)

    // (4) Regressing to 执行 records a regression and re-blocks the downstream.
    await page.getByRole('combobox', { name: '调整阶段', exact: true }).selectOption('work')
    const regressButton = page.getByRole('button', { name: '确认退回', exact: true })
    await expect(regressButton).toBeVisible()
    const regressRequest = commandRequest(page)
    const regressSaved = commandResponse(page)
    await regressButton.click()
    await regressSaved
    expect((await regressRequest).operations).toEqual([{
      type: 'task.stage.change', taskId: ids.gate, stageId: 'work',
      source: 'human-report', summary: '退回至执行',
    }])
    expect((await regressRequest).reason).toBe('人工退回阶段')
    expect(commandPosts).toBe(1)
    await expect(page.getByText('任务阶段已退回。')).toBeVisible()
    await expect.poll(async () => taskById(await snapshot(request), ids.gate).stageId).toBe('work')
    await expect.poll(async () => getAvailability(await snapshot(request), ids.downstream).status).toBe('blocked')
    expect(getAvailability(await snapshot(request), ids.downstream).status).toBe('blocked')
    // FIX ROUND F3: Review Focus 2 is a RENDERED invariant, not just API data.
    // The concise row and graph node must show the downstream blocked again.
    const downstreamRow = page.locator(`.concise-row[data-task-id="${ids.downstream}"]`)
    const downstreamNode = page.locator(`[data-graph-target="${ids.downstream}"][data-graph-target-kind="node"]`)
    await expect(downstreamRow).toContainText('状态：阻塞')
    await expect(downstreamNode).toHaveAttribute('aria-label', /阻塞/)
    await expect(card.locator('.task-card-stage-picker')).toHaveCount(0)
    await expect(card.locator('.task-card-stage-chip')).toHaveText('阶段：执行 ▾')
    const afterRegressShot = await capture(page, 'gate-regress-b-after-regress.png')

    // (5) The undo strip is honest and Ctrl+Z restores the gate handoff.
    const strip = card.locator('.task-card-undo-strip')
    await expect(strip).toContainText('人工退回阶段')
    await card.locator('.task-card-stage-chip').focus()
    const undoSaved = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undoSaved
    await expect.poll(async () => taskById(await snapshot(request), ids.gate).stageId).toBe('acceptance')
    await expect.poll(async () => getAvailability(await snapshot(request), ids.downstream).status).toBe('ready')
    expect(getAvailability(await snapshot(request), ids.downstream).status).toBe('ready')
    await expect(downstreamRow).toContainText('状态：可推进')
    await expect(downstreamNode).toHaveAttribute('aria-label', /可推进/)
    await expect(card.locator('.task-card-stage-chip')).toHaveText('完成任务')
    await expect(card.locator('.task-card-stage-picker')).toHaveText('阶段：待验收 ▾')

    // (6) A non-adjacent regression in the development workflow is equally honest.
    await page.goto(`/?selected=${ids.dev}&inspector=1`)
    const devCard = page.getByRole('complementary', { name: `任务检查器：${titles.dev}` })
    await expect(devCard).toBeVisible()
    await devCard.locator('.task-card-stage-picker').click()
    await expect(page.getByRole('combobox', { name: '调整阶段', exact: true })).toBeVisible()
    await page.getByRole('combobox', { name: '调整阶段', exact: true }).selectOption('implement')
    const devSaved = commandResponse(page)
    const devRequest = commandRequest(page)
    await page.getByRole('button', { name: '确认退回', exact: true }).click()
    await devSaved
    expect((await devRequest).operations).toEqual([{
      type: 'task.stage.change', taskId: ids.dev, stageId: 'implement',
      source: 'human-report', summary: '退回至实现',
    }])
    expect((await devRequest).reason).toBe('人工退回阶段')
    await expect.poll(async () => taskById(await snapshot(request), ids.dev).stageId).toBe('implement')

    await testInfo.attach('gate-stage-regress-evidence', {
      body: JSON.stringify({
        gateTaskId: ids.gate, downstreamTaskId: ids.downstream, devTaskId: ids.dev,
        gateStageId: taskById(await snapshot(request), ids.gate).stageId,
        devStageId: taskById(await snapshot(request), ids.dev).stageId,
        downstreamAvailability: getAvailability(await snapshot(request), ids.downstream),
        screenshots: [twoEntriesShot, afterRegressShot, mobileShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
