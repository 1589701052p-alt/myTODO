import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, dismissFloatingCard, e2eDatabasePath, revealWorkspaceList } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * Standing journey for the create-template picker contract on the DISPOSABLE
 * real SQLite e2e DB: templates/stage chains, arrow keys, preselection memory,
 * focus restore, modality against an open inspector and against Ctrl+Z.
 * Deterministic: every wait is a command response, an expect on a real locator
 * or a snapshot round-trip; no sleeps and no retries.
 */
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

/** A deliberate create click that does not reach the card's click-away guard. */
async function openPickerWithoutClickAway(page: Page): Promise<void> {
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
      .find((candidate) => candidate.textContent?.trim() === '新建任务')
    if (!button) throw new Error('Missing create button')
    const root = document.getElementById('root')!
    const stop = (event: MouseEvent) => {
      event.stopPropagation()
      root.removeEventListener('click', stop)
    }
    // React's root listener is registered first; stopping here preserves the
    // open card while the picker itself still opens normally.
    root.addEventListener('click', stop)
    button.focus()
    button.click()
  })
}

async function createSimpleTask(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page, '简单流程')
  const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(title)
  const saved = page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST' && response.ok())
  await dialog.getByRole('button', { name: '创建并查看' }).click()
  await saved
  await expect(dialog).toHaveCount(0)
}

const developmentChain = '明确目标与拆分 → 实现 → 编译或基础验证 → 自查与 AI 代码复查 → 他人检视 → 按意见修改 → 合入 → 合入后验证 → 待验收'

