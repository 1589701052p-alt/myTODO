import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { ChangeSet, CommandResult } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import type { CommandResponse } from '../src/web/api'
import { chooseCreateTemplate, dismissFloatingCard, e2eDatabasePath, openCardAction, openCardMenu, openCardSection, openStageForm } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import { expectTaskValue, pickTask, revealTask, taskTrigger } from './task-menu'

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

async function submitCommand(page: Page, action: () => Promise<void>): Promise<CommandResponse> {
  const pending = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await action()
  const response = await pending
  expect(response.ok(), await response.text()).toBe(true)
  return await response.json() as CommandResponse
}

async function createThroughUi(
  page: Page,
  title: string,
  steps: string[] = [],
  options: { preserveWindowScroll?: boolean } = {},
): Promise<CommandResult> {
  const trigger = page.getByRole('button', { name: '新建任务', exact: true })
  if (options.preserveWindowScroll) await trigger.evaluate((element) => (element as HTMLElement).click())
  else await trigger.click()
  // MIGRATED: the picker stands between the trigger and the create dialog.
  await chooseCreateTemplate(page, '简单流程', options)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(title)
  if (steps.length > 0) {
    await dialog.getByRole('button', { name: '拆解这个任务' }).click()
    await dialog.getByLabel('第 1 步内容').fill(steps[0])
    for (let index = 1; index < steps.length; index += 1) {
      await dialog.getByRole('button', { name: '添加一步' }).click()
      await dialog.getByLabel(`第 ${index + 1} 步内容`).fill(steps[index])
    }
    await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  }
  const response = await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
  await expect(dialog).toHaveCount(0)
  return response.result
}

async function leaveDetails(page: Page) {
  const cancel = page.getByRole('button', { name: '取消编辑', exact: true })
  if (await cancel.isVisible()) await cancel.click()
}

async function openLeaf(page: Page, title: string) {
  const row = page.getByRole('article', { name: `简洁项：${title}`, exact: true })
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: `任务检查器：${title}`, exact: true })).toBeVisible()
  await leaveDetails(page)
}

async function openParent(page: Page, title: string) {
  const card = page.getByRole('complementary', { name: `任务检查器：${title}` })
  // Enter is not a shortcut on a graph node; Space selects it from the keyboard.
  if (!(await card.isVisible())) {
    const node = page.getByRole('button', { name: new RegExp(`^图节点：${title}`) })
    await node.focus()
    // A node that is already traced with its card closed toggles off first.
    if ((await node.getAttribute('aria-pressed')) === 'true') await page.keyboard.press('Space')
    await page.keyboard.press('Space')
  }
  await expect(card).toBeVisible()
  await leaveDetails(page)
}

async function closeInspector(page: Page) {
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
}

async function completeLeaf(page: Page, title: string, request: APIRequestContext) {
  await openLeaf(page, title)
  await submitCommand(page, async () => {
    await openStageForm(page)
    await page.getByRole('combobox', { name: '调整阶段', exact: true }).selectOption('acceptance')
    await page.getByRole('button', { name: '确认推进' }).click()
  })
  await openCardMenu(page)
  await expect(page.getByRole('button', { name: '完成任务', exact: true })).toBeVisible()
  await submitCommand(page, async () => {
    await openCardAction(page, '完成任务')
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
  })
  await expect.poll(async () => taskByTitle(await snapshot(request), title).lifecycle).toBe('done')
  await closeInspector(page)
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true })
}

