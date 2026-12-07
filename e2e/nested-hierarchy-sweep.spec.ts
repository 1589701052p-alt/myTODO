import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { e2eDatabasePath, openCardAction, openCardSection, revealWorkspaceList } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// Standing F1/F2 sweep: create → child → grandchild under child → exact graph
// sub-box → complete the grandchild from its own card → parent badge/next action.
// Written before the production fix and watched RED on f5aa9d5.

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

function groupById(model: ReturnType<typeof buildDependencyGraph>, taskId: string) {
  const group = model.groups.find((candidate) => candidate.taskId === taskId)
  if (!group) throw new Error(`Missing graph group: ${taskId}`)
  return group
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

async function createGoalWithChildren(page: Page, goalTitle: string, childTitles: string[]): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(goalTitle)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(childTitles[0])
  for (let index = 1; index < childTitles.length; index += 1) {
    await dialog.getByRole('button', { name: '添加一步', exact: true }).click()
    await dialog.getByLabel(`第 ${index + 1} 步内容`).fill(childTitles[index])
  }
  await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage: true })
}

test.describe('nested hierarchy sweep on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('create → child → grandchild → sub-box → step-complete → parent badge', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '嵌套层级目标'
    const childTitle = '子任务 A'
    const siblingTitle = '同级步骤 B'
    const grandTitle = '孙步骤 A'
    await createGoalWithChildren(page, goalTitle, [childTitle, siblingTitle])
    let current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const child = taskByTitle(current, childTitle)
    const sibling = taskByTitle(current, siblingTitle)
    expect(current.tasks.filter((task) => task.parentId === goal.id).map((task) => task.title))
      .toEqual([childTitle, siblingTitle])

    // The reported user path: add a step while the CHILD card is open.
    await page.goto(`/?completed=1&selected=${child.id}&inspector=1`)
    await expect(page.getByRole('complementary', { name: `任务检查器：${childTitle}` })).toBeVisible()
    await openCardSection(page, 'steps')
    const addInput = page.getByLabel('添加步骤')
    await addInput.fill(grandTitle)
    const addSaved = commandResponse(page)
    await addInput.press('Enter')
    await addSaved
    await expect(page.locator('.card-step-row').filter({ hasText: grandTitle })).toBeVisible()
    current = await snapshot(request)
    const grandchild = taskByTitle(current, grandTitle)
    expect(grandchild.parentId).toBe(child.id)
    await revealWorkspaceList(page)
    const childNextAction = page.locator(`.concise-row[data-task-id="${child.id}"] .concise-next-action`)
    await expect(childNextAction).toHaveText(`下一行动：${grandTitle}（自动取自步骤）`)

    // Exact sub-box assertion on real geometry, including sibling exclusion.
    const model = buildDependencyGraph(current)
    const childBox = groupById(model, child.id)
    const rootBox = groupById(model, goal.id)
    expect(childBox.title).toBe(childTitle)
    expect(childBox.taskIds).toEqual([child.id, grandchild.id])
    expect(childBox.taskIds).not.toContain(sibling.id)
    expect(new Set(rootBox.taskIds)).toEqual(new Set([goal.id, child.id, grandchild.id, sibling.id]))
    const expectedGroupIds = model.groups.map((group) => group.taskId)
    const expectedGroupMembers = model.groups.map((group) => group.taskIds.join(','))

    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await expect(page.locator('[data-graph-node]')).toHaveCount(4)
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    const geometry = await page.evaluate(({ taskIds, expectedGroups }) => {
      interface Rect { x: number; y: number; width: number; height: number }
      const rectOf = (element: Element): Rect => {
        const rect = element.querySelector('rect')!
        const transform = element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
        return {
          x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
          y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
          width: Number(rect.getAttribute('width')),
          height: Number(rect.getAttribute('height')),
        }
      }
      const intersects = (left: Rect, right: Rect) =>
        left.x < right.x + right.width && right.x < left.x + left.width
        && left.y < right.y + right.height && right.y < left.y + left.height
      const contains = (outer: Rect, inner: Rect) =>
        inner.x >= outer.x && inner.y >= outer.y
        && inner.x + inner.width <= outer.x + outer.width
        && inner.y + inner.height <= outer.y + outer.height
      const groups = [...document.querySelectorAll('.dependency-graph-group[data-group-id]')].map((element) => ({
        id: element.getAttribute('data-group-id')!,
        kind: element.getAttribute('data-group-kind'),
        title: element.querySelector('text')?.textContent?.trim() ?? '',
        members: (element.getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean),
        rect: rectOf(element),
      }))
      const nodes = [...document.querySelectorAll('[data-graph-node]')].map((element) => ({
        id: element.getAttribute('data-graph-node')!, rect: rectOf(element),
      }))
      const nodeRect = (id: string) => nodes.find((node) => node.id === id)!.rect
      const childGroup = groups.find((group) => group.id === taskIds.child)!
      const rootGroup = groups.find((group) => group.id === taskIds.goal)!
      return {
        groupIds: groups.map((group) => group.id),
        domGroupMembers: groups.map((group) => group.members.join(',')),
        expectedGroups,
        childKind: childGroup.kind,
        rootKind: rootGroup.kind,
        childTitle: childGroup.title,
        childMembers: childGroup.members,
        rootContainsAll: rootGroup.members.every((id) => contains(rootGroup.rect, nodeRect(id))),
        childContains: childGroup.members.map((id) => contains(childGroup.rect, nodeRect(id))),
        siblingIntersectsChild: intersects(childGroup.rect, nodeRect(taskIds.sibling)),
        foreignIntersections: groups.flatMap((group) => nodes
          .filter((node) => !group.members.includes(node.id))
          .filter((node) => intersects(group.rect, node.rect))
          .map((node) => `${node.id} in ${group.id}`)),
      }
    }, {
      taskIds: { goal: goal.id, child: child.id, grandchild: grandchild.id, sibling: sibling.id },
      expectedGroups: expectedGroupMembers,
    })
    expect(geometry.groupIds).toEqual(expectedGroupIds)
    expect(geometry.domGroupMembers).toEqual(geometry.expectedGroups)
    expect(geometry.childKind).toBe('nested')
    expect(geometry.rootKind).toBe('root')
    expect(geometry.childTitle).toBe(childTitle)
    expect(geometry.childMembers).toEqual([child.id, grandchild.id])
    expect(geometry.rootContainsAll).toBe(true)
    expect(geometry.childContains).toEqual([true, true])
    expect(geometry.siblingIntersectsChild).toBe(false)
    expect(geometry.foreignIntersections).toEqual([])
    await capture(page, testInfo, 'nested-hierarchy-graph-1440x900.png')
    await testInfo.attach('nested-hierarchy-sweep', {
      body: JSON.stringify({
        taskIds: { goal: goal.id, child: child.id, grandchild: grandchild.id, sibling: sibling.id },
        groups: model.groups,
        geometry,
      }, null, 2),
      contentType: 'application/json',
    })

    // F2 truthful link affordance, then the owner-only completion journey.
    await page.goto(`/?completed=1&selected=${child.id}&inspector=1`)
    const parentCard = page.getByRole('complementary', { name: `任务检查器：${childTitle}` })
    await expect(parentCard).toBeVisible()
    await openCardSection(page, 'steps')
    const marker = parentCard.getByRole('button', { name: `打开步骤以推进或完成：${grandTitle}` })
    await expect(marker).toHaveAttribute('title', `打开步骤以推进或完成：${grandTitle}`)
    await marker.hover()
    // P2: derive the expected accent from the live --accent token instead of a
    // hardcoded rgb value, then prove a retheme keeps the sweep honest.
    const readMarkerStyle = () => marker.evaluate((element) => {
      const style = getComputedStyle(element)
      const probe = document.createElement('span')
      probe.style.color = 'var(--accent)'
      document.body.appendChild(probe)
      const accentColor = getComputedStyle(probe).color
      probe.remove()
      return {
        color: style.color,
        cursor: style.cursor,
        textDecorationLine: style.textDecorationLine,
        accentColor,
      }
    })
    const markerStyle = await readMarkerStyle()
    expect(markerStyle.accentColor).not.toBe('')
    expect(markerStyle.color).toBe(markerStyle.accentColor)
    expect(markerStyle.cursor).toBe('pointer')
    expect(markerStyle.textDecorationLine).toBe('underline')

    await page.evaluate(() => document.documentElement.style.setProperty('--accent', '#0f766e'))
    const rethemeStyle = await readMarkerStyle()
    expect(rethemeStyle.color).toBe(rethemeStyle.accentColor)
    expect(rethemeStyle.color).not.toBe(markerStyle.color)
    await page.evaluate(() => document.documentElement.style.removeProperty('--accent'))

    let markerCommands = 0
    const countMarkerCommands = (response: Response) => {
      if (response.url().endsWith('/api/commands') && response.request().method() === 'POST') markerCommands += 1
    }
    page.on('response', countMarkerCommands)
    await marker.click()
    const stepCard = page.getByRole('complementary', { name: `任务检查器：${grandTitle}` })
    await expect(stepCard).toBeVisible()
    expect(markerCommands).toBe(0)
    page.off('response', countMarkerCommands)
    expect(taskByTitle(await snapshot(request), grandTitle).lifecycle).toBe('active')

    const dialogs: string[] = []
    page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
    const stageSaved = commandResponse(page)
    await stepCard.locator('.task-card-stage-chip').click()
    await stageSaved
    await expect.poll(() => dialogs.length).toBe(1)
    expect(dialogs[0]).toContain('待验收')
    expect(dialogs[0]).toContain('该阶段为验收关口')
    expect(taskByTitle(await snapshot(request), grandTitle).stageId).toBe('acceptance')

    const completionSaved = commandResponse(page)
    await openCardAction(page, '完成任务')
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await completionSaved
    await expect.poll(async () => taskByTitle(await snapshot(request), grandTitle).lifecycle).toBe('done')

    await page.goto(`/?completed=1&selected=${child.id}&inspector=1`)
    const reopenedParent = page.getByRole('complementary', { name: `任务检查器：${childTitle}` })
    await expect(reopenedParent).toBeVisible()
    const badge = reopenedParent.locator('.task-card-section[data-section-id="steps"] .task-card-section-badge')
    await expect(badge).toHaveText('1/1 完成')
    await revealWorkspaceList(page)
    await expect(childNextAction).toHaveText('下一行动：—')
    await testInfo.attach('nested-hierarchy-journey', {
      body: JSON.stringify({
        gateConfirm: dialogs,
        parentBadge: (await badge.textContent())?.trim(),
        parentNextAction: (await childNextAction.textContent())?.trim(),
        grandchildLifecycle: taskByTitle(await snapshot(request), grandTitle).lifecycle,
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
