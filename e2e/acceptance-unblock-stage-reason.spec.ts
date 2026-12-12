import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildExecutionRow } from '../src/web/view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../src/web/view-models/performance-selectors'
import { formatAvailabilityReasons } from '../src/web/view-models/task-display'
import { chooseCreateTemplate, e2eDatabasePath, openCardAction, openCardMenu, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const goalTitle = '验收交接目标'
const firstTitle = '准备1'
const secondTitle = '准备2'
const shotDir = resolve('.superpowers/sdd/2026-12-08-acceptance-unblock-stage-reason/shots')

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

function taskByTitle(current: WorkspaceSnapshot, title: string): Task {
  const task = current.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`Missing real SQLite task: ${title}`)
  return task
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

/** Guided create still auto-sequences its two steps; card-added steps are untouched. */
async function createGoalWithTwoSteps(page: Page): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(goalTitle)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(firstTitle)
  await dialog.getByRole('button', { name: '添加一步', exact: true }).click()
  await dialog.getByLabel('第 2 步内容').fill(secondTitle)
  await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

async function capture(page: Page, name: string): Promise<void> {
  mkdirSync(shotDir, { recursive: true })
  await page.screenshot({ path: resolve(shotDir, name), fullPage: true })
}

test.describe('acceptance-stage handoff on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[acceptance-unblock] step 2 becomes 可推进 while step 1 is 待验收 and stays ready after owner completion', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await createGoalWithTwoSteps(page)

    const created = await snapshot(request)
    const first = taskByTitle(created, firstTitle)
    const second = taskByTitle(created, secondTitle)
    const sequence = created.dependencies.find((dependency) =>
      dependency.predecessorId === first.id && dependency.successorId === second.id)
    expect(sequence?.role).toBe('sequence')
    expect(getAvailability(created, second.id)).toMatchObject({
      status: 'blocked', blockingDependencyIds: [sequence!.id],
    })
    const secondRow = page.locator(`.concise-row[data-task-id="${second.id}"]`)
    await page.goto('/')
    await expect(secondRow).toContainText('状态：阻塞')

    // The card chip advances 执行 → 待验收 with ONE owner gate confirm.
    await page.goto(`/?selected=${first.id}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${firstTitle}` })
    await expect(card).toBeVisible()
    const dialogs: string[] = []
    page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
    const stageSaved = commandResponse(page)
    // Dual-state (non-gate): the step chip keeps its 阶段：X ▾ label before the advance.
    await expect(card.locator('.task-card-stage-chip')).toHaveText(/^阶段：.+ ▾$/)
    await card.locator('.task-card-stage-chip').click()
    await stageSaved
    await expect.poll(() => dialogs.length).toBe(1)
    expect(dialogs[0]).toContain('待验收')
    expect(dialogs[0]).toContain('该阶段为验收关口')

    const handoff = await snapshot(request)
    expect(taskByTitle(handoff, firstTitle)).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    expect(getAvailability(handoff, second.id)).toEqual({
      status: 'ready', reasons: [], blockingDependencyIds: [],
    })

    await page.goto(`/?selected=${first.id}&inspector=1`)
    // MIGRATED (label-only): at the owner gate the chip visibly says 完成任务,
    // with no ▾; the stage context lives in the unchanged aria-label/title.
    await expect(card.locator('.task-card-stage-chip')).toHaveText('完成任务')
    await expect(page.getByRole('region', { name: '工作台依赖图' })).toBeVisible()
    await expect(page.locator(`[data-graph-target="${second.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    await expect(page.locator('.dependency-graph-blockers')).toHaveCount(0)
    await expect(secondRow).toContainText('状态：可推进')
    await capture(page, 'a-step2-ready-while-step1-acceptance.png')

    // INVARIANT PIN: an acceptance origin whose successor is ALREADY ready has
    // no newly unlocked work, so unlockCount and impactLabel must be empty.
    const live = await snapshot(request)
    const agenda = buildAgenda(live)
    const firstItem = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .find((item) => item.task.id === first.id)!
    const row = buildExecutionRow(
      live, getSnapshotPerformanceSelectors(live), firstItem, new Date('2026-11-19T12:00:00.000Z'),
    )
    expect(getAvailability(live, second.id).status).toBe('ready')
    expect(row.impactLabel).toBeNull()
    expect(firstItem.reasons.some((reason) => reason.includes('可解锁'))).toBe(false)
    await testInfo.attach('acceptance-origin-unlock-invariant', {
      body: JSON.stringify({
        originStage: taskByTitle(live, firstTitle).stageId,
        successorStatus: getAvailability(live, second.id).status,
        impactLabel: row.impactLabel,
        reasons: firstItem.reasons,
      }, null, 2),
      contentType: 'application/json',
    })

    // Completion is still an explicit owner confirmation, not a side effect of the handoff.
    await page.goto(`/?selected=${first.id}&inspector=1`)
    await openCardAction(page, '完成任务')
    const confirmCompletion = page.getByRole('button', { name: '确认完成任务', exact: true })
    await expect(confirmCompletion).toBeVisible()
    expect(taskByTitle(await snapshot(request), firstTitle).lifecycle).toBe('active')
    const completionSaved = commandResponse(page)
    await confirmCompletion.click()
    await completionSaved
    await expect.poll(async () => taskByTitle(await snapshot(request), firstTitle).lifecycle).toBe('done')

    await page.goto('/')
    await expect(secondRow).toContainText('状态：可推进')
    await expect(page.locator(`[data-graph-target="${second.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    expect(getAvailability(await snapshot(request), second.id)).toMatchObject({
      status: 'ready', blockingDependencyIds: [],
    })
    expect(errors).toEqual([])
  })

  test('[acceptance-unblock] a work-stage predecessor names 执行 in reason consumers and keeps the graph title list', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await createGoalWithTwoSteps(page)

    const created = await snapshot(request)
    const first = taskByTitle(created, firstTitle)
    const second = taskByTitle(created, secondTitle)
    expect(taskByTitle(created, firstTitle).stageId).toBe('work')
    expect(getAvailability(created, second.id)).toMatchObject({ status: 'blocked' })

    await page.goto(`/?selected=${second.id}&inspector=1`)
    await openCardSection(page, 'waiting')
    const waitingSection = page.locator('.task-card-section[data-section-id="waiting"]')
    // ⋯ 展开态 check: the SAME waiting-body reason is read once, after the menu
    // is expanded (the pre-menu duplicate was removed); the reason formatter and
    // the graph remain the other two consumers checked below.
    await openCardMenu(page)
    await expect(waitingSection).toContainText(`前置任务 ${firstTitle} 尚未完成（当前：执行）`)
    expect(formatAvailabilityReasons(created, second.id).join('；')).toContain('（当前：执行）')
    await expect(page.locator('.dependency-graph-blockers')).toContainText(firstTitle)
    await expect(page.locator('.dependency-graph-blockers')).not.toContainText('（当前：执行）')
    await expect(page.locator(`[data-graph-target="${second.id}"]`)).toHaveAttribute('aria-label', /阻塞/)
    await capture(page, 'b-work-stage-blocker-reason.png')

    // Re-shot screenshot (c): a WORK-stage origin still has a genuinely blocked
    // successor, so the renamed impact label and the blocked graph agree in ONE frame.
    const workStageSnapshot = await snapshot(request)
    const agenda = buildAgenda(workStageSnapshot)
    const firstItem = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .find((item) => item.task.id === first.id)!
    const row = buildExecutionRow(
      workStageSnapshot, getSnapshotPerformanceSelectors(workStageSnapshot), firstItem,
      new Date('2026-11-19T12:00:00.000Z'),
    )
    expect(getAvailability(workStageSnapshot, second.id).status).toBe('blocked')
    expect(row.impactLabel).toBe('验收或完成后可解锁 1 项工作')
    expect(firstItem.reasons.some((reason) => reason.startsWith('完成后可解锁 '))).toBe(false)
    await page.evaluate((label) => {
      const badge = document.createElement('div')
      badge.id = 'acceptance-impact-verification'
      badge.textContent = `清单视图模型影响标签：${label}`
      badge.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:99999;background:#0f766e;color:#fff;padding:10px 16px;border-radius:8px;font:14px/1.4 sans-serif;box-shadow:0 2px 8px rgba(0,0,0,.25)'
      document.body.appendChild(badge)
    }, row.impactLabel)
    await capture(page, 'c-agenda-impact-label.png')
    await page.evaluate(() => document.getElementById('acceptance-impact-verification')?.remove())

    await page.goto('/?view=gantt')
    await expect(page.locator('.gantt-view')).toBeVisible()
    await expect(page.locator(`.gantt-task-list-row[data-task-id="${second.id}"] .gantt-task-status`))
      .toHaveAttribute('title', /（当前：执行）/)

    // Comparison renders blocker TITLES by design; its availability row follows
    // getAvailability and stays 阻塞 for a work-stage predecessor.
    await page.goto(`/?compare=${first.id}&compare=${second.id}`)
    await page.getByRole('button', { name: '打开比较（2 项）', exact: true }).click()
    const comparison = page.locator('#task-comparison')
    await expect(comparison.locator('[data-comparison-row="availability"]')).toContainText('阻塞')
    await expect(comparison.locator('[data-comparison-row="blocking"]')).toContainText(firstTitle)
    await expect(comparison.locator('[data-comparison-row="blocking"]')).not.toContainText('（当前：执行）')
    expect(errors).toEqual([])
  })
})
