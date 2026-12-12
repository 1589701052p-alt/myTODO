import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { chooseCreateTemplate, e2eDatabasePath, revealWorkspaceList } from './fixtures'
import { resetE2EDatabase } from './reset-database'

function grip(page: Page, taskId: string) {
  return page.locator(`.concise-row[data-task-id="${taskId}"] .concise-row-grip`)
}

function commandResponse(page: Page) {
  return page.waitForResponse((response) =>
    response.url().endsWith('/api/commands') && response.request().method() === 'POST')
}

async function rowIds(page: Page): Promise<string[]> {
  return page.locator('.concise-row[data-task-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-task-id') ?? ''))
}

async function activeGripTaskId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !active.classList.contains('concise-row-grip')) return null
    return active.closest<HTMLElement>('.concise-row')?.dataset.taskId ?? null
  })
}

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

test.describe('final manual-order leftovers on real SQLite', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 15_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('I1 TWO consecutive ArrowDown nudges keep focus on the same grip', async ({ page, request }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备连续键盘微调夹具',
        operations: ['nudge-a', 'nudge-b', 'nudge-c'].map((id, index) => ({
          type: 'task.create',
          input: { id, title: `键盘根${index + 1}`, nextAction: `推进${index + 1}` },
        })),
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.locator('.concise-row[data-task-id]')).toHaveCount(3)
    await revealWorkspaceList(page)

    await grip(page, 'nudge-a').focus()
    expect(await activeGripTaskId(page)).toBe('nudge-a')

    const first = commandResponse(page)
    await page.keyboard.press('ArrowDown')
    await first
    await expect.poll(() => rowIds(page)).toEqual(['nudge-b', 'nudge-a', 'nudge-c'])
    // A disabled grip blurs in Chrome; aria-disabled + guards keep the focus.
    expect(await grip(page, 'nudge-a').getAttribute('disabled')).toBeNull()
    expect(await activeGripTaskId(page)).toBe('nudge-a')

    const second = commandResponse(page)
    await page.keyboard.press('ArrowDown')
    await second
    await expect.poll(() => rowIds(page)).toEqual(['nudge-b', 'nudge-c', 'nudge-a'])
    expect(await activeGripTaskId(page)).toBe('nudge-a')
    await page.screenshot({ path: testInfo.outputPath('two-consecutive-nudges-1440x900.png'), fullPage: true })
    expect(pageErrors).toEqual([])
  })

  test('M1 hidden-created remediation reveals a row beyond the virtual overscan', async ({ page, request }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    const seeded = await request.post('/api/commands', {
      data: {
        expectedRevision: 0,
        reason: '准备超出 overscan 的创建修复夹具',
        operations: Array.from({ length: 130 }, (_, index) => ({
          type: 'task.create',
          input: {
            id: `bulk-${String(index + 1).padStart(3, '0')}`,
            title: `既有任务 ${index + 1}`,
            nextAction: `推进既有任务 ${index + 1}`,
          },
        })),
      },
    })
    expect(seeded.ok(), await seeded.text()).toBe(true)

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/?q=完全不存在的搜索词')
    await page.evaluate(() => {
      window.sessionStorage.setItem('local-workbench.dependency-graph.v1', JSON.stringify({
        version: 1, mode: 'stages', scale: 2.5, pan: { x: -10000, y: -10000 }, transformSaved: true,
      }))
    })

    await page.getByRole('button', { name: '新建任务', exact: true }).click()
    await chooseCreateTemplate(page)
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('要做什么？').fill('末尾新任务')
    const created = commandResponse(page)
    await dialog.getByRole('button', { name: '创建并查看' }).click()
    await created
    await expect(page.getByText('已创建，但当前搜索或筛选隐藏了它')).toBeVisible()

    const createdId = taskByTitle(await snapshot(request), '末尾新任务').id
    const createdRow = page.locator(`.concise-row[data-task-id="${createdId}"]`)
    expect(await createdRow.count(), 'new row starts beyond the virtual overscan').toBe(0)

    await page.getByRole('button', { name: '清除筛选并查看', exact: true }).click()
    // Route through navigation.revealTask: the last logical row must mount and
    // scroll into view even though only a window of rows is rendered.
    await expect(createdRow).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('svg.dependency-graph-canvas')).toHaveAttribute('data-revealed-task', createdId)
    const geometry = await page.evaluate((taskId) => {
      const row = document.querySelector<HTMLElement>(`.concise-row[data-task-id="${taskId}"]`)
      if (!row) return null
      const bounds = row.getBoundingClientRect()
      return {
        scrollY: window.scrollY,
        inViewport: bounds.height > 0 && bounds.bottom > 0 && bounds.top < window.innerHeight,
      }
    }, createdId)
    expect(geometry).not.toBeNull()
    expect(geometry!.inViewport).toBe(true)
    expect(geometry!.scrollY).toBeGreaterThan(0)
    await page.screenshot({ path: testInfo.outputPath('remediation-beyond-overscan-1440x900.png'), fullPage: true })
    expect(pageErrors).toEqual([])
  })
})
