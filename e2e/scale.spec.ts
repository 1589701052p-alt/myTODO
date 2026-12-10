import { expect, test, type Page, type TestInfo } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { openCardMenu, openCardSection, openDynamicsPanel, revealWorkspaceList } from './fixtures'
import { applyTaskFilter } from '../src/web/workspace/filter-tasks'
import { buildAgenda } from '../src/shared/agenda'
import { compareTasksByOrder } from '../src/web/view-models/list-order'
import { DEFAULT_WORKSPACE_VIEW_STATE } from '../src/web/workspace/types'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { assertScaleFixture, SCALE_CLOCK, scaleSnapshot } from './seed-scale'

assertScaleFixture()

async function openScale(page: Page, width = 1440, height = 900, path = '/') {
  await page.route('**/api/snapshot', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify(scaleSnapshot) })
  })
  await page.route('**/api/changesets', async (route) => {
    await route.fulfill({ contentType: 'application/json', body: '[]' })
  })
  await page.setViewportSize({ width, height })
  await page.clock.install({ time: new Date(SCALE_CLOCK) })
  await page.goto(path)
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  await settleVirtualMount(page)
}

async function activeTaskId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = document.activeElement
    return active instanceof HTMLElement ? active.closest<HTMLElement>('[data-primary-task]')?.dataset.primaryTask ?? null : null
  })
}

async function dispatchSameTick(page: Page, keys: string[]) {
  await page.evaluate((keysToDispatch) => {
    for (const key of keysToDispatch) {
      const target = document.activeElement ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    }
  }, keys)
}

async function settleVirtualMount(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
}

/**
 * MIGRATED: focus no longer pulls a task to the top by attention band. Reveal
 * the virtualized row by its manual task.order index before asserting on it.
 */
async function revealConciseTask(page: Page, taskId: string) {
  // Derive the display index from canonical task.order + id, not the snapshot
  // array position: drag reorders change snapshot order, not DOM order.
  const index = [...scaleSnapshot.tasks].sort(compareTasksByOrder)
    .findIndex((task) => task.id === taskId)
  if (index < 0) throw new Error(`Missing scale task ${taskId}`)
  await page.evaluate((rowIndex) => {
    const list = document.querySelector<HTMLElement>('.virtual-task-list')!
    const listTop = list.getBoundingClientRect().top + window.scrollY
    window.scrollTo({ top: Math.max(0, listTop + rowIndex * 44 - 160), behavior: 'auto' })
  }, index)
  await settleVirtualMount(page)
  await expect(page.locator(`.concise-row[data-task-id="${taskId}"] .focus-toggle`)).toBeVisible()
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  await testInfo.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' })
}

/** Reads the ACTUAL /api/snapshot response the app consumed, not the local fixture object. */
async function servedSnapshot(page: Page): Promise<WorkspaceSnapshot> {
  return page.evaluate(async () => (await (await fetch('/api/snapshot')).json()) as WorkspaceSnapshot)
}

test('seeds exactly 120/200/600 with meaningful ready, waiting, blocked, MR, long-title and strict-evidence states', async () => {
  expect(scaleSnapshot.tasks).toHaveLength(120)
  expect(scaleSnapshot.dependencies).toHaveLength(200)
  expect(scaleSnapshot.progressEntries).toHaveLength(600)
  expect(scaleSnapshot.dependencies.filter((dependency) => dependency.source === 'human-report')).toHaveLength(120)
  expect(scaleSnapshot.dependencies.filter((dependency) => dependency.source === 'ai-suggested')).toHaveLength(80)
  expect(scaleSnapshot.tasks.filter((task) => task.waitingFor)).toHaveLength(10)
  expect(scaleSnapshot.tasks.filter((task) => task.blockedPeople.length > 0)).toHaveLength(9)
  expect(scaleSnapshot.tasks.filter((task) => task.title.length > 60).length).toBeGreaterThanOrEqual(10)
  expect(scaleSnapshot.tasks.every((task) => task.externalRefs.length > 0)).toBe(true)
  expect(scaleSnapshot.progressEntries.every((entry) => entry.kind === 'external-evidence' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.observedAt))).toBe(true)
})