test.describe('generic guided tasks on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('creates, decomposes, relates, waits, progresses, completes and traces a normal camping task', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await page.evaluate(() => {
      window.sessionStorage.setItem('local-workbench.dependency-graph.v1', JSON.stringify({
        version: 1, mode: 'stages', scale: 2.5, pan: { x: -10000, y: -10000 }, transformSaved: true,
      }))
    })
    const today = new Date().toISOString().slice(0, 10)
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    await createThroughUi(page, '准备周末露营', ['确认日期', '准备装备', '采购食物'])
    let current = await snapshot(request)
    const parent = taskByTitle(current, '准备周末露营')
    expect(current.tasks.filter((task) => task.parentId === parent.id).map((task) => task.title)).toEqual(['确认日期', '准备装备', '采购食物'])
    expect(current.dependencies).toHaveLength(2)
    expect(current.dependencies.every((dependency) => dependency.role === 'sequence')).toBe(true)
    expect(getAvailability(current, taskByTitle(current, '确认日期').id).status).toBe('ready')
    expect(getAvailability(current, taskByTitle(current, '准备装备').id).status).toBe('blocked')
    await capture(page, testInfo, 'generic-created-stages-1440x900.png')

    await dismissFloatingCard(page)
    await page.getByRole('button', { name: '在依赖总览中查看', exact: true }).click()
    await expect(page.getByRole('region', { name: '工作台依赖图' })).toBeVisible()
    await expectTaskValue(taskTrigger(page, '选择追溯任务'), parent.id)
    await expect(page.locator('[data-graph-target]')).toHaveCount(4)
    await expect(page.locator('svg.dependency-graph-canvas')).toHaveAttribute('data-revealed-task', parent.id)
    const revealedGeometry = await page.evaluate(() => {
      const viewport = document.querySelector('.dependency-graph-viewport')!.getBoundingClientRect()
      return [...document.querySelectorAll('[data-graph-target]')].every((node) => {
        const bounds = node.getBoundingClientRect()
        return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1
          && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1
      })
    })
    expect(revealedGeometry).toBe(true)
    await capture(page, testInfo, 'generic-created-graph-1440x900.png')
    // A new predecessor is explicitly “parent depends on new task”.
    // MIGRATED: guided relation creation lives in the visible 关系 section.
    await openParent(page, parent.title)
    await openCardSection(page, 'relations')
    await page.getByRole('button', { name: '新建前置任务', exact: true }).click()
    let dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expect(dialog.getByText('被依赖')).toBeVisible()
    await dialog.getByLabel('要做什么？').fill('确认假期')
    await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
    current = await snapshot(request)
    const predecessor = taskByTitle(current, '确认假期')
    expect(current.dependencies).toContainEqual(expect.objectContaining({ predecessorId: predecessor.id, successorId: parent.id, role: 'manual' }))
    expect(getAvailability(current, taskByTitle(current, '确认日期').id).status).toBe('blocked')

    // Same default when the source is a child: its predecessor starts under the
    // child's OWN parent, read back from real SQLite, with the direction intact.
    await dismissFloatingCard(page)
    const childSource = taskByTitle(current, '确认日期')
    expect(childSource.parentId).toBe(parent.id)
    await openLeaf(page, childSource.title)
    await openCardSection(page, 'relations')
    await page.getByRole('complementary', { name: `任务检查器：${childSource.title}` })
      .getByRole('button', { name: '新建前置任务', exact: true }).click()
    dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expectTaskValue(taskTrigger(dialog, '属于某个上级任务'), parent.id)
    await dialog.getByLabel('要做什么？').fill('确认日期前置')
    await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
    current = await snapshot(request)
    const childPredecessor = taskByTitle(current, '确认日期前置')
    expect(childPredecessor.parentId).toBe(childSource.parentId)
    expect(current.dependencies).toContainEqual(expect.objectContaining({
      predecessorId: childPredecessor.id, successorId: childSource.id, role: 'manual',
    }))
    await dismissFloatingCard(page)

    // A successor has the opposite direction and remains blocked until explicit parent completion.
    await openParent(page, parent.title)
    await openCardSection(page, 'relations')
    await page.getByRole('complementary', { name: `任务检查器：${parent.title}` }).getByRole('button', { name: '新建后续任务', exact: true }).click()
    dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expect(taskTrigger(dialog, '依赖于')).toBeVisible()
    // The source is a linked dependency: neither it nor its subtree can be the
    // new successor's parent without deadlocking on inherited blocking.
    await taskTrigger(dialog, '属于某个上级任务').click()
    const sourceParentOption = (await revealTask(page, parent.id))!
    await expect(sourceParentOption).toHaveAttribute('aria-disabled', 'true')
    await expect(sourceParentOption).toContainText('（与依赖关系冲突）')
    await page.keyboard.press('Escape')
    await dialog.getByLabel('要做什么？').fill('装车出发')
    await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
    current = await snapshot(request)
    const successor = taskByTitle(current, '装车出发')
    expect(current.dependencies).toContainEqual(expect.objectContaining({ predecessorId: parent.id, successorId: successor.id, role: 'manual' }))
    expect(getAvailability(current, successor.id).status).toBe('blocked')

    // Related tasks are navigable in both directions but never block.
    await openParent(page, parent.title)
    await openCardSection(page, 'relations')
    await page.getByRole('complementary', { name: `任务检查器：${parent.title}` }).getByRole('button', { name: '新建关联任务', exact: true }).click()
    dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await dialog.getByLabel('要做什么？').fill('露营清单')
    await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
    current = await snapshot(request)
    const related = taskByTitle(current, '露营清单')
    const relatedLink = current.dependencies.find((dependency) => dependency.kind === 'related'
      && new Set([dependency.predecessorId, dependency.successorId]).size === 2
      && [parent.id, related.id].every((taskId) => [dependency.predecessorId, dependency.successorId].includes(taskId)))
    expect(relatedLink).toBeDefined()
    expect(getAvailability(current, related.id).status).toBe('ready')
    await openParent(page, parent.title)
    // MIGRATED: related-task jumps come from the one relations landmark.
    await openCardSection(page, 'relations')
    await page.getByRole('complementary', { name: `任务检查器：${parent.title}` })
      .getByRole('button', { name: '关联任务：露营清单', exact: true }).click()
    await expect(page.getByRole('complementary', { name: '任务检查器：露营清单' })).toBeVisible()
    await openCardSection(page, 'relations')
    await page.getByRole('complementary', { name: '任务检查器：露营清单' }).getByRole('button', { name: '关联任务：准备周末露营', exact: true }).click()
    await expect(page.getByRole('complementary', { name: '任务检查器：准备周末露营' })).toBeVisible()
    await closeInspector(page)

    // Graph arrows and the readable list agree with the persisted directions.
    await pickTask(page, taskTrigger(page, '选择追溯任务'), parent.id)
    const graphList = page.getByRole('region', { name: '依赖关系列表' })
    await expect(graphList.getByRole('button', { name: '依赖于：确认假期' })).toBeVisible()
    await expect(graphList.getByRole('button', { name: '被依赖：装车出发' })).toBeVisible()
    await expect(graphList.getByRole('button', { name: '关联任务：露营清单' })).toBeVisible()
    const predecessorRelation = current.dependencies.find((dependency) => dependency.predecessorId === predecessor.id && dependency.successorId === parent.id)!
    await expect(page.locator(`[data-edge-id="${predecessorRelation.id}"]`)).toHaveAttribute('marker-end', /url/)
    await capture(page, testInfo, 'generic-relations-trace-1440x900.png')

    // A leaf graph selection clears the parent goal focus so related tasks return to the concise list.
    await pickTask(page, taskTrigger(page, '选择追溯任务'), related.id)
    await expect(page.getByRole('article', { name: `简洁项：${related.title}` })).toBeVisible()

    // Waiting is external-only, starts today, can be followed up and cleared.
    await openLeaf(page, related.title)
    await openCardAction(page, '设置等待')
    await expect(page.getByLabel('等待开始')).toHaveValue(today)
    await page.getByLabel('等待对象').fill('同行伙伴')
    await page.getByLabel('下次跟进').fill('2026-11-30')
    await page.getByLabel('等待说明').fill('确认是否多带一把椅子')
    await submitCommand(page, () => page.getByRole('button', { name: '保存等待设置' }).click())
    expect(taskByTitle(await snapshot(request), related.title).waitingFor).toEqual({
      person: '同行伙伴', since: today, nextFollowUp: '2026-11-30', note: '确认是否多带一把椅子',
    })
    await openCardAction(page, '设置等待')
    await page.getByLabel('等待对象').clear()
    await page.getByLabel('等待开始').clear()
    await page.getByLabel('下次跟进').clear()
    await page.getByLabel('等待说明').clear()
    await submitCommand(page, () => page.getByRole('button', { name: '保存等待设置' }).click())
    expect(taskByTitle(await snapshot(request), related.title).waitingFor).toBeNull()
    await closeInspector(page)

    // A blocked forward move needs explicit confirmation; dismissing writes nothing.
    await openLeaf(page, '确认日期')
    await openStageForm(page)
    await page.getByRole('combobox', { name: '调整阶段', exact: true }).selectOption('acceptance')
    page.once('dialog', (confirmation) => confirmation.dismiss())
    await page.getByRole('button', { name: '确认推进' }).click()
    expect(taskByTitle(await snapshot(request), '确认日期').stageId).toBe('work')
    // The stage select made the form dirty; accept the discard confirm on cancel.
    page.once('dialog', (confirmation) => confirmation.accept())
    await page.getByRole('button', { name: '取消操作', exact: true }).click()
    await closeInspector(page)
    // The added step inherits the parent's upstream edge (确认假期 → 父目标):
    // pin both halves of that rationale instead of only describing it.
    expect(getAvailability(await snapshot(request), childPredecessor.id).status).toBe('blocked')
    await completeLeaf(page, predecessor.title, request)
    expect(getAvailability(await snapshot(request), childPredecessor.id).status).toBe('ready')
    // Now it can be completed; keep the parent's all-children handoff intact.
    await completeLeaf(page, childPredecessor.title, request)

    // Record real progress, then complete sequence steps one at a time.
    await openLeaf(page, '确认日期')
    await openCardAction(page, '记录进展')
    await page.getByLabel('汇报说明').fill('已与同行伙伴确认周六出发')
    await submitCommand(page, () => page.getByRole('button', { name: '提交人工汇报' }).click())
    await closeInspector(page)
    await completeLeaf(page, '确认日期', request)
    current = await snapshot(request)
    expect(current.progressEntries.some((entry) => entry.summary === '已与同行伙伴确认周六出发')).toBe(true)
    expect(getAvailability(current, taskByTitle(current, '准备装备').id).status).toBe('ready')
    await completeLeaf(page, '准备装备', request)
    current = await snapshot(request)
    expect(getAvailability(current, taskByTitle(current, '采购食物').id).status).toBe('ready')
    await completeLeaf(page, '采购食物', request)

    // MIGRATED (equal-or-stronger): the last direct child completing auto-advances
    // the parent to 待验收, and the acceptance handoff unlocks the successor
    // BEFORE the owner's explicit completion. Owner completion keeps it ready.
    const handedOff = await snapshot(request)
    expect(taskByTitle(handedOff, parent.title)).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    expect(handedOff.progressEntries.filter((entry) => entry.kind === 'system')).toEqual([
      expect.objectContaining({
        taskId: parent.id, kind: 'system', summary: '子任务全部完成，自动推进至待验收',
        observedStageId: 'acceptance',
      }),
    ])
    expect(getAvailability(handedOff, successor.id).status).toBe('ready')
    await openParent(page, parent.title)
    await openCardAction(page, '记录进展')
    await page.getByLabel('汇报所达阶段').selectOption('acceptance')
    await page.getByLabel('汇报说明').fill('三个步骤均已完成，请所有者验收')
    await submitCommand(page, () => page.getByRole('button', { name: '提交人工汇报' }).click())
    await page.getByRole('button', { name: '取消操作', exact: true }).click()
    await submitCommand(page, async () => {
    await openCardAction(page, '完成任务')
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
  })
    current = await snapshot(request)
    expect(taskByTitle(current, parent.title).lifecycle).toBe('done')
    expect(getAvailability(current, successor.id).status).toBe('ready')
    await capture(page, testInfo, 'generic-parent-complete-1440x900.png')
    expect(errors).toEqual([])
  })

  test('an active child of an archived parent creates a top-level predecessor', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    // task.archive imposes no descendant check, so an ACTIVE child under a
    // closed parent is a real reachable state. task.create rejects a closed parent.
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备已归档父任务夹具',
        operations: [
          { type: 'task.create', input: { id: 'closed-parent', title: '已归档父任务' } },
          { type: 'task.create', input: { id: 'active-child', title: '仍可推进的子步骤', parentId: 'closed-parent' } },
          { type: 'task.create', input: { id: 'other-task', title: '另一个顶层任务' } },
          { type: 'task.archive', taskId: 'closed-parent' },
        ],
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    let current = await snapshot(request)
    const parent = taskByTitle(current, '已归档父任务')
    const child = taskByTitle(current, '仍可推进的子步骤')
    expect(parent.lifecycle).toBe('archived')
    expect(child.lifecycle).toBe('active')
    expect(child.parentId).toBe(parent.id)

    // A closed parent hides its subtree from the default list; a deep link opens
    // the active child's card so the 关系 creation entry stays reachable.
    await page.goto(`/?selected=${child.id}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${child.title}` })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await card.getByRole('button', { name: '新建前置任务', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expectTaskValue(taskTrigger(dialog, '属于某个上级任务'), '')
    await taskTrigger(dialog, '属于某个上级任务').click()
    const closedParent = (await revealTask(page, parent.id))!
    await expect(closedParent).toHaveAttribute('aria-disabled', 'true')
    await expect(closedParent).toContainText(`${parent.title}（需先恢复）`)
    await page.keyboard.press('Escape')
    await expect(dialog.getByText('被依赖')).toBeVisible()
    await dialog.getByLabel('要做什么？').fill('归档父级下的新前置')
    await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
    await expect(dialog).toHaveCount(0)

    current = await snapshot(request)
    const created = taskByTitle(current, '归档父级下的新前置')
    expect(created.parentId).toBeNull()
    expect(current.dependencies).toContainEqual(expect.objectContaining({
      predecessorId: created.id, successorId: child.id, role: 'manual', kind: 'finish-to-start',
    }))
    expect(errors).toEqual([])
  })

  test('undoes one complete guided batch and never silently clears a hiding filter', async ({ page, request }) => {
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await createThroughUi(page, '临时整理任务', ['第一步', '第二步'])
    let current = await snapshot(request)
    expect(current.tasks).toHaveLength(3)
    expect(current.dependencies).toHaveLength(1)

    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '修改历史', exact: true }).click()
    const entry = page.locator('.history-entry').filter({ hasText: '原因：引导创建任务' }).first()
    await expect(entry).toContainText('原子批次，共 4 项操作')
    await submitCommand(page, () => entry.getByRole('button', { name: '撤销此变更' }).click())
    current = await snapshot(request)
    expect(current.tasks).toHaveLength(0)
    expect(current.dependencies).toHaveLength(0)
    const changeSetsResponse = await request.get('/api/changesets')
    const changeSets = await changeSetsResponse.json() as ChangeSet[]
    expect(changeSets.some((changeSet) => typeof changeSet.undoOf === 'string' && changeSet.undoOf.length > 0)).toBe(true)

    await page.goto('/?q=完全不存在的搜索词')
    await createThroughUi(page, '买牛奶')
    await expect(page.getByText('已创建，但当前搜索或筛选隐藏了它')).toBeVisible()
    await expect(page.getByRole('heading', { name: '任务工作台', level: 2 })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('q')).toBe('完全不存在的搜索词')
    await page.getByRole('button', { name: '清除筛选并查看', exact: true }).click()
    await expect(page.getByRole('heading', { name: '任务工作台', level: 2 })).toBeVisible()
    await expect(page.getByRole('article', { name: '简洁项：买牛奶' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('q')).toBeNull()
  })

  test('reveals a hidden-created root inside a panned multi-task workspace graph and list', async ({ page, request }) => {
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备多任务依赖图夹具',
        operations: Array.from({ length: 20 }, (_, index) => ({
          type: 'task.create',
          input: {
            id: `graph-seed-${index + 1}`,
            title: `既有任务 ${index + 1}`,
            nextAction: `推进既有任务 ${index + 1}`,
            priority: 'low',
          },
        })),
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/?q=完全不存在的搜索词')
    // While the search hides every task the workspace graph is unmounted; seed a
    // persisted, panned scene so it mounts with its nodes far off-canvas.
    await page.evaluate(() => {
      window.sessionStorage.setItem('local-workbench.dependency-graph.v1', JSON.stringify({
        version: 1, mode: 'stages', scale: 2.5, pan: { x: -10000, y: -10000 }, transformSaved: true,
      }))
    })
    await createThroughUi(page, '筛选后新建任务')
    await expect(page.getByText('已创建，但当前搜索或筛选隐藏了它')).toBeVisible()
    const createdId = taskByTitle(await snapshot(request), '筛选后新建任务').id
    await page.getByRole('button', { name: '清除筛选并查看', exact: true }).click()
    await expect(page.getByRole('heading', { name: '任务工作台', level: 2 })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('q')).toBeNull()

    const createdRow = page.getByRole('article', { name: '简洁项：筛选后新建任务' })
    const createdNode = page.locator(`[data-graph-target="${createdId}"]`)
    await expect(createdRow).toBeVisible()
    await expect(createdNode).toHaveCount(1)
    // Let the reveal/layout settle before measuring geometry.
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    const geometry = await page.evaluate((taskId) => {
      const viewport = document.querySelector('.dependency-graph-viewport')!.getBoundingClientRect()
      const node = document.querySelector(`[data-graph-target="${taskId}"]`)!.getBoundingClientRect()
      const row = document.querySelector(`.concise-row[data-primary-task="${taskId}"]`)!.getBoundingClientRect()
      return {
        graphIntersects: node.left < viewport.right && node.right > viewport.left
          && node.top < viewport.bottom && node.bottom > viewport.top,
        graphWithin: node.left >= viewport.left - 1 && node.right <= viewport.right + 1
          && node.top >= viewport.top - 1 && node.bottom <= viewport.bottom + 1,
        rowInViewport: row.bottom > 0 && row.top < window.innerHeight
          && row.right > 0 && row.left < window.innerWidth,
      }
    }, createdId)
    expect(geometry.graphIntersects, 'created root node must be revealed inside the graph viewport').toBe(true)
    expect(geometry.graphWithin, 'created root node must be fully re-fit into the graph viewport').toBe(true)
    expect(geometry.rowInViewport, 'created concise row must be revealed on screen').toBe(true)
    await expect(page.locator('svg.dependency-graph-canvas')).toHaveAttribute('data-revealed-task', createdId)
  })

  test('continues a sequential decomposition and chains an appended step after a parallel group as direct real SQLite steps', async ({ page, request }) => {
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await createThroughUi(page, '顺序筹备', ['第一步', '第二步'])
    await dismissFloatingCard(page)
    await page.getByRole('button', { name: '继续拆解', exact: true }).click()
    let dialog = page.getByRole('dialog', { name: /继续拆解：顺序筹备/ })
    await dialog.getByLabel('要做什么？').fill('第三步')
    await dialog.getByRole('button', { name: '再添加后续步骤' }).click()
    await dialog.getByLabel('第 1 步内容').fill('第四步')
    await submitCommand(page, () => dialog.getByRole('button', { name: '追加步骤', exact: true }).click())

    let current = await snapshot(request)
    let parent = taskByTitle(current, '顺序筹备')
    let children = current.tasks.filter((task) => task.parentId === parent.id)
    expect(children.map((task) => task.title)).toEqual(['第一步', '第二步', '第三步', '第四步'])
    const second = taskByTitle(current, '第二步')
    const third = taskByTitle(current, '第三步')
    const fourth = taskByTitle(current, '第四步')
    expect(current.dependencies).toEqual(expect.arrayContaining([
      expect.objectContaining({ predecessorId: second.id, successorId: third.id, role: 'sequence' }),
      expect.objectContaining({ predecessorId: third.id, successorId: fourth.id, role: 'sequence' }),
    ]))
    expect(current.dependencies).toHaveLength(3)

    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await chooseCreateTemplate(page)
    dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await dialog.getByLabel('要做什么？').fill('并行筹备')
    await dialog.getByRole('button', { name: '拆解这个任务' }).click()
    await dialog.getByLabel('第 1 步内容').fill('并行甲')
    await dialog.getByRole('button', { name: '添加一步' }).click()
    await dialog.getByLabel('第 2 步内容').fill('并行乙')
    await dialog.getByLabel('可以并行').check()
    await submitCommand(page, () => dialog.getByRole('button', { name: '创建并查看' }).click())
    await dismissFloatingCard(page)
    await page.getByRole('button', { name: '继续拆解', exact: true }).click()
    dialog = page.getByRole('dialog', { name: /继续拆解：并行筹备/ })
    await dialog.getByLabel('要做什么？').fill('并行丙')
    await submitCommand(page, () => dialog.getByRole('button', { name: '追加步骤', exact: true }).click())

    current = await snapshot(request)
    parent = taskByTitle(current, '并行筹备')
    children = current.tasks.filter((task) => task.parentId === parent.id)
    expect(children.map((task) => task.title)).toEqual(['并行甲', '并行乙', '并行丙'])
    const childIds = new Set(children.map((task) => task.id))
    const parallelFirst = taskByTitle(current, '并行甲')
    const parallelSecond = taskByTitle(current, '并行乙')
    const parallelAppended = taskByTitle(current, '并行丙')
    // 继续拆解 is sequential: the new step waits for BOTH tails of the parallel group.
    expect(current.dependencies.filter((dependency) => childIds.has(dependency.predecessorId) && childIds.has(dependency.successorId))).toEqual([
      expect.objectContaining({ predecessorId: parallelFirst.id, successorId: parallelAppended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
      expect.objectContaining({ predecessorId: parallelSecond.id, successorId: parallelAppended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
    ])
    expect(getAvailability(current, parallelAppended.id).status).toBe('blocked')
  })

  test('appends a step from the card to a parallel group and blocks it on every existing step', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备并行步骤组夹具',
        operations: [
          { type: 'task.create', input: { id: 'parallel-parent', title: '并行步骤组' } },
          { type: 'task.create', input: { id: 'parallel-a', title: '已有步骤甲', parentId: 'parallel-parent' } },
          { type: 'task.create', input: { id: 'parallel-b', title: '已有步骤乙', parentId: 'parallel-parent' } },
        ],
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    let current = await snapshot(request)
    const parent = taskByTitle(current, '并行步骤组')
    const first = taskByTitle(current, '已有步骤甲')
    const second = taskByTitle(current, '已有步骤乙')
    expect(current.dependencies).toEqual([])

    await page.goto(`/?selected=${parent.id}&inspector=1`)
    await expect(page.getByRole('complementary', { name: `任务检查器：${parent.title}` })).toBeVisible()
    await openCardSection(page, 'steps')
    const addInput = page.getByLabel('添加步骤')
    await addInput.fill('卡片追加步骤')
    await submitCommand(page, () => addInput.press('Enter'))
    await expect(page.locator('.card-step-row').filter({ hasText: '卡片追加步骤' })).toBeVisible()

    current = await snapshot(request)
    const appended = taskByTitle(current, '卡片追加步骤')
    expect(appended.parentId).toBe(parent.id)
    expect(current.dependencies.filter((dependency) => dependency.successorId === appended.id)).toEqual([
      expect.objectContaining({ predecessorId: first.id, successorId: appended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
      expect.objectContaining({ predecessorId: second.id, successorId: appended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
    ])
    expect(getAvailability(current, appended.id).status).toBe('blocked')

    // Inverse invariants: Ctrl+Z removes the step and BOTH edges, Ctrl+Y restores
    // them, and Ctrl+Z still works after the redo (one changeset each time).
    const stageChip = page.locator('.task-card-stage-chip')
    const incoming = () => [
      expect.objectContaining({ predecessorId: first.id, successorId: appended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
      expect.objectContaining({ predecessorId: second.id, successorId: appended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
    ]
    await stageChip.focus()
    await submitCommand(page, () => page.keyboard.press('Control+z'))
    let undone = await snapshot(request)
    expect(undone.tasks.some((task) => task.id === appended.id)).toBe(false)
    expect(undone.dependencies).toEqual([])

    await stageChip.focus()
    await submitCommand(page, () => page.keyboard.press('Control+y'))
    let redone = await snapshot(request)
    expect(redone.tasks.find((task) => task.id === appended.id)?.parentId).toBe(parent.id)
    expect(redone.dependencies.filter((dependency) => dependency.successorId === appended.id)).toEqual(incoming())
    expect(getAvailability(redone, appended.id).status).toBe('blocked')

    await stageChip.focus()
    await submitCommand(page, () => page.keyboard.press('Control+z'))
    let undoneAgain = await snapshot(request)
    expect(undoneAgain.tasks.some((task) => task.id === appended.id)).toBe(false)
    expect(undoneAgain.dependencies).toEqual([])
    expect(errors).toEqual([])
  })

  test('appends a step after the active tail when the last step is archived', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备已归档尾端夹具',
        operations: [
          { type: 'task.create', input: { id: 'archived-tail-parent', title: '已归档尾端步骤组' } },
          { type: 'task.create', input: { id: 'archived-tail-a', title: '步骤甲', parentId: 'archived-tail-parent' } },
          { type: 'task.create', input: { id: 'archived-tail-b', title: '步骤乙', parentId: 'archived-tail-parent' } },
          { type: 'task.create', input: { id: 'archived-tail-c', title: '步骤丙', parentId: 'archived-tail-parent' } },
          { type: 'dependency.add', predecessorId: 'archived-tail-a', successorId: 'archived-tail-b', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
          { type: 'dependency.add', predecessorId: 'archived-tail-b', successorId: 'archived-tail-c', kind: 'finish-to-start', role: 'sequence', source: 'human-report' },
          { type: 'task.archive', taskId: 'archived-tail-c' },
        ],
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    let current = await snapshot(request)
    const parent = taskByTitle(current, '已归档尾端步骤组')
    const middle = taskByTitle(current, '步骤乙')
    const closed = taskByTitle(current, '步骤丙')
    expect(closed.lifecycle).toBe('archived')

    await page.goto(`/?selected=${parent.id}&inspector=1`)
    await expect(page.getByRole('complementary', { name: `任务检查器：${parent.title}` })).toBeVisible()
    await openCardSection(page, 'steps')
    const addInput = page.getByLabel('添加步骤')
    await addInput.fill('归档尾端后追加')
    await submitCommand(page, () => addInput.press('Enter'))
    await expect(page.locator('.card-step-row').filter({ hasText: '归档尾端后追加' })).toBeVisible()

    current = await snapshot(request)
    const appended = taskByTitle(current, '归档尾端后追加')
    expect(appended.parentId).toBe(parent.id)
    expect(current.dependencies.filter((dependency) => dependency.successorId === appended.id)).toEqual([
      expect.objectContaining({ predecessorId: middle.id, successorId: appended.id, kind: 'finish-to-start', role: 'sequence', source: 'human-report' }),
    ])
    expect(current.dependencies).toHaveLength(3)
    expect(getAvailability(current, appended.id).status).toBe('blocked')
    expect(errors).toEqual([])
  })

  test('scrolls a newly created overflow row into the workspace viewport and restores window offset', async ({ page, request }) => {
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备溢出工作台夹具',
        operations: Array.from({ length: 20 }, (_, index) => ({
          type: 'task.create',
          input: { id: `overflow-${index + 1}`, title: `既有任务 ${index + 1}` },
        })),
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：1，共 20 项任务')).toBeVisible()
    const overflow = await page.evaluate(() => ({
      clientHeight: document.documentElement.clientHeight,
      scrollHeight: document.documentElement.scrollHeight,
    }))
    expect(overflow.scrollHeight).toBeGreaterThan(overflow.clientHeight)
    await page.locator('.workspace-list').hover()
    await page.mouse.wheel(0, 800)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    await page.getByRole('button', { name: '甘特图', exact: true }).click()
    await expect(page.getByRole('heading', { name: '甘特图', level: 2 })).toBeVisible()
    await page.getByRole('button', { name: '任务工作台', exact: true }).click()
    await expect(page.getByRole('heading', { name: '任务工作台', level: 2 })).toBeVisible()
    // Seed a nonzero scene immediately before creation without Playwright's auto-scroll.
    await page.locator('.workspace-list').hover()
    await page.evaluate(() => window.scrollTo({ top: 360, behavior: 'auto' }))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(360)
    const preCreationScrollY = await page.evaluate(() => window.scrollY)
    expect(preCreationScrollY).toBe(360)

    await createThroughUi(page, '溢出后的新任务', [], { preserveWindowScroll: true })
    const created = page.getByRole('article', { name: '简洁项：溢出后的新任务' })
    // I4: 创建并查看 now opens the CLEAN card; focus belongs to the card, not
    // the background row, while the created row is still revealed/scrolled.
    await expect(page.getByRole('complementary', { name: '任务检查器：溢出后的新任务' })).toBeVisible()
    await expect(created).not.toBeFocused()
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    const geometry = await created.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return {
        scrollY: window.scrollY,
        top: bounds.top,
        bottom: bounds.bottom,
        fullyVisible: bounds.top >= 0 && bounds.bottom <= window.innerHeight,
        headerBottom: document.querySelector('.app-header')!.getBoundingClientRect().bottom,
      }
    })
    expect(geometry.fullyVisible).toBe(true)
    // M5: a blank-next task now lands in agenda.ready, so creation reveal scrolls
    // to the smallest offset that shows the whole new ready row: bottom-aligned in
    // the viewport and below the frozen header. Nothing replays a scene over it.
    expect(geometry.bottom).toBeGreaterThan(900 - 8)
    expect(geometry.top).toBeGreaterThanOrEqual(geometry.headerBottom)
    expect(geometry.scrollY).toBeGreaterThan(preCreationScrollY)
    expect(geometry.scrollY).toBeGreaterThan(0)
    expect(geometry.top).toBeGreaterThanOrEqual(0)
    expect(geometry.bottom).toBeLessThanOrEqual(900)
    await page.waitForTimeout(400)
    expect(await page.evaluate(() => window.scrollY)).toBe(geometry.scrollY)

    // A different exact window offset must survive view navigation instead of replaying creation reveal.
    // 创建并查看 leaves the CLEAN card floating over the list, so set the window
    // offset directly (a hover there would be intercepted by the card).
    await page.evaluate(() => window.scrollTo({ top: 120, behavior: 'auto' }))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(120)
    const changedOffset = await page.evaluate(() => window.scrollY)
    await page.getByRole('button', { name: '甘特图', exact: true }).click()
    await expect(page.getByRole('heading', { name: '甘特图', level: 2 })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: '任务工作台', level: 2 })).toBeVisible()
    await expect(page.getByText('已创建“溢出后的新任务”，已在任务工作台中定位')).toBeVisible()
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    expect(await page.evaluate(() => window.scrollY)).toBe(changedOffset)
  })

  test('[fixwave] a pre-existing P→A edge disables the parent and refuses the create', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备弹窗父级死锁夹具',
        operations: [
          { type: 'task.create', input: { id: 'fw-p', title: '护栏上级 P' } },
          { type: 'task.create', input: { id: 'fw-a', title: '护栏前置 A' } },
          { type: 'dependency.add', predecessorId: 'fw-p', successorId: 'fw-a',
            kind: 'finish-to-start', role: 'manual', source: 'human-report' },
        ],
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    await page.goto('/')
    await expect(page.getByText('当前快照版本：1，共 2 项任务')).toBeVisible()

    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await chooseCreateTemplate(page, '简单流程')
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await dialog.getByRole('button', { name: '连接其他任务' }).click()
    await pickTask(page, taskTrigger(dialog, '属于某个上级任务'), 'fw-p')
    await pickTask(page, taskTrigger(dialog, '依赖于'), 'fw-a')
    await dialog.getByLabel('要做什么？').fill('不能创建')

    await taskTrigger(dialog, '属于某个上级任务').click()
    const parentOption = (await revealTask(page, 'fw-p'))!
    await expect(parentOption).toHaveAttribute('aria-disabled', 'true')
    await expect(parentOption).toContainText('（与依赖关系冲突）')
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: '创建并查看' }).click()
    const alert = dialog.getByRole('alert')
    await expect(alert).toContainText('上级不能是它依赖或依赖它的任务')
    await expect(dialog).toBeVisible()
    expect((await snapshot(request)).tasks).toHaveLength(2)
    expect((await snapshot(request)).dependencies).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test('[fixwave] 继续拆解 skips the tail that would close a P→W→S wait-for cycle', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    await createThroughUi(page, '追加守护父任务', ['已有步骤', '已有后续步骤'])
    await dismissFloatingCard(page)

    let current = await snapshot(request)
    const parent = taskByTitle(current, '追加守护父任务')
    const s = taskByTitle(current, '已有后续步骤')
    const seeding = await request.post('/api/commands', {
      data: {
        expectedRevision: current.revision,
        reason: '准备 P→W→S 夹具',
        operations: [
          { type: 'task.create', input: { id: 'fw-w', title: '护栏外部 W' } },
          { type: 'dependency.add', predecessorId: parent.id, successorId: 'fw-w',
            kind: 'finish-to-start', role: 'manual', source: 'human-report' },
          { type: 'dependency.add', predecessorId: 'fw-w', successorId: s.id,
            kind: 'finish-to-start', role: 'manual', source: 'human-report' },
        ],
      },
    })
    expect(seeding.ok(), await seeding.text()).toBe(true)
    // The 3-second background refresh must bring the new fixture into the client snapshot.
    await page.waitForTimeout(3500)
    current = await snapshot(request)
    expect(current.dependencies).toHaveLength(3)

    await page.getByRole('button', { name: '继续拆解', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: /继续拆解：追加守护父任务/ })
    await dialog.getByLabel('要做什么？').fill('追加守护新步骤')
    await submitCommand(page, () => dialog.getByRole('button', { name: '追加步骤', exact: true }).click())

    const after = await snapshot(request)
    const appended = taskByTitle(after, '追加守护新步骤')
    expect(appended.parentId).toBe(parent.id)
    // The S → N tail closes P → N → S → W → P: it is skipped, nothing else changes.
    expect(after.dependencies).toEqual(current.dependencies)
    expect(after.dependencies.some((dependency) => dependency.predecessorId === s.id
      && dependency.successorId === appended.id)).toBe(false)
  })
})
