import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Standing journey for 「关系里可以添加已有任务」: the card's 关系 section links
 * an existing task through dependency.add, Ctrl+Z restores the graph in one
 * changeset, and unsafe candidate types are greyed out with their reason.
 */
const ids = {
  a: 'relation-add-a', b: 'relation-add-b', p: 'relation-add-parent', d: 'relation-add-done',
} as const
const titles = {
  a: '添加关系：当前任务', b: '添加关系：无关系的任务',
  p: '添加关系：上级任务', d: '添加关系：已完成任务',
} as const
const shotDir = resolve('.superpowers/sdd/2026-12-12-step-sequence-and-relation-adjust/shots')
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
  await page.screenshot({ path, fullPage: true })
  copyFileSync(path, resolve(mockupDir, name))
  return path
}

async function seedJourney(request: APIRequestContext): Promise<void> {
  const create = (key: keyof typeof titles) => ({
    type: 'task.create' as const,
    input: {
      id: ids[key], title: titles[key],
      nextAction: `推进${titles[key]}`,
      parentId: key === 'a' ? ids.p : null,
    },
  })
  await apiCommand(request, [
    // The parent must exist before the child that names it.
    create('p'), create('b'), create('a'), create('d'),
    { type: 'task.stage.change', taskId: ids.d, stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: ids.d },
  ], '准备添加关系旅程：当前任务、无关任务、上级与已完成候选')
}

test.describe('adding a relation from the relations section on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[relation-add] ＋ 添加关系 → B → A → Ctrl+Z → disabled lineage → mobile 44px', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedJourney(request)

    const seeded = await snapshot(request)
    expect(seeded.dependencies).toEqual([])
    expect(taskById(seeded, ids.a).parentId).toBe(ids.p)
    expect(taskById(seeded, ids.d).lifecycle).toBe('done')

    await page.goto(`/?selected=${ids.a}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.a}` })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    const trigger = card.getByRole('button', { name: '＋ 添加关系' })
    await expect(trigger).toBeVisible()
    const beforeShot = await capture(page, 'relation-add-a-relations-before.png')

    // (1) The inline form links an EXISTING task through exactly one dependency.add.
    await trigger.click()
    const taskPicker = card.getByLabel('选择任务')
    const typePicker = card.getByLabel('关系类型')
    await expect(taskPicker.locator(`option[value="${ids.a}"]`)).toHaveCount(0)
    await expect(typePicker).toBeDisabled()
    await taskPicker.selectOption(ids.b)
    await typePicker.selectOption('depends-on')
    await expect(typePicker.locator('option[value="depends-on"]')).toContainText('该任务依赖于它')
    const formShot = await capture(page, 'relation-add-b-inline-form.png')

    const addRequest = commandRequest(page)
    const addSaved = commandResponse(page)
    await card.getByRole('button', { name: '确认', exact: true }).click()
    await addSaved
    expect((await addRequest).reason).toBe('添加任务关系')
    expect((await addRequest).operations).toEqual([{
      type: 'dependency.add', predecessorId: ids.b, successorId: ids.a,
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    }])
    await expect(card.getByLabel('选择任务')).toHaveCount(0)
    const added = await snapshot(request)
    expect(added.dependencies).toContainEqual(expect.objectContaining({
      predecessorId: ids.b, successorId: ids.a, kind: 'finish-to-start', role: 'manual',
    }))
    expect(added.dependencies).toHaveLength(1)
    const strip = card.locator('.task-card-undo-strip')
    await expect(strip).toContainText('添加任务关系')
    const afterShot = await capture(page, 'relation-add-c-after-add.png')

    // (2) Ctrl+Z restores the graph in one changeset.
    const undoSaved = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undoSaved
    await expect.poll(async () => (await snapshot(request)).dependencies.length).toBe(0)
    await expect(card.getByRole('button', { name: `该任务依赖于：${titles.b}` })).toHaveCount(0)
    const undoShot = await capture(page, 'relation-add-d-after-undo.png')

    // (3) Unsafe options are never offered: an ancestor is lineage-blocked,
    //     a done predecessor is entirely fine.
    await trigger.click()
    await taskPicker.selectOption(ids.p)
    for (const type of ['depends-on', 'blocks']) {
      const option = typePicker.locator(`option[value="${type}"]`)
      await expect(option).toBeDisabled()
      await expect(option).toContainText('（上级与下级之间不能建依赖）')
    }
    await expect(typePicker.locator('option[value="related"]')).toBeEnabled()
    await expect(typePicker).toHaveValue('related')
    const lineageShot = await capture(page, 'relation-add-e-lineage-disabled.png')

    await taskPicker.selectOption(ids.d)
    for (const type of ['depends-on', 'blocks', 'related']) {
      await expect(typePicker.locator(`option[value="${type}"]`)).toBeEnabled()
    }
    await card.getByRole('button', { name: '取消', exact: true }).click()
    await expect(card.getByLabel('选择任务')).toHaveCount(0)

    // (4) The 390px journey keeps every new control at >=44px without overflow.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('.task-card')).toHaveClass(/is-mobile/)
    const mobileCard = page.getByRole('dialog', { name: `任务检查器：${titles.a}` })
    await expect(mobileCard).toBeVisible()
    await openCardSection(page, 'relations')
    const mobileTrigger = mobileCard.getByRole('button', { name: '＋ 添加关系' })
    await expect(mobileTrigger).toBeVisible()
    expect((await mobileTrigger.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
    await mobileTrigger.click()
    for (const control of [
      mobileCard.getByLabel('选择任务'),
      mobileCard.getByLabel('关系类型'),
      mobileCard.getByRole('button', { name: '确认', exact: true }),
      mobileCard.getByRole('button', { name: '取消', exact: true }),
    ]) {
      expect((await control.boundingBox())?.height ?? 0, 'mobile control height').toBeGreaterThanOrEqual(44)
    }
    const mobileGeometry = await page.evaluate(() => ({
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewportWidth: window.innerWidth,
    }))
    expect(mobileGeometry.rootWidth).toBeLessThanOrEqual(mobileGeometry.viewportWidth)
    expect(mobileGeometry.bodyWidth).toBeLessThanOrEqual(mobileGeometry.viewportWidth)
    const mobileShot = await capture(page, 'relation-add-f-mobile-44px.png')

    await testInfo.attach('relation-add-evidence', {
      body: JSON.stringify({
        addedEdge: { from: ids.b, to: ids.a },
        dependenciesAfterUndo: (await snapshot(request)).dependencies.length,
        screenshots: [beforeShot, formShot, afterShot, undoShot, lineageShot, mobileShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