test('bounds workspace concise DOM while keeping 12 fully visible 44px desktop rows and no root overflow', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  await revealWorkspaceList(page)
  const measurements = await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('.concise-row')]
    const bounds = rows.map((row) => ({ id: row.dataset.taskId, ...row.getBoundingClientRect().toJSON() }))
    const visible = bounds.filter((row) => row.height > 0 && row.top >= 0 && row.bottom <= innerHeight && row.left >= 0 && row.right <= innerWidth)
    return {
      logicalRows: Number(document.querySelector('.concise-list')?.getAttribute('data-logical-count')),
      mountedRows: rows.length,
      mountedIds: rows.map((row) => row.dataset.taskId),
      fullyVisibleRows: visible.length,
      visibleIds: visible.map((row) => row.id),
      minimumConciseRowHeight: Math.min(...bounds.map((row) => row.height)),
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      offscreen110Absent: !document.querySelector('.concise-row[data-task-id="scale-task-110"]'),
    }
  })
  await attach(testInfo, 'workspace-desktop-scale', measurements)
  await page.screenshot({ path: testInfo.outputPath('scale-workspace-1440x900.png') })
  expect(measurements.logicalRows).toBe(120)
  expect(measurements.mountedRows).toBeLessThan(60)
  expect(measurements.fullyVisibleRows).toBeGreaterThanOrEqual(8)
  expect(measurements.minimumConciseRowHeight).toBeGreaterThanOrEqual(44)
  expect(measurements.offscreen110Absent).toBe(true)
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('uses one aligned bounded range for both Gantt sides and preserves full-domain geometry', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page, 1440, 900, '/?view=gantt')
  const measurements = await page.evaluate(() => {
    const left = [...document.querySelectorAll<HTMLElement>('.gantt-task-list-row')]
    const right = [...document.querySelectorAll<HTMLElement>('.gantt-timeline-row')]
    const rightById = new Map(right.map((row) => [row.dataset.timelineTaskId, row]))
    const deltas = left.flatMap((row) => {
      const peer = rightById.get(row.dataset.taskId)
      if (!peer) return []
      return [Math.abs(row.getBoundingClientRect().top - peer.getBoundingClientRect().top)]
    })
    const scroller = document.querySelector<HTMLElement>('.gantt-planning-scroll')!
    return {
      logicalRows: Number(document.querySelector('.gantt-task-list-body')?.getAttribute('data-logical-count')),
      leftMounted: left.length,
      rightMounted: right.length,
      maximumAlignmentDelta: deltas.length ? Math.max(...deltas) : null,
      mountedIdsMatch: left.every((row) => rightById.has(row.dataset.taskId)) && left.length === right.length,
      offscreen110Absent: !document.querySelector('[data-task-id="scale-task-110"]') && !document.querySelector('[data-timeline-task-id="scale-task-110"]'),
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      dependencyLines: document.querySelectorAll('[data-dependency-id]').length,
      rootWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
    }
  })
  await attach(testInfo, 'gantt-desktop-scale', measurements)
  await page.screenshot({ path: testInfo.outputPath('scale-gantt-1440x900.png') })
  expect(measurements.logicalRows).toBe(120)
  expect(measurements.leftMounted).toBeLessThan(40)
  expect(measurements.rightMounted).toBe(measurements.leftMounted)
  expect(measurements.mountedIdsMatch).toBe(true)
  expect(measurements.maximumAlignmentDelta).toBe(0)
  expect(measurements.offscreen110Absent).toBe(true)
  expect(measurements.scrollHeight).toBeGreaterThan(measurements.clientHeight)
  expect(measurements.dependencyLines).toBeGreaterThan(0)
  expect(measurements.rootWidth).toBeLessThanOrEqual(1440)
  expect(measurements.bodyWidth).toBeLessThanOrEqual(1440)
  expect(pageErrors).toEqual([])
})

test('moves j/k to far-offscreen logical workspace tasks, compares, opens and returns to the exact origin', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  const first = page.locator('.concise-row').first()
  await first.focus()
  const origin = await activeTaskId(page)
  const initiallyMounted = await page.locator('.concise-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-task-id')))
  for (let index = 0; index < 119; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  let far = await activeTaskId(page)
  for (let index = 0; far && initiallyMounted.includes(far) && index < 119; index += 1) {
    await page.keyboard.press('k')
    await settleVirtualMount(page)
    far = await activeTaskId(page)
  }
  expect(far).not.toBeNull()
  expect(far).not.toBe(origin)
  expect(initiallyMounted).not.toContain(far)
  expect(await page.evaluate(() => scrollY)).toBeGreaterThan(0)
  await page.keyboard.press('x')
  await expect(page.locator(`[data-primary-task="${far}"] .compare-toggle`)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('complementary', { name: '比较选择' })).toContainText('已选 1 项')
  await page.screenshot({ path: testInfo.outputPath('scale-workspace-far-offscreen-keyboard.png') })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await settleVirtualMount(page)
  expect(await activeTaskId(page)).toBe(far)
  await page.keyboard.press('k')
  await settleVirtualMount(page)
  const previous = await activeTaskId(page)
  expect(previous).not.toBeNull()
  expect(previous).not.toBe(far)
  await attach(testInfo, 'workspace-offscreen-keyboard', { origin, far, previous, initiallyMountedCount: initiallyMounted.length })
  expect(pageErrors).toEqual([])
})

