import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 归档与废弃移出工作台在真实应用 + 真实 SQLite 一次性库上的自验。
// 设计：docs/superpowers/specs/2026-12-15-graph-hide-completed-design.md

const TITLES = {
  keep: '保留任务',
  arch: '归档任务',
  archChild: '归档任务的子任务',
  disc: '废弃任务',
  done: '已完成任务',
} as const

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

/** keep（进行中）、arch（已归档，带进行中的子任务）、disc（已废弃）、done（已完成）。 */
async function seed(request: APIRequestContext): Promise<void> {
  await apiCommand(request, [
    { type: 'task.create', input: { id: 'keep', title: TITLES.keep, nextAction: `推进${TITLES.keep}` } },
    { type: 'task.create', input: { id: 'arch', title: TITLES.arch, nextAction: `推进${TITLES.arch}` } },
    { type: 'task.create', input: { id: 'arch-child', title: TITLES.archChild, parentId: 'arch', nextAction: `推进${TITLES.archChild}` } },
    { type: 'task.create', input: { id: 'disc', title: TITLES.disc, nextAction: `推进${TITLES.disc}` } },
    { type: 'task.create', input: { id: 'done', title: TITLES.done, nextAction: `推进${TITLES.done}` } },
    { type: 'task.stage.change', taskId: 'done', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收' },
    { type: 'task.complete', taskId: 'done' },
    { type: 'task.archive', taskId: 'arch' },
    { type: 'task.discard', taskId: 'disc', reason: '对照用废弃' },
  ], '归档视图种子')
}

function row(page: Page, id: string) {
  return page.locator(`.concise-row[data-task-id="${id}"]`)
}

function node(page: Page, id: string) {
  return page.locator(`[data-graph-target="${id}"]`)
}

async function openWorkspace(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await expect(row(page, 'keep')).toBeVisible()
}

async function shot(page: Page, testInfo: TestInfo, name: string, selector: string): Promise<void> {
  const path = testInfo.outputPath(name)
  await page.locator(selector).screenshot({ path })
  await testInfo.attach(name, { path, contentType: 'image/png' })
}

test.describe('archived and discarded tasks leave the workspace', () => {
  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[archive-view] archived and discarded tasks leave list and graph; 归档 restores them', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)

    for (const id of ['arch', 'disc']) {
      await expect(row(page, id), id).toHaveCount(0)
      await expect(node(page, id), id).toHaveCount(0)
    }
    await expect(row(page, 'arch-child')).toBeVisible()
    await expect(row(page, 'arch-child')).not.toHaveAttribute('data-parent-task-id')
    await expect(node(page, 'arch-child')).toBeVisible()
    await expect(row(page, 'done')).toBeVisible()
    await shot(page, testInfo, 'archive-1-workspace-without-closed.png', '.workspace-view-layout')

    // No search brings them back (the active child matches the term by title; the archived parent does not).
    await page.getByLabel('搜索任务').fill(TITLES.arch)
    await expect(row(page, 'arch')).toHaveCount(0)
    await expect(node(page, 'arch')).toHaveCount(0)
    await expect(row(page, 'disc')).toHaveCount(0)
    await expect(node(page, 'disc')).toHaveCount(0)
    await page.getByLabel('搜索任务').fill('')
    await expect(row(page, 'arch-child')).toBeVisible()

    // The dedicated place lists both groups.
    const navigation = page.getByRole('navigation', { name: '主导航' })
    await navigation.getByRole('button', { name: '归档' }).click()
    const panel = page.getByRole('region', { name: '归档内容' })
    await expect(panel).toBeVisible()
    const archived = panel.getByRole('region', { name: '已归档' })
    const discarded = panel.getByRole('region', { name: '已废弃' })
    await expect(archived.getByRole('button', { name: `恢复：${TITLES.arch}` })).toBeVisible()
    await expect(discarded.getByRole('button', { name: `恢复：${TITLES.disc}` })).toBeVisible()
    await expect(panel.getByRole('button', { name: `恢复：${TITLES.keep}` })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: `恢复：${TITLES.done}` })).toHaveCount(0)
    await shot(page, testInfo, 'archive-2-view.png', '.archive-panel')

    const saved = page.waitForResponse((response) =>
      response.url().endsWith('/api/commands') && response.request().method() === 'POST' && response.ok())
    await archived.getByRole('button', { name: `恢复：${TITLES.arch}` }).click()
    await saved
    await expect(archived.getByRole('button', { name: `恢复：${TITLES.arch}` })).toHaveCount(0)
    await expect(discarded.getByRole('button', { name: `恢复：${TITLES.disc}` })).toBeVisible()

    await navigation.getByRole('button', { name: '任务工作台' }).click()
    await expect(row(page, 'arch')).toBeVisible()
    await expect(node(page, 'arch')).toBeVisible()
    await expect(row(page, 'arch-child')).toHaveAttribute('data-parent-task-id', 'arch')
    await expect(row(page, 'disc')).toHaveCount(0)
    await expect(node(page, 'disc')).toHaveCount(0)
    await shot(page, testInfo, 'archive-3-restored.png', '.workspace-view-layout')
    expect(errors).toEqual([])
  })

  test('[archive-view] the filter checkbox only hides completed tasks', async ({ page, request }, testInfo) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(request)
    await openWorkspace(page)
    await expect(row(page, 'done')).toBeVisible()

    await page.locator('details.advanced-filters > summary').click()
    const hide = page.getByRole('checkbox', { name: '隐藏已完成' })
    await expect(hide).not.toBeChecked()
    await hide.check()
    await expect(hide).toBeChecked()
    await expect(row(page, 'done')).toHaveCount(0)
    await expect(node(page, 'done')).toHaveCount(0)
    await expect(row(page, 'keep')).toBeVisible()
    await expect(row(page, 'arch-child')).toBeVisible()
    await expect(row(page, 'arch')).toHaveCount(0)
    await expect(row(page, 'disc')).toHaveCount(0)
    await shot(page, testInfo, 'archive-4-hide-completed-only.png', '.workspace-view-layout')

    await hide.uncheck()
    await expect(row(page, 'done')).toBeVisible()

    await page.goto('/?completed=0')
    await expect(row(page, 'keep')).toBeVisible()
    await expect(row(page, 'done')).toHaveCount(0)
    await expect(row(page, 'arch')).toHaveCount(0)
    await expect(row(page, 'disc')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
