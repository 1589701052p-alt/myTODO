import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, e2eDatabasePath, openCardAction, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const goalTitle = '容器链父目标'
const childTitle = '容器链子步骤'
const predecessorTitle = '容器链前置'
const shotDir = resolve('.superpowers/sdd/2026-12-08-leftovers-cleanup/shots')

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
  // Only a SUCCESSFUL command POST settles this waiter: a failing save must
  // never look like the operation completed.
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

/** One goal G with exactly one child C and no intra-goal sequence edge. */
async function createGoalWithOneStep(page: Page): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(goalTitle)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(childTitle)
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

/** "新建前置任务" on the PARENT goal creates X and the manual edge X -> G. */
async function createParentPredecessor(page: Page, goalId: string): Promise<void> {
  await page.goto(`/?selected=${goalId}&inspector=1`)
  const card = page.getByRole('complementary', { name: `任务检查器：${goalTitle}` })
  await expect(card).toBeVisible()
  await openCardSection(page, 'relations')
  const relations = page.locator('.task-card-section[data-section-id="relations"]')
  await relations.getByRole('button', { name: '新建前置任务' }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog.getByText('另一任务依赖于该任务')).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(predecessorTitle)
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

async function capture(page: Page, name: string): Promise<void> {
  mkdirSync(shotDir, { recursive: true })
  await page.screenshot({ path: resolve(shotDir, name), fullPage: true })
}

function agendaReasons(current: WorkspaceSnapshot, taskId: string): string[] {
  const agenda = buildAgenda(current)
  const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .find((candidate) => candidate.task.id === taskId)
  if (!item) throw new Error(`Missing agenda item: ${taskId}`)
  return item.reasons
}

test.describe('container-chain unlocking on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[container-chain] X blocks parent G and child C; acceptance and completion hand off to BOTH', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    await createGoalWithOneStep(page)
    const goalOnly = await snapshot(request)
    const goal = taskByTitle(goalOnly, goalTitle)
    const child = taskByTitle(goalOnly, childTitle)
    expect(child.parentId).toBe(goal.id)
    expect(goalOnly.dependencies).toEqual([])

    await createParentPredecessor(page, goal.id)
    const withEdge = await snapshot(request)
    const x = taskByTitle(withEdge, predecessorTitle)
    const edge = withEdge.dependencies.find((dependency) =>
      dependency.predecessorId === x.id && dependency.successorId === goal.id)
    expect(edge).toMatchObject({ kind: 'finish-to-start', source: 'human-report', role: 'manual' })
    expect(withEdge.dependencies).toHaveLength(1)

    // Inherited blocking: the edge is on the PARENT, yet the child is blocked too.
    expect(getAvailability(withEdge, goal.id)).toMatchObject({
      status: 'blocked', blockingDependencyIds: [edge!.id],
    })
    expect(getAvailability(withEdge, child.id)).toMatchObject({
      status: 'blocked', blockingDependencyIds: [edge!.id],
    })
    // RED-on-BASE pin: the unlock simulation must count G AND C, not just G.
    expect(agendaReasons(withEdge, x.id)).toContain('验收或完成后可解锁 2 项工作')
    expect(agendaReasons(withEdge, x.id).some((reason) => reason.startsWith('完成后可解锁 '))).toBe(false)

    await page.goto(`/?selected=${goal.id}&inspector=1`)
    await expect(page.getByRole('region', { name: '工作台依赖图' })).toBeVisible()
    await expect(page.locator(`[data-graph-target="${goal.id}"]`)).toHaveAttribute('aria-label', /阻塞/)
    await expect(page.locator(`[data-graph-target="${child.id}"]`)).toHaveAttribute('aria-label', /阻塞/)
    await expect(page.locator(`.concise-row[data-task-id="${child.id}"]`)).toContainText('状态：阻塞')
    await capture(page, 'a-container-chain-blocked.png')

    // Owner gate: one chip confirm moves X 执行 -> 待验收 (criteria unsatisfied).
    await page.goto(`/?selected=${x.id}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${predecessorTitle}` })
    await expect(card).toBeVisible()
    const dialogs: string[] = []
    page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
    const stageSaved = commandResponse(page)
    await card.locator('.task-card-stage-chip').click()
    await stageSaved
    await expect.poll(() => dialogs.length).toBe(1)

    const accepted = await snapshot(request)
    expect(taskByTitle(accepted, predecessorTitle)).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    expect(getAvailability(accepted, goal.id)).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
    expect(getAvailability(accepted, child.id)).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
    // counted⇒blocked boundary: already-handed-off successors are not counted.
    expect(agendaReasons(accepted, x.id).some((reason) => reason.includes('可解锁'))).toBe(false)

    await page.goto(`/?selected=${goal.id}&inspector=1`)
    await expect(page.locator(`[data-graph-target="${goal.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    await expect(page.locator(`[data-graph-target="${child.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    await expect(page.locator(`.concise-row[data-task-id="${child.id}"]`)).toContainText('状态：可推进')
    await capture(page, 'b-container-chain-ready-at-acceptance.png')

    // Completion is a separate explicit owner confirmation, not a handoff side effect.
    await page.goto(`/?selected=${x.id}&inspector=1`)
    await openCardAction(page, '完成任务')
    const confirmCompletion = page.getByRole('button', { name: '确认完成任务', exact: true })
    await expect(confirmCompletion).toBeVisible()
    const completionSaved = commandResponse(page)
    await confirmCompletion.click()
    await completionSaved
    await expect.poll(async () => taskByTitle(await snapshot(request), predecessorTitle).lifecycle).toBe('done')

    const completed = await snapshot(request)
    expect(getAvailability(completed, goal.id)).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
    expect(getAvailability(completed, child.id)).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })
    await page.goto(`/?selected=${goal.id}&inspector=1`)
    await expect(page.locator(`[data-graph-target="${goal.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    await expect(page.locator(`[data-graph-target="${child.id}"]`)).toHaveAttribute('aria-label', /可推进/)
    await expect(page.locator(`.concise-row[data-task-id="${child.id}"]`)).toContainText('状态：可推进')
    await capture(page, 'c-container-chain-ready-after-completion.png')

    await testInfo.attach('container-chain-evidence', {
      body: JSON.stringify({
        goalId: goal.id, childId: child.id, predecessorId: x.id, edgeId: edge!.id,
        blockedBefore: [getAvailability(withEdge, goal.id).status, getAvailability(withEdge, child.id).status],
        unlockReasonsBefore: agendaReasons(withEdge, x.id),
        readyAtAcceptance: [getAvailability(accepted, goal.id).status, getAvailability(accepted, child.id).status],
        readyAfterCompletion: [getAvailability(completed, goal.id).status, getAvailability(completed, child.id).status],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
