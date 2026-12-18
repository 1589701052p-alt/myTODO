import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import { getAvailability } from '../src/shared/availability'
import type { ChangeSet, CommandResult } from '../src/shared/commands'
import { HUMAN_ACTOR, type Dependency, type ProgressEntry, type Task, type WorkspaceSnapshot } from '../src/shared/model'
import type { CommandResponse } from '../src/web/api'
import { chooseCreateTemplate, e2eDatabasePath, openCardAction, openCardMenu, openCardSection, openStageForm } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const rootTitle = '生命周期闭环目标'
const lifecycleTitle = '废弃归档完成重开步骤'
const progressTitle = '保留进展的子步骤'
const relatedTitle = '树外关联任务'
const sourceTitle = '树外来源任务'
const discardReason = '需求已取消，保留审计记录'
const progressSummary = '生命周期闭环的真实进展记录'

type IntendedBrowserCommands = { count: number }

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function changesets(request: APIRequestContext): Promise<ChangeSet[]> {
  const response = await request.get('/api/changesets')
  expect(response.ok()).toBe(true)
  return await response.json() as ChangeSet[]
}

function taskByTitle(current: WorkspaceSnapshot, title: string): Task {
  const task = current.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`Missing real SQLite task: ${title}`)
  return task
}

async function submitCommand(
  page: Page,
  intendedBrowserCommands: IntendedBrowserCommands,
  action: () => Promise<void>,
): Promise<CommandResponse> {
  const pending = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await action()
  const response = await pending
  expect(response.ok(), await response.text()).toBe(true)
  intendedBrowserCommands.count += 1
  return await response.json() as CommandResponse
}

async function createThroughUi(
  page: Page,
  intendedBrowserCommands: IntendedBrowserCommands,
  title: string,
  steps: string[] = [],
): Promise<CommandResult> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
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
  const response = await submitCommand(page, intendedBrowserCommands, () => dialog.getByRole('button', { name: '创建并查看' }).click())
  await expect(dialog).toHaveCount(0)
  return response.result
}

async function leaveDetails(page: Page) {
  const cancel = page.getByRole('button', { name: '取消编辑', exact: true })
  if (await cancel.isVisible()) await cancel.click()
}

function inspector(page: Page, title: string) {
  return page.getByRole('complementary', { name: `任务检查器：${title}` })
}

async function openLeaf(page: Page, title: string) {
  const row = page.getByRole('article', { name: `简洁项：${title}` })
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(inspector(page, title)).toBeVisible()
  await leaveDetails(page)
  await openCardMenu(page)
}

async function openParent(page: Page, title: string) {
  // Enter is not a shortcut on a graph node; Space selects it from the keyboard.
  if (!(await inspector(page, title).isVisible())) {
    await page.getByRole('button', { name: new RegExp(`^图节点：${title}`) }).focus()
    await page.keyboard.press('Space')
  }
  await expect(inspector(page, title)).toBeVisible()
  await leaveDetails(page)
  await openCardMenu(page)
}

async function closeInspector(page: Page) {
  await page.getByRole('button', { name: '关闭任务检查器' }).click()
}

async function setInactiveFilter(page: Page, include: boolean) {
  const details = page.locator('details.advanced-filters')
  const open = await details.evaluate((element) => (element as HTMLDetailsElement).open)
  if (!open) await details.locator('summary').click()
  // MIGRATED (归档移出工作台): the checkbox now hides completed tasks alone.
  const checkbox = page.getByRole('checkbox', { name: '隐藏已完成' })
  await expect(checkbox).toBeVisible()
  if (include) await checkbox.uncheck()
  else await checkbox.check()
}

async function capture(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true })
}

