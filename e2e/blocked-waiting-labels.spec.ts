import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

/**
 * 用户报告 2026-12-21：「任务清单行里显示阻塞中的任务，在图里依然显示进行中」。
 * 清单行、依赖图节点、甘特图行对同一个任务写同一个执行状态词（真实 SQLite + 系统 Chrome）。
 */

const mockupDir = resolve('.superpowers/mockups')

async function apiCommand(request: APIRequestContext, operations: Operation[]): Promise<void> {
  const current = await (await request.get('/api/snapshot')).json() as WorkspaceSnapshot
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason: '状态词种子', operations },
  })
  expect(response.ok(), await response.text()).toBe(true)
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

function nodeMeta(page: Page, id: string) {
  return page.locator(`[data-graph-node="${id}"] .dependency-node-meta`)
}

function ganttStatus(page: Page, title: string) {
  return page.getByRole('listitem', { name: `甘特任务：${title}` }).locator('.gantt-task-status')
}

/** Every screenshot survives workspace deletion by landing in .superpowers/mockups too. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.screenshot({ path })
  mkdirSync(mockupDir, { recursive: true })
  copyFileSync(path, resolve(mockupDir, name))
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test('[status-words] 清单、依赖图、甘特图对阻塞和等待的任务写同一个词', async ({ page, request }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'open', title: '前置任务', plannedStart: '2026-12-21', plannedEnd: '2026-12-22' } },
    { type: 'task.create', input: { id: 'blocked', title: '被阻塞的任务', plannedStart: '2026-12-23', plannedEnd: '2026-12-24' } },
    { type: 'task.create', input: { id: 'waiting', title: '等待中的任务', plannedStart: '2026-12-23', plannedEnd: '2026-12-24' } },
    { type: 'dependency.add', predecessorId: 'open', successorId: 'blocked', kind: 'finish-to-start', source: 'human-report' },
    { type: 'task.update', taskId: 'waiting', patch: { waitingFor: { person: '王检视', since: '2026-12-20', nextFollowUp: null, note: '' } } },
  ])
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')

  // 清单行
  await expect(row(page, 'open')).toBeVisible()
  await expect(row(page, 'open').locator('.concise-progress-status')).toHaveText('进行中')
  await expect(row(page, 'blocked').locator('.concise-progress-status')).toHaveText('阻塞中')
  await expect(row(page, 'waiting').locator('.concise-progress-status')).toHaveText('等待中')

  // 依赖图
  await expect(nodeMeta(page, 'open')).toHaveText('进行中')
  await expect(nodeMeta(page, 'blocked')).toHaveText('阻塞中')
  await expect(nodeMeta(page, 'waiting')).toHaveText('等待中')
  await shot(page, testInfo, 'status-words-graph.png')

  // 甘特图
  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await expect(ganttStatus(page, '前置任务')).toContainText('进行中')
  await expect(ganttStatus(page, '被阻塞的任务')).toContainText('阻塞中')
  await expect(ganttStatus(page, '被阻塞的任务')).not.toContainText('进行中')
  await expect(ganttStatus(page, '等待中的任务')).toContainText('等待中')
  await expect(ganttStatus(page, '等待中的任务')).not.toContainText('进行中')
  await shot(page, testInfo, 'status-words-gantt.png')

  expect(errors).toEqual([])
})
