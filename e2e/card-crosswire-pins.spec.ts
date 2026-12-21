import { expect, test, type Page } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, openCardMenu, openCardSection, openConciseInspector, revealWorkspaceList } from './fixtures'
import { populatedExecutionSnapshot } from './execution-fixture'

// Standing cross-wire pins. R1–R6 were written BEFORE the production fix and
// watched RED on 6199bbe; R2/R6 stage assertions were migrated honestly when
// the chip became an instant one-stage advance (watched RED again on 83937b9),
// and again on 9802f2b for the gate rule: R2 now proves the all-done ordinary
// transition stays instant, R6 proves an unfinished step asks ONE confirm.

interface CommandOperation {
  type: string
  input?: Record<string, unknown>
  taskId?: string
  patch?: Record<string, unknown>
  stageId?: string
  source?: string
  summary?: string
}

/** A tiny goal + unrelated leaf so list assertions are not virtualized away. */
function smallSnapshot(): WorkspaceSnapshot {
  const source = structuredClone(populatedExecutionSnapshot)
  const goal = source.tasks.find((task) => task.id === 'layout-goal')!
  const leaf = source.tasks.find((task) => task.id === 'layout-task-1')!
  return {
    ...source,
    tasks: [goal, { ...leaf, parentId: null }],
    progressEntries: source.progressEntries.filter((entry) => entry.taskId === leaf.id),
  }
}

/** Every step of layout-goal is done: an ordinary (non-gate) advance stays instant. */
function allDoneSnapshot(): WorkspaceSnapshot {
  const source = structuredClone(populatedExecutionSnapshot)
  return {
    ...source,
    tasks: source.tasks.map((task) => task.parentId === 'layout-goal'
      ? { ...task, lifecycle: 'done' as const }
      : task),
  }
}

/** The reported user path: simple 执行 with an unfinished step, next = 待验收 gate. */
function simpleGateSnapshot(): WorkspaceSnapshot {
  const goal = structuredClone(populatedExecutionSnapshot).tasks.find((task) => task.id === 'layout-goal')!
  const task: Task = {
    ...goal, id: 'simple-goal', title: '验收示例目标',
    templateId: 'simple', stageId: 'work', criteria: [],
  }
  const step: Task = {
    ...goal, id: 'simple-step', parentId: task.id, title: '待完成步骤',
    order: 1, templateId: 'simple', stageId: 'work', criteria: [],
  }
  return { revision: 7, tasks: [task, step], dependencies: [], progressEntries: [] }
}

async function openMockWorkspace(page: Page, initial: WorkspaceSnapshot): Promise<Array<{ operations: CommandOperation[]; reason?: string }>> {
  let current = structuredClone(initial)
  const commands: Array<{ operations: CommandOperation[]; reason?: string }> = []
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(current) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.route('**/api/commands', async (route) => {
    const body = route.request().postDataJSON() as { operations: CommandOperation[]; reason?: string }
    commands.push(body)
    for (const operation of body.operations) {
      if (operation.type === 'task.create' && operation.input) {
        const parentId = (operation.input.parentId as string | null | undefined) ?? null
        const base = current.tasks.find((task) => task.id === parentId) ?? current.tasks[0]
        const id = String(operation.input.id ?? `e2e-created-${current.tasks.length}`)
        const created: Task = {
          ...base,
          id,
          parentId,
          originTaskId: null,
          title: String(operation.input.title ?? '新步骤'),
          description: String(operation.input.description ?? ''),
          nextAction: String(operation.input.nextAction ?? operation.input.title ?? ''),
          order: current.tasks.length,
          lifecycle: 'active',
          criteria: [],
          checklist: [],
          externalRefs: [],
          waitingFor: null,
          revision: current.revision + 1,
        }
        current.tasks = [...current.tasks, created]
      } else if (operation.type === 'task.update' && operation.taskId && operation.patch) {
        current.tasks = current.tasks.map((task) => task.id === operation.taskId
          ? { ...task, ...operation.patch as Partial<Task>, revision: current.revision + 1 }
          : task)
      } else if (operation.type === 'task.stage.change' && operation.taskId && operation.stageId) {
        current.tasks = current.tasks.map((task) => task.id === operation.taskId
          ? { ...task, stageId: operation.stageId!, revision: current.revision + 1 }
          : task)
      }
    }
    current = { ...current, revision: current.revision + 1 }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        result: { revision: current.revision, changeSetId: 'e2e-crosswire', changedTaskIds: [], undoState: { undo: null, redo: null } },
        snapshot: current,
      }),
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(page.getByText(`当前快照版本：${initial.revision}，共 ${initial.tasks.length} 项任务`)).toBeVisible()
  return commands
}

