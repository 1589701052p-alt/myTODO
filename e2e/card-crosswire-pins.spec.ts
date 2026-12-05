import { expect, test, type Page } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { openCardSection, openConciseInspector, revealWorkspaceList } from './fixtures'
import { populatedExecutionSnapshot } from './execution-fixture'

// Standing cross-wire pins. R1–R6 were written BEFORE the production fix and
// watched RED on 6199bbe; R2/R6 stage assertions were migrated honestly when
// the chip became an instant one-stage advance (watched RED again on 83937b9).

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
        result: { revision: current.revision, changeSetId: 'e2e-crosswire', changedTaskIds: [] },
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
  await page.locator('[data-graph-node="layout-goal"]').click()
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

test('R2 stage chip advances one stage instantly without a form or ⋯ cross-wire', async ({ page }) => {
  const commands = await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  await page.goto('/?selected=layout-goal&inspector=1')
  await expect(page.locator('.task-card')).toBeVisible()
  // Start with ⋯ deliberately closed: an instant command must not open it.
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
  const saved = commandResponse(page)
  await page.locator('.task-card-stage-chip').click()
  await saved

  expect(commands).toHaveLength(1)
  expect(commands[0].reason).toBe('人工推进阶段')
  expect(commands[0].operations).toEqual([{
    type: 'task.stage.change', taskId: 'layout-goal', stageId: 'build',
    source: 'human-report', summary: '推进至编译或基础验证',
  }])
  await expect(page.getByLabel('推进至阶段')).toHaveCount(0)
  await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
  await expect(page.locator('.task-card-more-menu')).toHaveCount(0)
})

test('R3 adding a step keeps the parent goal and nests the step in the concise list', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())
  await page.locator('[data-graph-node="layout-goal"]').click()
  await expectCleanCard(page)
  await addStep(page, '验收清单步骤')

  await expect(page.locator('.concise-row[data-task-id="layout-goal"]')).toBeVisible()
  const nested = page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"]')
  await expect(nested).toHaveCount(1)
  await expect(nested).toContainText('验收清单步骤')
  await expect(page.locator('[data-graph-node]')).toHaveCount(3)
  await expect(page.locator('[data-graph-node="layout-goal"]')).toBeVisible()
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

test('R5 close and reopen shows persisted steps on a clean card with nested list rows', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())
  await page.locator('[data-graph-node="layout-goal"]').click()
  await addStep(page, '持久化步骤')

  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  await page.locator('[data-graph-node="layout-goal"]').click()
  await expectCleanCard(page)
  await openCardSection(page, 'steps')
  await expect(page.locator('.card-step-row').filter({ hasText: '持久化步骤' })).toBeVisible()
  await expect(page.locator('.concise-row[data-task-id="layout-goal"]')).toBeVisible()
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"]')).toHaveCount(1)
})

test('R6 operation journey never cross-wires the legacy wall or ⋯ menu', async ({ page }) => {
  await openMockWorkspace(page, smallSnapshot())

  // node-open → clean card
  await page.locator('[data-graph-node="layout-goal"]').click()
  await expectCleanCard(page)

  // add step → card + list agree
  await addStep(page, '旅程步骤')
  await expectCleanCard(page)
  await expect(page.locator('.concise-row[data-task-id="layout-goal"]')).toBeVisible()
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"]')).toHaveCount(1)

  // edit title inline → real command, still a clean card
  await page.locator('.task-card-title').click()
  await page.getByLabel('卡片标题').fill('旅程目标（已改）')
  const savedTitle = commandResponse(page)
  await page.getByRole('button', { name: '保存标题' }).click()
  await savedTitle
  await expect(page.locator('.task-card-title')).toContainText('旅程目标（已改）')
  await expectCleanCard(page)

  // close → reopen → steps persist, no legacy wall
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
  await expect(page.locator('.task-card')).toHaveCount(0)
  await page.locator('[data-graph-node="layout-goal"]').click()
  await expectCleanCard(page)
  await expect(page.locator('.task-card-title')).toContainText('旅程目标（已改）')
  await openCardSection(page, 'steps')
  await expect(page.locator('.card-step-row').filter({ hasText: '旅程步骤' })).toBeVisible()

  // chip click → one instant stage command; ⋯ stays closed and no form opens.
  const stageSaved = commandResponse(page)
  await page.locator('.task-card-stage-chip').click()
  await stageSaved
  await expectCleanCard(page)
  await expect(page.getByLabel('推进至阶段')).toHaveCount(0)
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
})
