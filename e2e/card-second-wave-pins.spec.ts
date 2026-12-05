import { expect, test, type Page } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'

// Second-wave pins. I1–I3 were written BEFORE the production fix and watched
// RED on 1ca5d38; I4 is the peer-lane/minors wave pin (RED on 83937b9).

async function openMockWorkspace(page: Page, initial: WorkspaceSnapshot, path = '/'): Promise<void> {
  const current = structuredClone(initial)
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(current) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(path)
  await expect(page.getByText(`当前快照版本：${initial.revision}，共 ${initial.tasks.length} 项任务`)).toBeVisible()
}

function attentionSnapshot(): WorkspaceSnapshot {
  const source = structuredClone(populatedExecutionSnapshot)
  const goalA = source.tasks.find((task) => task.id === 'layout-goal')!
  const leaf = source.tasks.find((task) => task.id === 'layout-task-1')!
  const secondLeaf = source.tasks.find((task) => task.id === 'layout-task-2')!
  const thirdLeaf = source.tasks.find((task) => task.id === 'layout-task-3')!

  const stepWait: Task = {
    ...leaf,
    id: 'attn-step-wait', parentId: goalA.id, title: '等待步骤',
    waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: null, note: '' },
    blockedPeople: [], hardDue: null, softDue: null, plannedStart: null, plannedEnd: null,
  }
  const goalB: Task = { ...goalA, id: 'attn-goal-b', title: '第二目标', parentId: null }
  const stepReady: Task = {
    ...secondLeaf, id: 'attn-step-ready', parentId: goalB.id, title: '可推进步骤',
    waitingFor: null, blockedPeople: [], hardDue: null, softDue: null,
  }
  const readyLeaf: Task = {
    ...thirdLeaf, id: 'attn-ready-leaf', parentId: null, title: '独立可推进',
    waitingFor: null, blockedPeople: [], hardDue: null, softDue: null,
  }
  const focusGoal: Task = { ...goalA, id: 'attn-focus-goal', title: '聚焦目标', parentId: null }
  const focusStep: Task = {
    ...leaf, id: 'attn-focus-step', parentId: focusGoal.id, title: '聚焦步骤',
    waitingFor: null, blockedPeople: [], hardDue: null, softDue: null, plannedStart: null, plannedEnd: null,
  }
  const interventionLeaf: Task = {
    ...thirdLeaf, id: 'attn-intervention', parentId: null, title: '受阻任务',
    blockedPeople: ['阻塞者'], waitingFor: null, hardDue: null, softDue: null,
  }
  return {
    revision: 42,
    tasks: [goalA, stepWait, goalB, stepReady, readyLeaf, focusGoal, focusStep, interventionLeaf],
    dependencies: [],
    progressEntries: [],
  }
}

function closedChildSnapshot(): WorkspaceSnapshot {
  const source = structuredClone(populatedExecutionSnapshot)
  const goal = source.tasks.find((task) => task.id === 'layout-goal')!
  const leaf = source.tasks.find((task) => task.id === 'layout-task-1')!
  const clean = {
    ...leaf,
    waitingFor: null, blockedPeople: [], hardDue: null, softDue: null, plannedStart: null, plannedEnd: null,
  }
  const readyStep: Task = { ...clean, id: 'closed-ready-step', parentId: goal.id, title: '可推进步骤' }
  const doneChild: Task = { ...clean, id: 'closed-done-child', parentId: goal.id, title: '已完成步骤', lifecycle: 'done' }
  const futureLeaf: Task = { ...clean, id: 'closed-future-leaf', parentId: null, title: '未来独立任务', plannedStart: '2999-01-01' }
  const closedLeaf: Task = { ...clean, id: 'closed-leaf', parentId: null, title: '已结束独立任务', lifecycle: 'done' }
  const closedGoal: Task = { ...goal, id: 'closed-all-goal', title: '已结束目标', parentId: null, lifecycle: 'done' }
  const closedGoalStep: Task = { ...clean, id: 'closed-all-step', parentId: closedGoal.id, title: '已结束目标步骤', lifecycle: 'done' }
  return {
    revision: 42,
    tasks: [goal, readyStep, doneChild, futureLeaf, closedLeaf, closedGoal, closedGoalStep],
    dependencies: [],
    progressEntries: [],
  }
}

test('I1 explicit 打开所选任务详情 opens the full editor; cold node click stays clean', async ({ page }) => {
  await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  await page.locator('[data-graph-node="layout-goal"]').click()
  await expect(page.locator('.task-card')).toBeVisible()
  await expect(page.locator('.section-editor')).toHaveCount(0)
  expect(new URL(page.url()).searchParams.get('action')).toBeNull()

  await page.getByRole('button', { name: '打开所选任务详情' }).click()
  await expect(page.locator('.section-editor')).toBeVisible()
  await expect(page.getByLabel('任务标题')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('action')).toBe('details')
})

