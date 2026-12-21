import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { getAvailability } from '../src/shared/availability'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { chooseCreateTemplate, e2eDatabasePath, openCardAction, openCardSection, revealWorkspaceList } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import {
  contains as fixwaveContains,
  createGoalWithChildren as createFixwaveGoal,
  createRoot as createFixwaveRoot,
  dragGripWorld,
  foreignCollisions as fixwaveForeignCollisions,
  graphGeometry as fixwaveGeometry,
  openGraph as openFixwaveGraph,
  settle as settleFixwave,
  type GraphGeometry as FixwaveGeometry,
} from './graph-fixwave-fixtures'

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

async function createGoalWithChildren(page: Page, goalTitle: string, childTitles: string[], sequential = true): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page)
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(goalTitle)
  await dialog.getByRole('button', { name: '拆解这个任务' }).click()
  await dialog.getByLabel('第 1 步内容').fill(childTitles[0])
  for (let index = 1; index < childTitles.length; index += 1) {
    await dialog.getByRole('button', { name: '添加一步', exact: true }).click()
    await dialog.getByLabel(`第 ${index + 1} 步内容`).fill(childTitles[index])
  }
  if (sequential) await expect(dialog.getByLabel('按顺序执行')).toBeChecked()
  else await dialog.getByLabel('可以并行').check()
  const saved = commandResponse(page)
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

