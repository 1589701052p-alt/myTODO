import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Task 3 real-SQLite journey: completing a task through the acceptance-gate
 * chip must NOT make its concise row or its graph node vanish. The default
 * scope shows completed tasks (muted with truthful pills); the inverse
 * 「隐藏已完成」 checkbox and ?completed=0 hide them, while ?completed=1 stays
 * a compatible include URL. MIGRATED (归档移出工作台): archived and discarded
 * tasks never appear in the list or the graph, whatever the filter says.
 */
const ids = {
  gate: 'default-show-gate', downstream: 'default-show-downstream',
  archived: 'default-show-archived', discarded: 'default-show-discarded',
  goal: 'default-show-goal', closedChild: 'default-show-closed-child',
} as const
const titles = {
  gate: '默认显示验收任务', downstream: '下游仍可推进',
  archived: '归档对照任务', discarded: '废弃对照任务',
  goal: '含完成步骤的目标', closedChild: '已完成步骤',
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

async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path, fullPage: true })
  return path
}

async function seedJourney(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    ...Object.entries(titles).map(([key, title]) => ({
      type: 'task.create' as const,
      input: {
        id: ids[key as keyof typeof ids], title,
        nextAction: `推进${title}`,
        parentId: key === 'closedChild' ? ids.goal : null,
      },
    })),
    {
      type: 'dependency.add', predecessorId: ids.gate, successorId: ids.downstream,
      role: 'manual', source: 'human-report',
    },
    { type: 'task.stage.change', taskId: ids.gate, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收' },
    { type: 'task.stage.change', taskId: ids.closedChild, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: ids.closedChild },
    { type: 'task.archive', taskId: ids.archived },
    { type: 'task.discard', taskId: ids.discarded, reason: '对照用废弃' },
  ], '准备默认显示已完成的验收旅程')
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}
function node(page: Page, id: string) {
  return page.locator(`[data-graph-target="${id}"]`)
}

test.describe('default show completed on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[default-show-completed] chip completion keeps the row and graph node; hide flag and ?completed=0 remove them', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const seeded = await snapshot(request)
    expect(taskById(seeded, ids.gate).lifecycle).toBe('active')
    expect(taskById(seeded, ids.closedChild).lifecycle).toBe('done')
    expect(getAvailability(seeded, ids.downstream).status).toBe('ready')

    // (a) Before completion: gate row/node plus the done child. Archived and
    // discarded tasks live only in the 归档 view.
    await page.goto('/')
    await expect(row(page, ids.gate)).toBeVisible()
    await expect(node(page, ids.gate)).toBeVisible()
    for (const id of [ids.archived, ids.discarded]) {
      await expect(row(page, id)).toHaveCount(0)
      await expect(node(page, id)).toHaveCount(0)
    }
    await expect(row(page, ids.closedChild)).toContainText('已完成')
    await expect(row(page, ids.closedChild)).toHaveAttribute('data-parent-task-id', ids.goal)
    const beforeShot = await capture(page, 'task3-a-before-complete.png')

    // Complete through the Task 2 acceptance-gate chip.
    await page.goto(`/?selected=${ids.gate}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.gate}` })
    await expect(card).toBeVisible()
    const chip = card.locator('.task-card-stage-chip')
    // Dual-state (gate): the completion entry reads 完成任务, no ▾.
    await expect(chip).toHaveText('完成任务')
    await expect(chip).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    await chip.click()
    await expect(page.getByRole('heading', { name: '确认完成' })).toBeVisible()
    const saved = commandResponse(page)
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await saved
    await expect.poll(async () => taskById(await snapshot(request), ids.gate).lifecycle).toBe('done')

    // (b) The SAME task's row and node remain after completion, muted and truthful.
    await page.goto('/')
    await expect(row(page, ids.gate)).toBeVisible()
    await expect(row(page, ids.gate)).toHaveClass(/is-closed/)
    await expect(row(page, ids.gate).locator('.concise-lifecycle-pill')).toHaveText('已完成')
    await expect(row(page, ids.gate)).toContainText('状态：已结束')
    await expect(node(page, ids.gate)).toBeVisible()
    await expect(node(page, ids.gate)).toHaveAttribute('aria-label', /已结束/)
    await expect(row(page, ids.downstream)).toContainText('状态：可推进')
    expect(getAvailability(await snapshot(request), ids.downstream).status).toBe('ready')
    const afterShot = await capture(page, 'task3-b-after-complete-still-visible.png')

    // ?completed=1 remains a valid include URL (legacy compatibility).
    await page.goto('/?completed=1')
    await expect(row(page, ids.gate)).toBeVisible()
    await expect(node(page, ids.gate)).toBeVisible()

    // ?completed=0 hides completed tasks in both panes; archived and discarded stay out either way.
    await page.goto('/?completed=0')
    await expect(row(page, ids.gate)).toHaveCount(0)
    await expect(node(page, ids.gate)).toHaveCount(0)
    for (const id of [ids.archived, ids.discarded, ids.closedChild]) {
      await expect(row(page, id)).toHaveCount(0)
      await expect(node(page, id)).toHaveCount(0)
    }
    await expect(row(page, ids.downstream)).toBeVisible()
    // The hide flag survives view navigation (URL round-trip).
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '修改历史' }).click()
    await expect(page.locator('.history-panel')).toBeVisible()
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '任务工作台' }).click()
    expect(new URL(page.url()).searchParams.get('completed')).toBe('0')

    // (c) The inverse checkbox hides completed tasks from the default include state too.
    await page.goto('/')
    await expect(row(page, ids.gate)).toBeVisible()
    await page.locator('details.advanced-filters > summary').click()
    const hide = page.getByRole('checkbox', { name: '隐藏已完成' })
    await expect(hide).not.toBeChecked()
    await hide.check()
    await expect(hide).toBeChecked()
    expect(new URL(page.url()).searchParams.get('completed')).toBe('0')
    await expect(row(page, ids.gate)).toHaveCount(0)
    await expect(node(page, ids.gate)).toHaveCount(0)
    await expect(row(page, ids.archived)).toHaveCount(0)
    await expect(node(page, ids.archived)).toHaveCount(0)
    await expect(row(page, ids.discarded)).toHaveCount(0)
    await expect(node(page, ids.discarded)).toHaveCount(0)
    await expect(row(page, ids.closedChild)).toHaveCount(0)
    await expect(node(page, ids.closedChild)).toHaveCount(0)
    const hiddenShot = await capture(page, 'task3-c-hidden-by-checkbox.png')
    await hide.uncheck()
    await expect(row(page, ids.gate)).toBeVisible()
    expect(new URL(page.url()).searchParams.has('completed')).toBe(false)

    await testInfo.attach('default-show-completed-evidence', {
      body: JSON.stringify({
        taskIds: ids,
        gateLifecycle: taskById(await snapshot(request), ids.gate).lifecycle,
        downstream: getAvailability(await snapshot(request), ids.downstream),
        screenshots: [beforeShot, afterShot, hiddenShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