test('I1 graph node Enter/详情 opens the full editor', async ({ page }) => {
  await openMockWorkspace(page, structuredClone(populatedExecutionSnapshot))
  const node = page.locator('[data-graph-node="layout-goal"]')
  await node.focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.section-editor')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('action')).toBe('details')
})

test('I2 nesting keeps attention bands and focused steps visible', async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({
        version: 1, focusTaskIds: ['attn-focus-step'], savedFilters: [],
      }))
    } catch { /* privacy mode */ }
  })
  await openMockWorkspace(page, attentionSnapshot())
  const ids = await page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-task-id')))

  // A focused step and its goal lead the list instead of being buried below
  // intervention/ready rows.
  expect(ids.slice(0, 2)).toEqual(['attn-focus-goal', 'attn-focus-step'])
  expect(ids.indexOf('attn-focus-step')).toBeLessThan(ids.indexOf('attn-intervention'))
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="attn-focus-goal"][data-task-id="attn-focus-step"]')).toBeVisible()

  // A ready goal with a waiting step must follow the all-ready group.
  expect(ids.indexOf('attn-goal-b')).toBeLessThan(ids.indexOf('layout-goal'))
  expect(ids.indexOf('layout-goal') + 1).toBe(ids.indexOf('attn-step-wait'))
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"][data-task-id="attn-step-wait"]')).toBeVisible()
})

test('I4 nested rows indent by depth with a distinct hover surface and one hierarchy cue', async ({ page }) => {
  const source = structuredClone(populatedExecutionSnapshot)
  const goal = source.tasks.find((task) => task.id === 'layout-goal')!
  const leaf = source.tasks.find((task) => task.id === 'layout-task-1')!
  const clean = {
    ...leaf, waitingFor: null, blockedPeople: [], hardDue: null, softDue: null,
    plannedStart: null, plannedEnd: null,
  }
  const child: Task = { ...clean, id: 'depth-child', parentId: goal.id, title: '第一层步骤', order: 1 }
  const grandchild: Task = { ...clean, id: 'depth-grandchild', parentId: child.id, title: '第二层步骤', order: 2 }
  await openMockWorkspace(page, {
    revision: 42, tasks: [goal, child, grandchild], dependencies: [], progressEntries: [],
  })

  const childRow = page.locator('.concise-row[data-task-id="depth-child"]')
  const grandRow = page.locator('.concise-row[data-task-id="depth-grandchild"]')
  await expect(childRow).toHaveAttribute('data-nest-depth', '1')
  await expect(grandRow).toHaveAttribute('data-nest-depth', '2')
  const paddings = await page.evaluate(() => {
    const padding = (id: string) => Number.parseFloat(getComputedStyle(
      document.querySelector(`.concise-row[data-task-id="${id}"]`)!,
    ).paddingLeft)
    return {
      goal: padding('layout-goal'), child: padding('depth-child'), grand: padding('depth-grandchild'),
    }
  })
  expect(paddings.child).toBeGreaterThan(paddings.goal)
  expect(paddings.grand).toBeGreaterThan(paddings.child)

  const nestedBackground = await childRow.evaluate((element) => getComputedStyle(element).backgroundColor)
  await childRow.hover()
  const hoverBackground = await childRow.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(nestedBackground).not.toBe(hoverBackground)
  const pseudo = await childRow.locator('.concise-title').evaluate((element) => getComputedStyle(element, '::before').content)
  expect(pseudo === 'none' || pseudo === 'normal' || pseudo === '""').toBe(true)
  await expect(grandRow.locator('.visually-hidden').filter({ hasText: '上级任务下的步骤' })).toHaveCount(1)
})

test('I3 includeCompleted keeps a ready goal group above future/closed rows', async ({ page }) => {
  // 包含已完成 (filter-tasks.ts) is what brings closed members into visibleTaskIds.
  await openMockWorkspace(page, closedChildSnapshot(), '/?completed=1')
  const ids = await page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-task-id')))

  expect(ids.indexOf('layout-goal')).toBeLessThan(ids.indexOf('closed-future-leaf'))
  expect(ids.indexOf('layout-goal')).toBeLessThan(ids.indexOf('closed-leaf'))
  await expect(page.locator('.concise-row.is-nested[data-parent-task-id="layout-goal"][data-task-id="closed-done-child"]')).toBeVisible()
  // A group whose members are all closed still ranks closed.
  expect(ids.indexOf('closed-all-goal')).toBeGreaterThan(ids.indexOf('closed-future-leaf'))
  expect(ids.indexOf('closed-all-goal') + 1).toBe(ids.indexOf('closed-all-step'))
})
