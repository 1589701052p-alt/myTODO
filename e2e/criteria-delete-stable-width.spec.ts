import AxeBuilder from '@axe-core/playwright'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import { e2eDatabasePath, openCardSection, openDynamicsPanel, closeDynamicsPanel } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const taskId = 'criteria-delete-stable-width'
const taskTitle = '验收条件删除与稳定宽度自检任务'

async function apiCommand(request: APIRequestContext, operations: Operation[], reason: string) {
  const current = await request.get('/api/snapshot')
  expect(current.ok()).toBe(true)
  const { revision } = await current.json() as { revision: number }
  const response = await request.post('/api/commands', {
    data: { expectedRevision: revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
}

function commandResponse(page: Page) {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

async function cardSize(page: Page) {
  return page.locator('.task-card').evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    return { width: bounds.width, height: bounds.height }
  })
}

test.describe('real-app self verification: criteria delete + stable width', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('keeps the card width unchanged across section toggles and deletes an added criterion', async ({ page, request }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.addInitScript(() => {
      Object.assign(window, { deleteConfirmCalls: 0 })
      const nativeConfirm = window.confirm.bind(window)
      window.confirm = (message?: string) => {
        (window as unknown as { deleteConfirmCalls: number }).deleteConfirmCalls += 1
        return nativeConfirm(message)
      }
    })
    await page.setViewportSize({ width: 1440, height: 900 })

    await apiCommand(request, [
      { type: 'task.create', input: { id: taskId, title: taskTitle, templateId: 'development', nextAction: '打开验收分区' } },
      { type: 'criterion.upsert', taskId, criterion: { id: 'c-existing', text: '已有验收条件', required: true } },
      { type: 'criterion.upsert', taskId, criterion: { id: 'c-satisfied', text: '已满足条件', required: true } },
      { type: 'criterion.mark', taskId, criterionId: 'c-satisfied', satisfied: true, source: 'human-report' },
    ], '准备验收条件卡片')

    await page.goto(`/?selected=${taskId}&inspector=1`)
    await expect(page.locator('.task-card')).toBeVisible()
    const card = page.locator('.task-card')
    const badge = card.locator('.task-card-section[data-section-id="acceptance"] .task-card-section-badge')
    await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(1)

    // Rest / one auto-open section.
    const atRest = await cardSize(page)
    expect(atRest.width).toBe(620)

    // Two open sections: width unchanged, height grows.
    await openCardSection(page, 'waiting')
    await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(2)
    const twoSections = await cardSize(page)
    expect(twoSections.width).toBe(atRest.width)
    expect(twoSections.height).toBeGreaterThan(atRest.height)

    // Fully collapsed: still the same width.
    for (let index = 0; index < 5; index += 1) {
      const openHeads = page.locator('.task-card-section-head[aria-expanded="true"]')
      if (await openHeads.count() === 0) break
      await openHeads.first().click()
    }
    await expect(page.locator('.task-card-section-head[aria-expanded="true"]')).toHaveCount(0)
    const collapsed = await cardSize(page)
    expect(collapsed.width).toBe(atRest.width)

    await openCardSection(page, 'acceptance')
    await expect(badge).toContainText('1/2 满足')
    const rowsBeforeAdd = await card.locator('.card-criterion-row').count()

    // Add through the real inline form, then delete the new row with criterion.remove.
    const addInput = page.getByLabel('添加验收条件')
    await addInput.fill('临时验收条件')
    const added = commandResponse(page)
    await addInput.press('Enter')
    expect((await added).ok()).toBe(true)
    await expect(card.locator('.card-criterion-row')).toHaveCount(rowsBeforeAdd + 1)
    const badgeAfterAdd = (await badge.textContent())?.trim() ?? ''
    expect(badgeAfterAdd).toContain('1/3 满足')

    const deleteButton = page.getByRole('button', { name: '删除验收条件：临时验收条件' })
    await expect(deleteButton).toBeVisible()
    await expect(deleteButton).toHaveAttribute('title', '删除')
    const deleted = commandResponse(page)
    await deleteButton.click()
    expect((await deleted).ok()).toBe(true)
    await expect(card.locator('.card-criterion-row')).toHaveCount(rowsBeforeAdd)
    const badgeAfterDelete = (await badge.textContent())?.trim() ?? ''
    expect(badgeAfterDelete).toContain('1/2 满足')
    await expect(page.getByRole('button', { name: '删除验收条件：临时验收条件' })).toHaveCount(0)
    const confirmCalls = await page.evaluate(() => (window as unknown as { deleteConfirmCalls: number }).deleteConfirmCalls)
    expect(confirmCalls).toBe(0)

    await openCardSection(page, 'waiting')
    const finalSize = await cardSize(page)
    expect(finalSize.width).toBe(atRest.width)
    const screenshot = testInfo.outputPath('criteria-delete-stable-width.png')
    await page.screenshot({ path: screenshot })

    const measurements = {
      atRest, twoSections, collapsed, finalSize,
      criteria: { rowsBeforeAdd, badgeBeforeAdd: '1/2 满足', badgeAfterAdd, badgeAfterDelete },
      confirmCalls, pageErrors, screenshot,
    }
    console.log('self-verify-measurements:', JSON.stringify(measurements))
    await testInfo.attach('self-verify-measurements', {
      body: JSON.stringify(measurements, null, 2),
      contentType: 'application/json',
    })

    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
    expect(axe.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))).toEqual([])

    // The mobile sheet keeps the new delete control at a 44px target without overflow.
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('dialog', { name: /任务检查器/ })).toBeVisible()
    await openCardSection(page, 'acceptance')
    const mobileDelete = page.getByRole('button', { name: '删除验收条件：已有验收条件' })
    await mobileDelete.scrollIntoViewIfNeeded()
    const mobileBounds = await mobileDelete.boundingBox()
    expect(mobileBounds).not.toBeNull()
    expect(mobileBounds!.width).toBeGreaterThanOrEqual(44)
    expect(mobileBounds!.height).toBeGreaterThanOrEqual(44)
    const mobileGeometry = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
    }))
    console.log('self-verify-mobile:', JSON.stringify({ mobileBounds, ...mobileGeometry }))
    expect(mobileGeometry.rootWidth).toBeLessThanOrEqual(390)
    expect(mobileGeometry.bodyWidth).toBeLessThanOrEqual(390)

    // The delete is a normal command: 修改历史 restores the removed criterion.
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.getByRole('dialog', { name: /任务检查器/ })).toHaveCount(0)
    await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '修改历史', exact: true }).click()
    const historyEntry = page.locator('.history-entry').filter({ hasText: '原因：删除验收条件' }).first()
    await expect(historyEntry).toBeVisible()
    const undone = commandResponse(page)
    await historyEntry.getByRole('button', { name: '撤销此变更' }).click()
    expect((await undone).ok()).toBe(true)

    await page.goto(`/?selected=${taskId}&inspector=1`)
    await openCardSection(page, 'acceptance')
    await expect(page.getByRole('button', { name: '删除验收条件：临时验收条件' })).toBeVisible()
    expect(pageErrors).toEqual([])
  })
})

