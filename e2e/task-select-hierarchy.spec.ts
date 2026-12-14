import { expect, test, type Locator } from '@playwright/test'
import { chooseCreateTemplate, e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const LEVEL = '　'

/** [value, visible text] of every real option (the placeholder has value ''). */
function optionsOf(select: Locator): Promise<Array<[string, string]>> {
  return select.locator('option').evaluateAll((options) => options
    .filter((option) => (option as HTMLOptionElement).value !== '')
    .map((option) => [(option as HTMLOptionElement).value, option.textContent ?? '']))
}

const tree: Array<[string, string, string | null]> = [
  ['h-p1', '顶级一', null],
  ['h-p1a', '子一', 'h-p1'],
  ['h-p1a1', '孙一', 'h-p1a'],
  ['h-p1b', '子二', 'h-p1'],
  ['h-p2', '顶级二', null],
  ['h-target', '当前任务', null],
]

/** Tree order with levels: parents first, siblings in creation order. */
const all: Array<[string, string]> = [
  ['h-p1', '顶级一'],
  ['h-p1a', `${LEVEL}└ 子一`],
  ['h-p1a1', `${LEVEL}${LEVEL}└ 孙一`],
  ['h-p1b', `${LEVEL}└ 子二`],
  ['h-p2', '顶级二'],
  ['h-target', '当前任务'],
]

test.describe('every task dropdown shows the hierarchy on real SQLite', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[task-select] 五个任务下拉都按层级排列', async ({ page, request }) => {
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备层级下拉夹具',
        operations: tree.map(([id, title, parentId]) => ({
          type: 'task.create', input: { id, title, parentId, nextAction: `推进${title}` },
        })),
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)

    // (1) 依赖图：选择追溯任务
    await page.goto('/')
    await expect(page.getByText('共 6 项任务')).toBeVisible()
    await expect(optionsOf(page.getByLabel('选择追溯任务'))).resolves.toEqual(all)

    // (2) 卡片：＋ 添加关系 → 选择任务（自身除外）
    await page.goto('/?selected=h-target&inspector=1')
    const card = page.getByRole('complementary', { name: '任务检查器：当前任务' })
    await expect(card).toBeVisible()
    await openCardSection(page, 'relations')
    await card.getByRole('button', { name: '＋ 添加关系' }).click()
    await expect(optionsOf(card.getByLabel('选择任务'))).resolves.toEqual(all.filter(([id]) => id !== 'h-target'))
    await card.getByRole('button', { name: '取消', exact: true }).click()

    // (3) 卡片：更改上级 → 上级任务
    await card.getByRole('button', { name: '更改上级', exact: true }).click()
    await expect(optionsOf(card.getByLabel('上级任务'))).resolves.toEqual(all.filter(([id]) => id !== 'h-target'))
    await card.getByRole('button', { name: '取消', exact: true }).click()

    // (4) 新建弹窗：属于某个上级任务
    await page.goto('/')
    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await chooseCreateTemplate(page, '简单流程')
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await dialog.getByRole('button', { name: '连接其他任务' }).click()
    await expect(optionsOf(dialog.getByLabel('属于某个上级任务'))).resolves.toEqual(all)

    // (5) 新建弹窗：依赖于 / 被依赖 / 关联任务
    for (const label of ['依赖于', '被依赖', '关联任务']) {
      await expect(optionsOf(dialog.getByLabel(label, { exact: true })), label).resolves.toEqual(all)
    }
    // 选走一个父任务后，它的子任务保持原层级
    await dialog.getByLabel('依赖于', { exact: true }).selectOption('h-p1')
    await expect(optionsOf(dialog.getByLabel('依赖于', { exact: true })))
      .resolves.toEqual(all.filter(([id]) => id !== 'h-p1'))
    await expect(dialog.getByRole('list', { name: '依赖于已选任务' })).toContainText('顶级一')
  })
})
