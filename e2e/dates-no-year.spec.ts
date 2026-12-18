import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type Response, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 只读日期不写年份、界面里没有「硬截止」，可编辑的日期输入框照常保存完整日期。
// 设计：docs/superpowers/specs/2026-12-17-progress-dates-gantt-levels-design.md

const mockupDir = resolve('.superpowers/mockups')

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

function commandResponse(page: Page): Promise<Response> {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands')
    && response.request().method() === 'POST'
    && response.ok())
}

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.screenshot({ path })
  mkdirSync(mockupDir, { recursive: true })
  copyFileSync(path, resolve(mockupDir, name))
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    {
      type: 'task.create',
      input: {
        id: 'dated', title: '带日期的任务',
        hardDue: '2026-11-28', plannedStart: '2026-11-18', plannedEnd: '2026-11-19',
        waitingFor: { person: '王检视', since: '2026-11-01', nextFollowUp: '2026-11-20', note: '' },
      },
    },
    { type: 'task.create', input: { id: 'arch', title: '要归档的任务' } },
  ], '日期种子')
  await apiCommand(request, [{ type: 'task.archive', taskId: 'arch' }], '归档一个任务')
  await apiCommand(request, [
    { type: 'task.update', taskId: 'dated', patch: { title: '带日期的任务（改过标题）' } },
  ], '改标题留一条历史')
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

test.describe('read-only dates without the year', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[dates] 只读日期不带年份，没有「硬截止」，日期输入框照常保存', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await page.setViewportSize({ width: 1440, height: 900 })

    // List row.
    await page.goto('/')
    await expect(row(page, 'dated').locator('.concise-due')).toHaveText('截止：11月28日')
    await expect(page.getByText('硬截止')).toHaveCount(0)

    // Gantt axis.
    await page.goto('/?view=gantt')
    await expect(page.getByRole('group', { name: '甘特时间轴' })).toBeVisible()
    const ticks = await page.locator('.gantt-axis-label').allTextContents()
    expect(ticks.length).toBeGreaterThan(0)
    for (const tick of ticks) expect(tick).toMatch(/^\d{1,2}月\d{1,2}日$/)
    await expect(page.getByText('硬截止')).toHaveCount(0)

    // Task card: hero due line and waiting follow-up.
    await page.goto('/')
    await row(page, 'dated').locator('.concise-title').click()
    await expect(page.locator('.task-card-due')).toHaveText('截止 11月28日')
    await openCardSection(page, 'waiting')
    await expect(page.locator('.card-row-when')).toHaveText('11月20日')
    await expect(page.getByText('硬截止')).toHaveCount(0)

    // Archive view.
    await page.goto('/?view=archive')
    await expect(page.locator('.archive-row time')).toHaveText(/^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/)
    await expect(page.getByText('硬截止')).toHaveCount(0)

    // Change history.
    await page.goto('/?view=history')
    await expect(page.locator('.history-panel time').first()).toHaveText(/^\d{1,2}月\d{1,2}日 \d{2}:\d{2}:\d{2}$/)
    await expect(page.getByText('硬截止')).toHaveCount(0)

    // The editable date input still holds and saves the full date.
    await page.goto('/')
    await row(page, 'dated').locator('.concise-title').click()
    await page.locator('.task-card-due').click()
    await expect(page.getByLabel('截止日期')).toHaveValue('2026-11-28')
    await page.getByLabel('截止日期').fill('2026-12-01')
    const saved = commandResponse(page)
    await page.getByRole('button', { name: '保存截止' }).click()
    await saved
    await expect(row(page, 'dated').locator('.concise-due')).toHaveText('截止：12月1日')
    await shot(page, testInfo, 'dates-no-year.png')
    expect(errors).toEqual([])
  })
})
