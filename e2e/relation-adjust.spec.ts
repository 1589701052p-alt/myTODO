import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import { menuIds, pickTask, taskTrigger } from './task-menu'

/**
 * Standing journey for 「关系里可以添加已有任务」: the card's 关系 section links
 * an existing task through dependency.add, Ctrl+Z restores the graph in one
 * changeset, and unsafe candidate types are greyed out with their reason.
 */
const ids = {
  a: 'relation-add-a', b: 'relation-add-b', p: 'relation-add-parent', d: 'relation-add-done',
  c: 'relation-adjust-convert',
} as const
const titles = {
  a: '添加关系：当前任务', b: '添加关系：无关系的任务',
  p: '添加关系：上级任务', d: '添加关系：已完成任务',
  c: '调整关系：转换候选',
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

function edgeOf(
  current: WorkspaceSnapshot,
  predecessorId: string,
  successorId: string,
  kind: Dependency['kind'],
): Dependency {
  const edge = current.dependencies.find((dependency) =>
    dependency.predecessorId === predecessorId
    && dependency.successorId === successorId
    && dependency.kind === kind)
  if (!edge) throw new Error(`Missing real SQLite edge: ${predecessorId} → ${successorId} (${kind})`)
  return edge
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

function activeLabel(page: Page): Promise<string | null> {
  return page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? null)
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
    const taskPicker = taskTrigger(card, '选择任务')
    const typePicker = card.getByLabel('关系类型')
    await taskPicker.click()
    expect(await menuIds(page)).not.toContain(ids.a)
    await expect(typePicker).toBeDisabled()
    await pickTask(page, taskPicker, ids.b)
    await typePicker.selectOption('depends-on')
    await expect(typePicker.locator('option[value="depends-on"]')).toContainText('依赖于')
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
    await expect(taskTrigger(card, '选择任务')).toHaveCount(0)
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
    await expect(card.getByRole('button', { name: `依赖于：${titles.b}` })).toHaveCount(0)
    const undoShot = await capture(page, 'relation-add-d-after-undo.png')

    // (3) Unsafe options are never offered: an ancestor is lineage-blocked,
    //     a done predecessor is entirely fine.
    await trigger.click()
    await pickTask(page, taskPicker, ids.p)
    for (const type of ['depends-on', 'blocks']) {
      const option = typePicker.locator(`option[value="${type}"]`)
      await expect(option).toBeDisabled()
      await expect(option).toContainText('（上级与下级之间不能建依赖）')
    }
    await expect(typePicker.locator('option[value="related"]')).toBeEnabled()
    await expect(typePicker).toHaveValue('related')
    const lineageShot = await capture(page, 'relation-add-e-lineage-disabled.png')

    await pickTask(page, taskPicker, ids.d)
    for (const type of ['depends-on', 'blocks', 'related']) {
      await expect(typePicker.locator(`option[value="${type}"]`)).toBeEnabled()
    }
    await card.getByRole('button', { name: '取消', exact: true }).click()
    await expect(taskTrigger(card, '选择任务')).toHaveCount(0)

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
      taskTrigger(mobileCard, '选择任务'),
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
  test('[fixwave] G1 refuses the second relation that closes a wait-for cycle', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    const create = (id: string, title: string, parentId: string | null = null) => ({
      type: 'task.create' as const,
      input: { id, title, nextAction: `推进${title}`, parentId },
    })
    // A › B (leaf), X, and the already-existing "X 依赖于 A" edge (A → X).
    await apiCommand(request, [
      create('g1-a', 'G1 上级 A'), create('g1-x', 'G1 外部 X'), create('g1-b', 'G1 叶子 B', 'g1-a'),
    ], '准备 G1 夹具：上级、叶子与外部任务')
    await apiCommand(request, [
      { type: 'dependency.add', predecessorId: 'g1-a', successorId: 'g1-x',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ], '准备 G1 夹具：X 依赖于 A')

    await page.goto('/?selected=g1-b&inspector=1')
    const card = page.getByRole('complementary', { name: '任务检查器：G1 叶子 B' })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await card.getByRole('button', { name: '＋ 添加关系' }).click()
    const taskPicker = taskTrigger(card, '选择任务')
    const typePicker = card.getByLabel('关系类型')
    await pickTask(page, taskPicker, 'g1-x')
    const unsafe = typePicker.locator('option[value="depends-on"]')
    await expect(unsafe).toBeDisabled()
    await expect(unsafe).toContainText('（会形成循环）')
    // The genuinely safe direction remains selectable (the rule is not over-conservative).
    await expect(typePicker.locator('option[value="blocks"]')).toBeEnabled()
    await expect(typePicker.locator('option[value="related"]')).toBeEnabled()
    const shot = await capture(page, 'fixwave-g1-second-relation-disabled.png')
    await testInfo.attach('fixwave-g1-evidence', {
      body: JSON.stringify({ dependencies: (await snapshot(request)).dependencies.length, screenshot: shot, pageErrors: errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
  test('[fixwave2] a stale relation form asks for a new type instead of submitting one', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    const posted: Array<{ reason?: string; operations: Operation[] }> = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (candidate) => {
      if (candidate.url().endsWith('/api/commands') && candidate.method() === 'POST') {
        posted.push(candidate.postDataJSON() as { reason?: string; operations: Operation[] })
      }
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    const create = (id: string, title: string, parentId: string | null = null) => ({
      type: 'task.create' as const,
      input: { id, title, nextAction: `推进${title}`, parentId },
    })
    // A › B (leaf), X; no edges at first.
    await apiCommand(request, [
      create('stale-a', '陈旧上级 A'), create('stale-x', '陈旧外部 X'),
      create('stale-b', '陈旧叶子 B', 'stale-a'),
    ], '准备陈旧关系表单夹具')

    await page.goto('/?selected=stale-b&inspector=1')
    const card = page.getByRole('complementary', { name: '任务检查器：陈旧叶子 B' })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await card.getByRole('button', { name: '＋ 添加关系' }).click()
    await pickTask(page, taskTrigger(card, '选择任务'), 'stale-x')
    await card.getByLabel('关系类型').selectOption('depends-on')
    await expect(card.getByLabel('关系类型')).toHaveValue('depends-on')

    // Another window adds "X 依赖于 A" (A → X): depends-on is now a cycle.
    await apiCommand(request, [
      { type: 'dependency.add', predecessorId: 'stale-a', successorId: 'stale-x',
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ], '另一窗口添加 A→X')
    await page.waitForTimeout(3500)

    const alert = card.getByRole('alert')
    await expect(alert).toContainText('之前选择的「依赖于」已不可用（会形成循环），请重新选择关系类型。')
    await expect(card.getByRole('button', { name: '确认', exact: true })).toBeDisabled()
    expect(posted).toEqual([])
    const shot = await capture(page, 'fixwave2-stale-relation-form.png')

    await card.getByLabel('关系类型').selectOption('blocks')
    await expect(alert).toHaveCount(0)
    await expect(card.getByRole('button', { name: '确认', exact: true })).toBeEnabled()
    const saved = commandResponse(page)
    await card.getByRole('button', { name: '确认', exact: true }).click()
    await saved
    expect(posted).toHaveLength(1)
    expect(posted[0].reason).toBe('添加任务关系')
    expect(posted[0].operations).toEqual([{
      type: 'dependency.add', predecessorId: 'stale-b', successorId: 'stale-x',
      kind: 'finish-to-start', role: 'manual', source: 'human-report',
    }])
    expect((await snapshot(request)).dependencies).toContainEqual(expect.objectContaining({
      predecessorId: 'stale-b', successorId: 'stale-x', role: 'manual',
    }))
    await testInfo.attach('fixwave2-stale-form-evidence', {
      body: JSON.stringify({ posted, screenshot: shot, pageErrors: errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})

/** Seeds a flip edge, a conversion edge and two stable related edges. */
async function seedAdjustJourney(request: APIRequestContext): Promise<void> {
  const create = (key: keyof typeof titles) => ({
    type: 'task.create' as const,
    input: {
      id: ids[key], title: titles[key],
      nextAction: `推进${titles[key]}`,
      parentId: key === 'a' ? ids.p : null,
    },
  })
  await apiCommand(request, [
    create('p'), create('b'), create('a'), create('d'), create('c'),
  ], '准备调整关系旅程：当前任务、方向候选、转换候选与上级')
  await apiCommand(request, [
    { type: 'dependency.add', predecessorId: ids.b, successorId: ids.a,
      kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    { type: 'dependency.add', predecessorId: ids.c, successorId: ids.a,
      kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    { type: 'dependency.add', predecessorId: ids.a, successorId: ids.d,
      kind: 'related', role: 'manual', source: 'human-report' },
    { type: 'dependency.add', predecessorId: ids.a, successorId: ids.b,
      kind: 'related', role: 'manual', source: 'human-report' },
  ], '准备调整关系旅程：两条依赖与两条稳定的关联边')
}

test.describe('adjusting an existing relation from the relations section on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[relation-adjust] 对调方向 → Ctrl+Z → 改成关联 → 禁用选项 → 其余关系不变', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await seedAdjustJourney(request)

    const seeded = await snapshot(request)
    expect(seeded.dependencies).toHaveLength(4)
    const flipEdge = edgeOf(seeded, ids.b, ids.a, 'finish-to-start')
    const convertEdge = edgeOf(seeded, ids.c, ids.a, 'finish-to-start')
    const doneRelated = edgeOf(seeded, ids.a, ids.d, 'related')
    const pairRelated = edgeOf(seeded, ids.a, ids.b, 'related')
    expect(taskById(seeded, ids.a).parentId).toBe(ids.p)

    await page.goto(`/?selected=${ids.a}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${titles.a}` })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    const flipTrigger = card.getByRole('button', { name: `调整关系：依赖于${titles.b}` })
    await expect(flipTrigger).toBeVisible()
    await card.locator('.inspector-relation-group').scrollIntoViewIfNeeded()
    const beforeShot = await capture(page, 'relation-adjust-a-rows-before.png')

    // (1) The inline picker preselects the current type and shows the reason
    //     for an option that is unavailable after the replacement.
    await flipTrigger.click()
    const picker = card.getByLabel('调整关系类型')
    await expect(picker).toHaveValue('depends-on')
    await expect(picker.locator('option[value="blocks"]')).toBeEnabled()
    const disabledRelated = picker.locator('option[value="related"]')
    await expect(disabledRelated).toBeDisabled()
    await expect(disabledRelated).toContainText('（已有同样的关系）')
    const formShot = await capture(page, 'relation-adjust-b-inline-disabled.png')

    // (2) One changeset (remove + add) flips the direction in place.
    await picker.selectOption('blocks')
    const flipRequest = commandRequest(page)
    const flipSaved = commandResponse(page)
    await card.getByRole('button', { name: '确认', exact: true }).click()
    await flipSaved
    expect((await flipRequest).reason).toBe('调整任务关系')
    expect((await flipRequest).operations).toEqual([
      { type: 'dependency.remove', dependencyId: flipEdge.id },
      { type: 'dependency.add', predecessorId: ids.a, successorId: ids.b,
        kind: 'finish-to-start', role: 'manual', source: 'human-report' },
    ])
    await expect(card.getByLabel('调整关系类型')).toHaveCount(0)
    await expect(card.getByRole('button', { name: `被依赖：${titles.b}` })).toBeVisible()
    // The saved snapshot arrived before submitCommand resolved: focus must still
    // land on the replacement row's 调整 control.
    await expect.poll(() => activeLabel(page)).toBe(`调整关系：被依赖${titles.b}`)
    const flipped = await snapshot(request)
    expect(flipped.dependencies.find((edge) => edge.id === flipEdge.id)).toBeUndefined()
    const newEdge = edgeOf(flipped, ids.a, ids.b, 'finish-to-start')
    expect(newEdge.role).toBe('manual')
    for (const stable of [convertEdge, doneRelated, pairRelated]) {
      expect(flipped.dependencies.find((edge) => edge.id === stable.id)).toEqual(stable)
    }
    await expect(card.locator('.task-card-undo-strip')).toContainText('调整任务关系')
    const flipShot = await capture(page, 'relation-adjust-c-after-flip.png')

    // (3) Ctrl+Z restores the ORIGINAL edge id in one changeset.
    const undoSaved = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undoSaved
    await expect.poll(async () => (await snapshot(request)).dependencies.length).toBe(4)
    const restored = await snapshot(request)
    // Undo re-inserts the SAME entity id with the newer workspace revision.
    const restoredFlip = restored.dependencies.find((edge) => edge.id === flipEdge.id)
    expect(restoredFlip).toBeDefined()
    expect({ ...restoredFlip, revision: flipEdge.revision }).toEqual(flipEdge)
    expect(restoredFlip?.revision).toBeGreaterThan(flipEdge.revision)
    expect(restored.dependencies.find((edge) => edge.id === newEdge.id)).toBeUndefined()
    for (const stable of [convertEdge, doneRelated, pairRelated]) {
      expect(restored.dependencies.find((edge) => edge.id === stable.id)).toEqual(stable)
    }
    await expect(card.getByRole('button', { name: `依赖于：${titles.b}` })).toBeVisible()
    const undoShot = await capture(page, 'relation-adjust-d-after-undo.png')

    // (4) Another row converts a dependency into a non-blocking related link.
    await card.getByRole('button', { name: `调整关系：依赖于${titles.c}` }).click()
    const convertPicker = card.getByLabel('调整关系类型')
    await expect(convertPicker).toHaveValue('depends-on')
    await convertPicker.selectOption('related')
    const convertRequest = commandRequest(page)
    const convertSaved = commandResponse(page)
    await card.getByRole('button', { name: '确认', exact: true }).click()
    await convertSaved
    expect((await convertRequest).reason).toBe('调整任务关系')
    expect((await convertRequest).operations).toEqual([
      { type: 'dependency.remove', dependencyId: convertEdge.id },
      { type: 'dependency.add', predecessorId: ids.a, successorId: ids.c,
        kind: 'related', role: 'manual', source: 'human-report' },
    ])
    const converted = await snapshot(request)
    expect(converted.dependencies.find((edge) => edge.id === convertEdge.id)).toBeUndefined()
    const relatedEdge = edgeOf(converted, ids.a, ids.c, 'related')
    expect(relatedEdge.role).toBe('manual')
    for (const stable of [doneRelated, pairRelated]) {
      expect(converted.dependencies.find((edge) => edge.id === stable.id)).toEqual(stable)
    }
    const existingFlip = converted.dependencies.find((edge) => edge.id === flipEdge.id)
    expect({ ...existingFlip, revision: flipEdge.revision }).toEqual(flipEdge)
    await expect(card.getByRole('button', { name: `关联任务：${titles.c}` })).toBeVisible()
    await expect.poll(() => activeLabel(page)).toBe(`调整关系：关联${titles.c}`)
    const convertShot = await capture(page, 'relation-adjust-e-after-convert.png')

    // (5) Undo of the conversion is one step too, and no other edge moved.
    const undo2Saved = commandResponse(page)
    await page.keyboard.press('Control+z')
    await undo2Saved
    await expect.poll(async () => (await snapshot(request)).dependencies.length).toBe(4)
    const restored2 = await snapshot(request)
    const restoredConvert = restored2.dependencies.find((edge) => edge.id === convertEdge.id)
    expect(restoredConvert).toBeDefined()
    expect({ ...restoredConvert, revision: convertEdge.revision }).toEqual(convertEdge)
    expect(restoredConvert?.revision).toBeGreaterThan(convertEdge.revision)
    expect(restored2.dependencies.find((edge) => edge.id === relatedEdge.id)).toBeUndefined()
    for (const stable of [doneRelated, pairRelated]) {
      expect(restored2.dependencies.find((edge) => edge.id === stable.id)).toEqual(stable)
    }
    const stillFlipped = restored2.dependencies.find((edge) => edge.id === flipEdge.id)
    expect({ ...stillFlipped, revision: flipEdge.revision }).toEqual(flipEdge)

    // (6) No lingering focus request: opening 添加关系 and letting the 3-second
    //     background refresh land must not steal focus from the task select.
    await card.getByRole('button', { name: '＋ 添加关系' }).click()
    await expect(taskTrigger(card, '选择任务')).toBeVisible()
    await expect.poll(() => activeLabel(page)).toMatch(/^选择任务：/)
    await page.waitForTimeout(3500)
    expect(await activeLabel(page)).toMatch(/^选择任务：/)

    await testInfo.attach('relation-adjust-evidence', {
      body: JSON.stringify({
        originalFlipEdgeId: flipEdge.id,
        restoredFlipEdgeId: (await snapshot(request)).dependencies
          .find((edge) => edge.predecessorId === ids.b && edge.successorId === ids.a)?.id,
        screenshots: [beforeShot, formShot, flipShot, undoShot, convertShot],
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