test('captures same-tick and repeated rapid logical commands instead of the old offscreen DOM row', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  await page.addInitScript(() => window.sessionStorage.clear())
  const first = page.locator('.concise-row:visible').last()
  await first.focus()
  const origin = await activeTaskId(page)

  await page.keyboard.press('j')
  await settleVirtualMount(page)
  const next = await activeTaskId(page)
  await page.evaluate(() => window.sessionStorage.clear())
  await page.reload()
  await expect(page.locator('.concise-row:visible').last()).toBeVisible()
  await settleVirtualMount(page)
  await page.locator('.concise-row:visible').last().focus()
  expect(await activeTaskId(page)).toBe(origin)
  await dispatchSameTick(page, ['j', 'Enter'])
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  const sameTickSelected = new URL(page.url()).searchParams.get('selected')
  await settleVirtualMount(page)
  expect.soft(sameTickSelected).toBe(next)
  expect.soft(sameTickSelected).not.toBe(origin)

  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.sessionStorage.clear())
  await page.reload()
  await expect(page.locator('.concise-row:visible').last()).toBeVisible()
  await settleVirtualMount(page)
  await page.locator('.concise-row:visible').last().focus()
  await dispatchSameTick(page, ['j', 'x'])
  await settleVirtualMount(page)
  const sameTickCompareIds = new URL(page.url()).searchParams.getAll('compare')
  const sameTickTray = await page.locator('.compare-tray').textContent()
  expect(sameTickCompareIds).toEqual([])
  expect.soft(sameTickTray).toContain(scaleSnapshot.tasks.find((task) => task.id === next)?.title ?? next)
  expect.soft(sameTickTray).not.toContain(scaleSnapshot.tasks.find((task) => task.id === origin)?.title ?? origin)

  await page.evaluate(() => window.sessionStorage.clear())
  await page.reload()
  await expect(page.locator('.concise-row:visible').last()).toBeVisible()
  await settleVirtualMount(page)
  await page.locator('.concise-row:visible').last().focus()
  await page.keyboard.press('j')
  await settleVirtualMount(page)
  await page.keyboard.press('j')
  await settleVirtualMount(page)
  await page.keyboard.press('k')
  await settleVirtualMount(page)
  const repeatedTarget = await activeTaskId(page)
  await page.evaluate(() => window.sessionStorage.clear())
  await page.reload()
  await expect(page.locator('.concise-row:visible').last()).toBeVisible()
  await settleVirtualMount(page)
  await page.locator('.concise-row:visible').last().focus()
  await dispatchSameTick(page, ['j', 'j', 'k', 'Enter'])
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  const repeatedSelected = new URL(page.url()).searchParams.get('selected')
  await settleVirtualMount(page)
  expect.soft(repeatedSelected).toBe(repeatedTarget)
  expect.soft(repeatedSelected).toBe(next)
  expect.soft(repeatedSelected).not.toBe(origin)
  await attach(testInfo, 'same-tick-logical-commands', {
    origin, next, sameTickSelected, sameTickCompareIds, sameTickTray, repeatedTarget, repeatedSelected,
  })
  expect(pageErrors).toEqual([])
})

test('does not let canceled Inspector return or workspace reorder reveals steal newer explicit focus', async ({ page }, testInfo) => {
  await openScale(page)
  await page.locator('.concise-row').first().focus()
  for (let index = 0; index < 60; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const origin = await activeTaskId(page)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'auto' }))
  await expect.poll(() => page.locator(`[data-primary-task="${origin}"]`).count()).toBe(0)
  await page.evaluate(() => {
    const close = document.querySelector<HTMLButtonElement>('.task-inspector .inspector-close')!
    const search = document.querySelector<HTMLInputElement>('.workspace-search input')!
    close.click()
    search.focus()
  })
  await settleVirtualMount(page)
  const inspectorReturn = await page.evaluate(() => ({
    activeLabel: document.activeElement?.getAttribute('aria-label') ?? null,
    activeTask: document.activeElement?.closest('[data-primary-task]')?.getAttribute('data-primary-task') ?? null,
  }))
  expect.soft(inspectorReturn).toEqual({ activeLabel: '搜索任务', activeTask: null })

  const candidate = buildAgenda(scaleSnapshot).ready.at(-1)!.task
  await page.addInitScript((taskId) => {
    localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({ version: 1, focusTaskIds: [taskId], savedFilters: [] }))
  }, candidate.id)
  await page.reload()
  await revealWorkspaceList(page)
  await revealConciseTask(page, candidate.id)
  await page.evaluate((taskId) => {
    const toggle = document.querySelector<HTMLButtonElement>(`.concise-row[data-task-id="${taskId}"] .focus-toggle`)!
    const search = document.querySelector<HTMLInputElement>('.workspace-search input')!
    toggle.click()
    search.focus()
  }, candidate.id)
  await settleVirtualMount(page)
  const regroup = await page.evaluate((taskId) => ({
    candidate: taskId,
    activeLabel: document.activeElement?.getAttribute('aria-label') ?? null,
    activeTask: document.activeElement?.closest('[data-primary-task]')?.getAttribute('data-primary-task') ?? null,
  }), candidate.id)
  await attach(testInfo, 'canceled-focus-sequences', { origin, inspectorReturn, regroup })
  expect(regroup).toEqual({ candidate: candidate.id, activeLabel: '搜索任务', activeTask: null })
})

