import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath, openCardSection } from './fixtures'
import { resetE2EDatabase } from './reset-database'

// 有验收条件的任务在依赖图里显示「验收 x/y」小标签；没有的不显示；勾选后数字跟着变。
// 设计：docs/superpowers/specs/2026-12-30-graph-criteria-design.md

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

test.describe('acceptance label in the graph', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[graph-criteria] 有验收条件的任务在图里显示 验收 x/y；在卡片里勾选后数字跟着变', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'goal', title: '发布个人任务工作台' } },
      { type: 'task.create', input: { id: 'child', title: '写发布说明', parentId: 'goal' } },
      { type: 'task.create', input: { id: 'plain', title: '订蛋糕' } },
      // goal: five criteria, two satisfied; child: three criteria, one satisfied.
      ...['安装包能启动', '升级说明写好', '旧数据能迁过来', '冒烟测试通过', '发布页可访问'].map((text, index) => ({
        type: 'criterion.upsert' as const, taskId: 'goal', criterion: { id: `g${index + 1}`, text, required: true },
      })),
      ...['第一条', '第二条', '第三条'].map((text, index) => ({
        type: 'criterion.upsert' as const, taskId: 'child', criterion: { id: `c${index + 1}`, text, required: true },
      })),
      { type: 'criterion.mark', taskId: 'goal', criterionId: 'g1', satisfied: true, source: 'human-report' },
      { type: 'criterion.mark', taskId: 'goal', criterionId: 'g2', satisfied: true, source: 'human-report' },
      { type: 'criterion.mark', taskId: 'child', criterionId: 'c1', satisfied: true, source: 'human-report' },
    ], '验收标签种子')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const childLabel = page.locator('[data-graph-node="child"] .dependency-graph-criteria-text')
    const goalLabel = page.locator('[data-graph-band="goal"] .dependency-graph-criteria-text')
    await expect(childLabel).toHaveText('验收 1/3')
    await expect(goalLabel).toHaveText('验收 2/5')
    await expect(page.locator('[data-graph-node="plain"] .dependency-graph-criteria-text')).toHaveCount(0)
    mkdirSync(mockupDir, { recursive: true })
    await page.locator('.workspace-graph').screenshot({ path: resolve(mockupDir, 'graph-criteria-label.png') })

    // Ticking a criterion in the card updates the label in place.
    await page.locator('[data-graph-node="child"]').click()
    await openCardSection(page, 'acceptance')
    // The selected node's outline belongs to the node: it must not repaint the label.
    const childPill = page.locator('[data-graph-node="child"] .dependency-graph-criteria-pill')
    await expect(childPill).toHaveCSS('stroke', 'rgb(138, 147, 160)')
    await expect(childPill).toHaveCSS('stroke-width', '1px')
    await expect(childPill).toHaveCSS('fill', 'rgb(255, 255, 255)')
    await page.getByRole('checkbox', { name: '验收条件：第二条' }).click()
    await expect(childLabel).toHaveText('验收 2/3')

    // Adding and removing criteria moves the total; the last one takes the label with it.
    const addInput = page.getByLabel('添加验收条件')
    await addInput.fill('第四条')
    await addInput.press('Enter')
    await expect(childLabel).toHaveText('验收 2/4')
    await page.getByRole('button', { name: '删除验收条件：第四条' }).click()
    await expect(childLabel).toHaveText('验收 2/3')
    for (const text of ['第一条', '第二条', '第三条']) {
      await page.getByRole('button', { name: `删除验收条件：${text}` }).click()
    }
    await expect(childLabel).toHaveCount(0)
    await expect(childPill).toHaveCount(0)
    await expect(page.locator('.dependency-graph-text-layer use[href$="-node-criteria-child"]')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