/** Add one real step while its parent card is open, then read it back from SQLite. */
async function addStep(page: Page, taskId: string, parentTitle: string, stepTitle: string): Promise<void> {
  await page.goto(`/?completed=1&selected=${taskId}&inspector=1`)
  await expect(page.getByRole('complementary', { name: `任务检查器：${parentTitle}` })).toBeVisible()
  await openCardSection(page, 'steps')
  const addInput = page.getByLabel('添加步骤')
  await addInput.fill(stepTitle)
  const saved = commandResponse(page)
  await addInput.press('Enter')
  await saved
  await expect(page.locator('.card-step-row').filter({ hasText: stepTitle })).toBeVisible()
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
    // The derived next action is gone from the row; the status word takes its place.
    const childProgress = page.locator(`.concise-row[data-task-id="${child.id}"] .concise-progress`)
    await expect(childProgress).toHaveText('进行中')
    await expect(page.locator('.concise-row .concise-next-action')).toHaveCount(0)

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
    await expect(page.locator('[data-graph-target]')).toHaveCount(4)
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
      const groups = [...document.querySelectorAll('.dependency-graph-group[data-group-id]')].map((element) => {
        const id = element.getAttribute('data-group-id')!
        return {
          id,
          kind: element.getAttribute('data-group-kind'),
          title: document.querySelector(`[data-graph-band="${id}"] .dependency-graph-band-title`)?.textContent?.trim() ?? '',
          members: (element.getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean),
          rect: rectOf(element),
        }
      })
      const nodes = [...document.querySelectorAll('[data-graph-target]')].map((element) => ({
        id: element.getAttribute('data-graph-target')!, rect: rectOf(element),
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
          .filter((node) => !contains(node.rect, group.rect))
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

    // Standing sweep extension: every parent title appears exactly once in a
    // band, no leaf node rect duplicates it, and a band click opens a clean card.
    const bandReport = await page.evaluate(() => {
      const groupTitles = [...document.querySelectorAll('[data-graph-band] .dependency-graph-band-title')]
        .map((element) => element.textContent?.trim() ?? '')
      const nodeTitles = [...document.querySelectorAll('[data-graph-node] > title')]
        .map((element) => element.textContent?.trim() ?? '')
      const parentIds = [...document.querySelectorAll('[data-graph-band]')]
        .map((element) => element.getAttribute('data-graph-band')!)
      return {
        groupTitles,
        duplicateNodeTitles: nodeTitles.filter((title) => groupTitles.includes(title)),
        parentNodeRects: parentIds.filter((id) => Boolean(document.querySelector(`[data-graph-node="${id}"]`))),
        exactTitleCounts: groupTitles.map((title) => ({
          title,
          count: [...document.querySelectorAll('.dependency-graph-canvas text')]
            .filter((element) => element.textContent?.trim() === title).length,
        })),
      }
    })
    expect(new Set(bandReport.groupTitles)).toEqual(new Set([goalTitle, childTitle]))
    expect(bandReport.duplicateNodeTitles).toEqual([])
    expect(bandReport.parentNodeRects).toEqual([])
    expect(bandReport.exactTitleCounts.every((entry) => entry.count === 1)).toBe(true)
    await page.locator(`[data-graph-band="${goal.id}"] .dependency-graph-band-fill`).click()
    await expect(page.getByRole('complementary', { name: `任务检查器：${goalTitle}` })).toBeVisible()
    await expect(page.locator('.section-editor')).toHaveCount(0)
    await expect(page.locator('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
    expect(new URL(page.url()).searchParams.get('action')).not.toBe('details')
    await capture(page, testInfo, 'nested-hierarchy-band-click-clean-card.png')
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(page.locator('.task-card')).toHaveCount(0)
    await testInfo.attach('nested-hierarchy-band-pins', {
      body: JSON.stringify(bandReport, null, 2),
      contentType: 'application/json',
    })

    await testInfo.attach('nested-hierarchy-sweep', {
      body: JSON.stringify({
        taskIds: { goal: goal.id, child: child.id, grandchild: grandchild.id, sibling: sibling.id },
        groups: model.groups,
        geometry,
        bandReport,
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
    // The done step keeps its 已完成 pill and shows no status word.
    const grandchildRow = page.locator(`.concise-row[data-task-id="${grandchild.id}"]`)
    await expect(grandchildRow.locator('.concise-lifecycle-pill')).toHaveText('已完成')
    await expect(grandchildRow.locator('.concise-progress')).toHaveCount(0)
    await testInfo.attach('nested-hierarchy-journey', {
      body: JSON.stringify({
        gateConfirm: dialogs,
        parentBadge: (await badge.textContent())?.trim(),
        parentStatusWord: (await childProgress.textContent())?.trim(),
        grandchildLifecycle: taskByTitle(await snapshot(request), grandTitle).lifecycle,
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // Standing sweep extension: the guided 按顺序执行 edge joins two parents that
  // each own a visible sub-box. Both endpoints must be measured on DOM box rects,
  // and the sibling leaf→leaf edge must stay on node rects.
  test('create → two parent sub-boxes → box→box anchors measured from real DOM rects', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '框锚点验收目标'
    const childTitle = '准备组'
    const siblingTitle = '执行组'
    const grandTitle = '准备子步骤'
    const grandSiblingTitle = '执行子步骤'
    await createGoalWithChildren(page, goalTitle, [childTitle, siblingTitle])
    let current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const child = taskByTitle(current, childTitle)
    const sibling = taskByTitle(current, siblingTitle)
    const sequence = current.dependencies.find((candidate) =>
      candidate.predecessorId === child.id && candidate.successorId === sibling.id)
    expect(sequence, 'guided 按顺序执行 must create the real child→sibling dependency').toBeTruthy()

    // The user's reported path: a goal, a child step with its own child, and the
    // sequenced sibling. Both children become parents with visible sub-boxes.
    await addStep(page, child.id, childTitle, grandTitle)
    await addStep(page, sibling.id, siblingTitle, grandSiblingTitle)
    current = await snapshot(request)
    const grand = taskByTitle(current, grandTitle)
    const grandSibling = taskByTitle(current, grandSiblingTitle)

    // Existing dependency.add command only: put both grandchildren in the next
    // column so the two parent boxes are disjoint and the arrow reads left→right.
    const aligned = await request.post('/api/commands', {
      data: {
        expectedRevision: current.revision,
        reason: '对齐两组子框层级以验证框→框锚点',
        operations: [{
          type: 'dependency.add', predecessorId: grand.id, successorId: grandSibling.id,
          kind: 'finish-to-start', role: 'manual', source: 'human-report',
        }],
      },
    })
    expect(aligned.ok(), await aligned.text()).toBe(true)
    current = await snapshot(request)
    const model = buildDependencyGraph(current)
    const childBox = groupById(model, child.id)
    const siblingBox = groupById(model, sibling.id)
    expect(childBox.taskIds).toEqual([child.id, grand.id])
    expect(siblingBox.taskIds).toEqual([sibling.id, grandSibling.id])
    const leafEdge = current.dependencies.find((candidate) =>
      candidate.predecessorId === grand.id && candidate.successorId === grandSibling.id)
    expect(leafEdge).toBeTruthy()

    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await expect(page.locator('[data-graph-target]')).toHaveCount(5)
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    // A 1:1 view makes the box boundary (not just the 10px inset) visible.
    await page.getByRole('button', { name: '重置视图', exact: true }).click()
    await page.evaluate(() => new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    }))
    const shotDir = resolve('.superpowers/sdd/2026-12-07-box-anchored-edges')
    await page.screenshot({ path: resolve(shotDir, 'box-anchor-real-app-1440x900.png'), fullPage: true })
    await page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, 'box-anchor-subbox-graph.png') })

    const geometry = await page.evaluate(({ ids, fromMembers, toMembers }) => {
      interface Rect { x: number; y: number; width: number; height: number }
      interface Point { x: number; y: number }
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
      const groupRect = (id: string) => rectOf(document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!)
      const nodeRect = (id: string) => rectOf(document.querySelector(`[data-graph-target="${id}"]`)!)
      const leafNodeRect = (id: string) => {
        const element = document.querySelector(`[data-graph-node="${id}"]`)
        return element ? rectOf(element) : null
      }
      const points = (id: string): { start: Point; end: Point } => {
        const d = document.querySelector(`[data-edge-id="${id}"]`)!.getAttribute('d')!
        const match = d.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
        if (!match) throw new Error(`Unexpected edge path for ${id}: ${d}`)
        return { start: { x: Number(match[1]), y: Number(match[2]) }, end: { x: Number(match[7]), y: Number(match[8]) } }
      }
      const onBoundary = (rect: Rect, point: Point, tolerance = 0.51) => {
        const withinX = point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance
        const withinY = point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance
        return withinX && withinY && (
          Math.abs(point.x - rect.x) <= tolerance
          || Math.abs(point.x - rect.x - rect.width) <= tolerance
          || Math.abs(point.y - rect.y) <= tolerance
          || Math.abs(point.y - rect.y - rect.height) <= tolerance
        )
      }
      const fromBox = groupRect(ids.child)
      const toBox = groupRect(ids.sibling)
      const sequence = points(ids.sequenceEdge)
      const leaf = points(ids.leafEdge)
      return {
        fromBox, toBox,
        grandNode: nodeRect(ids.grand), grandSiblingNode: nodeRect(ids.grandSibling),
        sequenceStart: sequence.start, sequenceEnd: sequence.end,
        leafStart: leaf.start, leafEnd: leaf.end,
        sequenceStartOnFromBox: onBoundary(fromBox, sequence.start),
        sequenceEndOnToBox: onBoundary(toBox, sequence.end),
        sequenceStartOnFromInner: fromMembers.map((id) => {
          const rect = leafNodeRect(id)
          return rect ? onBoundary(rect, sequence.start) : false
        }),
        sequenceEndOnToInner: toMembers.map((id) => {
          const rect = leafNodeRect(id)
          return rect ? onBoundary(rect, sequence.end) : false
        }),
        leafStartOnGrandNode: onBoundary(nodeRect(ids.grand), leaf.start),
        leafEndOnGrandSiblingNode: onBoundary(nodeRect(ids.grandSibling), leaf.end),
        sequenceMarkerEnd: document.querySelector(`[data-edge-id="${ids.sequenceEdge}"]`)!.getAttribute('marker-end'),
        domGroupIds: [...document.querySelectorAll('.dependency-graph-group[data-group-id]')]
          .map((group) => group.getAttribute('data-group-id')!),
      }
    }, {
      ids: {
        child: child.id, sibling: sibling.id, grand: grand.id, grandSibling: grandSibling.id,
        sequenceEdge: sequence!.id, leafEdge: leafEdge!.id,
      },
      fromMembers: childBox.taskIds,
      toMembers: siblingBox.taskIds,
    })

    expect(geometry.domGroupIds).toEqual(model.groups.map((group) => group.taskId))
    expect(geometry.sequenceStartOnFromBox, 'arrow must leave the whole child sub-box').toBe(true)
    expect(geometry.sequenceEndOnToBox, 'arrow must enter the whole sibling sub-box').toBe(true)
    expect(geometry.sequenceStartOnFromInner).toEqual(childBox.taskIds.map(() => false))
    expect(geometry.sequenceEndOnToInner).toEqual(siblingBox.taskIds.map(() => false))
    expect(geometry.sequenceStart.x).toBeCloseTo(geometry.fromBox.x + geometry.fromBox.width, 1)
    expect(geometry.sequenceStart.y).toBeCloseTo(geometry.fromBox.y + geometry.fromBox.height / 2, 1)
    expect(geometry.sequenceEnd.x).toBeCloseTo(geometry.toBox.x, 1)
    expect(geometry.sequenceEnd.y).toBeCloseTo(geometry.toBox.y + geometry.toBox.height / 2, 1)
    expect(geometry.sequenceMarkerEnd).toMatch(/^url\(#dependency-arrow-/)
    expect(geometry.leafStartOnGrandNode, 'leaf endpoints keep node anchors').toBe(true)
    expect(geometry.leafEndOnGrandSiblingNode).toBe(true)
    expect(model.edges.find((edge) => edge.id === sequence!.id)).toMatchObject({
      fromRect: geometry.fromBox, toRect: geometry.toBox,
    })
    expect(model.edges.find((edge) => edge.id === leafEdge!.id)).toMatchObject({
      fromRect: geometry.grandNode, toRect: geometry.grandSiblingNode,
    })
    await capture(page, testInfo, 'box-anchor-subbox-1440x900.png')
    await testInfo.attach('box-anchor-dom', {
      body: JSON.stringify({
        taskIds: { goal: goal.id, child: child.id, grand: grand.id, sibling: sibling.id, grandSibling: grandSibling.id },
        sequenceEdgeId: sequence!.id, leafEdgeId: leafEdge!.id,
        groups: model.groups, geometry,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // I1 real-app self-verify: no alignment dependency, so both unwired sub-steps
  // stay in layer 0 and the sibling box back-stretches into the source column.
  test('unaligned back-stretched sub-boxes keep a forward arrow on real DOM rects', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '未对齐框锚点目标'
    const aTitle = '准备组'
    const bTitle = '执行组'
    const grandATitle = '准备子步骤'
    const grandBTitle = '执行子步骤'
    await createGoalWithChildren(page, goalTitle, [aTitle, bTitle])
    let current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const a = taskByTitle(current, aTitle)
    const b = taskByTitle(current, bTitle)
    const sequence = current.dependencies.find((candidate) =>
      candidate.predecessorId === a.id && candidate.successorId === b.id)
    expect(sequence, 'guided 按顺序执行 must create the real A→B dependency').toBeTruthy()

    await addStep(page, a.id, aTitle, grandATitle)
    await addStep(page, b.id, bTitle, grandBTitle)
    current = await snapshot(request)
    const grandA = taskByTitle(current, grandATitle)
    const grandB = taskByTitle(current, grandBTitle)
    // Deliberately NO dependency.add here: the sub-steps remain unwired.
    expect(current.dependencies).toHaveLength(1)
    const model = buildDependencyGraph(current)
    const aBox = groupById(model, a.id)
    const bBox = groupById(model, b.id)
    expect(aBox.taskIds).toEqual([a.id, grandA.id])
    expect(bBox.taskIds).toEqual([b.id, grandB.id])

    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await expect(page.locator('[data-graph-target]')).toHaveCount(5)
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await page.getByRole('button', { name: '重置视图', exact: true }).click()
    await page.evaluate(() => new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    }))
    const shotDir = resolve('.superpowers/sdd/2026-12-07-box-anchored-edges')
    await page.screenshot({ path: resolve(shotDir, 'box-anchor-unaligned-1440x900.png'), fullPage: true })
    await page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, 'box-anchor-unaligned-graph.png') })
    // A fit-scale capture frames the whole outer corridor above the minimap so
    // the arrowhead entering the target box is visible, not just measurable.
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await page.evaluate(() => new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    }))
    await page.screenshot({ path: resolve(shotDir, 'box-anchor-unaligned-fit-1440x900.png'), fullPage: true })
    await page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, 'box-anchor-unaligned-fit-graph.png') })

    const geometry = await page.evaluate(({ ids }) => {
      interface Rect { x: number; y: number; width: number; height: number }
      interface Point { x: number; y: number }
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
      const groupRect = (id: string) => rectOf(document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!)
      const nodeRect = (id: string) => rectOf(document.querySelector(`[data-graph-target="${id}"]`)!)
      const path = document.querySelector(`[data-edge-id="${ids.sequenceEdge}"]`)!.getAttribute('d')!
      const match = path.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
      if (!match) throw new Error(`Unexpected edge path: ${path}`)
      const cubic = {
        start: { x: Number(match[1]), y: Number(match[2]) } as Point,
        c1: { x: Number(match[3]), y: Number(match[4]) } as Point,
        c2: { x: Number(match[5]), y: Number(match[6]) } as Point,
        end: { x: Number(match[7]), y: Number(match[8]) } as Point,
      }
      const pointAt = (t: number): Point => {
        const u = 1 - t
        const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t
        return {
          x: a * cubic.start.x + b * cubic.c1.x + c * cubic.c2.x + d * cubic.end.x,
          y: a * cubic.start.y + b * cubic.c1.y + c * cubic.c2.y + d * cubic.end.y,
        }
      }
      const onBoundary = (rect: Rect, point: Point, tolerance = 0.51) => {
        const withinX = point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance
        const withinY = point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance
        return withinX && withinY && (
          Math.abs(point.x - rect.x) <= tolerance
          || Math.abs(point.x - rect.x - rect.width) <= tolerance
          || Math.abs(point.y - rect.y) <= tolerance
          || Math.abs(point.y - rect.y - rect.height) <= tolerance
        )
      }
      const aBox = groupRect(ids.a)
      const bBox = groupRect(ids.b)
      const grandBNode = nodeRect(ids.grandB)
      const tangent = { x: cubic.end.x - cubic.c2.x, y: cubic.end.y - cubic.c2.y }
      const inward = {
        x: bBox.x + bBox.width / 2 - cubic.end.x,
        y: bBox.y + bBox.height / 2 - cubic.end.y,
      }
      let interiorHits = 0
      for (let step = 1; step < 40; step += 1) {
        const point = pointAt(step / 40)
        if (point.x > aBox.x + 0.5 && point.x < aBox.x + aBox.width - 0.5
          && point.y > aBox.y + 0.5 && point.y < aBox.y + aBox.height - 0.5) interiorHits += 1
      }
      return {
        path, cubic,
        aBox, bBox, grandBNode,
        startOnABox: onBoundary(aBox, cubic.start),
        endOnBBox: onBoundary(bBox, cubic.end),
        tangentIntoB: tangent.x * inward.x + tangent.y * inward.y > 0,
        interiorHits,
        bBoxBackStretched: bBox.x <= grandBNode.x,
        // MIGRATED TIDY-TREE PIN: sibling sub-boxes no longer back-stretch into
        // a shared column; each owns a disjoint contiguous span of equal width.
        siblingBoxesDisjoint: aBox.x + aBox.width < bBox.x,
        markerEnd: document.querySelector(`[data-edge-id="${ids.sequenceEdge}"]`)!.getAttribute('marker-end'),
        domGroupIds: [...document.querySelectorAll('.dependency-graph-group[data-group-id]')]
          .map((group) => group.getAttribute('data-group-id')!),
      }
    }, {
      ids: { a: a.id, b: b.id, grandB: grandB.id, sequenceEdge: sequence!.id },
    })

    expect(geometry.domGroupIds).toEqual(model.groups.map((group) => group.taskId))
    expect(geometry.bBoxBackStretched, 'sibling box keeps its child inside').toBe(true)
    expect(geometry.siblingBoxesDisjoint, 'sibling sub-boxes own disjoint spans').toBe(true)
    expect(geometry.startOnABox, `start must be on the source sub-box: ${geometry.path}`).toBe(true)
    expect(geometry.endOnBBox, `end must be on the target sub-box: ${geometry.path}`).toBe(true)
    expect(geometry.tangentIntoB, `arrowhead must point into the target: ${geometry.path}`).toBe(true)
    expect(geometry.interiorHits, `curve must not re-enter the source interior: ${geometry.path}`).toBe(0)
    expect(geometry.markerEnd).toMatch(/^url\(#dependency-arrow-/)
    expect(model.edges.find((edge) => edge.id === sequence!.id)).toMatchObject({
      fromRect: geometry.aBox, toRect: geometry.bBox,
    })
    await capture(page, testInfo, 'box-anchor-unaligned-1440x900.png')
    await testInfo.attach('box-anchor-unaligned-dom', {
      body: JSON.stringify({
        taskIds: { goal: goal.id, a: a.id, grandA: grandA.id, b: b.id, grandB: grandB.id },
        sequenceEdgeId: sequence!.id, groups: model.groups, geometry,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // Standing sweep extension for the tidy-layout wave: sibling-same-level +
  // nearest-anchor DOM assertions measured on REAL SQLite / real app geometry.
  test('siblings share one level in canonical order and sequence edges use nearest perimeter anchors', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '兄弟同层目标'
    const stepTitles = ['第一步：准备', '第二步：执行', '第三步：核对']
    await createGoalWithChildren(page, goalTitle, stepTitles)
    const current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const steps = stepTitles.map((title) => taskByTitle(current, title))
    const sequence = current.dependencies.find((candidate) =>
      candidate.predecessorId === steps[0].id && candidate.successorId === steps[1].id)
    expect(sequence, 'guided 按顺序执行 must join the first two siblings').toBeTruthy()
    const model = buildDependencyGraph(current)
    expect(groupById(model, goal.id).taskIds).toEqual([goal.id, ...steps.map((step) => step.id)])

    await page.goto('/?completed=1')
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await expect(page.locator('[data-graph-target]')).toHaveCount(4)
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await page.evaluate(() => new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    }))
    const shotDir = resolve('.superpowers/sdd/2026-12-07-graph-tidy-layout/shots')
    await page.screenshot({ path: resolve(shotDir, 'sweep-siblings-side-by-side-1440x900.png'), fullPage: true })
    await page.locator('.dependency-graph-viewport').screenshot({ path: resolve(shotDir, 'sweep-nearest-anchors-graph.png') })

    const geometry = await page.evaluate(({ ids, edgeId }) => {
      interface Rect { x: number; y: number; width: number; height: number }
      interface Point { x: number; y: number }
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
      const nodeRect = (id: string) => rectOf(document.querySelector(`[data-graph-target="${id}"]`)!)
      const groupRect = (id: string) => rectOf(document.querySelector(`.dependency-graph-group[data-group-id="${id}"]`)!)
      const intersects = (a: Rect, b: Rect) =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      const closestPerimeter = (r: Rect, p: Point): Point => {
        const right = r.x + r.width, bottom = r.y + r.height
        const cx = Math.min(right, Math.max(r.x, p.x)), cy = Math.min(bottom, Math.max(r.y, p.y))
        if (p.x < r.x || p.x > right || p.y < r.y || p.y > bottom) return { x: cx, y: cy }
        const d = [p.x - r.x, right - p.x, p.y - r.y, bottom - p.y]
        const nearest = Math.min(...d)
        if (nearest === d[0]) return { x: r.x, y: p.y }
        if (nearest === d[1]) return { x: right, y: p.y }
        if (nearest === d[2]) return { x: p.x, y: r.y }
        return { x: p.x, y: bottom }
      }
      const d = document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('d')!
      const match = d.match(/^M\s+([-\d.]+)\s+([-\d.]+)\s+C\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+),\s+([-\d.]+)\s+([-\d.]+)$/)
      if (!match) throw new Error(`Unexpected edge path: ${d}`)
      const cubic = {
        start: { x: Number(match[1]), y: Number(match[2]) } as Point,
        c1: { x: Number(match[3]), y: Number(match[4]) } as Point,
        c2: { x: Number(match[5]), y: Number(match[6]) } as Point,
        end: { x: Number(match[7]), y: Number(match[8]) } as Point,
      }
      const pointAt = (t: number): Point => {
        const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, e = t * t * t
        return {
          x: a * cubic.start.x + b * cubic.c1.x + c * cubic.c2.x + e * cubic.end.x,
          y: a * cubic.start.y + b * cubic.c1.y + c * cubic.c2.y + e * cubic.end.y,
        }
      }
      const interiorHits = (r: Rect) => {
        let hits = 0
        for (let step = 1; step < 80; step += 1) {
          const p = pointAt(step / 80)
          if (p.x > r.x + 0.5 && p.x < r.x + r.width - 0.5
            && p.y > r.y + 0.5 && p.y < r.y + r.height - 0.5) hits += 1
        }
        return hits
      }
      const from = nodeRect(ids.steps[0]), to = nodeRect(ids.steps[1])
      const closestStart = closestPerimeter(from, cubic.end)
      const closestEnd = closestPerimeter(to, cubic.start)
      const tangent = { x: cubic.end.x - cubic.c2.x, y: cubic.end.y - cubic.c2.y }
      const inward = { x: to.x + to.width / 2 - cubic.end.x, y: to.y + to.height / 2 - cubic.end.y }
      const nodes = [...document.querySelectorAll('[data-graph-target]')].map((element) => ({
        id: element.getAttribute('data-graph-target')!, rect: rectOf(element),
      }))
      const group = document.querySelector(`.dependency-graph-group[data-group-id="${ids.goal}"]`)!
      const members = (group.getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean)
      const siblingRects = ids.steps.map(nodeRect)
      const spanLeft = Math.min(...siblingRects.map((r) => r.x))
      const spanRight = Math.max(...siblingRects.map((r) => r.x + r.width))
      return {
        siblingYs: siblingRects.map((r) => r.y),
        siblingXs: siblingRects.map((r) => r.x),
        rootY: nodeRect(ids.goal).y,
        parentBoxCenterX: groupRect(ids.goal).x + groupRect(ids.goal).width / 2,
        childrenSpanCenterX: (spanLeft + spanRight) / 2,
        foreignIntersections: nodes
          .filter((node) => !members.includes(node.id))
          .filter((node) => intersects(groupRect(ids.goal), node.rect))
          .map((node) => node.id),
        startIsClosest: Math.abs(cubic.start.x - closestStart.x) < 0.01 && Math.abs(cubic.start.y - closestStart.y) < 0.01,
        endIsClosest: Math.abs(cubic.end.x - closestEnd.x) < 0.01 && Math.abs(cubic.end.y - closestEnd.y) < 0.01,
        sharedAnchorY: Math.abs(cubic.start.y - cubic.end.y) < 0.01,
        fromInteriorHits: interiorHits(from),
        toInteriorHits: interiorHits(to),
        tangentIntoTarget: tangent.x * inward.x + tangent.y * inward.y > 0,
        markerEnd: document.querySelector(`[data-edge-id="${edgeId}"]`)!.getAttribute('marker-end'),
        path: d,
      }
    }, { ids: { goal: goal.id, steps: steps.map((step) => step.id) }, edgeId: sequence!.id })

    expect(new Set(geometry.siblingYs).size, 'siblings share one level').toBe(1)
    expect(geometry.siblingXs).toEqual([...geometry.siblingXs].sort((a, b) => a - b))
    expect(geometry.rootY).toBeLessThan(geometry.siblingYs[0])
    expect(geometry.parentBoxCenterX).toBeCloseTo(geometry.childrenSpanCenterX, 1)
    expect(geometry.foreignIntersections).toEqual([])
    expect(geometry.startIsClosest, `start is nearest perimeter point: ${geometry.path}`).toBe(true)
    expect(geometry.endIsClosest, `end is nearest perimeter point: ${geometry.path}`).toBe(true)
    expect(geometry.sharedAnchorY).toBe(true)
    expect(geometry.fromInteriorHits).toBe(0)
    expect(geometry.toInteriorHits).toBe(0)
    expect(geometry.tangentIntoTarget).toBe(true)
    expect(geometry.markerEnd).toMatch(/^url\(#dependency-arrow-/)
    await capture(page, testInfo, 'sweep-siblings-nearest-1440x900.png')
    await testInfo.attach('tidy-layout-sweep-dom', {
      body: JSON.stringify({ taskIds: { goal: goal.id, steps: steps.map((step) => step.id) }, geometry }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // Fix-wave standing sweep: grips must win hit-testing in their own area, keep
  // a zoom-stable hit target, and support pointer drag / dblclick / keyboard
  // through the real app (no explicit fit — new steps must be re-framed).
  test('drag grips win hit-testing and drive pointer drag, dblclick reset and keyboard nudge', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    // Plain create + steps added from the open card (no navigation, mirroring
    // the controller's real-app sweep): the cluster grows after a single-node
    // reveal, so the new boxes must be re-framed or their grips are clipped.
    const goalTitle = '抓握验收目标'
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await chooseCreateTemplate(page)
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('要做什么？').fill(goalTitle)
    const created = commandResponse(page)
    await dialog.getByRole('button', { name: '创建并查看' }).click()
    await created
    await expect(dialog).toHaveCount(0)
    let current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    await page.locator('.task-card').first().waitFor()
    await openCardSection(page, 'steps')
    for (const stepTitle of ['抓握第一步', '抓握第二步']) {
      const add = page.getByLabel('添加步骤')
      await add.fill(stepTitle)
      const saved = commandResponse(page)
      await add.press('Enter')
      await saved
      await expect(page.locator('.card-step-row').filter({ hasText: stepTitle })).toBeVisible()
    }
    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(page.locator('.task-card')).toHaveCount(0)
    current = await snapshot(request)
    const steps = ['抓握第一步', '抓握第二步'].map((title) => taskByTitle(current, title))
    await expect(page.locator('[data-graph-target]')).toHaveCount(3)
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))

    const hitReport = await page.evaluate(() => {
      const svg = document.querySelector('.dependency-graph-canvas')!.getBoundingClientRect()
      const grips = [...document.querySelectorAll('[data-graph-grip]')].map((grip) => {
        const b = grip.getBoundingClientRect()
        const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
        return {
          id: grip.getAttribute('data-graph-grip')!,
          width: b.width,
          height: b.height,
          topClass: el?.getAttribute('class') ?? null,
          topGrip: el?.closest('[data-graph-grip]')?.getAttribute('data-graph-grip') ?? null,
        }
      })
      const within = (b: DOMRect) => b.left >= svg.left - 1 && b.right <= svg.right + 1 && b.top >= svg.top - 1 && b.bottom <= svg.bottom + 1
      const nodes = [...document.querySelectorAll('[data-graph-target]')].map((node) => within(node.getBoundingClientRect()))
      // M4: grown GROUP boxes (with +14/+38 insets) and their grips must also be
      // framed, not just the member nodes, or a box's grip stays clipped.
      const boxes = [...document.querySelectorAll('.dependency-graph-group[data-group-id]')].map((group) => within(group.getBoundingClientRect()))
      const gripRects = [...document.querySelectorAll('[data-graph-grip]')].map((grip) => within(grip.getBoundingClientRect()))
      const scale = Number(document.querySelector('.dependency-graph-canvas')!.getAttribute('data-scale'))
      return {
        grips,
        nodesAllInsideViewport: nodes.every(Boolean),
        boxesAllInsideViewport: boxes.every(Boolean),
        gripsAllInsideViewport: gripRects.every(Boolean),
        scale,
      }
    })
    expect(hitReport.nodesAllInsideViewport, 'grown cluster is re-framed into the canvas').toBe(true)
    expect(hitReport.boxesAllInsideViewport, 'grown group boxes are framed with their insets').toBe(true)
    expect(hitReport.gripsAllInsideViewport, 'grown box grips are not clipped at the canvas edge').toBe(true)
    expect(hitReport.grips).toHaveLength(3)
    for (const hit of hitReport.grips) {
      expect(hit.topGrip, `${hit.id}: elementFromPoint wins`).toBe(hit.id)
      expect(hit.topClass, `${hit.id}: dedicated hit rect`).toBe('dependency-graph-grip-hit')
      expect(hit.width).toBeGreaterThanOrEqual(16)
      expect(hit.height).toBeGreaterThanOrEqual(16)
    }

    const world = () => page.evaluate(() => {
      const out: Record<string, { x: number; y: number }> = {}
      for (const node of document.querySelectorAll('[data-graph-target]')) {
        const rect = node.querySelector('rect')!
        const m = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(node.getAttribute('transform') ?? '')
        out[node.getAttribute('data-graph-target')!] = {
          x: m ? Number(m[1]) : Number(rect.getAttribute('x') ?? 0),
          y: m ? Number(m[2]) : Number(rect.getAttribute('y') ?? 0),
        }
      }
      return out
    })
    const auto = await world()
    const grip = page.locator(`[data-graph-grip="${goal.id}"]`)
    const bounds = await grip.boundingBox()
    expect(bounds).not.toBeNull()
    const cx = bounds!.x + bounds!.width / 2
    const cy = bounds!.y + bounds!.height / 2
    await page.mouse.move(cx, cy)
    await page.mouse.down()
    await page.mouse.move(cx + 60, cy + 24, { steps: 8 })
    await page.mouse.up()
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const offset = await page.evaluate(() => JSON.parse(localStorage.getItem('local-workbench.graph.pos') ?? 'null') as Record<string, { x: number; y: number }> | null)
    expect(offset?.[goal.id], 'pointer drag persists the goal offset').toBeTruthy()
    const dragged = await world()
    for (const id of [goal.id, ...steps.map((step) => step.id)]) {
      expect(dragged[id].x - auto[id].x, `${id} subtree x`).toBeCloseTo(offset![goal.id].x, 0)
      expect(dragged[id].y - auto[id].y, `${id} subtree y`).toBeCloseTo(offset![goal.id].y, 0)
    }
    await capture(page, testInfo, 'sweep-grip-drag-1440x900.png')

    await page.reload()
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    const reloaded = await world()
    for (const id of [goal.id, ...steps.map((step) => step.id)]) {
      expect(reloaded[id].x - auto[id].x, `${id} offset persists`).toBeCloseTo(offset![goal.id].x, 0)
    }

    // Playwright dblclick is actionability-checked: it fails if anything else
    // intercepts the grip (the exact regression this sweep pins).
    await page.locator(`[data-graph-grip="${goal.id}"]`).dblclick()
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    const reset = await world()
    for (const id of [goal.id, ...steps.map((step) => step.id)]) {
      expect(reset[id].x).toBeCloseTo(auto[id].x, 0)
    }
    expect(await page.evaluate(() => localStorage.getItem('local-workbench.graph.pos'))).toBeNull()

    // Keyboard nudge stays unchanged (16 / Shift 48).
    const leafGrip = page.locator(`[data-graph-grip="${steps[0].id}"]`)
    await leafGrip.focus()
    await page.keyboard.press('ArrowRight')
    expect((await world())[steps[0].id].x - auto[steps[0].id].x).toBeCloseTo(16, 0)
    await page.keyboard.press('Shift+ArrowRight')
    expect((await world())[steps[0].id].x - auto[steps[0].id].x).toBeCloseTo(64, 0)

    await testInfo.attach('grip-hit-order-sweep', {
      body: JSON.stringify({ taskIds: { goal: goal.id, steps: steps.map((step) => step.id) }, hitReport, offset, pageErrors: errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // Standing sweep extension for O1/O2: real SQLite / real DOM geometry,
  // sequence-horizontal + parallel/unrelated-vertical, and a post-drag
  // zero-overlap assertion against EVERY non-descendant box/node.
  test('orientation pins plus drag displacement zero-overlap, reload and reset', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const seqTitle = '扫描串行目标'
    const parTitle = '扫描并行目标'
    const seqSteps = ['扫描串行一', '扫描串行二']
    const parSteps = ['扫描并行一', '扫描并行二']
    await createGoalWithChildren(page, seqTitle, seqSteps, true)
    await page.goto('/?completed=1')
    await createGoalWithChildren(page, parTitle, parSteps, false)
    await page.goto('/?completed=1')
    const current = await snapshot(request)
    const seqGoal = taskByTitle(current, seqTitle)
    const parGoal = taskByTitle(current, parTitle)
    const seqIds = seqSteps.map((title) => taskByTitle(current, title).id)
    const parIds = parSteps.map((title) => taskByTitle(current, title).id)
    expect(current.dependencies.filter((dependency) => dependency.kind === 'finish-to-start')).toHaveLength(1)

    const geometry = () => page.evaluate(() => {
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
      const targets: Record<string, Rect> = {}
      for (const element of document.querySelectorAll('[data-graph-target]')) {
        targets[element.getAttribute('data-graph-target')!] = rectOf(element)
      }
      const groups: Record<string, Rect> = {}
      const members: Record<string, string[]> = {}
      for (const element of document.querySelectorAll('.dependency-graph-group[data-group-id]')) {
        const id = element.getAttribute('data-group-id')!
        groups[id] = rectOf(element)
        members[id] = (element.getAttribute('data-group-task-ids') ?? '').split(',').filter(Boolean)
      }
      const raw = window.localStorage.getItem('local-workbench.graph.pos')
      return { targets, groups, members, stored: raw ? JSON.parse(raw) : null }
    })
    const intersects = (left: { x: number; y: number; width: number; height: number }, right: typeof left) =>
      left.x < right.x + right.width && right.x < left.x + left.width
      && left.y < right.y + right.height && right.y < left.y + left.height
    const contains = (outer: { x: number; y: number; width: number; height: number }, inner: typeof outer) =>
      inner.x >= outer.x && inner.y >= outer.y
      && inner.x + inner.width <= outer.x + outer.width
      && inner.y + inner.height <= outer.y + outer.height
    const collisions = (state: Awaited<ReturnType<typeof geometry>>, draggedIds: string[]) => {
      const ancestors = new Set(Object.entries(state.members)
        .filter(([, ids]) => draggedIds.some((id) => ids.includes(id)))
        .map(([id]) => id))
      const own = draggedIds.flatMap((id) => [state.targets[id], state.groups[id]]).filter(Boolean)
      return [...Object.entries(state.targets), ...Object.entries(state.groups)]
        .filter(([id]) => !draggedIds.includes(id) && !ancestors.has(id))
        .flatMap(([id, rect]) => own.some((shape) => intersects(shape!, rect)) ? [`${id} ↔ dragged`] : [])
    }
    const settleNow = () => page.evaluate(() => new Promise<void>((done) => {
      requestAnimationFrame(() => requestAnimationFrame(() => done()))
    }))

    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settleNow()
    const auto = await geometry()
    expect(auto.targets[seqIds[0]].y, 'sequence chain shares one y').toBe(auto.targets[seqIds[1]].y)
    expect(auto.targets[seqIds[0]].x, 'sequence chain reads left→right').toBeLessThan(auto.targets[seqIds[1]].x)
    expect(auto.targets[parIds[0]].x, 'parallel siblings share one x').toBe(auto.targets[parIds[1]].x)
    expect(auto.targets[parIds[0]].y, 'parallel siblings stack top→bottom').toBeLessThan(auto.targets[parIds[1]].y)
    expect(auto.targets[seqGoal.id].x, 'unrelated roots share one x').toBe(auto.targets[parGoal.id].x)
    expect(auto.targets[parGoal.id].y, 'unrelated roots stack top→bottom').toBeGreaterThan(auto.targets[seqGoal.id].y)
    expect(collisions(auto, [seqGoal.id, ...seqIds])).toEqual([])
    await capture(page, testInfo, 'sweep-orientation-1440x900.png')

    const grip = page.locator(`[data-graph-grip="${seqGoal.id}"]`)
    await grip.focus()
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press('Shift+ArrowDown')
      await settleNow()
    }
    const dragged = await geometry()
    const draggedIds = [seqGoal.id, ...seqIds]
    expect(dragged.stored?.[parGoal.id], 'pushed non-descendant offset persists').toBeTruthy()
    expect(dragged.stored![parGoal.id].y).toBeGreaterThan(0)
    expect(dragged.targets[parGoal.id].y).toBeGreaterThan(auto.targets[parGoal.id].y)
    expect(collisions(dragged, draggedIds), 'zero DOM overlap after settle').toEqual([])
    for (const id of draggedIds) {
      expect(contains(dragged.groups[seqGoal.id], dragged.targets[id]), `parent wraps ${id} after drag`).toBe(true)
    }
    await capture(page, testInfo, 'sweep-zero-overlap-1440x900.png')

    await page.reload()
    await expect(page.getByRole('region', { name: '依赖图画布' })).toBeVisible()
    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settleNow()
    const reloaded = await geometry()
    expect(reloaded.stored?.[parGoal.id]).toEqual(dragged.stored![parGoal.id])
    expect(collisions(reloaded, draggedIds), 'zero overlap persists after reload').toEqual([])

    await page.getByRole('button', { name: '重置布局', exact: true }).click()
    await settleNow()
    const reset = await geometry()
    expect(reset.stored, '重置布局 clears dragged + pushed offsets').toBeNull()
    expect(reset.targets[parGoal.id].y).toBeCloseTo(auto.targets[parGoal.id].y, 0)
    expect(collisions(reset, draggedIds)).toEqual([])

    await testInfo.attach('orientation-zero-overlap-sweep', {
      body: JSON.stringify({
        ids: { seqGoal: seqGoal.id, seqIds, parGoal: parGoal.id, parIds },
        autoTargets: auto.targets, draggedOffsets: dragged.stored,
        pushedParY: dragged.targets[parGoal.id].y - auto.targets[parGoal.id].y,
        reloadedOffsets: reloaded.stored, resetStored: reset.stored, pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // Fix-wave standing sweep extension: a small dragged subtree landing FULLY
  // inside a foreign cluster box must still be pushed out (containment direction),
  // with a persisted push and zero DOM overlap on real SQLite.
  test('FIXWAVE standing sweep containment-landing drag settles at zero overlap and persists', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '扫描容纳盒簇'
    const childTitles = ['扫描盒内子 A', '扫描盒内子 B']
    const leafTitle = '扫描落入小叶'
    await createFixwaveGoal(page, goalTitle, childTitles, false)
    await page.goto('/?completed=1')
    await createFixwaveRoot(page, leafTitle)
    const current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const leaf = taskByTitle(current, leafTitle)
    await openFixwaveGraph(page)

    const auto = await fixwaveGeometry(page)
    const box = auto.groups[goal.id]
    const leafRect = auto.targets[leaf.id]
    expect(box, 'foreign parent box exists').toBeTruthy()
    const worldDx = box.x + 14 - leafRect.x
    const worldDy = box.y + 60 - leafRect.y
    await dragGripWorld(page, leaf.id, worldDx, worldDy)
    const dragged = await fixwaveGeometry(page)
    const nonDescendantBoxesContaining = (geometry: FixwaveGeometry, draggedId: string): string[] => {
      const rect = geometry.targets[draggedId]
      return Object.entries(geometry.groups)
        .filter(([id]) => !(geometry.members[id] ?? []).includes(draggedId))
        .filter(([, groupRect]) => fixwaveContains(groupRect, rect))
        .map(([id]) => id)
    }
    expect(dragged.stored?.[goal.id], 'containing foreign box is pushed and persisted').toBeTruthy()
    expect(fixwaveContains(dragged.groups[goal.id], dragged.targets[leaf.id]), 'leaf must not rest inside the foreign box').toBe(false)
    expect(nonDescendantBoxesContaining(dragged, leaf.id), 'no non-descendant box contains the dragged leaf').toEqual([])
    expect(fixwaveForeignCollisions(dragged, [leaf.id]), 'zero DOM overlap after containment landing').toEqual([])
    await capture(page, testInfo, 'fixwave-containment-landing-1440x900.png')

    await page.reload()
    await openFixwaveGraph(page)
    const reloaded = await fixwaveGeometry(page)
    expect(reloaded.stored?.[goal.id], 'push persists across reload').toEqual(dragged.stored![goal.id])
    expect(nonDescendantBoxesContaining(reloaded, leaf.id)).toEqual([])
    expect(fixwaveForeignCollisions(reloaded, [leaf.id])).toEqual([])

    await testInfo.attach('fixwave-containment-sweep', {
      body: JSON.stringify({
        ids: { goal: goal.id, leaf: leaf.id }, autoBox: box, autoLeaf: leafRect,
        worldDx, worldDy, draggedOffsets: dragged.stored,
        pushedBoxY: dragged.groups[goal.id].y - box.y,
        reloadedOffsets: reloaded.stored, pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  // Standing sweep extension for the approved acceptance handoff: a guided
  // sequence sibling becomes ready at 待验收 and stays ready after owner completion.
  test('[acceptance-unblock] sequenced sibling unlocks at 待验收 and stays ready after owner completion', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const goalTitle = '验收交接扫描目标'
    const firstTitle = '扫描准备一'
    const secondTitle = '扫描准备二'
    await createGoalWithChildren(page, goalTitle, [firstTitle, secondTitle])
    const created = await snapshot(request)
    const first = taskByTitle(created, firstTitle)
    const second = taskByTitle(created, secondTitle)
    const sequence = created.dependencies.find((dependency) =>
      dependency.predecessorId === first.id && dependency.successorId === second.id)
    expect(sequence?.role).toBe('sequence')
    expect(getAvailability(created, second.id)).toMatchObject({
      status: 'blocked', blockingDependencyIds: [sequence!.id],
    })
    expect(getAvailability(created, second.id).reasons[0]).toContain('（当前：进行中）')

    await page.goto(`/?selected=${first.id}&inspector=1`)
    const card = page.getByRole('complementary', { name: `任务检查器：${firstTitle}` })
    await expect(card).toBeVisible()
    const dialogs: string[] = []
    page.once('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept() })
    const stageSaved = commandResponse(page)
    await card.locator('.task-card-stage-chip').click()
    await stageSaved
    await expect.poll(() => dialogs.length).toBe(1)
    expect(dialogs[0]).toContain('待验收')
    const handoff = await snapshot(request)
    expect(taskByTitle(handoff, firstTitle)).toMatchObject({ stageId: 'acceptance', lifecycle: 'active' })
    const handoffAvailability = getAvailability(handoff, second.id)
    expect(handoffAvailability).toEqual({ status: 'ready', reasons: [], blockingDependencyIds: [] })

    await page.goto('/')
    const secondRow = page.locator(`.concise-row[data-task-id="${second.id}"]`)
    await expect(secondRow).toContainText('进行中')
    await expect(page.locator(`[data-graph-target="${second.id}"]`)).toHaveClass(/ready/)
    await page.goto(`/?selected=${second.id}`)
    await expect(page.locator('.dependency-graph-blockers')).toHaveCount(0)
    await capture(page, testInfo, 'sweep-acceptance-handoff-1440x900.png')

    await page.goto(`/?selected=${first.id}&inspector=1`)
    await openCardAction(page, '完成任务')
    const confirm = page.getByRole('button', { name: '确认完成任务', exact: true })
    await expect(confirm).toBeVisible()
    const completionSaved = commandResponse(page)
    await confirm.click()
    await completionSaved
    await expect.poll(async () => taskByTitle(await snapshot(request), firstTitle).lifecycle).toBe('done')
    await page.goto('/')
    await expect(secondRow).toContainText('进行中')
    await testInfo.attach('acceptance-handoff-sweep', {
      body: JSON.stringify({
        ids: { goal: taskByTitle(created, goalTitle).id, first: first.id, second: second.id },
        sequenceEdgeId: sequence?.id,
        initialAvailability: getAvailability(created, second.id),
        handoffStage: taskByTitle(handoff, firstTitle).stageId,
        handoffAvailability,
        afterCompletion: getAvailability(await snapshot(request), second.id),
        pageErrors: errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
