import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { e2eDatabasePath } from './fixtures'
import { resetE2EDatabase } from './reset-database'
import { pickTask, taskTrigger } from './task-menu'

// 追溯任务选择框的宽度固定：选短名字或长名字的任务，工具栏都不换行、图不往下掉。
// 设计：docs/superpowers/specs/2026-12-30-graph-criteria-design.md

const mockupDir = resolve('.superpowers/mockups')
/** 40 characters: wide enough to hit the old 190px cap. */
const LONG_TITLE = '一个名字特别特别特别特别长的任务用来把追溯任务选择框撑得很宽很宽很宽很宽很宽'
const TRIGGER_WIDTH = 120

interface Frame {
  toolbarHeight: number
  toolbarWidth: number
  /** Top of the canvas inside the graph section: drops when the toolbar wraps. */
  canvasTop: number
  triggerWidth: number
}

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

/** Measured inside the graph section, so a page scroll (the click scrolls the trigger into view) does not count. */
async function frame(page: Page): Promise<Frame> {
  return page.evaluate(() => {
    const rect = (selector: string) => {
      const element = document.querySelector(selector)
      if (!element) throw new Error(`Missing ${selector}`)
      return element.getBoundingClientRect()
    }
    const section = rect('.dependency-graph')
    const toolbar = rect('.dependency-graph-toolbar')
    const canvas = rect('svg.dependency-graph-canvas')
    const trigger = rect('.dependency-graph-toolbar .task-menu-trigger')
    return {
      toolbarHeight: toolbar.height,
      toolbarWidth: toolbar.width,
      canvasTop: canvas.top - section.top,
      triggerWidth: trigger.width,
    }
  })
}

/** Picking a trace task opens its inspector; in a narrow window it is a modal sheet that makes the page inert. */
async function closeInspector(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: '关闭任务检查器' })
  if (await close.count() > 0) await close.click()
  await expect(close).toHaveCount(0)
}

test.describe('trace task picker width', () => {
  test.setTimeout(180_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('[graph-trace] 选长名字的追溯任务：选择框宽度不变，工具栏不换行，图不往下掉', async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await apiCommand(request, [
      { type: 'task.create', input: { id: 'short-a', title: '订蛋糕' } },
      { type: 'task.create', input: { id: 'short-b', title: '写周报' } },
      { type: 'task.create', input: { id: 'long', title: LONG_TITLE } },
    ], '追溯选择框种子')

    await page.setViewportSize({ width: 1320, height: 900 })
    await page.goto('/')
    const trace = taskTrigger(page, '选择追溯任务')
    await expect(trace).toBeVisible()
    await expect(page.locator('svg.dependency-graph-canvas')).toBeVisible()

    const unselected = await frame(page)
    expect(unselected.triggerWidth, 'nothing selected').toBeCloseTo(TRIGGER_WIDTH, 0)

    await pickTask(page, trace, 'short-a')
    const short = await frame(page)
    expect(short, 'a short name leaves the layout alone').toEqual(unselected)
    await expect(trace).toHaveAttribute('title', '订蛋糕')

    await pickTask(page, trace, 'long')
    const long = await frame(page)
    expect(long, 'a long name leaves the layout alone').toEqual(unselected)
    await expect(trace).toHaveAttribute('title', LONG_TITLE)
    // The name is cut off in the box instead of widening it.
    const cutOff = await trace.locator('.task-menu-trigger-text').evaluate((span) => span.scrollWidth > span.clientWidth)
    expect(cutOff, 'the long name is cut off with an ellipsis').toBe(true)
    mkdirSync(mockupDir, { recursive: true })
    await page.locator('.workspace-graph').screenshot({ path: resolve(mockupDir, 'graph-trace-select-width.png') })

    // Narrow window: the fixed desktop width must not leak into the stacked layout,
    // and the name must not change that layout either. The long name is still selected;
    // its inspector is a modal sheet at this width and the toolbar behind it must not move.
    await page.setViewportSize({ width: 760, height: 900 })
    const narrowLong = await frame(page)
    expect(narrowLong.triggerWidth, 'the trigger fills the row').toBeGreaterThan(narrowLong.toolbarWidth - 2)
    await expect(trace).toHaveAttribute('title', LONG_TITLE)
    // Closing the card clears the trace selection: the empty picker is laid out the same.
    await closeInspector(page)
    const narrow = await frame(page)
    expect(narrow.triggerWidth).toBeGreaterThan(narrow.toolbarWidth - 2)
    expect(narrowLong.toolbarHeight, 'narrow toolbar height does not depend on the name').toBe(narrow.toolbarHeight)
    expect(errors).toEqual([])
  })
})
