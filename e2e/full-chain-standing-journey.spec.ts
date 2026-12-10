import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Standing full-chain journey (Task 1 → Task 2 → Task 3), one real-SQLite
 * scenario on the DISPOSABLE e2e DB. goal › 第一步 (two children) and 第二步
 * (depends on 第一步, own child for inheritance). Both children completed
 * through the real UI must auto-advance 第一步 to 待验收 with one exact system
 * entry; the stage chip then completes 第一步; its row AND graph node must stay
 * visible (已完成/已结束) while the downstream pair stays 可推进.
 * Deterministic: every wait is a command response, an expect.poll on the real
 * snapshot, or a condition-based locator assertion; no sleeps/retries.
 */
const ids = {
  goal: 'chain-goal', first: 'chain-first', prep1: 'chain-prep-1', prep2: 'chain-prep-2',
  second: 'chain-second', exec1: 'chain-exec-1',
} as const
const titles = {
  goal: '全链路目标', first: '第一步：准备', prep1: '准备甲', prep2: '准备乙',
  second: '第二步：执行', exec1: '执行甲',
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

function commandRequest(page: Page): Promise<{ reason: string; operations: Operation[] }> {
  return page.waitForRequest((request) =>
    request.url().endsWith('/api/commands') && request.method() === 'POST')
    .then((request) => request.postDataJSON() as { reason: string; operations: Operation[] })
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
    ...([ids.prep1, ids.prep2] as const).map((taskId) => ({
      type: 'task.stage.change' as const, taskId, stageId: 'acceptance',
      source: 'human-report' as const, summary: '推进至待验收',
    })),
  ], '准备全链路验收旅程')
}

/** The real UI path ⋯ → 完成任务 → 确认完成任务 for the two leaf children. */
async function completeThroughCard(page: Page, id: string, title: string): Promise<void> {
  await page.goto(`/?selected=${id}&inspector=1`)
  const card = page.getByRole('complementary', { name: `任务检查器：${title}` })
  await expect(card).toBeVisible()
  await openCardAction(page, '完成任务')
  const confirm = page.getByRole('button', { name: '确认完成任务', exact: true })
  await expect(confirm).toBeVisible()
  const saved = commandResponse(page)
  await confirm.click()
  await saved
  await expect.poll(async () => taskById(await snapshot(page.request), id).lifecycle).toBe('done')
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}
function node(page: Page, id: string) {
  return page.locator(`[data-graph-target="${id}"]`)
}

async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path, fullPage: true })
  return path
}

test.describe('standing full chain on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[full-chain] two children → 待验收 + system entry → downstream 可推进 → chip completion keeps row and node', async ({ page, request }, testInfo) => {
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
    // INVARIANT: counted⇒blocked, including the inherited child of 第二步.
    for (const id of [ids.second, ids.exec1]) {
      expect(getAvailability(initial, id).status, `blocked ${id}`).toBe('blocked')
    }
    await expect(row(page, ids.second)).toContainText('状态：阻塞')
    await expect(row(page, ids.exec1)).toContainText('状态：阻塞')
    await expect(node(page, ids.second)).toHaveAttribute('aria-label', /阻塞/)

    // Link 1: both children completed through the real UI.
    await completeThroughCard(page, ids.prep1, titles.prep1)
    const afterFirstChild = await snapshot(request)
    expect(taskById(afterFirstChild, ids.first).stageId).toBe('work')
    expect(afterFirstChild.progressEntries.filter((entry) => entry.kind === 'system')).toEqual([])

    await completeThroughCard(page, ids.prep2, titles.prep2)
    // Link 2: the exact Task 1 auto-advance + system provenance.
    const handedOff = await snapshot(request)
    expect(taskById(handedOff, ids.first)).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    const systemEntries = handedOff.progressEntries.filter((entry) => entry.kind === 'system')
    expect(systemEntries).toHaveLength(1)
    expect(systemEntries[0]).toMatchObject({
      taskId: ids.first, kind: 'system', summary: systemSummary,
      observedStageId: 'acceptance', conflict: false,
    })
    await page.goto(`/?selected=${ids.first}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.first}` })
    await expect(card).toBeVisible()
    // Link 2 visible pin (MIGRATED): the gate chip reads 完成任务 with no ▾
    // (the caret implied a dropdown); the label-only change leaves the journey intact.
    await expect(card.locator('.task-card-stage-chip')).toHaveText('完成任务')

    // Link 3: acceptance handoff unlocks 第二步 and its inherited child.
    await page.goto('/')
    for (const id of [ids.second, ids.exec1]) {
      await expect(row(page, id)).toContainText('状态：可推进')
      await expect(node(page, id)).toHaveAttribute('aria-label', /可推进/)
      expect(getAvailability(handedOff, id)).toEqual({
        status: 'ready', reasons: [], blockingDependencyIds: [],
      })
    }

    // Link 4: the stage chip itself is the completion entry (Task 2).
    await page.goto(`/?selected=${ids.first}&inspector=1`)
    await expect(card).toBeVisible()
    const chip = card.locator('.task-card-stage-chip')
    await expect(chip).toHaveText('完成任务')
    await expect(chip).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    await chip.click()
    await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('action')).toBe('complete')
    const chipCommand = commandRequest(page)
    const chipSaved = commandResponse(page)
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await chipSaved
    expect((await chipCommand).reason).toBe('确认任务完成')
    expect((await chipCommand).operations).toEqual([{ type: 'task.complete', taskId: ids.first }])
    await expect.poll(async () => taskById(await snapshot(request), ids.first).lifecycle).toBe('done')

    // Link 5: default 清单 + 图 keep the SAME task visible and truthful.
    await page.goto('/')
    await expect(row(page, ids.first)).toBeVisible()
    await expect(row(page, ids.first)).toHaveClass(/is-closed/)
    await expect(row(page, ids.first).locator('.concise-lifecycle-pill')).toHaveText('已完成')
    await expect(row(page, ids.first)).toContainText('状态：已结束')
    await expect(node(page, ids.first)).toBeVisible()
    await expect(node(page, ids.first)).toHaveAttribute('aria-label', /已结束/)
    const completed = await snapshot(request)
    expect(taskById(completed, ids.first)).toMatchObject({ stageId: 'acceptance', lifecycle: 'done' })
    expect(completed.progressEntries.filter((entry) => entry.kind === 'system')).toHaveLength(1)

    // Manual order stays the ONLY position key: no completed row jumps to the bottom.
    const displayIds = await page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
      rows.map((element) => element.getAttribute('data-task-id')))
    const manualRoots = completed.tasks
      .filter((task) => task.parentId === null)
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
      .map((task) => task.id)
    expect(displayIds.filter((id) => manualRoots.includes(id ?? ''))).toEqual(manualRoots)

    // Link 6: the acceptance handoff remains open after the owner completion.
    for (const id of [ids.second, ids.exec1]) {
      await expect(row(page, id)).toContainText('状态：可推进')
      await expect(node(page, id)).toHaveAttribute('aria-label', /可推进/)
      expect(getAvailability(completed, id)).toEqual({
        status: 'ready', reasons: [], blockingDependencyIds: [],
      })
    }
    const finalShot = await capture(page, 'task3-final-wave-chain-complete.png')
    await testInfo.attach('full-chain-standing-journey', {
      body: JSON.stringify({
        taskIds: ids,
        first: taskById(completed, ids.first),
        systemEntries: completed.progressEntries.filter((entry) => entry.kind === 'system'),
        displayIds,
        manualRoots,
        downstream: [ids.second, ids.exec1].map((id) => getAvailability(completed, id)),
        screenshot: finalShot,
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