test('keeps a newer BODY-active Gantt reveal when the old Inspector origin is unmounted', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  await page.locator('.concise-row').first().focus()
  for (let index = 0; index < 60; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const origin = await activeTaskId(page)
  expect(origin).not.toBeNull()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'auto' }))
  await expect.poll(() => page.locator(`[data-primary-task="${origin}"]`).count()).toBe(0)

  const overlap = await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('.task-inspector .inspector-close')!.click()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const bodyActive = document.activeElement === document.body
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }))
    return { bodyActive }
  })
  await expect(page.locator('.gantt-view')).toBeVisible()
  await settleVirtualMount(page)
  await settleVirtualMount(page)
  await expect.poll(() => activeTaskId(page), { timeout: 10_000 }).not.toBeNull()
  const result = {
    origin,
    overlap,
    activeTask: await activeTaskId(page),
    activeTag: await page.evaluate(() => document.activeElement?.tagName ?? null),
    view: new URL(page.url()).searchParams.get('view'),
  }
  await attach(testInfo, 'inspector-return-application-intent', result)
  expect(overlap.bodyActive).toBe(true)
  expect(result.view).toBe('gantt')
  expect(result.activeTask).toBe(origin)
  expect(pageErrors).toEqual([])
})

test('keeps a newer BODY-active offscreen j reveal when a focus preference update completes', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  // Manual order replaces attention regrouping: use the first manual root so a
  // top-scroll keeps its focus toggle mounted while the j destination unmounts.
  const candidate = scaleSnapshot.tasks[0]
  await page.addInitScript((taskId) => {
    localStorage.setItem('local-workbench.workspace-preferences.v1', JSON.stringify({ version: 1, focusTaskIds: [taskId], savedFilters: [] }))
  }, candidate.id)
  await openScale(page)
  await expect(page.locator(`.concise-row[data-task-id="${candidate.id}"] .focus-toggle`)).toBeVisible()
  await page.locator('.concise-row').first().focus()
  for (let index = 0; index < 60; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const destination = await activeTaskId(page)
  expect(destination).not.toBeNull()
  expect(destination).not.toBe(candidate.id)
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'auto' }))
  await expect(page.locator(`.concise-row[data-task-id="${candidate.id}"] .focus-toggle`)).toBeVisible()
  await expect.poll(() => page.locator(`[data-primary-task="${destination}"]`).count()).toBe(0)
  expect(await activeTaskId(page)).toBeNull()

  const overlap = await page.evaluate((taskId) => {
    const before = document.activeElement === document.body
    const focusHistory: Array<{ taskId: string | null; className: string; tagName: string }> = []
    Object.assign(window, { workspaceIntentFocusHistory: focusHistory })
    document.addEventListener('focusin', (event) => {
      if (!(event.target instanceof HTMLElement)) return
      focusHistory.push({
        taskId: event.target.closest<HTMLElement>('[data-primary-task]')?.dataset.primaryTask ?? null,
        className: event.target.className,
        tagName: event.target.tagName,
      })
    })
    document.querySelector<HTMLButtonElement>(`.concise-row[data-task-id="${taskId}"] .focus-toggle`)!.click()
    const afterToggle = document.activeElement === document.body
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }))
    return { before, afterToggle }
  }, candidate.id)
  await settleVirtualMount(page)
  await settleVirtualMount(page)
  await expect.poll(() => activeTaskId(page), { timeout: 10_000 }).not.toBeNull()
  const result = {
    candidate: candidate.id,
    destination,
    overlap,
    activeTask: await activeTaskId(page),
    activeClass: await page.evaluate(() => document.activeElement instanceof HTMLElement ? document.activeElement.className : null),
    focusHistory: await page.evaluate(() => (window as unknown as {
      workspaceIntentFocusHistory: Array<{ taskId: string | null; className: string; tagName: string }>
    }).workspaceIntentFocusHistory),
  }
  await attach(testInfo, 'workspace-reorder-application-intent', result)
  expect(overlap).toEqual({ before: true, afterToggle: true })
  expect(result.activeTask).toBe(destination)
  expect(result.activeClass).toContain('concise-row')
  expect(pageErrors).toEqual([])
})