test.describe('task lifecycle and permanent deletion on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(600_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('discards, restores, archives, completes, deletes, exports and undoes a real task tree', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    const commandBodies: string[] = []
    // Counts each intended page-initiated command; APIRequestContext.post is not a page request.
    const intendedBrowserCommands: IntendedBrowserCommands = { count: 0 }
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (browserRequest) => {
      if (browserRequest.url().endsWith('/api/commands') && browserRequest.method() === 'POST') {
        commandBodies.push(browserRequest.postData() ?? '')
      }
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    // MIGRATED (Task 3): this journey pins the old hidden-by-default lifecycle
    // scene, so it starts on the explicit ?completed=0 hide URL.
    await page.goto('/?completed=0')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    // A real goal, two children and their sequence edge are created through the built UI.
    await createThroughUi(page, intendedBrowserCommands, rootTitle, [lifecycleTitle, progressTitle])
    let current = await snapshot(request)
    const root = taskByTitle(current, rootTitle)
    const lifecycle = taskByTitle(current, lifecycleTitle)
    const progress = taskByTitle(current, progressTitle)
    expect(current.tasks.filter((task) => task.parentId === root.id).map((task) => task.title))
      .toEqual([lifecycleTitle, progressTitle])
    expect(current.dependencies).toContainEqual(expect.objectContaining({
      predecessorId: lifecycle.id, successorId: progress.id, kind: 'finish-to-start', role: 'sequence',
    }))
    await expect(inspector(page, rootTitle)).toBeVisible()
    await capture(page, testInfo, 'lifecycle-created-tree-1440x900.png')

    // The outside task has a non-blocking related link to the root and no parent in its tree.
    // MIGRATED: guided creation of related tasks lives in the visible 关系 section.
    await openCardSection(page, 'relations')
    await inspector(page, rootTitle).getByRole('button', { name: '新建关联任务', exact: true }).click()
    const relatedDialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await relatedDialog.getByLabel('要做什么？').fill(relatedTitle)
    await submitCommand(page, intendedBrowserCommands, () => relatedDialog.getByRole('button', { name: '创建并查看' }).click())
    await expect(relatedDialog).toHaveCount(0)
    current = await snapshot(request)
    const related = taskByTitle(current, relatedTitle)
    expect(related.parentId).toBeNull()
    const relatedLink = current.dependencies.find((dependency) => dependency.kind === 'related'
      && new Set([dependency.predecessorId, dependency.successorId]).size === 2
      && [root.id, related.id].every((id) => [dependency.predecessorId, dependency.successorId].includes(id)))
    expect(relatedLink).toBeDefined()
    expect(getAvailability(current, related.id).status).toBe('ready')

    // I3 control: an otherwise-ready outside task gains one archived child. That
    // closed member stays out of the list entirely and must NOT demote the group
    // out of ready.
    const beforeBand = await snapshot(request)
    const bandChildId = 'lifecycle-band-closed-child'
    const bandResponse = await request.post('/api/commands', {
      data: {
        expectedRevision: beforeBand.revision,
        reason: '创建包含已完成对照子任务',
        operations: [
          { type: 'task.create', input: { id: bandChildId, title: '树外已归档子任务', parentId: related.id } },
          { type: 'task.archive', taskId: bandChildId },
        ],
      },
    })
    expect(bandResponse.ok(), await bandResponse.text()).toBe(true)

    // A real SQLite source task outside the tree points back at the root and must only be detached on delete.
    const beforeSource = await snapshot(request)
    const sourceResponse = await request.post('/api/commands', {
      data: {
        expectedRevision: beforeSource.revision,
        reason: '创建树外来源任务',
        operations: [{ type: 'task.create', input: { title: sourceTitle, parentId: null, originTaskId: root.id, plannedStart: '2999-01-01' } }],
      },
    })
    expect(sourceResponse.ok(), await sourceResponse.text()).toBe(true)
    const sourceCommand = await sourceResponse.json() as CommandResponse
    const source = taskByTitle(sourceCommand.snapshot, sourceTitle)
    expect(sourceCommand.result.changedTaskIds).toEqual([source.id])
    current = await snapshot(request)
    expect(taskByTitle(current, sourceTitle)).toEqual(source)
    expect(source.originTaskId).toBe(root.id)
    expect(source.parentId).toBeNull()
    await page.getByRole('button', { name: '立即同步', exact: true }).click()
    await expect(page.getByText(`当前快照版本：${current.revision}，共 ${current.tasks.length} 项任务`)).toBeVisible()

    // A real progress record belongs to a child and must cascade with its tree.
    await openLeaf(page, progressTitle)
    await openCardAction(page, '记录进展')
    await page.getByLabel('汇报说明').fill(progressSummary)
    await submitCommand(page, intendedBrowserCommands, () => page.getByRole('button', { name: '提交人工汇报' }).click())
    await expect(page.getByText('人工汇报已提交，任务数据将按最新快照更新。')).toBeVisible()
    await closeInspector(page)
    current = await snapshot(request)
    expect(current.progressEntries.some((entry) => entry.taskId === progress.id && entry.summary === progressSummary)).toBe(true)

    // Discarding persists the optional reason; the task leaves the list for good
    // and is recoverable only from the dedicated 归档 view.
    await openLeaf(page, lifecycleTitle)
    await inspector(page, lifecycleTitle).getByRole('button', { name: '废弃', exact: true }).click()
    await inspector(page, lifecycleTitle).getByLabel('废弃原因（可选）').fill(discardReason)
    await submitCommand(page, intendedBrowserCommands, () => inspector(page, lifecycleTitle).getByRole('button', { name: '确认废弃', exact: true }).click())
    await expect(inspector(page, lifecycleTitle).getByText('任务已废弃，内容已保留。')).toBeVisible()
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('discarded')
    const discardChangeSet = (await changesets(request)).find((changeSet) => changeSet.operations.some((operation) => operation.type === 'task.discard'))
    expect(discardChangeSet?.operations[0]).toEqual(expect.objectContaining({
      type: 'task.discard', taskId: lifecycle.id, reason: discardReason,
    }))
    await closeInspector(page)
    const lifecycleCard = page.getByRole('article', { name: `简洁项：${lifecycleTitle}` })
    await expect(lifecycleCard).toHaveCount(0)
    await capture(page, testInfo, 'lifecycle-discarded-hidden-1440x900.png')

    // MIGRATED (归档移出工作台): including completed tasks no longer brings a
    // discarded task back. Manual root order (task.order, then id) still decides
    // root placement; attention bands are metadata/chip filters, not row order.
    await setInactiveFilter(page, true)
    await expect(lifecycleCard).toHaveCount(0)
    const completedBandIds = await page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
      rows.map((row) => row.getAttribute('data-task-id')))
    const bandSnapshot = await snapshot(request)
    const manualRoots = bandSnapshot.tasks
      .filter((task) => task.parentId === null)
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
      .map((task) => task.id)
    expect(completedBandIds.filter((taskId) => manualRoots.includes(taskId ?? ''))).toEqual(manualRoots)
    expect(completedBandIds.indexOf(root.id)).toBeGreaterThanOrEqual(0)
    expect(completedBandIds.indexOf(root.id)).toBeLessThan(completedBandIds.indexOf(source.id))
    // The ready outside group (one archived child) stays ahead of the future source row.
    expect(completedBandIds.indexOf(related.id)).toBeLessThan(completedBandIds.indexOf(source.id))
    expect(completedBandIds).not.toContain(lifecycle.id)
    expect(completedBandIds).not.toContain(bandChildId)
    expect(getAvailability(bandSnapshot, related.id).status).toBe('ready')
    await capture(page, testInfo, 'lifecycle-filter-restore-1440x900.png')

    // The dedicated place lists the discarded task (and the archived control child).
    const navigation = page.getByRole('navigation', { name: '主导航' })
    await navigation.getByRole('button', { name: '归档', exact: true }).click()
    const archivePanel = page.getByRole('region', { name: '归档内容' })
    const discardedGroup = archivePanel.getByRole('region', { name: '已废弃' })
    const archivedGroup = archivePanel.getByRole('region', { name: '已归档' })
    await expect(discardedGroup.getByRole('button', { name: `恢复：${lifecycleTitle}` })).toBeVisible()
    await expect(archivedGroup.getByRole('button', { name: '恢复：树外已归档子任务' })).toBeVisible()
    await submitCommand(page, intendedBrowserCommands, () => discardedGroup.getByRole('button', { name: `恢复：${lifecycleTitle}` }).click())
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('active')
    await navigation.getByRole('button', { name: '任务工作台', exact: true }).click()
    await setInactiveFilter(page, false)
    await expect(lifecycleCard).toBeVisible()
    await expect(page.locator(`.concise-row.is-nested[data-parent-task-id="${root.id}"][data-task-id="${lifecycle.id}"]`)).toBeVisible()

    // Archive/restore and owner completion/reopen use the same real command pipeline.
    await openLeaf(page, lifecycleTitle)
    await submitCommand(page, intendedBrowserCommands, () => inspector(page, lifecycleTitle).getByRole('button', { name: '归档', exact: true }).click())
    await expect(inspector(page, lifecycleTitle).getByText('任务已归档。')).toBeVisible()
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('archived')
    await closeInspector(page)
    await expect(lifecycleCard).toHaveCount(0)
    // MIGRATED (归档移出工作台): the 归档 view lists it under 已归档 and restores it from there.
    await navigation.getByRole('button', { name: '归档', exact: true }).click()
    await expect(archivedGroup.getByRole('button', { name: `恢复：${lifecycleTitle}` })).toBeVisible()
    await submitCommand(page, intendedBrowserCommands, () => archivedGroup.getByRole('button', { name: `恢复：${lifecycleTitle}` }).click())
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('active')
    await navigation.getByRole('button', { name: '任务工作台', exact: true }).click()
    await expect(lifecycleCard).toBeVisible()

    // The task card keeps its own 恢复: archive again and restore straight from the open card.
    await openLeaf(page, lifecycleTitle)
    await submitCommand(page, intendedBrowserCommands, () => inspector(page, lifecycleTitle).getByRole('button', { name: '归档', exact: true }).click())
    await expect(inspector(page, lifecycleTitle).getByText('任务已归档。')).toBeVisible()
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('archived')
    await submitCommand(page, intendedBrowserCommands, () => inspector(page, lifecycleTitle).getByRole('button', { name: '恢复', exact: true }).click())
    await expect(inspector(page, lifecycleTitle).getByText('任务已恢复为进行中。')).toBeVisible()
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('active')
    await closeInspector(page)
    await expect(lifecycleCard).toBeVisible()

    await openLeaf(page, lifecycleTitle)
    await openStageForm(page)
    await page.getByRole('combobox', { name: '调整阶段', exact: true }).selectOption('acceptance')
    await submitCommand(page, intendedBrowserCommands, () => page.getByRole('button', { name: '确认推进', exact: true }).click())
    await expect(page.getByText('任务阶段已推进。')).toBeVisible()
    await inspector(page, lifecycleTitle).getByRole('button', { name: '取消操作', exact: true }).click()
    await openCardMenu(page)
    await expect(inspector(page, lifecycleTitle).getByRole('button', { name: '完成任务', exact: true })).toBeVisible()
    await submitCommand(page, intendedBrowserCommands, async () => {
      await openCardAction(page, '完成任务')
      await inspector(page, lifecycleTitle).getByRole('button', { name: '确认完成任务', exact: true }).click()
    })
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('done')
    await expect(inspector(page, lifecycleTitle).getByText('任务已由所有者确认完成')).toBeVisible()
    await inspector(page, lifecycleTitle).getByRole('button', { name: '取消操作', exact: true }).click()
    // An action opening closes ⋯; reopen it for the lifecycle group.
    await openCardMenu(page)
    await submitCommand(page, intendedBrowserCommands, () => inspector(page, lifecycleTitle).getByRole('button', { name: '重开', exact: true }).click())
    await expect(inspector(page, lifecycleTitle).getByText('任务已重开为进行中。')).toBeVisible()
    await expect.poll(async () => taskByTitle(await snapshot(request), lifecycleTitle).lifecycle).toBe('active')
    await closeInspector(page)

    const beforeDelete = await snapshot(request)
    const beforeHistory = await changesets(request)
    const priorChangeSetIds = new Set(beforeHistory.map((changeSet) => changeSet.id))
    const treeIds = new Set([root.id, lifecycle.id, progress.id])
    const impactedDependencies = beforeDelete.dependencies.filter((dependency) => treeIds.has(dependency.predecessorId) || treeIds.has(dependency.successorId))
    const impactedProgress = beforeDelete.progressEntries.filter((entry) => treeIds.has(entry.taskId))
    expect(beforeDelete.tasks).toHaveLength(6)
    expect(beforeDelete.tasks.filter((task) => task.parentId === root.id)).toHaveLength(2)
    expect(impactedDependencies.length).toBeGreaterThanOrEqual(2)
    expect(impactedProgress.length).toBeGreaterThanOrEqual(1)
    const noCommandBaseline = commandBodies.length

    // Step 1 shows the exact impact and cancelling it writes nothing.
    await openParent(page, rootTitle)
    await inspector(page, rootTitle).getByRole('button', { name: '永久删除任务', exact: true }).click()
    const deleteDialog = page.getByRole('dialog', { name: '永久删除任务' })
    await expect(deleteDialog).toBeVisible()
    const impactList = deleteDialog.getByRole('list', { name: '将删除的任务' })
    await expect(impactList.getByRole('listitem')).toHaveCount(3)
    for (const title of [rootTitle, lifecycleTitle, progressTitle]) await expect(impactList).toContainText(title)
    await expect(impactList).not.toContainText(relatedTitle)
    await expect(impactList).not.toContainText(sourceTitle)
    const detachList = deleteDialog.getByRole('list', { name: '将解除来源关联的树外任务' })
    await expect(detachList.getByRole('listitem')).toHaveCount(1)
    await expect(detachList).toContainText(sourceTitle)
    const impactSummary = deleteDialog.getByLabel('删除影响汇总')
    await expect(impactSummary).toContainText('共 3 项任务')
    await expect(impactSummary).toContainText(`依赖关系：${impactedDependencies.length} 条`)
    await expect(impactSummary).toContainText(`进展记录：${impactedProgress.length} 条`)
    await capture(page, testInfo, 'lifecycle-delete-review-1440x900.png')
    await deleteDialog.getByRole('button', { name: '取消', exact: true }).click()
    await expect(deleteDialog).toHaveCount(0)
    await expect.poll(() => commandBodies.length).toBe(noCommandBaseline)
    expect(commandBodies).toHaveLength(noCommandBaseline)
    expect((await snapshot(request)).revision).toBe(beforeDelete.revision)
    expect(await changesets(request)).toHaveLength(beforeHistory.length)

    // Step 2's exact-text guard also prevents any command while the final button is disabled.
    await inspector(page, rootTitle).getByRole('button', { name: '永久删除任务', exact: true }).click()
    await expect(deleteDialog).toBeVisible()
    await deleteDialog.getByRole('button', { name: '继续', exact: true }).click()
    const confirmationInput = deleteDialog.getByLabel('确认文字')
    await confirmationInput.fill('永久 删除')
    const finalButton = deleteDialog.getByRole('button', { name: '永久删除', exact: true })
    await expect(finalButton).toBeDisabled()
    await confirmationInput.press('Enter')
    await expect.poll(() => commandBodies.length).toBe(noCommandBaseline)
    expect(commandBodies).toHaveLength(noCommandBaseline)
    expect((await snapshot(request)).revision).toBe(beforeDelete.revision)
    await expect(deleteDialog).toBeVisible()
    expect(errors).toEqual([])
    await capture(page, testInfo, 'lifecycle-delete-confirmation-1440x900.png')

    // The exact confirmation sends one owner-only delete command and removes only the tree.
    await confirmationInput.fill('永久删除')
    await expect(finalButton).toBeEnabled()
    const deleteResponse = await submitCommand(page, intendedBrowserCommands, () => finalButton.click())
    await expect(deleteDialog).toHaveCount(0)
    await expect(page.getByText('已永久删除 3 项任务，可在修改历史中撤销，也可按 Ctrl+Z 撤销上一步')).toBeVisible()
    expect(deleteResponse.result.changedTaskIds).toHaveLength(4)
    expect(deleteResponse.result.changedTaskIds).toEqual(expect.arrayContaining([root.id, lifecycle.id, progress.id, source.id]))
    expect(deleteResponse.result.changedTaskIds).not.toContain(related.id)
    const deleteBody = JSON.parse(commandBodies[commandBodies.length - 1] ?? '{}') as {
      expectedRevision: number
      reason?: string
      operations: Array<{ type: string; taskId?: string; confirmation?: string }>
    }
    expect(deleteBody.expectedRevision).toBe(beforeDelete.revision)
    expect(deleteBody.reason).toBe('永久删除任务')
    expect(deleteBody.operations).toEqual([{ type: 'task.delete', taskId: root.id, confirmation: '永久删除' }])
    const afterDelete = await snapshot(request)
    expect(afterDelete.revision).toBeGreaterThan(beforeDelete.revision)
    expect(afterDelete.tasks).toHaveLength(3)
    expect(afterDelete.tasks.map((task) => task.title)).toEqual(expect.arrayContaining([relatedTitle, sourceTitle]))
    expect(taskByTitle(afterDelete, sourceTitle).originTaskId).toBeNull()
    expect(taskByTitle(afterDelete, relatedTitle).parentId).toBeNull()
    expect(afterDelete.dependencies).toEqual([])
    expect(afterDelete.progressEntries).toEqual([])
    await expect(page.getByRole('article', { name: `简洁项：${relatedTitle}` })).toBeVisible()
    await expect(page.getByRole('article', { name: `简洁项：${sourceTitle}` })).toBeVisible()
    await capture(page, testInfo, 'lifecycle-deleted-state-1440x900.png')

    // The delete reason, complete before-records and all earlier audit entries remain available.
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '修改历史', exact: true }).click()
    await expect(page.locator('.history-panel')).toBeVisible()
    const deleteEntry = page.locator('.history-entry').filter({ hasText: '原因：永久删除任务' }).first()
    await expect(deleteEntry).toBeVisible()
    await expect(deleteEntry).toContainText(`任务「${rootTitle}」`)
    await expect(deleteEntry).toContainText('此变更删除了该记录。')
    await expect(deleteEntry.locator('.history-diff-row').first()).toContainText('修改前：')
    await expect(deleteEntry.locator('.history-diff-row').first()).toContainText('修改后：无')
    await expect(deleteEntry.getByRole('button', { name: '撤销此变更' })).toBeVisible()
    const afterDeleteHistory = await changesets(request)
    expect(afterDeleteHistory.filter((changeSet) => priorChangeSetIds.has(changeSet.id))).toHaveLength(beforeHistory.length)
    const deleteChangeSet = afterDeleteHistory.find((changeSet) => changeSet.operations.some((operation) => operation.type === 'task.delete'))
    if (!deleteChangeSet) throw new Error('Missing persisted task.delete audit entry')
    expect(deleteChangeSet.reason).toBe('永久删除任务')
    expect(deleteChangeSet.actor).toEqual(HUMAN_ACTOR)
    expect(deleteChangeSet.operations).toEqual([{ type: 'task.delete', taskId: root.id, confirmation: '永久删除' }])
    const deletedTaskTitles = deleteChangeSet.changes
      .filter((change) => change.entityType === 'task' && change.before !== null && change.after === null)
      .map((change) => (change.before as Task).title)
    expect(deletedTaskTitles).toHaveLength(3)
    expect(deletedTaskTitles).toEqual(expect.arrayContaining([rootTitle, lifecycleTitle, progressTitle]))
    expect(deletedTaskTitles).not.toContain(relatedTitle)
    expect(deletedTaskTitles).not.toContain(sourceTitle)
    const detachChange = deleteChangeSet.changes.find((change) => change.entityType === 'task' && change.entityId === source.id)
    expect(detachChange).toBeDefined()
    expect(detachChange?.before).toEqual(expect.objectContaining({ originTaskId: root.id }))
    expect(detachChange?.after).toEqual(expect.objectContaining({ originTaskId: null }))
    expect(deleteChangeSet.changes.some((change) => change.entityType === 'dependency' && change.before !== null && change.after === null)).toBe(true)
    expect(deleteChangeSet.changes.some((change) => change.entityType === 'progress-entry' && change.before !== null && change.after === null)).toBe(true)
    await capture(page, testInfo, 'lifecycle-history-audit-1440x900.png')

    // Exports reflect the current workspace, not the retained history snapshots.
    const jsonResponse = await request.get('/api/export/json')
    expect(jsonResponse.ok()).toBe(true)
    const exported = await jsonResponse.json() as {
      schemaVersion: number
      tasks: Task[]
      dependencies: Dependency[]
      progressEntries: ProgressEntry[]
    }
    expect(exported.schemaVersion).toBe(1)
    expect(exported.tasks).toHaveLength(3)
    expect(exported.tasks.map((task) => task.title)).toEqual(expect.arrayContaining([relatedTitle, sourceTitle]))
    expect(exported.tasks.find((task) => task.title === sourceTitle)?.originTaskId).toBeNull()
    expect(exported.dependencies).toEqual([])
    expect(exported.progressEntries).toEqual([])
    const markdownResponse = await request.get('/api/export/markdown')
    expect(markdownResponse.ok()).toBe(true)
    const markdown = await markdownResponse.text()
    expect(markdown).toContain(relatedTitle)
    expect(markdown).toContain(sourceTitle)
    for (const title of [rootTitle, lifecycleTitle, progressTitle]) expect(markdown).not.toContain(title)

    // Undo goes through the real HTTP command API and restores the tree plus both kinds of relation.
    await submitCommand(page, intendedBrowserCommands, () => deleteEntry.getByRole('button', { name: '撤销此变更' }).click())
    expect(commandBodies).toHaveLength(intendedBrowserCommands.count)
    await expect.poll(async () => (await snapshot(request)).tasks.length).toBe(beforeDelete.tasks.length)
    const restored = await snapshot(request)
    expect(restored.tasks).toHaveLength(beforeDelete.tasks.length)
    expect(restored.tasks.map((task) => task.title).sort()).toEqual(beforeDelete.tasks.map((task) => task.title).sort())
    const restoredChildren = restored.tasks
      .filter((task) => task.parentId === root.id)
      .sort((left, right) => left.order - right.order)
    const beforeChildren = beforeDelete.tasks
      .filter((task) => task.parentId === root.id)
      .sort((left, right) => left.order - right.order)
    expect(restoredChildren.map((task) => task.title)).toEqual([lifecycleTitle, progressTitle])
    expect(restoredChildren.map((task) => task.id)).toEqual(beforeChildren.map((task) => task.id))
    expect(restoredChildren.map((task) => task.order)).toEqual(beforeChildren.map((task) => task.order))
    expect(taskByTitle(restored, rootTitle).order).toBe(root.order)
    expect(taskByTitle(restored, relatedTitle).order).toBe(related.order)
    expect(taskByTitle(restored, lifecycleTitle).lifecycle).toBe('active')
    expect(taskByTitle(restored, lifecycleTitle).stageId).toBe('acceptance')
    expect(taskByTitle(restored, relatedTitle).parentId).toBeNull()
    expect(taskByTitle(restored, sourceTitle).originTaskId).toBe(root.id)
    expect(restored.dependencies).toHaveLength(beforeDelete.dependencies.length)
    expect(restored.dependencies).toContainEqual(expect.objectContaining({
      predecessorId: lifecycle.id, successorId: progress.id, kind: 'finish-to-start', role: 'sequence',
    }))
    expect(restored.dependencies).toContainEqual(expect.objectContaining({
      predecessorId: related.id, successorId: root.id, kind: 'related',
    }))
    expect(restored.progressEntries).toHaveLength(beforeDelete.progressEntries.length)
    expect(restored.progressEntries.some((entry) => entry.taskId === progress.id && entry.summary === progressSummary)).toBe(true)
    const restoredHistory = await changesets(request)
    expect(restoredHistory.filter((changeSet) => priorChangeSetIds.has(changeSet.id))).toHaveLength(beforeHistory.length)
    expect(restoredHistory.some((changeSet) => changeSet.undoOf === deleteChangeSet.id)).toBe(true)
    await expect(deleteEntry).toContainText('已撤销')

    await page.getByRole('button', { name: '任务工作台', exact: true }).click()
    await expect(page.getByRole('button', { name: new RegExp(`^图节点：${rootTitle}`) })).toBeVisible()
    await expect(page.getByRole('article', { name: `简洁项：${relatedTitle}` })).toBeVisible()
    await capture(page, testInfo, 'lifecycle-restored-workspace-1440x900.png')
    // Final aggregate check: only intended page commands increment the counter, so any stray POST
    // anywhere in the journey (including after undo and workspace restoration) makes the totals differ.
    expect(commandBodies).toHaveLength(intendedBrowserCommands.count)
    expect(errors).toEqual([])
  })
})