test.describe('create template picker standing journey', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('templates, keyboard, preselection memory, focus restore and modality', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    let commands = 0
    page.on('request', (candidate) => {
      if (candidate.url().endsWith('/api/commands') && candidate.method() === 'POST') commands += 1
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByText('当前快照版本：0，共 0 项任务')).toBeVisible()

    const trigger = page.getByRole('button', { name: '新建任务', exact: true })
    await trigger.click()
    const picker = page.getByRole('dialog', { name: '选择流程模板' })
    await expect(picker).toBeVisible()

    // Exactly the two WORKFLOWS templates with their real stage chains.
    const radios = picker.getByRole('radio')
    await expect(radios).toHaveCount(2)
    const development = picker.getByRole('radio', { name: '开发流程' })
    const simple = picker.getByRole('radio', { name: '简单流程' })
    await expect(development).toBeChecked() // first use preselects 开发流程
    const devCard = picker.locator('.template-picker-card').filter({ hasText: '开发流程' })
    const simpleCard = picker.locator('.template-picker-card').filter({ hasText: '简单流程' })
    await expect(devCard).toContainText('开发流程')
    await expect(devCard).toContainText('9 个阶段')
    await expect(devCard.locator('.template-picker-stage-chain')).toHaveText(developmentChain)
    await expect(simpleCard).toContainText('简单流程')
    await expect(simpleCard).toContainText('2 个阶段')
    await expect(simpleCard.locator('.template-picker-stage-chain')).toHaveText('进行中 → 待验收')

    // Arrow keys switch the radio group; Enter submits the selected template.
    await development.focus()
    await page.keyboard.press('ArrowDown')
    await expect(simple).toBeChecked()
    await page.keyboard.press('ArrowUp')
    await expect(development).toBeChecked()
    await page.keyboard.press('ArrowDown')
    await expect(simple).toBeChecked()

    // 取消 and Esc both return focus to 新建任务 without opening a create dialog.
    await picker.getByRole('button', { name: '取消' }).click()
    await expect(picker).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.click()
    await expect(picker).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toHaveCount(0)

    // Pick 简单流程 once; the last pick must survive a reload.
    await trigger.click()
    await expect(picker).toBeVisible()
    await expect(development).toBeChecked() // no pick committed yet
    await simple.check()
    await picker.getByRole('button', { name: '下一步' }).click()
    await expect(picker).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await createSimpleTask(page, '模板旅程任务甲')
    await expect.poll(async () => (await snapshot(request)).tasks.length).toBe(1)

    await page.reload()
    await expect(page.getByText('当前快照版本：1，共 1 项任务')).toBeVisible()
    await trigger.click()
    await expect(picker).toBeVisible()
    await expect(simple).toBeChecked()
    await picker.getByRole('button', { name: '取消' }).click()
    await expect(trigger).toBeFocused()

    // C1: with a card open, Escape closes ONLY the picker.
    const firstId = taskByTitle(await snapshot(request), '模板旅程任务甲').id
    await page.goto(`/?selected=${firstId}&inspector=1`)
    const card = page.getByRole('complementary', { name: '任务检查器：模板旅程任务甲' })
    await expect(card).toBeVisible()
    await openPickerWithoutClickAway(page)
    await expect(picker).toBeVisible()
    await expect(card).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveCount(0)
    await expect(card).toBeVisible()
    await expect(trigger).toBeFocused()

    // C2: a session undo target exists, but Ctrl+Z inside the modal must not
    // issue a command (or close the picker).
    await createSimpleTask(page, '模板旅程任务乙')
    await expect.poll(async () => (await snapshot(request)).tasks.length).toBe(2)
    const revision = (await snapshot(request)).revision
    await trigger.click()
    await expect(picker).toBeVisible()
    const commandsBefore = commands
    await page.keyboard.press('Control+z')
    // A real server round-trip gives any stray command handler time to fire.
    await expect.poll(async () => (await snapshot(request)).revision).toBe(revision)
    expect(commands).toBe(commandsBefore)
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: '取消' }).click()
    await expect(trigger).toBeFocused()

    // X1: a backdrop CLICK cancels, but its press must not remove the backdrop
    // early and leak the click to the interactive surface underneath.
    await trigger.click()
    await expect(picker).toBeVisible()
    const triggerBox = await trigger.boundingBox()
    expect(triggerBox).not.toBeNull()
    await page.mouse.click(triggerBox!.x + triggerBox!.width / 2, triggerBox!.y + triggerBox!.height / 2)
    await expect(picker).toHaveCount(0)
    await expect(trigger).toBeFocused()

    // Over a real task row: closing must not open that task's card.
    await dismissFloatingCard(page)
    // A DOM click keeps the background where the user left it (no auto-scroll);
    // focus the invoker FIRST so nothing scrolls between measuring and clicking.
    await trigger.focus()
    await trigger.evaluate((element) => (element as HTMLElement).click())
    await expect(picker).toBeVisible()
    await revealWorkspaceList(page)
    const rowBox = await page.locator('.concise-row').first().boundingBox()
    expect(rowBox).not.toBeNull()
    const rowPoint = { x: rowBox!.x + rowBox!.width / 2, y: rowBox!.y + 12 }
    await page.mouse.click(rowPoint.x, rowPoint.y)
    await expect(picker).toHaveCount(0)
    // The point must really have been over a task row, or "no card opens" proves nothing.
    const landedOnRow = await page.evaluate(({ x, y }) =>
      Boolean(document.elementFromPoint(x, y)?.closest('.concise-row')), rowPoint)
    expect(landedOnRow).toBe(true)
    await expect(page.locator('.task-inspector')).toHaveCount(0)
    await expect(trigger).toBeFocused()

    // A press that starts inside the dialog and ends over the backdrop is NOT a cancel.
    await trigger.focus()
    await trigger.evaluate((element) => (element as HTMLElement).click())
    await expect(picker).toBeVisible()
    const headingBox = await picker.locator('.template-picker-heading').boundingBox()
    expect(headingBox).not.toBeNull()
    await page.mouse.move(headingBox!.x + headingBox!.width / 2, headingBox!.y + headingBox!.height / 2)
    await page.mouse.down()
    await page.mouse.move(rowBox!.x + rowBox!.width / 2, rowBox!.y + 12)
    await page.mouse.up()
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: '取消' }).click()
    await expect(trigger).toBeFocused()

    await testInfo.attach('template-picker-journey', {
      body: JSON.stringify({ commands, revision, taskCount: 2, pageErrors: errors }, null, 2),
      contentType: 'application/json',
    })
    expect(errors).toEqual([])
  })
})
