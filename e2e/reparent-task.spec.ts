import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import { expectTaskValue, menuIds, pickTask, revealTask, taskTrigger } from './task-menu'

/**
 * Standing journey for 「已有的任务可以改上级」: the card's 关系 section moves a
 * child to another parent through the existing task.move command, the parent's
 * stage and every dependency stay unchanged, and Ctrl+Z restores the old parent.
 */
const ids = {
  p1: 'reparent-p1', p2: 'reparent-p2', c: 'reparent-child', sibling: 'reparent-sibling',
  p2Child: 'reparent-p2-child', done: 'reparent-done', predecessor: 'reparent-predecessor',
} as const
const titles = {
  p1: '改上级：原上级', p2: '改上级：新上级', c: '改上级：要搬走的子任务',
  sibling: '改上级：留下的子任务', p2Child: '改上级：新上级的子任务',
  done: '改上级：已完成的候选', predecessor: '改上级：上游依赖',
} as const
const shotDir = resolve('.superpowers/sdd/2026-12-12-create-templates-and-parent-relations/shots')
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

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function capture(page: Page, name: string): Promise<string> {
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(mockupDir, { recursive: true })
  const path = resolve(shotDir, name)
  await page.screenshot({ path })
  copyFileSync(path, resolve(mockupDir, name))
  return path
}

async function seedJourney(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    ...Object.entries(titles).map(([key, title]) => ({
      type: 'task.create' as const,
      input: {
        id: ids[key as keyof typeof ids], title,
        nextAction: `推进${title}`,
        parentId: key === 'c' || key === 'sibling' ? ids.p1 : key === 'p2Child' ? ids.p2 : null,
      },
    })),
    {
      type: 'dependency.add', predecessorId: ids.predecessor, successorId: ids.c,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    },
    { type: 'task.stage.change', taskId: ids.done, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: ids.done },
  ], '准备改上级旅程：两个上级、两个 open 子任务、一项依赖和一个已完成候选')
}

