import AxeBuilder from '@axe-core/playwright'
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { buildAgenda } from '../src/shared/agenda'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, dismissFloatingCard, openCardAction, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Task 3 e2e RED pin / self-verify journey on the real SQLite workbench.
 * The OPEN card is the PREDECESSOR X of a chain that includes a container goal
 * (D with child DC), so N mirrors the inherited agenda projection. Downstream
 * completion and the 待验收 handoff change N through the real UI/command path.
 */
const ids = {
  x: 'influence-x', a: 'influence-a', b: 'influence-b', c: 'influence-c',
  d: 'influence-d', dc: 'influence-dc',
} as const
const titles = {
  x: '影响数前置', a: '影响数中间层', b: '影响数末端一', c: '影响数末端二',
  d: '影响数旁支父目标', dc: '影响数旁支子步骤',
} as const
const line = (n: number) => `完成/验收后可解锁 ${n} 项下游`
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

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string): Promise<void> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

function commandResponse(page: Page): Promise<Response> {
  // Only a SUCCESSFUL command POST settles this waiter (call sites still
  // assert ok() with the response body for diagnostics).
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

/** X -> A -> B -> C and X -> D (parent of DC); D/DC are inherited successors. */
async function seedChain(request: APIRequestContext): Promise<void> {
  const operations: Operation[] = [
    ...Object.entries(titles).map(([key, title]) => ({
      type: 'task.create' as const,
      input: {
        id: ids[key as keyof typeof ids], title,
        nextAction: `推进${title}`,
        parentId: key === 'dc' ? ids.d : null,
      },
    })),
    { type: 'dependency.add', predecessorId: ids.x, successorId: ids.a, role: 'manual', source: 'human-report' },
    { type: 'dependency.add', predecessorId: ids.a, successorId: ids.b, role: 'manual', source: 'human-report' },
    { type: 'dependency.add', predecessorId: ids.b, successorId: ids.c, role: 'manual', source: 'human-report' },
    { type: 'dependency.add', predecessorId: ids.x, successorId: ids.d, role: 'manual', source: 'human-report' },
  ]
  await apiCommand(request, operations, '准备卡片影响数链')
}

function reasonCount(current: WorkspaceSnapshot, taskId: string): number {
  const agenda = buildAgenda(current)
  const item = [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
    .find((candidate) => candidate.task.id === taskId)
  const reason = item?.reasons.find((candidate) => /^验收或完成后可解锁 \d+ 项工作$/.test(candidate))
  return reason ? Number(reason.match(/\d+/)![0]) : 0
}

async function openInfluenceCard(page: Page): Promise<void> {
  await page.goto(`/?selected=${ids.x}&inspector=1`)
  await expect(page.getByRole('complementary', { name: `任务检查器：${titles.x}` })).toBeVisible()
  await openCardSection(page, 'relations')
}

function relations(page: Page) {
  return page.locator('.task-card-section[data-section-id="relations"]')
}

function influence(page: Page) {
  return relations(page).locator('[data-unlock-count]')
}

async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  const path = resolve(shotDir, name)
  const anchor = await influence(page).count() > 0
    ? influence(page).first()
    : relations(page).locator('.task-card-section-head')
  await anchor.scrollIntoViewIfNeeded()
  await relations(page).screenshot({ path })
  await page.screenshot({ path: path.replace('.png', '-full.png'), fullPage: true })
  return path
}

/** One owner-gate chip confirm moves a task 执行 → 待验收 through the real UI. */
async function advanceToAcceptance(page: Page, taskTitle: string): Promise<string[]> {
  const card = page.getByRole('complementary', { name: `任务检查器：${taskTitle}` })
  await expect(card).toBeVisible()
  const dialogs: string[] = []
  page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
  const saved = commandResponse(page)
  await card.locator('.task-card-stage-chip').click()
  const response = await saved
  expect(response.ok(), await response.text()).toBe(true)
  await expect.poll(() => dialogs.length).toBe(1)
  return dialogs
}

test.describe('card 关系区 unlock influence on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[unlock-influence] N>0 → N changes after downstream handoff/completion → line disappears at X 待验收', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedChain(request)

    const initial = await snapshot(request)
    expect(initial.tasks).toHaveLength(6)
    expect(initial.dependencies).toHaveLength(4)
    expect(taskByTitle(initial, titles.dc).parentId).toBe(ids.d)
    // INVARIANT: all five successors in X's projection are currently blocked,
    // including the inherited container child DC.
    for (const id of [ids.a, ids.b, ids.c, ids.d, ids.dc]) {
      expect(getAvailability(initial, id).status, `blocked ${id}`).toBe('blocked')
    }
    expect(reasonCount(initial, ids.x)).toBe(5)

    // 1) The opened predecessor card shows ONE exact line with the agenda's N.
    await openInfluenceCard(page)
    await expect(influence(page)).toHaveCount(1)
    await expect(influence(page)).toHaveText(line(5))
    await expect(influence(page)).toHaveAttribute('data-unlock-count', '5')
    await expect(relations(page).getByRole('button', { name: /完成\/验收后可解锁/ })).toHaveCount(0)
    expect(await page.locator('.task-card').evaluate((element) => element.getBoundingClientRect().width)).toBe(620)
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    const serious = axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))
    expect(serious).toEqual([])
    const shownPath = await capture(page, 'task-3-a-relations-unlock-5.png')
    // No list clutter: the line exists only inside the opened card's 关系 body.
    await dismissFloatingCard(page)
    await expect(page.locator('[data-unlock-count]')).toHaveCount(0)

    // 2) A's owner handoff to 待验收 makes B ready, so B/C leave X's projection:
    //    A itself is still blocked by X, and the container pair D/DC stays blocked (5 -> 3).
    await page.goto(`/?selected=${ids.a}&inspector=1`)
    const aDialogs = await advanceToAcceptance(page, titles.a)
    await expect.poll(async () => taskByTitle(await snapshot(request), titles.a).stageId).toBe('acceptance')
    const afterAHandoff = await snapshot(request)
    expect(getAvailability(afterAHandoff, ids.b).status).toBe('ready')
    expect(getAvailability(afterAHandoff, ids.c).status).toBe('blocked')
    expect(reasonCount(afterAHandoff, ids.x)).toBe(3)
    await openInfluenceCard(page)
    await expect(influence(page)).toHaveText(line(3))
    await expect(influence(page)).toHaveAttribute('data-unlock-count', '3')
    const handedOffPath = await capture(page, 'task-3-b-relations-unlock-3.png')

    // 3) Completing A through the real UI removes the A branch from X's walk;
    //    only the inherited container pair D/DC is still counted (3 -> 2).
    await page.goto(`/?selected=${ids.a}&inspector=1`)
    await openCardAction(page, '完成任务')
    const confirmCompletion = page.getByRole('button', { name: '确认完成任务', exact: true })
    await expect(confirmCompletion).toBeVisible()
    // A is still blocked by X: the completion form asks ONE blocked-exception confirm.
    const completionDialogs: string[] = []
    page.once('dialog', async (dialog) => { completionDialogs.push(dialog.message()); await dialog.accept() })
    const completionSaved = commandResponse(page)
    await confirmCompletion.click()
    const completionResponse = await completionSaved
    expect(completionResponse.ok(), await completionResponse.text()).toBe(true)
    await expect.poll(() => completionDialogs.length).toBe(1)
    expect(completionDialogs[0]).toContain('异常完成')
    await expect.poll(async () => taskByTitle(await snapshot(request), titles.a).lifecycle).toBe('done')

    const afterCompletion = await snapshot(request)
    expect(reasonCount(afterCompletion, ids.x)).toBe(2)
    expect(getAvailability(afterCompletion, ids.d).status).toBe('blocked')
    expect(getAvailability(afterCompletion, ids.dc).status).toBe('blocked')
    await openInfluenceCard(page)
    await expect(influence(page)).toHaveText(line(2))
    await expect(influence(page)).toHaveAttribute('data-unlock-count', '2')
    const changedPath = await capture(page, 'task-3-c-relations-unlock-2.png')

    // 4) X's own 待验收 handoff makes D/DC ready: counted⇒blocked drops N to 0,
    //    so the line disappears with no placeholder (空字段不占位).
    await page.goto(`/?selected=${ids.x}&inspector=1`)
    const xDialogs = await advanceToAcceptance(page, titles.x)
    await expect.poll(async () => taskByTitle(await snapshot(request), titles.x).stageId).toBe('acceptance')

    const afterHandoff = await snapshot(request)
    expect(getAvailability(afterHandoff, ids.d).status).toBe('ready')
    expect(getAvailability(afterHandoff, ids.dc).status).toBe('ready')
    expect(reasonCount(afterHandoff, ids.x)).toBe(0)
    await openInfluenceCard(page)
    await expect(influence(page)).toHaveCount(0)
    await expect(relations(page)).not.toContainText('完成/验收后可解锁')
    await expect(relations(page).locator('.inspector-relations')).toBeVisible()
    const hiddenPath = await capture(page, 'task-3-d-relations-no-line.png')

    await testInfo.attach('card-unlock-influence-evidence', {
      body: JSON.stringify({
        taskIds: ids,
        counts: {
          initial: reasonCount(initial, ids.x),
          afterDownstreamHandoff: reasonCount(afterAHandoff, ids.x),
          afterDownstreamCompletion: reasonCount(afterCompletion, ids.x),
          afterOwnerHandoff: reasonCount(afterHandoff, ids.x),
        },
        cardWidth: 620,
        seriousAxeViolations: serious.length,
        dialogs: { downstreamStage: aDialogs, downstreamCompletion: completionDialogs, ownerStage: xDialogs },
        screenshots: [shownPath, handedOffPath, changedPath, hiddenPath],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