async function expectCleanCard(page: Page): Promise<void> {
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.section-editor')).toHaveCount(0)
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
  expect(new URL(page.url()).searchParams.get('action')).not.toBe('details')
}

/** Parents are title bands; a goal with no visible children remains a leaf node. */
async function clickGraphTarget(page: Page, id: string): Promise<void> {
  await page.locator(`[data-graph-band="${id}"] .dependency-graph-band-fill, [data-graph-node="${id}"]`).first().click()
}

function commandResponse(page: Page): Promise<import('@playwright/test').Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

async function addStep(page: Page, title: string): Promise<void> {
  await openCardSection(page, 'steps')
  const input = page.getByLabel('添加步骤')
  await input.fill(title)
  const saved = commandResponse(page)
  await input.press('Enter')
  await saved
  await expect(page.locator('.card-step-row').filter({ hasText: title })).toBeVisible()
}

test('R1 cold graph-node open shows the clean card, not the legacy details wall', async ({ page }) => {
  await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  await clickGraphTarget(page, 'layout-goal')
  await expect(page.locator('.task-card')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('action')).toBeNull()
  await expectCleanCard(page)
  await expect(page.locator('.task-card-section[data-section-id="steps"]')).toBeVisible()
})

test('R1 cold concise-row open also stays on the clean card', async ({ page }) => {
  await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  await revealWorkspaceList(page)
  await openConciseInspector(page, '接口 01：实现批量查询')
  await expectCleanCard(page)
})

test('R2 all-done ordinary stage chip advances instantly without a form or ⋯ cross-wire', async ({ page }) => {
  const commands = await openMockWorkspace(page, allDoneSnapshot())
  await page.goto('/?selected=layout-goal&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  // Start with ⋯ deliberately closed: an instant command must not open it.
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
  const chip = page.locator('.task-card-stage-chip')
  await expect(chip).toHaveAttribute('title', '点击推进到：编译或基础验证')
  await expect(chip).toHaveAttribute('aria-label', '推进阶段：实现 → 编译或基础验证')
  const dialogs: string[] = []
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss() })
  const saved = commandResponse(page)
  await chip.click()
  await saved
  expect(dialogs).toHaveLength(0)

  expect(commands).toHaveLength(1)
  expect(commands[0].reason).toBe('人工推进阶段')
  expect(commands[0].operations).toEqual([{
    type: 'task.stage.change', taskId: 'layout-goal', stageId: 'build',
    source: 'human-report', summary: '推进至编译或基础验证',
  }])
  await expect(page.getByLabel('调整阶段')).toHaveCount(0)
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.task-card-more-menu')).toHaveCount(0)
})

test('R3 adding a step keeps the parent goal and nests the step in the concise list', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())
  await clickGraphTarget(page, 'layout-goal')
  await expectCleanCard(page)
  await addStep(page, '验收清单步骤')

  await expect(page.locator('.concise-row[data-task-id="layout-goal"]')).toBeVisible()
  const nested = page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"]')
  await expect(nested).toHaveCount(1)
  await expect(nested).toContainText('验收清单步骤')
  await expect(page.locator('[data-graph-target]')).toHaveCount(3)
  await expect(page.locator('[data-graph-target="layout-goal"]')).toBeVisible()
})

