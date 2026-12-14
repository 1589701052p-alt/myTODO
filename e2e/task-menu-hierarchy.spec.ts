import { expect, test } from '@playwright/test'
import { chooseCreateTemplate, e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import { menuIds, pickTask, taskTrigger } from './task-menu'

const tree: Array<[string, string, string | null]> = [
  ['h-p1', '顶级一', null],
  ['h-p1a', '子一', 'h-p1'],
  ['h-p1a1', '孙一', 'h-p1a'],
  ['h-p1b', '子二', 'h-p1'],
  ['h-p2', '顶级二', null],
  ['h-target', '当前任务', null],
]

test.describe('every task picker is a cascading menu on real SQLite', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[task-menu] 五个选任务的地方都只列顶级，鼠标移上去才展开下级', async ({ page, request }) => {
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备分级菜单夹具',
        operations: tree.map(([id, title, parentId]) => ({
          type: 'task.create', input: { id, title, parentId, nextAction: `推进${title}` },
        })),
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)

    // (1) 依赖图：选择追溯任务
    await page.goto('/')
    await expect(page.getByText('共 6 项任务')).toBeVisible()
    const trace = taskTrigger(page, '选择追溯任务')
    await trace.click()
    expect(await menuIds(page)).toEqual(['', 'h-p1', 'h-p2', 'h-target'])
    await expect(page.getByRole('menu')).toHaveCount(1)
    await page.getByRole('menuitem', { name: '顶级一', exact: true }).hover()
    expect(await menuIds(page, 1)).toEqual(['h-p1a', 'h-p1b'])
    await page.getByRole('menuitem', { name: '子一', exact: true }).hover()
    expect(await menuIds(page, 2)).toEqual(['h-p1a1'])
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)

    // (2) 卡片：＋ 添加关系 → 选择任务（自身除外）
    await page.goto('/?selected=h-target&inspector=1')
    const card = page.getByRole('complementary', { name: '任务检查器：当前任务' })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await card.getByRole('button', { name: '＋ 添加关系' }).click()
    const add = taskTrigger(card, '选择任务')
    await add.click()
    expect(await menuIds(page)).toEqual(['h-p1', 'h-p2'])
    await page.getByRole('menuitem', { name: '顶级一', exact: true }).hover()
    expect(await menuIds(page, 1)).toEqual(['h-p1a', 'h-p1b'])
    await page.getByRole('menuitem', { name: '子一', exact: true }).hover()
    expect(await menuIds(page, 2)).toEqual(['h-p1a1'])
    await page.getByRole('menuitem', { name: '孙一', exact: true }).click()
    await expect(add).toContainText('孙一')
    await card.getByRole('button', { name: '取消', exact: true }).click()

    // (3) 卡片：更改上级 → 上级任务
    await card.getByRole('button', { name: '更改上级', exact: true }).click()
    const parent = taskTrigger(card, '上级任务')
    await parent.click()
    expect(await menuIds(page)).toEqual(['', 'h-p1', 'h-p2'])
    await page.getByRole('menuitem', { name: '顶级二', exact: true }).hover()
    await expect(page.getByRole('menu')).toHaveCount(1)
    // The click that dismisses the menu must not also press what is under it:
    // 取消 would close the form, and the trigger would be gone. Raw mouse
    // coordinates, like a person: Playwright's own click would wait for the
    // menu to close by itself and then press the button.
    const cancelBox = await card.getByRole('button', { name: '取消', exact: true }).boundingBox()
    await page.mouse.click(cancelBox!.x + cancelBox!.width / 2, cancelBox!.y + cancelBox!.height / 2)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(parent).toBeVisible()
    await card.getByRole('button', { name: '取消', exact: true }).click()
    await expect(parent).toHaveCount(0)

    // (4) 新建弹窗：属于某个上级任务
    await page.goto('/')
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await chooseCreateTemplate(page, '简单流程')
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await dialog.getByRole('button', { name: '连接其他任务' }).click()
    const belongs = taskTrigger(dialog, '属于某个上级任务')
    await belongs.click()
    expect(await menuIds(page)).toEqual(['', 'h-p1', 'h-p2', 'h-target'])
    await page.getByRole('menuitem', { name: '顶级一', exact: true }).hover()
    expect(await menuIds(page, 1)).toEqual(['h-p1a', 'h-p1b'])
    await page.keyboard.press('Escape')

    // (5) 新建弹窗：依赖于 / 被依赖 / 关联任务
    for (const label of ['依赖于', '被依赖', '关联任务']) {
      const trigger = taskTrigger(dialog, label)
      await trigger.click()
      expect(await menuIds(page), label).toEqual(['h-p1', 'h-p2', 'h-target'])
      await page.getByRole('menuitem', { name: '当前任务', exact: true }).hover()
      await expect(page.getByRole('menu'), label).toHaveCount(1)
      await page.keyboard.press('Escape')
    }
    // 选走一个父任务后，它的子任务上提一级，孙任务仍挂在子任务下
    await pickTask(page, taskTrigger(dialog, '依赖于'), 'h-p1')
    await expect(dialog.getByRole('list', { name: '依赖于已选任务' })).toContainText('顶级一')
    await taskTrigger(dialog, '依赖于').click()
    expect(await menuIds(page)).toEqual(['h-p1a', 'h-p1b', 'h-p2', 'h-target'])
    await page.getByRole('menuitem', { name: '子一', exact: true }).hover()
    expect(await menuIds(page, 1)).toEqual(['h-p1a1'])
  })
})