test.describe('changing an existing task parent on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[reparent] 更改上级 → task.move → dependencies unchanged → Ctrl+Z → mobile 44px', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const seeded = await snapshot(request)
    expect(taskById(seeded, ids.c).parentId).toBe(ids.p1)
    expect(taskById(seeded, ids.p2Child).parentId).toBe(ids.p2)
    expect(taskById(seeded, ids.done).lifecycle).toBe('done')
    const dependenciesBefore = seeded.dependencies
    expect(dependenciesBefore).toContainEqual(expect.objectContaining({
      predecessorId: ids.predecessor, successorId: ids.c, role: 'manual',
    }))
    const p1Before = taskById(seeded, ids.p1)

    await page.goto(`/?selected=${ids.c}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.c}` })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await expect(card.getByRole('button', { name: `上级任务：${titles.p1}` })).toBeVisible()
    const changeButton = card.getByRole('button', { name: '更改上级', exact: true })
    await expect(changeButton).toBeVisible()
    const beforeShot = await capture(page, 'reparent-a-relations-before.png')

    // (1) The inline form excludes the task itself and disables closed candidates.
    await changeButton.click()
    const select = taskTrigger(card, '上级任务')
    await expectTaskValue(select, ids.p1)
    await select.click()
    expect(await menuIds(page)).not.toContain(ids.c)
    const closedOption = (await revealTask(page, ids.done))!
    await expect(closedOption).toHaveAttribute('aria-disabled', 'true')
    await expect(closedOption).toContainText('需先重开')
    // The seeded upstream edge (predecessor → c) makes that candidate an unsafe
    // parent: c would inherit its predecessor's blocking under its own subtree.
    const conflictingOption = (await revealTask(page, ids.predecessor))!
    await expect(conflictingOption).toHaveAttribute('aria-disabled', 'true')
    await expect(conflictingOption).toContainText('（与依赖关系冲突）')
    await expect((await revealTask(page, ids.p2))!).not.toHaveAttribute('aria-disabled')
    await page.keyboard.press('Escape')
    await expect(card.getByText('只改归属，依赖关系不变')).toBeVisible()
    await expect(changeButton).toHaveCount(0)
    const formShot = await capture(page, 'reparent-b-inline-form.png')

    // (2) Confirming issues exactly one task.move and only changes the parent.
    const moveRequest = commandRequest(page)
    const moveSaved = commandResponse(page)
    await pickTask(page, select, ids.p2)
    await card.getByRole('button', { name: '确认', exact: true }).click()
    await moveSaved
    expect((await moveRequest).reason).toBe('更改上级任务')
    expect((await moveRequest).operations).toEqual([{
      type: 'task.move', taskId: ids.c, parentId: ids.p2, order: 1,
    }])
    await expect(taskTrigger(card, '上级任务')).toHaveCount(0)
    await expect(card.getByRole('button', { name: `上级任务：${titles.p2}` })).toBeVisible()
    await expect.poll(async () => taskById(await snapshot(request), ids.c).parentId).toBe(ids.p2)
    const moved = await snapshot(request)
    expect(taskById(moved, ids.p1).stageId).toBe(p1Before.stageId)
    expect(taskById(moved, ids.p1).lifecycle).toBe(p1Before.lifecycle)
    expect(moved.dependencies).toEqual(dependenciesBefore)
    const strip = card.locator('.task-card-undo-strip')
    await expect(strip).toContainText('更改上级任务')
    const afterShot = await capture(page, 'reparent-c-after-move.png')

    // (3) Ctrl+Z restores the old parent from real SQLite; dependencies still intact.
    const undoSaved = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undoSaved
    await expect.poll(async () => taskById(await snapshot(request), ids.c).parentId).toBe(ids.p1)
    const undone = await snapshot(request)
    expect(undone.dependencies).toEqual(dependenciesBefore)
    expect(taskById(undone, ids.p1).stageId).toBe(p1Before.stageId)
    await expect(card.getByRole('button', { name: `上级任务：${titles.p1}` })).toBeVisible()
    const undoShot = await capture(page, 'reparent-d-after-undo.png')

    // (4) Pin 5: the 390px mobile journey keeps every new control at >=44px.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('.task-card')).toHaveClass(/is-mobile/)
    // Mobile renders the floating card as a dialog, not a complementary landmark.
    const mobileCard = page.getByRole('dialog', { name: `任务检查器：${titles.c}` })
    await expect(mobileCard).toBeVisible()
    await openCardSection(page, 'relations')
    await expect(mobileCard.getByRole('button', { name: '更改上级', exact: true })).toBeVisible()
    const triggerHeight = (await mobileCard.getByRole('button', { name: '更改上级', exact: true }).boundingBox())?.height ?? 0
    expect(triggerHeight).toBeGreaterThanOrEqual(44)
    await mobileCard.getByRole('button', { name: '更改上级', exact: true }).click()
    for (const control of [
      taskTrigger(mobileCard, '上级任务'),
      mobileCard.getByRole('button', { name: '确认', exact: true }),
      mobileCard.getByRole('button', { name: '取消', exact: true }),
    ]) {
      const bounds = await control.boundingBox()
      expect(bounds?.height ?? 0, 'mobile control height').toBeGreaterThanOrEqual(44)
    }
    const mobileGeometry = await page.evaluate(() => ({
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewportWidth: window.innerWidth,
    }))
    expect(mobileGeometry.rootWidth).toBeLessThanOrEqual(mobileGeometry.viewportWidth)
    expect(mobileGeometry.bodyWidth).toBeLessThanOrEqual(mobileGeometry.viewportWidth)
    const mobileShot = await capture(page, 'reparent-e-mobile-44px.png')

    await testInfo.attach('reparent-task-evidence', {
      body: JSON.stringify({
        childId: ids.c, fromParent: ids.p1, toParent: ids.p2,
        parentAfterUndo: taskById(await snapshot(request), ids.c).parentId,
        dependenciesUnchanged: JSON.stringify(undone.dependencies) === JSON.stringify(dependenciesBefore),
        screenshots: [beforeShot, formShot, afterShot, undoShot, mobileShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  test('[fixwave] 更改上级 disables a transitive parent deadlock', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'fw-x', title: '护栏 X' } },
      { type: 'task.create', input: { id: 'fw-y', title: '护栏 Y' } },
      { type: 'task.create', input: { id: 'fw-q', title: '护栏 Q', parentId: 'fw-y' } },
      { type: 'task.create', input: { id: 'fw-t', title: '护栏 T' } },
      { type: 'task.create', input: { id: 'fw-e', title: '护栏 E', parentId: 'fw-t' } },
      { type: 'task.create', input: { id: 'fw-o', title: '护栏 O' } },
      { type: 'task.create', input: { id: 'fw-free', title: '护栏无关任务' } },
      { type: 'dependency.add', predecessorId: 'fw-x', successorId: 'fw-y',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'fw-e', successorId: 'fw-o',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
      { type: 'dependency.add', predecessorId: 'fw-o', successorId: 'fw-x',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ], '准备改上级传递性死锁夹具')

    await page.goto('/?selected=fw-t&inspector=1')
    const card = page.getByRole('complementary', { name: '任务检查器：护栏 T' })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await card.getByRole('button', { name: '更改上级', exact: true }).click()
    const select = taskTrigger(card, '上级任务')
    await select.click()
    for (const id of ['fw-q', 'fw-x', 'fw-y']) {
      const option = (await revealTask(page, id))!
      await expect(option).toHaveAttribute('aria-disabled', 'true')
      await expect(option).toContainText('（与依赖关系冲突）')
    }
    const safe = (await revealTask(page, 'fw-free'))!
    await expect(safe).not.toHaveAttribute('aria-disabled')
    await expect(safe).not.toContainText('与依赖关系冲突')
    const shot = await capture(page, 'fixwave-reparent-transitive-disabled.png')
    await testInfo.attach('fixwave-reparent-evidence', {
      body: JSON.stringify({ screenshot: shot, pageErrors: errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
