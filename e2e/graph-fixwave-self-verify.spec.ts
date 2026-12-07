import { expect, test, type TestInfo } from '@playwright/test'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import {
  contains,
  createGoalWithChildren,
  createRoot,
  dragGripWorld,
  foreignCollisions,
  freshWorkspace,
  graphGeometry,
  graphShot,
  intersects,
  openGraph,
  settle,
  shot,
  snapshot,
  taskByTitle,
  type GraphGeometry,
} from './graph-fixwave-fixtures'

// Mandatory fix-wave real-app self-verify on the disposable e2e DB.
// Each test name starts with FIXWAVE so RED-on-FIX_BASE can be run with -g.

function nonDescendantBoxesContaining(geometry: GraphGeometry, draggedId: string): string[] {
  const rect = geometry.targets[draggedId]
  return Object.entries(geometry.groups)
    .filter(([id]) => !(geometry.members[id] ?? []).includes(draggedId))
    .filter(([, box]) => contains(box, rect))
    .map(([id]) => id)
}

test.describe('FIXWAVE real-app self-verify', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('FIXWAVE containment-landing drag is pushed out, zero-overlap and persists', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const goalTitle = '容纳盒簇'
    const childTitles = ['盒内子 A', '盒内子 B']
    const leafTitle = '落入小叶'
    await createGoalWithChildren(page, goalTitle, childTitles, false)
    await page.goto('/?completed=1')
    await createRoot(page, leafTitle)
    const current = await snapshot(request)
    const goal = taskByTitle(current, goalTitle)
    const leaf = taskByTitle(current, leafTitle)

    await openGraph(page)
    const auto = await graphGeometry(page)
    const box = auto.groups[goal.id]
    const leafRect = auto.targets[leaf.id]
    expect(box, 'foreign parent box exists').toBeTruthy()
    const worldDx = box.x + 14 - leafRect.x
    const worldDy = box.y + 60 - leafRect.y
    await shot(page, '01-containment-before-1440x900.png')

    await dragGripWorld(page, leaf.id, worldDx, worldDy)
    const dragged = await graphGeometry(page)
    expect(dragged.stored?.[leaf.id], 'dragged leaf offset persisted').toBeTruthy()
    expect(dragged.stored?.[goal.id], 'containing box is pushed and persisted').toBeTruthy()
    expect(contains(dragged.groups[goal.id], dragged.targets[leaf.id]), 'leaf must not rest inside the foreign box').toBe(false)
    expect(nonDescendantBoxesContaining(dragged, leaf.id), 'no non-descendant box contains the dragged leaf').toEqual([])
    expect(foreignCollisions(dragged, [leaf.id]), 'zero DOM overlap after containment landing').toEqual([])
    await shot(page, '02-containment-pushed-1440x900.png')
    await graphShot(page, '02-containment-pushed-graph.png')

    await page.reload()
    await openGraph(page)
    const reloaded = await graphGeometry(page)
    expect(reloaded.stored?.[goal.id], 'pushed box offset persists across reload').toEqual(dragged.stored![goal.id])
    expect(nonDescendantBoxesContaining(reloaded, leaf.id)).toEqual([])
    expect(foreignCollisions(reloaded, [leaf.id]), 'zero overlap persists after reload').toEqual([])
    await shot(page, '03-containment-reload-1440x900.png')

    await testInfo.attach('fixwave-containment', {
      body: JSON.stringify({
        ids: { goal: goal.id, leaf: leaf.id }, autoBox: box, autoLeaf: leafRect,
        worldDx, worldDy, draggedOffsets: dragged.stored,
        pushedBoxY: dragged.groups[goal.id].y - box.y,
        reloadedOffsets: reloaded.stored, errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  test('FIXWAVE dblclick a pushed nested child returns it to AUTO and nudges the foreign subtree', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const parentTitle = '嵌套父盒'
    const childTitle = '被双击子'
    const siblingTitle = '同级子'
    const foreignTitle = '外部侵入叶'
    await createGoalWithChildren(page, parentTitle, [childTitle, siblingTitle], false)
    await page.goto('/?completed=1')
    await createRoot(page, foreignTitle)
    const current = await snapshot(request)
    const parent = taskByTitle(current, parentTitle)
    const child = taskByTitle(current, childTitle)
    const sibling = taskByTitle(current, siblingTitle)
    const foreign = taskByTitle(current, foreignTitle)

    await openGraph(page)
    const auto = await graphGeometry(page)
    const childRect = auto.targets[child.id]
    const foreignRect = auto.targets[foreign.id]
    // Land the foreign leaf PARTIALLY over the pinned child and the parent box.
    const worldDx = childRect.x + 154 - foreignRect.x
    const worldDy = childRect.y + 14 - foreignRect.y
    await dragGripWorld(page, foreign.id, worldDx, worldDy)
    const afterDrag = await graphGeometry(page)
    expect(afterDrag.stored?.[parent.id], 'drag pushes the parent box carrying the child').toBeTruthy()
    expect(afterDrag.targets[child.id].y, 'pushed parent moved the child').toBeGreaterThan(childRect.y)

    await page.getByRole('button', { name: '适应画布', exact: true }).click()
    await settle(page)
    await page.locator(`[data-graph-target="${child.id}"]`).dblclick()
    await settle(page)
    const afterDbl = await graphGeometry(page)
    expect(afterDbl.targets[child.id].x, 'pinned child returns to AUTO x').toBeCloseTo(childRect.x, 0)
    expect(afterDbl.targets[child.id].y, 'pinned child returns to AUTO y').toBeCloseTo(childRect.y, 0)
    expect(afterDbl.stored?.[child.id], 'reset child has no offset').toBeUndefined()
    expect(afterDbl.stored?.[parent.id], 'parent is not re-pushed through its pinned child').toBeUndefined()
    expect(afterDbl.stored?.[foreign.id], 'foreign subtree is nudged instead').toBeTruthy()
    expect(afterDbl.targets[foreign.id].y, 'foreign subtree moved away from the pinned child').not.toBeCloseTo(afterDrag.targets[foreign.id].y, 0)
    expect(intersects(afterDbl.targets[child.id], afterDbl.targets[foreign.id]), 'pinned child is disjoint from foreign leaf').toBe(false)
    expect(intersects(afterDbl.groups[parent.id], afterDbl.targets[foreign.id]), 'foreign leaf must not overlap the pinned ancestor box').toBe(false)
    expect(contains(afterDbl.groups[parent.id], afterDbl.targets[foreign.id]), 'foreign leaf must not rest inside the pinned ancestor box').toBe(false)
    await shot(page, '04-dblclick-pushed-child-1440x900.png')
    await graphShot(page, '04-dblclick-pushed-child-graph.png')

    await testInfo.attach('fixwave-pinned-child', {
      body: JSON.stringify({
        ids: { parent: parent.id, child: child.id, sibling: sibling.id, foreign: foreign.id },
        autoChild: childRect, autoForeign: foreignRect, worldDx, worldDy,
        afterDragOffsets: afterDrag.stored, afterDblOffsets: afterDbl.stored,
        afterDblChild: afterDbl.targets[child.id], errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })

  test('FIXWAVE grabbing a pushed task moves smoothly before and after reload', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await freshWorkspace(page)
    const aTitle = '推挤串行簇'
    const bTitle = '被推开并行簇'
    await createGoalWithChildren(page, aTitle, ['推挤第一步', '推挤第二步'], true)
    await page.goto('/?completed=1')
    await createGoalWithChildren(page, bTitle, ['并行子 A', '并行子 B'], false)
    const current = await snapshot(request)
    const goalA = taskByTitle(current, aTitle)
    const goalB = taskByTitle(current, bTitle)

    await openGraph(page)
    const auto = await graphGeometry(page)
    const gripA = page.locator(`[data-graph-grip="${goalA.id}"]`)
    await gripA.focus()
    for (let step = 0; step < 4; step += 1) {
      await page.keyboard.press('Shift+ArrowDown')
      await settle(page)
    }
    const pushed = await graphGeometry(page)
    expect(pushed.stored?.[goalB.id], 'goal B has a persisted push').toBeTruthy()
    expect(pushed.targets[goalB.id].y).toBeGreaterThan(auto.targets[goalB.id].y)
    await shot(page, '05-smooth-drag-before-1440x900.png')

    const scale = Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
    // 1 CLIENT px = 1/scale WORLD px; dragGripWorld uses the grip's real pointer path.
    await dragGripWorld(page, goalB.id, 1 / scale, 0)
    const moved = await graphGeometry(page)
    expect(moved.targets[goalB.id].x - pushed.targets[goalB.id].x, '1px move is 1px/scale').toBeCloseTo(1 / scale, 1)
    expect(moved.targets[goalB.id].y - pushed.targets[goalB.id].y, 'no vertical teleport').toBeCloseTo(0, 1)
    expect(moved.stored?.[goalB.id]?.y, 'pushed y is still persisted').toBeGreaterThan(0)
    await shot(page, '06-smooth-drag-after-1440x900.png')

    await page.reload()
    await openGraph(page)
    const reloaded = await graphGeometry(page)
    expect(reloaded.stored?.[goalB.id], 'push persists across reload').toEqual(moved.stored![goalB.id])
    const reloadScale = Number(await page.locator('svg.dependency-graph-canvas').getAttribute('data-scale'))
    await dragGripWorld(page, goalB.id, 1 / reloadScale, 0)
    const reloadedMoved = await graphGeometry(page)
    expect(reloadedMoved.targets[goalB.id].x - reloaded.targets[goalB.id].x, 'post-reload 1px move').toBeCloseTo(1 / reloadScale, 1)
    expect(reloadedMoved.targets[goalB.id].y - reloaded.targets[goalB.id].y, 'post-reload no teleport').toBeCloseTo(0, 1)
    await shot(page, '07-smooth-drag-reload-1440x900.png')

    await testInfo.attach('fixwave-smooth-drag', {
      body: JSON.stringify({
        ids: { goalA: goalA.id, goalB: goalB.id }, scale, reloadScale,
        autoB: auto.targets[goalB.id], pushedB: pushed.targets[goalB.id],
        pushedOffsets: pushed.stored, movedOffsets: moved.stored, errors,
      }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