test('R4 relations are first-class: summary at rest, inline manage on expand, absent from ⋯', async ({ page }) => {
  await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  await page.goto('/?selected=layout-task-1&inspector=1')
  const relations = page.locator('.task-card-section[data-section-id="relations"]')
  await expect(relations).toBeVisible()
  await expect(relations.locator('.task-card-section-name')).toHaveText('关系')
  await expect(relations.locator('.task-card-section-badge')).toHaveText('上游 0 · 下游 0 · 关联 0')
  await expect(relations.locator('.task-card-section-head')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.task-card-relations')).toHaveCount(0)

  await openCardSection(page, 'relations')
  await expect(relations.getByRole('button', { name: '新建前置任务' })).toBeVisible()
  await page.locator('.task-card-more').click()
  await expect(page.getByRole('button', { name: '管理关系' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
  // Expanded 关系 + ⋯ must expose exactly one relations landmark in the real app.
  await expect(page.getByRole('region', { name: '任务关系与外部引用' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '更多任务操作' })).toHaveCount(0)
})

test('R4b ⋯ reveals only actions and 最近动态; no overview or duplicate relations panels', async ({ page }) => {
  await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  await page.goto('/?selected=layout-task-1&inspector=1')
  await openCardMenu(page)
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'true')
  for (const selector of [
    '.inspector-overview', '.inspector-status-line', '.inspector-availability-reasons',
    '.inspector-child-summary', '.inspector-more-menu', '.inspector-relations:visible',
  ]) await expect(page.locator(selector), selector).toHaveCount(0)
  await expect(page.getByRole('button', { name: '更多任务操作' })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '任务关系与外部引用' })).toHaveCount(0)
  await expect(page.getByRole('group', { name: '任务操作' })).toBeVisible()
  await expect(page.getByRole('group', { name: '高级操作' })).toBeVisible()
  for (const label of ['打开完整编辑器', '查看完整修改历史', '记录进展', '推进阶段']) {
    await expect(page.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await expect(page.getByRole('heading', { name: '概览与下一行动' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '最近动态', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.task-card-dynamics-panel')).toBeHidden()
  await expect(page.locator('.task-card-section[data-section-id="relations"]')).toBeVisible()
  await openCardSection(page, 'relations')
  await expect(page.getByRole('region', { name: '任务关系与外部引用' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '新建前置任务' })).toBeVisible()
})

test('R5 close and reopen shows persisted steps on a clean card with nested list rows', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())
  await clickGraphTarget(page, 'layout-goal')
  await addStep(page, '持久化步骤')

  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  await clickGraphTarget(page, 'layout-goal')
  await expectCleanCard(page)
  await openCardSection(page, 'steps')
  await expect(page.locator('.card-step-row').filter({ hasText: '持久化步骤' })).toBeVisible()
  await expect(page.locator('.concise-row[data-task-id="layout-goal"]')).toBeVisible()
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"]')).toHaveCount(1)
})

test('R6 operation journey never cross-wires the legacy wall or ⋯ menu', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())

  // node-open → clean card
  await clickGraphTarget(page, 'layout-goal')
  await expectCleanCard(page)

  // add step → card + list agree
  await addStep(page, '旅程步骤')
  await expectCleanCard(page)
  await expect(page.locator('.concise-row[data-task-id="layout-goal"]')).toBeVisible()
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"]')).toHaveCount(1)

  // edit title inline → real command, still a clean card
  await page.locator('.task-card-title').click()
  const savedTitle = commandResponse(page)
  await page.getByLabel('卡片标题').fill('旅程目标（已改）')
  await savedTitle
  await page.getByLabel('卡片标题').press('Enter')
  await expect(page.locator('.task-card-title')).toContainText('旅程目标（已改）')
  await expectCleanCard(page)

  // close → reopen → steps persist, no legacy wall
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  await clickGraphTarget(page, 'layout-goal')
  await expectCleanCard(page)
  await expect(page.locator('.task-card-title')).toContainText('旅程目标（已改）')
  await openCardSection(page, 'steps')
  await expect(page.locator('.card-step-row').filter({ hasText: '旅程步骤' })).toBeVisible()

  // The added step is unfinished: ONE confirm names the target + reason, then
  // the stage command lands; ⋯ stays closed and no form opens.
  const dialogs: string[] = []
  page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
  const stageSaved = commandResponse(page)
  await page.locator('.task-card-stage-chip').click()
  await stageSaved
  expect(dialogs).toHaveLength(1)
  expect(dialogs[0]).toContain('编译或基础验证')
  expect(dialogs[0]).toContain('仍有 1 个步骤未完成')
  await expectCleanCard(page)
  await expect(page.getByLabel('调整阶段')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('action')).toBeNull()

  // ⋯ open/close → lifecycle entries, never 管理关系
  await page.locator('.task-card-more').click()
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('button', { name: '管理关系' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
  await page.locator('.task-card-more').click()
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')

  // relations expand → inline management without opening ⋯
  const relations = page.locator('.task-card-section[data-section-id="relations"]')
  await expect(relations.locator('.task-card-section-badge')).toContainText('上游 0')
  await openCardSection(page, 'relations')
  await expect(relations.getByRole('button', { name: '新建前置任务' })).toBeVisible()
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.section-editor')).toHaveCount(0)

  // Standing I4 journey assertion: 创建并查看 must open the CLEAN card. A
  // selection-only success left selectedTask set with no card, so the next node
  // click toggled off instead of opening — the button's promise was broken.
  const creationSaved = commandResponse(page)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await dialog.getByLabel('要做什么？').fill('旅程新建任务')
  await dialog.getByRole('button', { name: '创建并查看', exact: true }).click()
  await creationSaved
  const createdCard = page.getByRole('complementary', { name: '任务检查器：旅程新建任务' })
  await expect(createdCard).toBeVisible()
  await expect(createdCard.locator('.task-card-title')).toHaveText('旅程新建任务')
  await expectCleanCard(page)
  await expect(page.getByLabel('调整阶段')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('action')).toBeNull()
})

test('R7 simple 执行 chip previews 待验收 and asks ONE gate confirm; cancel keeps 执行, accept advances', async ({ page }) => {
  const commands = await openMockWorkspace(page, simpleGateSnapshot())
  await page.goto('/?selected=simple-goal&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  const chip = page.locator('.task-card-stage-chip')
  await expect(chip).toHaveAttribute('title', '点击推进到：待验收')
  await expect(chip).toHaveAttribute('aria-label', '推进阶段：进行中 → 待验收')

  const dialogs: string[] = []
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss() })
  await chip.click()
  await expect.poll(() => dialogs.length).toBe(1)
  expect(dialogs[0]).toContain('待验收')
  expect(dialogs[0]).toContain('该阶段为验收关口')
  expect(dialogs[0]).toContain('仍有 1 个步骤未完成')
  // Dual-state (non-gate): cancel keeps the exact 执行 label and its caret.
  await expect(chip).toHaveText('阶段：进行中 ▾')
  expect(commands).toHaveLength(0)
  page.removeAllListeners('dialog')

  page.once('dialog', async (dialog) => { await dialog.accept() })
  const saved = commandResponse(page)
  await chip.click()
  await saved
  expect(commands).toHaveLength(1)
  expect(commands[0].reason).toBe('人工推进阶段')
  expect(commands[0].operations).toEqual([{
    type: 'task.stage.change', taskId: 'simple-goal', stageId: 'acceptance',
    source: 'human-report', summary: '推进至待验收',
  }])
  await expect(page.getByLabel('调整阶段')).toHaveCount(0)
})

test('R8 hidden-filter 清除筛选并查看 opens the CLEAN card (deferred 查看 promise)', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())
  await page.goto('/?q=完全不存在的搜索词')
  await expect(page.getByText('当前快照版本：42，共 2 项任务')).toBeVisible()

  const saved = commandResponse(page)
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await dialog.getByLabel('要做什么？').fill('筛选后新建')
  await dialog.getByRole('button', { name: '创建并查看', exact: true }).click()
  await saved
  await expect(page.getByText('已创建，但当前搜索或筛选隐藏了它')).toBeVisible()
  await expect(page.locator('.task-card')).toHaveCount(0)

  // The remediation button fulfills the SAME 查看 promise: a plain (childless)
  // task must open its clean card, not leave a selection-only state that makes
  // the next selected-node click toggle off.
  await page.getByRole('button', { name: '清除筛选并查看', exact: true }).click()
  const card = page.getByRole('complementary', { name: '任务检查器：筛选后新建' })
  await expect(card).toBeVisible()
  await expect(card.locator('.task-card-title')).toHaveText('筛选后新建')
  await expectCleanCard(page)
  await expect(page.getByRole('article', { name: '简洁项：筛选后新建' })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('q')).toBeNull()
  expect(new URL(page.url()).searchParams.get('action')).toBeNull()
})