test.describe('real-app self verification: folded 最近动态', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('clean four-section stack, ⋯ panel, real progress add and a close without a confirm', async ({ page, request }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await page.addInitScript(() => {
      Object.assign(window, { dynamicsConfirmCalls: 0 })
      window.confirm = () => {
        const state = window as unknown as { dynamicsConfirmCalls: number }
        state.dynamicsConfirmCalls += 1
        return true
      }
    })
    const confirmCalls = () => page.evaluate(() => (window as unknown as { dynamicsConfirmCalls: number }).dynamicsConfirmCalls)
    await page.setViewportSize({ width: 1440, height: 900 })
    const foldedTaskId = 'dynamics-folded-self-verify'
    const foldedTaskTitle = '最近动态折叠真实应用自检'
    await apiCommand(request, [
      { type: 'task.create', input: { id: foldedTaskId, title: foldedTaskTitle, templateId: 'development', nextAction: '打开折叠自检卡片' } },
    ], '准备折叠动态自检任务')

    await page.goto(`/?selected=${foldedTaskId}&inspector=1`)
    await expect(page.locator('.task-card')).toBeVisible()
    await expect(page.locator('.task-card-sections > .task-card-section')).toHaveCount(4)
    await expect(page.locator('.task-card-sections .task-card-section-name'))
      .toHaveText(['步骤', '等待与阻塞', '验收', '关系'])
    await expect(page.locator('.task-card-sections [data-section-id="dynamics"]')).toHaveCount(0)
    await expect(page.locator('.task-card-dynamics-panel')).toHaveCount(1)
    await expect(page.locator('.task-card-dynamics-panel')).toBeHidden()

    await openDynamicsPanel(page)
    const entry = page.getByRole('button', { name: '最近动态', exact: true })
    await expect(entry).toHaveAttribute('aria-expanded', 'true')
    const note = page.getByLabel('记进展')
    await expect(note).toBeVisible()
    const log = page.locator('.task-card-dynamics-panel .card-dyn-list')

    await note.fill('真实应用记一条进展')
    const saved = commandResponse(page)
    await note.press('Enter')
    expect((await saved).ok()).toBe(true)
    await expect(log).toContainText('真实应用记一条进展')
    await expect(note).toHaveValue('')

    await note.fill('按钮提交的真实进展')
    const buttonSaved = commandResponse(page)
    await page.getByRole('button', { name: '提交进展' }).click()
    expect((await buttonSaved).ok()).toBe(true)
    await expect(log).toContainText('按钮提交的真实进展')
    await expect(note).toHaveValue('')

    await note.fill('折叠保留的真实草稿')
    await closeDynamicsPanel(page)
    await expect(note).toBeHidden()
    await expect(note).toHaveValue('折叠保留的真实草稿')
    await openDynamicsPanel(page)
    await expect(note).toHaveValue('折叠保留的真实草稿')

    const screenshot = testInfo.outputPath('dynamics-folded-self-verify.png')
    await page.screenshot({ path: screenshot })
    const measurements = {
      stackSections: 4,
      panelOpen: await entry.getAttribute('aria-expanded'),
      progressRows: await page.locator('.task-card-dynamics-panel .card-dyn-row').count(),
      draft: await note.inputValue(),
      confirmBeforeClose: await confirmCalls(),
      screenshot,
      pageErrors,
    }
    console.log('dynamics-folded-self-verify:', JSON.stringify(measurements))
    await testInfo.attach('dynamics-folded-self-verify', {
      body: JSON.stringify(measurements, null, 2),
      contentType: 'application/json',
    })

    await page.getByRole('button', { name: '关闭任务检查器' }).click()
    await expect(page.locator('.task-card')).toHaveCount(0)
    // Closing never asks about a draft.
    expect(await confirmCalls()).toBe(0)
    expect(pageErrors).toEqual([])
  })
})
