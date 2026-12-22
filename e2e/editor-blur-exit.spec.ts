import { expect, test, type APIRequestContext, type Page, type Response } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardAction, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 鼠标按在文本框以外的地方，文本框必须退出编辑态（失焦即收起）。
// 设计：docs/superpowers/specs/2026-12-22-blur-exit-floating-undo-design.md

const TITLES = { goal: '失焦目标', a: '步骤甲', b: '步骤乙' } as const

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string): Promise<void> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

function taskById(current: WorkspaceSnapshot, id: string): Task {
  const task = current.tasks.find((candidate) => candidate.id === id)
  if (!task) throw new Error(`Missing real SQLite task: ${id}`)
  return task
}

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

/** goal（带描述）→ a、b 两个子任务。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'goal', title: TITLES.goal, description: '目标说明' } },
    { type: 'task.create', input: { id: 'a', title: TITLES.a, parentId: 'goal' } },
    { type: 'task.create', input: { id: 'b', title: TITLES.b, parentId: 'goal' } },
  ], '失焦种子')
}

async function openWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(row(page, 'goal')).toBeVisible()
}

test.describe('text boxes exit after a press elsewhere', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[blur-exit] 卡片里的输入框：按在头部后退出', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    const card = page.locator('.task-card')
    const openCard = async (id: string) => {
      if (await card.count() > 0) await page.keyboard.press('Escape')
      await row(page, id).locator('.concise-title').click()
      await expect(card).toBeVisible()
    }
    // The header is the card's drag surface: a press on it cancels the browser's own focus move.
    const pressHeader = () => card.locator('.task-card-hero-top').click({ position: { x: 300, y: 14 } })
    await openCard('a')

    // Progress: every number is saved as it is typed; the press only closes the editor.
    await card.getByRole('button', { name: '添加进度' }).click()
    await card.getByLabel('进度当前值').fill('3')
    const saved = commandResponse(page)
    await card.getByLabel('进度总数').fill('5')
    await saved
    await pressHeader()
    await expect(card.getByLabel('进度当前值')).toHaveCount(0)
    await expect(card.getByRole('button', { name: '进度 3/5' })).toBeVisible()
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ progressCurrent: 3, progressTotal: 5 })

    // Title.
    await card.locator('.task-card-title').click()
    await page.getByLabel('卡片标题').fill('步骤甲改名')
    await card.locator('.task-card-status-pill').click()
    await expect(page.getByLabel('卡片标题')).toHaveCount(0)
    await expect(card.locator('.task-card-title')).toHaveText('步骤甲改名')

    // Description.
    await card.getByRole('button', { name: '添加描述' }).click()
    await page.getByLabel('任务描述', { exact: true }).fill('新的描述')
    await pressHeader()
    await expect(page.getByLabel('任务描述', { exact: true })).toHaveCount(0)
    await expect(card.locator('.task-card-desc')).toHaveText('新的描述')

    // Due date, pressed on the drag grip.
    await card.getByRole('button', { name: '添加截止' }).click()
    await page.getByLabel('截止日期').fill('2026-12-31')
    await card.locator('.task-card-grip').click()
    await expect(page.getByLabel('截止日期')).toHaveCount(0)
    await expect(card.getByRole('button', { name: /编辑截止/ })).toBeVisible()

    // Step name on the parent's card.
    await openCard('goal')
    await openCardSection(page, 'steps')
    await page.getByRole('button', { name: '编辑步骤：步骤甲改名' }).click()
    await page.getByLabel('步骤名称').fill('步骤甲再改')
    await pressHeader()
    await expect(page.getByLabel('步骤名称')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '编辑步骤：步骤甲再改' })).toBeVisible()

    expect(taskById(await snapshot(request), 'a')).toMatchObject({
      title: '步骤甲再改', description: '新的描述', hardDue: '2026-12-31',
    })
    expect(errors).toEqual([])
  })

  test('[blur-exit] 列表行的进度框：按在小地图上后退出；按在编辑器里不退出', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)

    await row(page, 'b').locator('.concise-progress').click()
    await page.getByLabel('进度当前值').fill('1')
    const saved = commandResponse(page)
    await page.getByLabel('进度总数').fill('2')
    await saved

    // A press on the other number box is not a press elsewhere: the editor stays.
    await page.getByLabel('进度总数').click()
    await expect(page.getByLabel('进度当前值')).toHaveCount(1)
    await expect(page.getByRole('complementary', { name: /任务检查器/ })).toHaveCount(0)

    // The slash between the two numbers is not a text box: the press closes the editor.
    await page.locator('.concise-progress-editor > span[aria-hidden="true"]').click()
    await expect(page.getByLabel('进度当前值')).toHaveCount(0)
    await expect(row(page, 'b').locator('.concise-progress-text')).toHaveText('1/2')

    // The graph minimap cancels the focus move as well: the rule still leaves the text box.
    await row(page, 'b').locator('.concise-progress').click()
    await expect(page.getByLabel('进度当前值')).toHaveCount(1)
    await page.locator('.dependency-minimap').click({ position: { x: 30, y: 30 } })
    await expect(page.getByLabel('进度当前值')).toHaveCount(0)
    await expect(row(page, 'b').locator('.concise-progress-text')).toHaveText('1/2')
    expect(taskById(await snapshot(request), 'b')).toMatchObject({ progressCurrent: 1, progressTotal: 2 })
    expect(errors).toEqual([])
  })

  test('[blur-exit] 输入法组合中按下外部：先落字再失焦，文字不丢', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    const cdp = await page.context().newCDPSession(page)
    const card = page.locator('.task-card')
    await row(page, 'a').locator('.concise-title').click()
    await expect(card).toBeVisible()
    await card.locator('.task-card-title').click()
    const editor = page.getByLabel('卡片标题')
    await expect(editor).toBeFocused()
    await page.keyboard.press('End')

    // An IME is still composing "ni" when the press lands on the header.
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
    await expect(editor).toHaveValue(`${TITLES.a}ni`)
    await card.locator('.task-card-hero-top').click({ position: { x: 300, y: 14 } })

    // The composed text is committed and saved; only then is the editor left.
    await expect(page.getByLabel('卡片标题')).toHaveCount(0)
    await expect(card.locator('.task-card-title')).toHaveText(`${TITLES.a}ni`)
    await expect.poll(async () => taskById(await snapshot(request), 'a').title).toBe(`${TITLES.a}ni`)
    expect(errors).toEqual([])
  })

  test('[blur-exit] 完整编辑器：按在卡片头部后输入框失焦', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await row(page, 'a').locator('.concise-title').click()
    const card = page.locator('.task-card')
    await expect(card).toBeVisible()
    await openCardAction(page, '打开完整编辑器')
    const title = page.getByLabel('任务标题')
    await title.fill('步骤甲全编')
    await expect(title).toBeFocused()

    await card.locator('.task-card-hero-top').click({ position: { x: 300, y: 14 } })

    await expect(title).not.toBeFocused()
    await expect(title).toHaveValue('步骤甲全编')
    expect(taskById(await snapshot(request), 'a')).toMatchObject({ title: '步骤甲全编' })
    expect(errors).toEqual([])
  })
})