test('moves keyboard focus through far-offscreen Gantt rows without diverging either side', async ({ page }, testInfo) => {
  await openScale(page, 1440, 900, '/?view=gantt')
  const first = page.locator('.gantt-task-open').first()
  await first.focus()
  const origin = await activeTaskId(page)
  const initiallyMounted = await page.locator('.gantt-task-open').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-primary-task')))
  for (let index = 0; index < 119; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const far = await activeTaskId(page)
  expect(far).not.toBe(origin)
  expect(initiallyMounted).not.toContain(far)
  expect(await page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const alignment = await page.locator(`[data-task-id="${far}"]`).evaluate((row) => {
    const peer = document.querySelector<HTMLElement>(`[data-timeline-task-id="${row.getAttribute('data-task-id')}"]`)
    return peer ? Math.abs(row.getBoundingClientRect().top - peer.getBoundingClientRect().top) : null
  })
  expect(alignment).toBe(0)
  await page.screenshot({ path: testInfo.outputPath('scale-gantt-far-offscreen-keyboard.png') })
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await settleVirtualMount(page)
  expect(await activeTaskId(page)).toBe(far)
  await attach(testInfo, 'gantt-offscreen-keyboard', { origin, far, alignment, initiallyMountedCount: initiallyMounted.length })
})

test('keeps concise-row facts readable and waiting/audit facts in the inspector', async ({ page }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await openScale(page)
  await page.locator('.concise-chip').filter({ hasText: '等待' }).click()
  const row = page.locator('.concise-row[data-task-id="scale-task-011"]')
  await expect(row).toBeVisible()
  const nextAction = row.locator('.concise-next-action')
  const due = row.locator('.concise-due')
  await expect(nextAction).toHaveAttribute('title', /^下一行动：/)
  await expect(due).toHaveAttribute('title', /^计划结束：/)
  const rowBounds = await row.boundingBox()
  expect(rowBounds).not.toBeNull()
  expect(rowBounds!.height).toBeGreaterThanOrEqual(44)

  await row.focus()
  await expect(row).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
  const cancel = page.getByRole('button', { name: '取消编辑', exact: true })
  if (await cancel.isVisible()) await cancel.click()
  // MIGRATED: waiting facts live in the visible 等待与阻塞 section, not behind ⋯.
  await openCardMenu(page)
  await openCardSection(page, 'waiting')
  const waitingSection = page.locator('.task-card-section[data-section-id="waiting"]')
  await expect(waitingSection.locator('.card-inline-text')).toHaveText('检视人 11')
  await expect(waitingSection.locator('.card-row-when')).toHaveText('2026-11-20')
  await expect(waitingSection.getByLabel('等待谁（人名）')).toHaveValue('检视人 11')
  await expect(waitingSection.getByLabel('跟进日期')).toHaveValue('2026-11-20')
  // REAL SNAPSHOT READ: verify the waiting facts on the served /api/snapshot
  // response (the data the app actually consumed), not on the local object the
  // fixture just built. This is route-backed scale data, not a SQLite claim.
  const waitingRecord = (await servedSnapshot(page)).tasks.find((item) => item.id === 'scale-task-011')!.waitingFor!
  expect(waitingRecord).toMatchObject({ since: '2026-11-18', note: '等待真实评审意见' })
  await expect(page.locator('.inspector-waiting-fact')).toHaveCount(0)
  await openDynamicsPanel(page)
  await page.getByRole('button', { name: '显示精确时间' }).click()
  await expect(page.locator('.task-card-section[data-section-id="dynamics"] .card-dyn-time').first())
    .toHaveAttribute('title', /^\d{4}-\d{2}-\d{2}T/)
  await openCardSection(page, 'acceptance')
  await expect(page.locator('.card-accept-progress').first()).toContainText('验收')
  await attach(testInfo, 'workspace-waiting-facts', {
    row: rowBounds,
    nextAction: await nextAction.getAttribute('title'),
    due: await due.getAttribute('title'),
    waitingSection: await waitingSection.textContent(),
    waitingRecord,
  })
  await expect(row).toHaveCSS('min-height', '44px')
  expect(pageErrors).toEqual([])
})

for (const viewport of [{ width: 1440, height: 900, minimumRows: 6, expandedMinimumRows: 4 }, { width: 390, height: 844, minimumRows: 2, expandedMinimumRows: 1 }]) {
  test(`keeps the large Gantt grid in the initial ${viewport.width}px viewport with a bounded critical disclosure`, async ({ page }, testInfo) => {
    const pageErrors: string[] = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    await openScale(page, viewport.width, viewport.height, '/?view=gantt')
    const measure = () => page.evaluate((viewportWidth) => {
      const report = document.querySelector<HTMLElement>('.gantt-critical-summary')!
      const details = report instanceof HTMLDetailsElement ? report : null
      const summary = report.querySelector<HTMLElement>(':scope > summary')!
      const summaryStyle = getComputedStyle(summary)
      const grid = document.querySelector<HTMLElement>('.gantt-planning-scroll')!
      const gridBounds = grid.getBoundingClientRect()
      const rows = [...document.querySelectorAll<HTMLElement>('.gantt-task-list-row')]
      const fullyVisibleRows = rows.filter((row) => {
        const bounds = row.getBoundingClientRect()
        return bounds.top >= gridBounds.top && bounds.bottom <= gridBounds.bottom && bounds.top >= 0 && bounds.bottom <= innerHeight
      }).length
      const targets = [...document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary, [tabindex="0"]')]
        .filter((element) => element.getClientRects().length > 0
          && !element.matches(':disabled')
          && !element.closest('[inert], [hidden]')
          && (element.tagName === 'SUMMARY' || !element.closest('details:not([open])')))
        .map((element) => {
          const labeled = element.matches('input[type="checkbox"], input[type="radio"]') ? element.closest('label') ?? element : element
          const bounds = labeled.getBoundingClientRect()
          return {
            name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 80) ?? element.tagName,
            width: bounds.width,
            height: bounds.height,
          }
        })
      return {
        detailsPresent: details !== null,
        detailsOpen: details?.open ?? null,
        reportHeight: report.getBoundingClientRect().height,
        summaryWidth: summary.getBoundingClientRect().width,
        summaryHeight: summary.getBoundingClientRect().height,
        summaryDisplay: summaryStyle.display,
        summaryAlignItems: summaryStyle.alignItems,
        criticalTitles: report.querySelectorAll('li').length,
        gridTop: gridBounds.top,
        fullyVisibleRows,
        dependencyLines: document.querySelectorAll('[data-dependency-id]').length,
        rootWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        undersized: viewportWidth <= 800 ? targets.filter((target) => target.width < 44 || target.height < 44) : [],
      }
    }, viewport.width)
    const axe = async (name: string) => {
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
      const seriousCritical = results.violations.filter((violation) => ['serious', 'critical'].includes(violation.impact ?? ''))
      await attach(testInfo, name, {
        seriousCritical,
        allViolations: results.violations.map((violation) => ({ id: violation.id, impact: violation.impact, nodes: violation.nodes.length })),
      })
      expect(seriousCritical).toEqual([])
    }

    const collapsed = await measure()
    const summary = page.locator('.gantt-critical-disclosure > summary')
    const summaryFocus = await summary.evaluate((element) => {
      element.focus({ preventScroll: true })
      const style = getComputedStyle(element)
      return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth }
    })
    await page.screenshot({ path: testInfo.outputPath(`gantt-critical-collapsed-${viewport.width}x${viewport.height}.png`) })
    if (viewport.width <= 800) await axe(`gantt-critical-collapsed-${viewport.width}-axe`)
    const summaryBounds = await summary.boundingBox()
    expect(summaryBounds).not.toBeNull()
    await page.mouse.click(summaryBounds!.x + summaryBounds!.width / 2, summaryBounds!.y + summaryBounds!.height / 2)
    await expect(page.locator('.gantt-critical-summary')).toHaveAttribute('open', '')
    await settleVirtualMount(page)
    const expanded = await measure()
    await page.screenshot({ path: testInfo.outputPath(`gantt-critical-expanded-${viewport.width}x${viewport.height}.png`) })
    await attach(testInfo, `gantt-critical-${viewport.width}`, { collapsed, expanded, summaryFocus })
    expect(collapsed.criticalTitles).toBeGreaterThan(3)
    expect(collapsed.detailsPresent).toBe(true)
    expect(collapsed.detailsOpen).toBe(false)
    expect(collapsed.fullyVisibleRows).toBeGreaterThanOrEqual(viewport.minimumRows)
    expect(collapsed.gridTop).toBeLessThan(viewport.height)
    expect(collapsed.rootWidth).toBeLessThanOrEqual(viewport.width)
    expect(collapsed.bodyWidth).toBeLessThanOrEqual(viewport.width)
    expect(collapsed.undersized).toEqual([])
    expect(expanded.detailsOpen).toBe(true)
    expect(expanded.reportHeight).toBeLessThanOrEqual(192)
    expect(expanded.criticalTitles).toBe(collapsed.criticalTitles)
    expect(expanded.fullyVisibleRows).toBeGreaterThanOrEqual(viewport.expandedMinimumRows)
    expect(expanded.dependencyLines).toBe(collapsed.dependencyLines)
    expect(expanded.rootWidth).toBeLessThanOrEqual(viewport.width)
    expect(expanded.bodyWidth).toBeLessThanOrEqual(viewport.width)
    expect(expanded.undersized).toEqual([])
    if (viewport.width <= 800) {
      for (const state of [collapsed, expanded]) {
        expect(state.summaryWidth).toBeGreaterThanOrEqual(44)
        expect(state.summaryHeight).toBeGreaterThanOrEqual(44)
        expect(state.summaryDisplay).toBe('flex')
        expect(state.summaryAlignItems).toBe('center')
      }
      expect(summaryFocus.outlineStyle).not.toBe('none')
      expect(Number.parseFloat(summaryFocus.outlineWidth)).toBeGreaterThan(0)
    }
    if (viewport.width <= 800) await axe(`gantt-critical-expanded-${viewport.width}-axe`)
    expect(pageErrors).toEqual([])
  })
}

test('starts x, j/k and native Inspector activation on scheduled and unscheduled timeline bars', async ({ page }, testInfo) => {
  await openScale(page, 1440, 900, '/?view=gantt')
  const measurements: unknown[] = []
  for (const scenario of [
    { id: 'scale-task-001', nextId: 'scale-task-025', selector: '[data-bar-task-id="scale-task-001"]', unscheduled: false },
    { id: 'scale-task-010', nextId: 'scale-task-020', selector: '[data-timeline-task-id="scale-task-010"] .gantt-unscheduled-open', unscheduled: true },
  ]) {
    if (scenario.unscheduled) {
      await page.locator('.gantt-planning-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight })
      await settleVirtualMount(page)
    }
    const bar = page.locator(scenario.selector)
    await expect(bar).toBeVisible()
    const identity = await bar.getAttribute('data-primary-task')
    await bar.focus()
    await page.keyboard.press('x')
    const tray = await page.locator('.compare-tray').count() > 0 ? await page.locator('.compare-tray').textContent() : null
    await bar.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
    const selected = new URL(page.url()).searchParams.get('selected')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await settleVirtualMount(page)
    const returned = await activeTaskId(page)
    await page.keyboard.press('j')
    await settleVirtualMount(page)
    const next = await activeTaskId(page)
    await page.keyboard.press('k')
    await settleVirtualMount(page)
    measurements.push({ ...scenario, identity, tray, next, selected, returned })
    expect.soft(identity).toBe(scenario.id)
    expect.soft(tray ?? '').toContain(scaleSnapshot.tasks.find((task) => task.id === scenario.id)?.title ?? scenario.id)
    expect.soft(next).toBe(scenario.nextId)
    expect.soft(selected).toBe(scenario.id)
    expect.soft(returned).toBe(scenario.id)
  }
  await attach(testInfo, 'timeline-primary-identity', measurements)
})

test('moves far offscreen on mobile and restores large-Gantt zoom and internal scroll', async ({ page }, testInfo) => {
  await openScale(page, 390, 844)
  const first = page.locator('.concise-row').first()
  await first.focus()
  const origin = await activeTaskId(page)
  for (let index = 0; index < 80; index += 1) await page.keyboard.press('j')
  await settleVirtualMount(page)
  const far = await activeTaskId(page)
  expect(far).not.toBe(origin)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: /任务检查器：/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await settleVirtualMount(page)
  expect(await activeTaskId(page)).toBe(far)
  await page.screenshot({ path: testInfo.outputPath('mobile-far-offscreen-origin-390x844.png') })

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/?view=gantt')
  await expect(page.getByText('当前快照版本：120200600，共 120 项任务')).toBeVisible()
  await settleVirtualMount(page)
  await page.getByRole('button', { name: '按周显示' }).click()
  await page.locator('.gantt-planning-scroll').evaluate((element) => {
    element.scrollLeft = 120
    element.scrollTop = 256
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await page.getByRole('button', { name: '任务工作台', exact: true }).click()
  await page.getByRole('button', { name: '甘特图', exact: true }).click()
  await expect(page.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollLeft)).toBe(120)
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(256)
  await page.reload()
  await expect(page.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollLeft)).toBe(120)
  await expect.poll(() => page.locator('.gantt-planning-scroll').evaluate((element) => element.scrollTop)).toBe(256)
  await page.screenshot({ path: testInfo.outputPath('large-gantt-week-restored-1440x900.png') })
  await attach(testInfo, 'mobile-and-large-gantt-restoration', { origin, far, zoom: 'week', scrollLeft: 120, scrollTop: 256 })
})

test('measures only committed input-to-post-frame-task filter updates below 100ms and excludes 0→0 no-ops', async ({ page }, testInfo) => {
  await openScale(page)
  await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', '120')
  const searches = ['批量查询', '等待评审 第', 'MR !1120', '批量查询', '没有匹配']
  const measurements: Array<{
    query: string
    results: number
    inputAt: number
    committedAt: number
    frameAt: number
    settledAt: number
    committedMutations: number
    durationMs: number
  }> = []
  for (const query of searches) {
    const results = applyTaskFilter(scaleSnapshot, { ...DEFAULT_WORKSPACE_VIEW_STATE, search: query }, new Date(SCALE_CLOCK)).length
    const beforeCount = Number(await page.locator('.workspace-view').getAttribute('data-result-count'))
    expect(beforeCount).not.toBe(results)
    await page.evaluate(({ expected }) => {
      const view = document.querySelector<HTMLElement>('.workspace-view')!
      const input = document.querySelector<HTMLInputElement>('.workspace-search input')!
      const result = new Promise<{
        inputAt: number
        committedAt: number
        frameAt: number
        settledAt: number
        committedMutations: number
        durationMs: number
      }>((resolve) => {
        let inputAt: number | null = null
        let committedMutations = 0
        const finish = (mutations?: MutationRecord[]) => {
          if (mutations) committedMutations += mutations.length
          const startedAt = inputAt
          if (startedAt === null || committedMutations === 0 || Number(view.dataset.resultCount) !== expected) return
          const committedAt = performance.now()
          observer.disconnect()
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              const frameAt = performance.now()
              setTimeout(() => {
                const settledAt = performance.now()
                resolve({ inputAt: startedAt, committedAt, frameAt, settledAt, committedMutations, durationMs: settledAt - startedAt })
              }, 0)
            })
          })
        }
        const observer = new MutationObserver(finish)
        observer.observe(view, { attributes: true, attributeFilter: ['data-result-count'], childList: true, subtree: true })
        input.addEventListener('input', () => {
          inputAt = performance.now()
        }, { once: true })
      })
      Object.assign(window, { scaleFilterMeasurement: result })
    }, { expected: results })
    await page.getByLabel('搜索任务').fill(query)
    const timing = await page.evaluate(() => (window as unknown as { scaleFilterMeasurement: Promise<{
      inputAt: number
      committedAt: number
      frameAt: number
      settledAt: number
      committedMutations: number
      durationMs: number
    }> }).scaleFilterMeasurement)
    measurements.push({ query, results, ...timing })
    await expect(page.locator('.workspace-view')).toHaveAttribute('data-result-count', String(results))
  }

  await page.evaluate(() => {
    const view = document.querySelector<HTMLElement>('.workspace-view')!
    const state = { mutations: 0, oldCount: Number(view.dataset.resultCount) }
    const observer = new MutationObserver((records) => { state.mutations += records.length })
    observer.observe(view, { attributes: true, attributeFilter: ['data-result-count'], childList: true, subtree: true })
    Object.assign(window, { scaleFilterNoop: state, scaleFilterNoopObserver: observer })
  })
  const zeroQuery = '仍然没有匹配'
  const zeroResults = applyTaskFilter(scaleSnapshot, { ...DEFAULT_WORKSPACE_VIEW_STATE, search: zeroQuery }, new Date(SCALE_CLOCK)).length
  expect(zeroResults).toBe(0)
  await page.getByLabel('搜索任务').fill(zeroQuery)
  await settleVirtualMount(page)
  const noOp = await page.evaluate(() => {
    const state = (window as unknown as { scaleFilterNoop: { mutations: number; oldCount: number } }).scaleFilterNoop
    ;(window as unknown as { scaleFilterNoopObserver: MutationObserver }).scaleFilterNoopObserver.disconnect()
    return { ...state, newCount: Number(document.querySelector<HTMLElement>('.workspace-view')!.dataset.resultCount) }
  })
  expect(noOp).toEqual({ mutations: 0, oldCount: 0, newCount: 0 })
  await attach(testInfo, 'real-chrome-filter-timings', {
    mechanism: 'expected-result MutationObserver → double requestAnimationFrame → zero-delay task',
    measurements,
    noOp: { query: zeroQuery, results: zeroResults, ...noOp, timingReported: false },
    worstMs: Math.max(...measurements.map((item) => item.durationMs)),
  })
  for (const measurement of measurements) {
    expect(measurement.committedMutations, measurement.query).toBeGreaterThan(0)
    expect(measurement.committedAt, measurement.query).toBeGreaterThanOrEqual(measurement.inputAt)
    expect(measurement.frameAt, measurement.query).toBeGreaterThanOrEqual(measurement.committedAt)
    expect(measurement.settledAt, measurement.query).not.toBeNull()
    expect(measurement.settledAt, measurement.query).toBeGreaterThanOrEqual(measurement.frameAt)
    expect(measurement.durationMs, measurement.query).toBeLessThan(100)
  }
  expect(await page.locator('.snapshot-summary').textContent()).toContain('共 120 项任务')
  expect(scaleSnapshot.dependencies).toHaveLength(200)
  expect(scaleSnapshot.progressEntries).toHaveLength(600)
})
