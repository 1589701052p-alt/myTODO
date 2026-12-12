import { expect, test, type APIRequestContext, type Page, type TestInfo } from '@playwright/test'
import type { ChangeSet, Operation } from '../src/shared/commands'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import type { CommandResponse } from '../src/web/api'
import { getAvailability } from '../src/shared/availability'
import { summarizeTaskProgress } from '../src/shared/progress-summary'
import { formatAvailabilityReasons } from '../src/web/view-models/task-display'
import { chooseCreateTemplate, e2eDatabasePath, openCardAction, openCardMenu, openCardSection, openDynamicsPanel } from './fixtures'
import { resetE2EDatabase } from './reset-database'

const parentTitle = '开发者并行工作台：鉴权、批量查询与发布验收的真实交付目标'
const mr1Title = 'MR !901：批量查询接口与鉴权链路实现'
const mr2Title = 'MR !902：权限检视与发布前确认'
const mr3Title = 'MR !903：受保护接口联调与超长标题场景验证——跨仓库鉴权、审计、灰度及回滚证据必须保持可读'

async function snapshot(request: APIRequestContext): Promise<WorkspaceSnapshot> {
  const response = await request.get('/api/snapshot')
  expect(response.ok()).toBe(true)
  return await response.json() as WorkspaceSnapshot
}

async function changesets(request: APIRequestContext): Promise<ChangeSet[]> {
  const response = await request.get('/api/changesets')
  expect(response.ok()).toBe(true)
  return await response.json() as ChangeSet[]
}

async function command(
  request: APIRequestContext,
  operations: Operation[],
  reason: string,
): Promise<CommandResponse> {
  const current = await snapshot(request)
  const response = await request.post('/api/commands', {
    data: { expectedRevision: current.revision, reason, operations },
  })
  expect(response.ok(), `${reason}: ${await response.text()}`).toBe(true)
  return await response.json() as CommandResponse
}

function taskByTitle(current: WorkspaceSnapshot, title: string): Task {
  const task = current.tasks.find((candidate) => candidate.title === title)
  if (!task) throw new Error(`Missing real SQLite task: ${title}`)
  return task
}

async function createThroughUi(page: Page, input: {
  title: string
  nextAction: string
  plannedStart: string
  plannedEnd: string
}): Promise<void> {
  await page.getByRole('button', { name: '新建任务', exact: true }).click()
  await chooseCreateTemplate(page, '开发流程')
  const dialog = page.getByRole('dialog', { name: '新建开发任务' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('要做什么？').fill(input.title)
  await dialog.getByLabel('补充说明（可选）').fill('由真实系统 Chrome 创建并通过 HTTP CommandService 持久化。')
  const saved = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await dialog.getByRole('button', { name: '创建并查看', exact: true }).click()
  const response = await saved
  expect(response.ok(), await response.text()).toBe(true)
  await expect(dialog).toHaveCount(0)

  await page.getByRole('button', { name: '查看任务', exact: true }).click()
  await openCardAction(page, '打开完整编辑器')
  await page.getByLabel('补充说明（可选）').fill('真实任务、依赖、证据、历史和撤销在刷新后保持一致。')
  await page.getByRole('textbox', { name: '下一行动', exact: true }).fill(input.nextAction)
  await page.getByLabel('计划开始', { exact: true }).fill(input.plannedStart)
  await page.getByLabel('计划结束', { exact: true }).fill(input.plannedEnd)
  const edited = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await page.getByRole('button', { name: '保存修改', exact: true }).click()
  expect((await edited).ok()).toBe(true)
  await expect(page.locator('.inspector-action-form')).toHaveCount(0)
  await page.getByRole('button', { name: '关闭任务检查器', exact: true }).click()
}

async function submitActiveForm(page: Page, buttonName: string): Promise<CommandResponse> {
  const submitted = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await page.getByRole('button', { name: buttonName, exact: true }).click()
  const response = await submitted
  expect(response.ok(), await response.text()).toBe(true)
  const body = await response.json() as CommandResponse
  return body
}

async function reportStage(page: Page, taskId: string, stageId: string, summary: string): Promise<void> {
  await page.goto(`/?selected=${taskId}&inspector=1&action=progress`)
  await expect(page.getByLabel('汇报说明')).toBeVisible()
  await page.getByLabel('汇报所达阶段').selectOption(stageId)
  await page.getByLabel('汇报说明').fill(summary)
  await submitActiveForm(page, '提交人工汇报')
  await expect(page.getByText('人工汇报已提交，任务数据将按最新快照更新。')).toBeVisible()
  await page.getByRole('button', { name: '取消操作', exact: true }).click()
  await expect(page.locator('.inspector-action-form')).toHaveCount(0)
}

async function toggleRealCheckbox(page: Page, editorLabel: string): Promise<void> {
  await openCardAction(page, '打开完整编辑器')
  const checkbox = page.getByRole('checkbox', { name: editorLabel, exact: true })
  await checkbox.check()
  await submitActiveForm(page, '保存修改')
}

async function capture(page: Page, testInfo: TestInfo, name: string, fullPage = true): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(name), fullPage })
}

function collectErrors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
  const errors = { pageErrors: [] as string[], consoleErrors: [] as string[] }
  page.on('pageerror', (error) => errors.pageErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.consoleErrors.push(`${message.text()} @ ${message.location().url}`)
  })
  return errors
}

async function tabUntil(page: Page, selector: string, maximum = 40): Promise<void> {
  for (let index = 0; index < maximum; index += 1) {
    if (await page.locator(selector).evaluate((element) => element === document.activeElement).catch(() => false)) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`Keyboard focus did not reach ${selector} within ${maximum} Tab stops`)
}

type ConvergedView = 'workspace' | 'gantt' | 'history'

interface RealSceneMeasurement {
  view: string
  selected: string | null
  search: string
  compare: string[]
  window: { top: number; left: number }
  document: { height: number; viewportHeight: number }
  scrollers: Record<string, { top: number; left: number }>
}

async function measureRealScene(page: Page): Promise<RealSceneMeasurement> {
  return page.evaluate(() => {
    const url = new URL(window.location.href)
    return {
      view: url.searchParams.get('view') ?? 'workspace',
      selected: url.searchParams.get('selected'),
      search: url.searchParams.get('q') ?? '',
      compare: url.searchParams.getAll('compare'),
      window: { top: window.scrollY, left: window.scrollX },
      document: { height: document.documentElement.scrollHeight, viewportHeight: window.innerHeight },
      scrollers: Object.fromEntries(Array.from(document.querySelectorAll<HTMLElement>('[data-workspace-scroller]')).map((element) => [
        element.dataset.workspaceScroller!,
        { top: element.scrollTop, left: element.scrollLeft },
      ])),
    }
  })
}

async function expectRealContextIdentity(page: Page, view: ConvergedView): Promise<RealSceneMeasurement> {
  await expect.poll(async () => (await measureRealScene(page)).view).toBe(view)
  const scene = await measureRealScene(page)
  expect(scene.selected).toBeNull()
  expect(scene.search).toBe('MR !91')
  expect(scene.compare).toEqual(['keyboard-mr-1', 'keyboard-mr-2', 'keyboard-mr-3'])
  return scene
}

async function shiftTabUntil(page: Page, selector: string, maximum = 40): Promise<void> {
  for (let index = 0; index < maximum; index += 1) {
    if (await page.locator(selector).evaluate((element) => element === document.activeElement).catch(() => false)) return
    await page.keyboard.press('Shift+Tab')
  }
  throw new Error(`Keyboard focus did not reach ${selector} within ${maximum} Shift+Tab stops`)
}

async function settleRealScroll(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    let frames = 0
    let stableFrames = 0
    let previous = ''
    const next = () => {
      frames += 1
      const current = JSON.stringify({
        top: window.scrollY,
        left: window.scrollX,
        scrollers: Array.from(document.querySelectorAll<HTMLElement>('[data-workspace-scroller]')).map((element) => [
          element.dataset.workspaceScroller, element.scrollTop, element.scrollLeft,
        ]),
      })
      stableFrames = current === previous ? stableFrames + 1 : 0
      previous = current
      if (stableFrames >= 12) resolve()
      else if (frames >= 240) reject(new Error('Real keyboard scrolling did not settle'))
      else window.requestAnimationFrame(next)
    }
    window.requestAnimationFrame(next)
  }))
}

async function scrollWindowWithKeyboard(page: Page): Promise<void> {
  await page.keyboard.press('/')
  await shiftTabUntil(page, '.app-header .refresh-button')
  const initial = await page.evaluate(() => window.scrollY)
  let previous = initial
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await page.keyboard.press('PageDown')
    await settleRealScroll(page)
    const current = await page.evaluate(() => window.scrollY)
    if (current === previous) break
    previous = current
  }
  expect(previous).toBeGreaterThan(0)
}

async function scrollInternalWithKeyboard(page: Page, selector: string): Promise<void> {
  await tabUntil(page, selector, 80)
  const before = await page.locator(selector).evaluate((element) => element.scrollLeft)
  for (let attempt = 0; attempt < 8 && await page.locator(selector).evaluate((element) => element.scrollLeft) === before; attempt += 1) {
    await page.keyboard.press('ArrowRight')
  }
  await expect.poll(() => page.locator(selector).evaluate((element) => element.scrollLeft)).toBeGreaterThan(before)
}

async function expectRealSceneRestored(page: Page, expected: RealSceneMeasurement): Promise<RealSceneMeasurement> {
  const view = expected.view as ConvergedView
  await expectRealContextIdentity(page, view)
  await expect.poll(async () => (await measureRealScene(page)).window).toEqual(expected.window)
  for (const [name, offset] of Object.entries(expected.scrollers)) {
    if (offset.top === 0 && offset.left === 0) continue
    await expect.poll(async () => (await measureRealScene(page)).scrollers[name]).toEqual(offset)
  }
  return measureRealScene(page)
}

test.describe('real SQLite browser acceptance', () => {
  test.use({ timezoneId: 'UTC', actionTimeout: 10_000 })
  test.setTimeout(300_000)

  test.beforeEach(() => {
    resetE2EDatabase({ WORKBENCH_E2E: '1', WORKBENCH_DB_PATH: e2eDatabasePath })
  })

  test('creates, edits, proves evidence, waits, unblocks, completes and undoes through the built app and real API', async ({ page, request }, testInfo) => {
    const errors = collectErrors(page)
    await page.clock.install({ time: new Date('2026-11-20T12:00:00.000Z') })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.getByRole('status', { name: '工作区为空' })).toBeVisible()
    await capture(page, testInfo, '00-real-empty-1440x900.png')

    for (const input of [
      { title: parentTitle, nextAction: '推进三个真实 MR 的交付闭环', plannedStart: '2026-11-19', plannedEnd: '2026-11-30' },
      { title: mr1Title, nextAction: '补充批量查询与权限回归证据', plannedStart: '2026-11-19', plannedEnd: '2026-11-24' },
      { title: mr2Title, nextAction: '等待王检视确认第二轮意见', plannedStart: '2026-11-20', plannedEnd: '2026-11-25' },
      { title: mr3Title, nextAction: '前置 MR 完成后执行受保护接口联调', plannedStart: '2026-11-19', plannedEnd: '2026-11-28' },
    ]) {
      await createThroughUi(page, input)
    }

    let current = await snapshot(request)
    expect(current.revision).toBe(8)
    const parent = taskByTitle(current, parentTitle)
    const mr1 = taskByTitle(current, mr1Title)
    const mr2 = taskByTitle(current, mr2Title)
    const mr3 = taskByTitle(current, mr3Title)
    const ids = { parent: parent.id, mr1: mr1.id, mr2: mr2.id, mr3: mr3.id }
    const linked = await command(request, [
      { type: 'task.move', taskId: mr1.id, parentId: parent.id, order: 0 },
      { type: 'task.move', taskId: mr2.id, parentId: parent.id, order: 1 },
      { type: 'task.move', taskId: mr3.id, parentId: parent.id, order: 2 },
      { type: 'task.stage.change', taskId: parent.id, stageId: 'implement', source: 'human-report', summary: '目标进入真实实现阶段' },
      { type: 'task.update', taskId: mr1.id, patch: { externalRefs: [{ kind: 'merge-request', label: 'MR !901：批量查询与鉴权', externalId: '!901', url: 'https://example.test/mr/901' }] } },
      { type: 'task.update', taskId: mr2.id, patch: { externalRefs: [{ kind: 'merge-request', label: 'MR !902：权限检视', externalId: '!902', url: 'https://example.test/mr/902' }] } },
      { type: 'task.update', taskId: mr3.id, patch: { externalRefs: [{ kind: 'repository', label: 'REPO-PROTECTED-903：受保护接口', externalId: 'REPO-PROTECTED-903' }] } },
    ], '建立真实层级和 MR 外部事实')
    expect(linked.result.changedTaskIds).toHaveLength(4)
    await command(request, [
      { type: 'dependency.add', predecessorId: mr2.id, successorId: mr3.id, source: 'human-report' },
      { type: 'dependency.add', predecessorId: mr1.id, successorId: mr3.id, source: 'ai-suggested' },
      { type: 'task.stage.change', taskId: mr3.id, stageId: 'acceptance', source: 'human-report', summary: '子项已进入所有者验收，父项仍在实现' },
    ], '建立已确认与建议依赖及父子阶段真相')
    const dependencySnapshot = await snapshot(request)
    const confirmedDependency = dependencySnapshot.dependencies.find((dependency) =>
      dependency.predecessorId === mr2.id && dependency.successorId === mr3.id && dependency.source === 'human-report')
    const suggestedDependency = dependencySnapshot.dependencies.find((dependency) =>
      dependency.predecessorId === mr1.id && dependency.successorId === mr3.id && dependency.source === 'ai-suggested')
    expect(confirmedDependency).toBeDefined()
    expect(suggestedDependency).toBeDefined()
    const initiallyBlocked = getAvailability(dependencySnapshot, mr3.id)
    expect(initiallyBlocked.status).toBe('blocked')
    expect(initiallyBlocked.blockingDependencyIds).toEqual([confirmedDependency!.id])
    expect(initiallyBlocked.blockingDependencyIds).not.toContain(suggestedDependency!.id)

    await reportStage(page, mr1.id, 'implement', '真实阶段推进至实现')
    expect(taskByTitle(await snapshot(request), mr1Title).stageId).toBe('implement')

    await page.goto(`/?selected=${mr2.id}&inspector=1&action=waiting`)
    await page.getByLabel('等待对象', { exact: true }).fill('王检视')
    await page.getByLabel('等待开始', { exact: true }).fill('2026-11-19')
    await page.getByLabel('下次跟进', { exact: true }).fill('2026-11-21')
    await page.getByLabel('等待说明', { exact: true }).fill('等待第二轮权限意见；2026-11-21 必须跟进')
    await submitActiveForm(page, '保存等待设置')
    expect(taskByTitle(await snapshot(request), mr2Title).waitingFor).toEqual({
      person: '王检视', since: '2026-11-19', nextFollowUp: '2026-11-21', note: '等待第二轮权限意见；2026-11-21 必须跟进',
    })

    await page.goto('/')
    const mr1Row = page.locator(`.concise-row[data-task-id="${mr1.id}"]`)
    const mr2Row = page.locator(`.concise-row[data-task-id="${mr2.id}"]`)
    const mr3Row = page.locator(`.concise-row[data-task-id="${mr3.id}"]`)
    // MIGRATED CHECK: mr2 is at a non-acceptance stage (development/clarify),
    // so the confirmed dependency legitimately keeps mr3 blocked here; the
    // handoff assertion below pins the new semantics at the actual acceptance stage.
    await expect(mr1Row).toContainText('状态：可推进')
    await expect(mr2Row).toContainText('状态：等待中')
    await expect(mr3Row).toContainText('状态：阻塞')
    await page.locator('.concise-chip').filter({ hasText: '等待' }).click()
    await expect(mr2Row).toBeVisible()
    await page.locator('.concise-chip').filter({ hasText: '需要处理' }).click()
    await expect(mr3Row).toBeVisible()
    await page.locator('.concise-chip').filter({ hasText: '全部' }).click()
    await capture(page, testInfo, '01-real-workspace-ready-waiting-blocked-1440x900.png')

    await page.goto(`/?selected=${mr2.id}&inspector=1`)
    await openCardMenu(page)
    // MIGRATED: waiting facts live in the always-inline 等待与阻塞 section.
    await openCardSection(page, 'waiting')
    const waitingSection = page.locator('.task-card-section[data-section-id="waiting"]')
    await expect(waitingSection).toContainText('王检视')
    await expect(waitingSection.locator('.card-row-when')).toHaveText('2026-11-21')
    expect(taskByTitle(await snapshot(request), mr2Title).waitingFor).toMatchObject({ nextFollowUp: '2026-11-21' })
    await page.goto(`/?selected=${parent.id}&inspector=1`)
    await openCardMenu(page)
    // MIGRATED: child progress is the exact summarizeTaskProgress data the old panel printed.
    expect(summarizeTaskProgress(await snapshot(request), parent.id)).toMatchObject({
      done: 0, total: 3, ready: 1, waiting: 1, blocked: 1,
    })
    await capture(page, testInfo, '02-real-parent-child-progress-1440x900.png')

    await page.goto('/')
    await expect(page.getByRole('region', { name: '工作台依赖图' })).toBeVisible()
    await expect(page.getByRole('region', { name: '工作台清单' })).toBeVisible()
    await expect(mr3Row).toHaveCount(1)
    await expect(page.locator(`[data-graph-target="${parent.id}"]`)).toHaveCount(1)
    await expect(page.locator(`[data-graph-target="${mr3.id}"]`)).toHaveCount(1)
    await capture(page, testInfo, '03-real-workspace-graph-parent-child-1440x900.png')

    await page.goto(`/?selected=${mr3.id}`)
    await expect(page.locator(`[data-graph-target="${mr3.id}"]`)).toHaveClass(/is-selected/)
    await expect(page.locator(`.concise-row[data-task-id="${mr3.id}"]`)).toHaveClass(/is-selected/)
    await expect(page.locator('.dependency-graph-blockers')).toContainText(mr2Title)
    await expect(page.locator('.dependency-graph-blockers')).not.toContainText(mr1Title)
    await capture(page, testInfo, '04-real-workspace-blocker-trace-1440x900.png')

    await page.goto('/?view=gantt')
    await expect(page.locator('.gantt-view')).toBeVisible()
    expect(await page.locator('.gantt-bar[data-bar-task-id]').count()).toBe(4)
    expect(await page.locator('.gantt-axis-label, .gantt-axis-tick text').count()).toBeGreaterThan(0)
    await capture(page, testInfo, '05-real-gantt-1440x900.png')

    await page.goto(`/?selected=${mr1.id}&inspector=1&action=details`)
    await page.getByRole('textbox', { name: '下一行动', exact: true }).fill('用严格 UTC 证据完成鉴权回归，再进入检视与返工闭环')
    await page.getByLabel('剩余分钟', { exact: true }).fill('90')
    await page.getByRole('button', { name: '添加完成条件', exact: true }).click()
    await page.getByLabel('完成条件 1', { exact: true }).fill('接口鉴权与批量查询回归通过')
    await page.getByRole('button', { name: '添加清单项', exact: true }).click()
    await page.getByRole('textbox', { name: '清单项 1', exact: true }).fill('完成真实浏览器验收并核对 SQLite 历史')
    const editResponse = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
    await page.getByRole('textbox', { name: '下一行动', exact: true }).focus()
    await page.keyboard.press('Control+s')
    expect((await editResponse).ok()).toBe(true)
    await expect(page.locator('.inspector-action-form')).toHaveCount(0)

    await openCardAction(page, '记进展（外部来源）')
    await page.getByLabel('进展说明').fill('鉴权与批量查询回归全部通过，严格 UTC 证据可追溯')
    await page.getByLabel('进展来源').fill('CI 构建 #901（UTC 严格证据）')
    await page.getByLabel('来源类型').selectOption('ci')
    await page.getByLabel('外部链接').fill('https://example.test/ci/901')
    await page.getByLabel('外部编号').fill('901')
    await page.getByLabel('进展记录时间').fill('2026-11-19T09:30')
    await page.getByLabel('进展所达阶段').selectOption('implement')
    const evidenceResponse = await submitActiveForm(page, '提交进展记录')
    await expect(page.getByText('进展记录已提交，来源与时间已保存。')).toBeVisible()
    await page.getByRole('button', { name: '取消操作', exact: true }).click()
    await expect(page.locator('.inspector-action-form')).toHaveCount(0)
    await openDynamicsPanel(page)
    await page.getByRole('button', { name: '显示精确时间' }).click()
    const strictEvidence = evidenceResponse.snapshot.progressEntries.find((entry) => entry.summary === '鉴权与批量查询回归全部通过，严格 UTC 证据可追溯')
    expect(strictEvidence).toMatchObject({
      taskId: mr1.id, kind: 'external-evidence', observedAt: '2026-11-19T09:30:00.000Z', conflict: false,
      externalRef: { kind: 'ci', label: 'CI 构建 #901（UTC 严格证据）', externalId: '901', url: 'https://example.test/ci/901' },
    })
    const dynamics = page.locator('.task-card-section[data-section-id="dynamics"]')
    await expect(dynamics).toContainText('CI 构建 #901（UTC 严格证据）')
    await expect(dynamics).toContainText('2026-11-19T09:30:00.000Z')
    await dynamics.scrollIntoViewIfNeeded()
    await capture(page, testInfo, '06-real-inspector-strict-evidence-1440x900.png')

    const progressCountBeforeInvalid = (await snapshot(request)).progressEntries.length
    await openCardAction(page, '记进展（外部来源）')
    await page.getByLabel('进展说明').fill('无效观察时间必须被拒绝')
    await page.getByLabel('进展来源').fill('CI 无效时间')
    await page.getByLabel('进展记录时间').fill('')
    await page.getByRole('button', { name: '提交进展记录', exact: true }).click()
    await expect(page.getByRole('alert')).toHaveText('进展记录时间无效，请填写有效时间。')
    expect((await snapshot(request)).progressEntries).toHaveLength(progressCountBeforeInvalid)
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: '取消操作', exact: true }).click()
    await expect(dynamics).toContainText('CI 构建 #901（UTC 严格证据）')
    await expect(dynamics).not.toContainText('CI 无效时间')

    await page.reload()
    await openDynamicsPanel(page)
    await expect(page.locator('.task-card-section[data-section-id="dynamics"]')).toContainText('CI 构建 #901（UTC 严格证据）')
    await page.goto('/')
    await expect(page.locator(`.concise-row[data-task-id="${mr1.id}"] .concise-next-action`))
      .toContainText('用严格 UTC 证据完成鉴权回归，再进入检视与返工闭环')
    await page.goto(`/?selected=${mr1.id}&inspector=1`)
    await openDynamicsPanel(page)
    await expect(page.locator('.task-card-section[data-section-id="dynamics"]')).toContainText('CI 构建 #901（UTC 严格证据）')
    await page.goto(`/?selected=${parent.id}&inspector=1`)
    await openCardMenu(page)
    // MIGRATED: child progress is checked as the same API-level data, not a ⋯ panel.
    const evidenceSnapshot = await snapshot(request)
    expect(summarizeTaskProgress(evidenceSnapshot, parent.id)).toMatchObject({
      done: 0, total: 3, ready: 1, waiting: 1, blocked: 1,
    })
    const persistedEvidence = evidenceSnapshot.progressEntries.find((entry) => entry.id === strictEvidence?.id)
    expect(persistedEvidence).toEqual(strictEvidence)

    for (const [stage, summary] of [
      ['build', '开发完成并通过基础编译验证'],
      ['self-review', '所有者完成自查与代码复查'],
      ['review', '提交他人检视并记录真实意见'],
      ['rework', '按检视意见返工，阶段真实回退'],
      ['review', '返工完成，重新提交他人检视'],
      ['merge', '检视通过并合入主分支'],
    ] as const) {
      await reportStage(page, mr1.id, stage, summary)
      expect(taskByTitle(await snapshot(request), mr1Title).stageId).toBe(stage)
    }

    await page.goto(`/?selected=${mr1.id}&inspector=1&action=evidence`)
    await page.getByLabel('进展说明').fill('合入后验证环境通过受保护接口与权限回归')
    await page.getByLabel('进展来源').fill('CI 合入后验证 #901-V')
    await page.getByLabel('进展记录时间').fill('2026-11-19T10:15')
    await page.getByLabel('进展所达阶段').selectOption('verify')
    await page.getByLabel('按进展更新任务阶段').check()
    await submitActiveForm(page, '提交进展记录')
    expect(taskByTitle(await snapshot(request), mr1Title).stageId).toBe('verify')
    await reportStage(page, mr1.id, 'acceptance', '合入后验证完成，提交所有者最终验收')

    await page.goto(`/?selected=${mr2.id}&inspector=1&action=details`)
    await page.getByRole('button', { name: '添加完成条件', exact: true }).click()
    await page.getByLabel('完成条件 1', { exact: true }).fill('第二轮权限意见已确认')
    await submitActiveForm(page, '保存修改')
    await reportStage(page, mr2.id, 'acceptance', '权限检视收尾，等待记录保留并由所有者验收')
    // MIGRATED (equal-or-stronger): 待验收 now hands off to mr3 BEFORE the owner
    // completes mr2. Pin the handoff here; completion below must keep it ready.
    const acceptanceHandoff = await snapshot(request)
    expect(taskByTitle(acceptanceHandoff, mr2Title)).toMatchObject({
      stageId: 'acceptance', lifecycle: 'active',
    })
    expect(getAvailability(acceptanceHandoff, mr3.id)).toMatchObject({
      status: 'ready', blockingDependencyIds: [],
    })
    await page.goto(`/?selected=${mr3.id}&inspector=1`)
    await openCardMenu(page)
    // MIGRATED: hero availability + getAvailability replace the ⋯ status line.
    await expect(page.locator('.task-card-status-pill')).toHaveAttribute('data-status', 'ready')
    await expect(page.locator('.task-card-status-pill')).toContainText('可推进')
    expect(getAvailability(await snapshot(request), mr3.id)).toMatchObject({ status: 'ready', blockingDependencyIds: [] })
    await expect(page.locator('.dependency-graph-blockers')).toHaveCount(0)
    await page.goto(`/?selected=${mr2.id}&inspector=1`)
    await toggleRealCheckbox(page, '条件 1 已满足')
    await openCardAction(page, '完成任务')
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await expect(page.getByText('任务已由所有者确认完成')).toBeVisible()
    await page.goto(`/?selected=${mr3.id}&inspector=1`)
    await openCardMenu(page)
    await expect(page.locator('.task-card-status-pill')).toContainText('可推进')
    expect(getAvailability(await snapshot(request), mr3.id)).toMatchObject({ status: 'ready', blockingDependencyIds: [] })
    await expect(page.locator('.dependency-graph-blockers')).toHaveCount(0)
    // MIGRATED: no availability reasons is an API-level assertion on the same formatter.
    expect(formatAvailabilityReasons(await snapshot(request), mr3.id)).toEqual([])
    const unblockedSnapshot = await snapshot(request)
    expect(taskByTitle(unblockedSnapshot, mr1Title).lifecycle).toBe('active')
    expect(taskByTitle(unblockedSnapshot, mr2Title).lifecycle).toBe('done')
    expect(getAvailability(unblockedSnapshot, mr3.id)).toMatchObject({ status: 'ready', blockingDependencyIds: [] })
    expect(unblockedSnapshot.dependencies.find((dependency) => dependency.id === suggestedDependency!.id)).toMatchObject({
      predecessorId: mr1.id, successorId: mr3.id, source: 'ai-suggested',
    })
    await capture(page, testInfo, '06b-real-confirmed-unblock-ai-active-1440x900.png')

    await page.goto(`/?selected=${mr1.id}&inspector=1`)
    await openCardAction(page, '完成任务')
    await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('必需完成条件尚未全部满足')
    expect(taskByTitle(await snapshot(request), mr1Title).lifecycle).toBe('active')
    await toggleRealCheckbox(page, '清单项 1 已完成')
    await toggleRealCheckbox(page, '条件 1 已满足')
    const completion = await submitActiveCompletion(page)
    const completed = taskByTitle(completion.snapshot, mr1Title)
    expect(completed).toMatchObject({ lifecycle: 'done', stageId: 'acceptance' })
    expect(completed.criteria[0]).toMatchObject({ required: true, satisfied: true })
    expect(completed.checklist[0]).toMatchObject({ done: true })

    await page.goto(`/?compare=${mr1.id}&compare=${mr2.id}&compare=${mr3.id}`)
    await page.getByRole('button', { name: '打开比较（3 项）', exact: true }).click()
    await expect(page.locator('#task-comparison')).toContainText(mr1Title)
    await expect(page.locator('#task-comparison')).toContainText(mr2Title)
    await expect(page.locator('#task-comparison')).toContainText(mr3Title)
    await expect(page.locator('[data-comparison-row="availability"]')).toContainText('已结束')
    await expect(page.locator('[data-comparison-row="availability"]')).toContainText('可推进')
    await capture(page, testInfo, '07-real-comparison-three-mrs-1440x900.png')
    await page.getByRole('button', { name: '关闭任务比较', exact: true }).click()

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await capture(page, testInfo, '08-real-workspace-mobile-390x844.png')
    for (const [view, name] of [
      ['gantt', '09-real-gantt-mobile-390x844.png'],
      ['history', '10-real-history-mobile-390x844.png'],
    ] as const) {
      await page.goto(`/?view=${view}`)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      await capture(page, testInfo, name)
    }
    await page.goto(`/?selected=${mr3.id}&inspector=1`)
    await expect(page.getByRole('dialog', { name: `任务检查器：${mr3Title}` })).toBeVisible()
    await openCardMenu(page)
    // MIGRATED: the ⋯ read-only relations copy is gone; the visible 关系 section owns it.
    await openCardSection(page, 'relations')
    const relations = page.locator('.task-card-section[data-section-id="relations"] .inspector-relations')
    await expect(relations).toContainText('AI 建议')
    await expect(relations).toContainText(mr1Title)
    await capture(page, testInfo, '11-real-inspector-mobile-390x844.png', false)
    await page.getByRole('button', { name: '关闭任务检查器', exact: true }).click()
    await page.goto(`/?compare=${mr1.id}&compare=${mr2.id}&compare=${mr3.id}`)
    await page.getByRole('button', { name: '打开比较（3 项）', exact: true }).click()
    await capture(page, testInfo, '13-real-comparison-mobile-390x844.png', false)
    await page.getByRole('button', { name: '关闭任务比较', exact: true }).click()

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/?selected=${mr1.id}&inspector=1`)
    await expect(page.locator('.task-card')).toBeVisible()
    await openCardMenu(page)
    await page.getByRole('button', { name: '查看完整修改历史', exact: true }).click()
    await expect(page.locator('.history-panel')).toBeVisible()
    await expect(page.locator('.history-panel')).toContainText('鉴权与批量查询回归全部通过，严格 UTC 证据可追溯')
    await expect(page.locator('.history-panel')).toContainText('CI 构建 #901（UTC 严格证据）')
    const history = await changesets(request)
    const completionChange = history.find((changeSet) => changeSet.id === completion.result.changeSetId)
    expect(completionChange?.reason).toBe('确认任务完成')
    const completionEntry = page.locator('.history-entry').filter({ hasText: '原因：确认任务完成' }).filter({ hasText: mr1Title }).first()
    await expect(completionEntry).toBeVisible()
    const undoResponse = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
    await completionEntry.getByRole('button', { name: '撤销此变更', exact: true }).click()
    expect((await undoResponse).ok()).toBe(true)
    await page.reload()
    const restored = taskByTitle(await snapshot(request), mr1Title)
    expect(restored).toMatchObject({ lifecycle: 'active', stageId: 'acceptance' })
    const afterUndoHistory = await changesets(request)
    expect(afterUndoHistory.at(-1)?.undoOf).toBe(completion.result.changeSetId)
    const persistedHistoryEvidence = afterUndoHistory.flatMap((changeSet) => changeSet.changes)
      .find((change) => change.entityType === 'progress-entry' && change.entityId === strictEvidence?.id)
    expect(persistedHistoryEvidence?.after).toEqual(strictEvidence)
    await page.goto(`/?selected=${mr1.id}&inspector=1`)
    await openCardMenu(page)
    // MIGRATED: 进行中 / 待验收 were the ⋯ status line; the task data + stage chip own them.
    expect(taskByTitle(await snapshot(request), mr1Title)).toMatchObject({ lifecycle: 'active', stageId: 'acceptance' })
    await expect(page.locator('.task-card-stage-chip')).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    await openDynamicsPanel(page)
    await expect(page.locator('.task-card-section[data-section-id="dynamics"]')).toContainText('严格 UTC 证据可追溯')
    await capture(page, testInfo, '14-real-history-restored-inspector-1440x900.png')

    const bodyText = await page.locator('body').textContent()
    expect(bodyText).not.toContain('Waiting for')
    expect(bodyText).not.toContain('Predecessor')
    for (const id of Object.values(ids)) expect(bodyText).not.toContain(id)
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
    await testInfo.attach('real-sqlite-final-evidence', {
      body: JSON.stringify({
        ids,
        confirmedDependency: { id: confirmedDependency!.id, predecessorTitle: mr2Title, successorTitle: mr3Title },
        suggestedDependency: { id: suggestedDependency!.id, predecessorTitle: mr1Title, successorTitle: mr3Title },
        initiallyBlocked,
        acceptanceHandoff: {
          mr2Stage: taskByTitle(acceptanceHandoff, mr2Title).stageId,
          mr2Lifecycle: taskByTitle(acceptanceHandoff, mr2Title).lifecycle,
          mr3Availability: getAvailability(acceptanceHandoff, mr3.id),
        },
        confirmedUnblock: {
          mr1Lifecycle: taskByTitle(unblockedSnapshot, mr1Title).lifecycle,
          mr2Lifecycle: taskByTitle(unblockedSnapshot, mr2Title).lifecycle,
          mr3Availability: getAvailability(unblockedSnapshot, mr3.id),
        },
        strictEvidence,
        restored,
        revision: (await snapshot(request)).revision,
        changeSetCount: afterUndoHistory.length,
      }, null, 2),
      contentType: 'application/json',
    })
  })

  test('keeps keyboard-only real saves, progress, comparison, views, deep links and back restoration truthful', async ({ page, request }, testInfo) => {
    const errors = collectErrors(page)
    await command(request, [
      { type: 'task.create', input: { id: 'keyboard-mr-1', title: 'MR !911：键盘批量查询', templateId: 'development', nextAction: '键盘原始行动', plannedStart: '2026-11-19', plannedEnd: '2026-12-22', externalRefs: [{ kind: 'merge-request', label: 'MR !911', externalId: '!911' }] } },
      { type: 'task.create', input: { id: 'keyboard-mr-2', title: 'MR !912：键盘权限检视', templateId: 'development', nextAction: '核对权限意见', plannedStart: '2026-11-20', plannedEnd: '2026-12-23', externalRefs: [{ kind: 'merge-request', label: 'MR !912', externalId: '!912' }] } },
      { type: 'task.create', input: { id: 'keyboard-mr-3', title: 'MR !913：键盘联调', templateId: 'development', nextAction: '联调受保护接口', plannedStart: '2026-11-19', plannedEnd: '2026-12-24', externalRefs: [{ kind: 'merge-request', label: 'MR !913', externalId: '!913' }] } },
    ], '真实键盘验收种子')
    for (let index = 0; index < 12; index += 1) {
      await command(request, [{
        type: 'task.update',
        taskId: `keyboard-mr-${index % 3 + 1}`,
        patch: { description: `真实历史视图滚动种子 ${index + 1}` },
      }], `真实历史视图滚动种子 ${index + 1}`)
    }
    const browserCommands: Operation[][] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/api/commands') && request.method() === 'POST') {
        browserCommands.push((request.postDataJSON() as { operations: Operation[] }).operations)
      }
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(page.locator('.concise-row')).toHaveCount(3)
    await page.keyboard.press('/')
    await expect(page.getByLabel('搜索任务')).toBeFocused()
    await page.keyboard.type('MR !911')
    await expect(page.locator('.concise-row')).toHaveCount(1)
    await page.keyboard.press('Tab')
    await page.keyboard.press('j')
    const origin = page.locator('.concise-row[data-task-id="keyboard-mr-1"]')
    await expect(origin).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('complementary', { name: /任务检查器：/ })).toBeVisible()
    // Cold keyboard open is the clean card: reveal ⋯ explicitly for the full editor.
    await openCardMenu(page)
    const edit = page.getByRole('button', { name: '打开完整编辑器', exact: true })
    if (await edit.getAttribute('aria-pressed') !== 'true') {
      await edit.focus()
      await page.keyboard.press('Enter')
    }
    await page.getByLabel('任务标题').focus()
    await expect(page.getByLabel('任务标题')).toBeFocused()
    for (let index = 0; index < 2; index += 1) await page.keyboard.press('Tab')
    const nextAction = page.getByRole('textbox', { name: '下一行动', exact: true })
    await expect(nextAction).toBeFocused()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('键盘真实 SQLite 保存后的下一行动')
    await page.keyboard.press('Control+s')
    await page.keyboard.press('Control+s')
    await expect(page.getByRole('button', { name: '卡片更多操作' })).toBeFocused()
    expect(browserCommands.filter((operations) => operations.some((operation) => operation.type === 'task.update'))).toHaveLength(1)
    expect(taskByTitle(await snapshot(request), 'MR !911：键盘批量查询').nextAction).toBe('键盘真实 SQLite 保存后的下一行动')

    // The action form closed ⋯; reopen it before tabbing to the advanced actions.
    await openCardMenu(page)
    await tabUntil(page, '.task-card-advanced-actions button[data-inspector-action="progress"]')
    await expect(page.getByRole('button', { name: '记录进展', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByLabel('汇报说明')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(page.getByLabel('汇报所达阶段')).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Tab')
    await page.keyboard.type('键盘提交真实实现进展')
    await page.keyboard.press('Control+s')
    await expect(page.getByText('人工汇报已提交，任务数据将按最新快照更新。')).toBeVisible()
    await tabUntil(page, '.inspector-action-form .secondary-button')
    await page.keyboard.press('Enter')
    // The action closed ⋯ when it opened; focus returns to the ⋯ toggle itself.
    await expect(page.getByRole('button', { name: '卡片更多操作' })).toBeFocused()
    expect(taskByTitle(await snapshot(request), 'MR !911：键盘批量查询').stageId).toBe('build')
    await page.keyboard.press('Escape')
    await expect(page.locator('.task-inspector')).toHaveCount(0)
    await expect(origin).toBeFocused()

    await page.keyboard.press('x')
    for (const [taskId, query] of [['keyboard-mr-2', 'MR !912'], ['keyboard-mr-3', 'MR !913']] as const) {
      await page.keyboard.press('/')
      await page.keyboard.press('Control+a')
      await page.keyboard.type(query)
      await expect(page.locator('.concise-row')).toHaveCount(1)
      await page.keyboard.press('Tab')
      await page.keyboard.press('j')
      await expect(page.locator(`.concise-row[data-task-id="${taskId}"]`)).toBeFocused()
      await page.keyboard.press('x')
    }
    expect(new URL(page.url()).searchParams.getAll('compare')).toEqual(['keyboard-mr-1', 'keyboard-mr-2', 'keyboard-mr-3'])
    await page.keyboard.press('/')
    await tabUntil(page, '.comparison-open')
    await page.keyboard.press('Enter')
    await expect(page.locator('#task-comparison')).toContainText('MR !911：键盘批量查询')
    await expect(page.locator('#task-comparison')).toContainText('MR !912：键盘权限检视')
    await expect(page.locator('#task-comparison')).toContainText('MR !913：键盘联调')
    await capture(page, testInfo, '15-real-keyboard-comparison-1440x900.png')
    await page.keyboard.press('Escape')
    await expect(page.locator('.comparison-open')).toBeFocused()
    await page.keyboard.press('/')
    await page.keyboard.press('Control+a')
    await page.keyboard.type('MR !91')
    await page.keyboard.press('Tab')
    await page.setViewportSize({ width: 900, height: 420 })
    const contextViews = [
      { key: '1', view: 'workspace', selector: '.workspace-view-layout' },
      { key: '2', view: 'gantt', selector: '.gantt-view' },
      { key: '3', view: 'history', selector: '.history-panel' },
    ] as const
    const established = {} as Record<ConvergedView, RealSceneMeasurement>
    for (const { key, view, selector } of contextViews) {
      await page.keyboard.press(key)
      await expect(page.locator(selector)).toBeVisible()
      await expectRealContextIdentity(page, view)
      if (view === 'gantt') await scrollInternalWithKeyboard(page, '.gantt-planning-scroll')
      await scrollWindowWithKeyboard(page)
      const scene = await expectRealContextIdentity(page, view)
      expect(scene.window.top).toBeGreaterThan(0)
      if (view === 'gantt') expect(scene.scrollers['gantt-planning'].left).toBeGreaterThan(0)
      established[view] = scene
    }

    const stabilized = {} as Record<ConvergedView, RealSceneMeasurement>
    for (const { key, view, selector } of contextViews) {
      await page.keyboard.press(key)
      await expect(page.locator(selector)).toBeVisible()
      await settleRealScroll(page)
      const scene = await expectRealContextIdentity(page, view)
      expect(scene.window.top).toBeGreaterThan(0)
      if (view === 'gantt') expect(scene.scrollers['gantt-planning'].left).toBeGreaterThan(0)
      stabilized[view] = scene
    }

    const restored = {} as Record<ConvergedView, RealSceneMeasurement>
    for (const { key, view, selector } of [...contextViews].reverse()) {
      await page.keyboard.press(key)
      await expect(page.locator(selector)).toBeVisible()
      restored[view] = await expectRealSceneRestored(page, stabilized[view])
      await capture(page, testInfo, `15b-real-${view}-context-restored-900x420.png`, false)
    }

    await page.keyboard.press('2')
    await expect(page.locator('.gantt-view')).toBeVisible()
    await expectRealSceneRestored(page, stabilized.gantt)
    await page.reload()
    await expect(page.locator('.gantt-view')).toBeVisible()
    const refreshed = await expectRealSceneRestored(page, stabilized.gantt)
    await capture(page, testInfo, '15c-real-gantt-context-refreshed-900x420.png', false)
    await page.goBack()
    await expect(page.locator('.workspace-view-layout')).toBeVisible()
    const back = await expectRealSceneRestored(page, stabilized.workspace)
    await capture(page, testInfo, '15d-real-workspace-context-back-900x420.png', false)
    await testInfo.attach('real-three-view-context-evidence', {
      body: JSON.stringify({ established, stabilized, restored, refreshed, back }, null, 2),
      contentType: 'application/json',
    })
    await page.goto('/?selected=keyboard-mr-1&inspector=1&action=progress')
    await expect(page.getByLabel('汇报说明')).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('汇报说明')).toBeVisible()
    expect(browserCommands).toHaveLength(2)
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })

  test('keeps stale data and offline feedback distinct, then recovers through unrouted real reads', async ({ page, request }, testInfo) => {
    const errors = collectErrors(page)
    await command(request, [{
      type: 'task.create',
      input: { id: 'read-recovery-task', title: 'MR !919：旧数据与离线恢复', templateId: 'development', nextAction: '保留真实旧数据', plannedStart: '2026-11-19', plannedEnd: '2026-11-22' },
    }], '真实读取恢复种子')
    await page.goto('/')
    await expect(page.locator('.concise-row[data-task-id="read-recovery-task"]')).toBeVisible()
    await page.route('**/api/snapshot', async (route) => {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '模拟刷新故障，保留旧数据' }) })
    })
    await page.getByRole('button', { name: '立即同步', exact: true }).click()
    await expect(page.getByRole('alert', { name: '刷新失败，显示旧数据' })).toContainText('模拟刷新故障，保留旧数据')
    await expect(page.locator('.concise-row[data-task-id="read-recovery-task"]')).toContainText('保留真实旧数据')
    await capture(page, testInfo, '16-real-stale-data-1440x900.png')

    await page.unroute('**/api/snapshot')
    await page.context().setOffline(true)
    await expect(page.getByRole('status', { name: '当前离线' })).toBeVisible()
    await expect(page.locator('.concise-row[data-task-id="read-recovery-task"]')).toBeVisible()
    await capture(page, testInfo, '17-real-offline-1440x900.png')
    await page.context().setOffline(false)
    await expect(page.getByRole('status', { name: '当前离线' })).toHaveCount(0)
    await page.getByRole('button', { name: '立即同步', exact: true }).click()
    await expect(page.getByRole('alert', { name: '刷新失败，显示旧数据' })).toHaveCount(0)
    expect(taskByTitle(await snapshot(request), 'MR !919：旧数据与离线恢复').nextAction).toBe('保留真实旧数据')
    expect(errors.pageErrors).toEqual([])
    for (const message of errors.consoleErrors) {
      expect(message).toMatch(/503|ERR_INTERNET_DISCONNECTED/)
      expect(message).toContain('/api/snapshot')
    }
  })

  test('rejects a duplicated failing save once, preserves the draft, then removes interception and recovers without duplicate writes', async ({ page, request }, testInfo) => {
    const errors = collectErrors(page)
    await command(request, [{
      type: 'task.create',
      input: { id: 'save-recovery-task', title: 'MR !920：保存失败恢复', templateId: 'development', nextAction: '原始真实行动', plannedStart: '2026-11-19', plannedEnd: '2026-11-22' },
    }], '真实保存恢复种子')
    await page.goto('/?selected=save-recovery-task&inspector=1&action=details')
    const nextAction = page.getByRole('textbox', { name: '下一行动', exact: true })
    await nextAction.fill('失败重试后只写入一次的真实行动')
    let interceptedCommands = 0
    const browserCommandRequests: string[] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/api/commands') && request.method() === 'POST') browserCommandRequests.push(request.postData() ?? '')
    })
    await page.route('**/api/commands', async (route) => {
      interceptedCommands += 1
      await new Promise((resolve) => setTimeout(resolve, 150))
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: '模拟保存故障，SQLite 未写入' }) })
    })
    const save = page.getByRole('button', { name: '保存修改', exact: true })
    const failed = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.status() === 503)
    await save.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
    await failed
    await expect(page.locator('.inspector-command-error')).toContainText('模拟保存故障，SQLite 未写入')
    await expect(nextAction).toHaveValue('失败重试后只写入一次的真实行动')
    expect(interceptedCommands).toBe(1)
    expect(browserCommandRequests).toHaveLength(1)
    expect(taskByTitle(await snapshot(request), 'MR !920：保存失败恢复').nextAction).toBe('原始真实行动')
    await capture(page, testInfo, '18-real-save-failure-draft-1440x900.png')

    await page.unroute('**/api/commands')
    const recovered = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
    await save.click()
    expect((await recovered).ok()).toBe(true)
    await expect(page.locator('.inspector-action-form')).toHaveCount(0)
    expect(taskByTitle(await snapshot(request), 'MR !920：保存失败恢复').nextAction).toBe('失败重试后只写入一次的真实行动')
    expect(browserCommandRequests).toHaveLength(2)
    const history = await changesets(request)
    expect(history.filter((changeSet) => changeSet.reason === '编辑任务')).toHaveLength(1)
    await capture(page, testInfo, '19-real-save-recovery-1440x900.png')
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toHaveLength(1)
    expect(errors.consoleErrors[0]).toContain('503')
    expect(errors.consoleErrors[0]).toContain('/api/commands')
  })

  test('gives real no-change feedback and protects a dirty cancel without writing either draft', async ({ page, request }, testInfo) => {
    const errors = collectErrors(page)
    await command(request, [{
      type: 'task.create',
      input: { id: 'dirty-cancel-task', title: 'MR !921：无变更与脏取消', templateId: 'development', nextAction: '原始行动', plannedStart: '2026-11-19', plannedEnd: '2026-11-22' },
    }], '真实编辑保护种子')
    await page.goto('/?selected=dirty-cancel-task&inspector=1&action=details')
    let browserCommandCount = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/commands') && request.method() === 'POST') browserCommandCount += 1
    })
    await page.getByRole('button', { name: '保存修改', exact: true }).click()
    const notice = page.locator('.inspector-notice')
    await expect(notice).toHaveText('没有需要保存的修改')
    expect(browserCommandCount).toBe(0)
    await notice.scrollIntoViewIfNeeded()
    await capture(page, testInfo, '20-real-no-change-1440x900.png')

    const title = page.getByLabel('任务标题')
    await title.fill('尚未保存且必须取消的标题')
    page.once('dialog', (dialog) => dialog.dismiss())
    await page.getByRole('button', { name: '取消编辑', exact: true }).click()
    await expect(title).toHaveValue('尚未保存且必须取消的标题')
    await expect(page.locator('.inspector-action-form')).toBeVisible()
    await capture(page, testInfo, '21-real-dirty-cancel-kept-1440x900.png')
    page.once('dialog', (dialog) => dialog.accept())
    await page.getByRole('button', { name: '取消编辑', exact: true }).click()
    await expect(page.locator('.inspector-action-form')).toHaveCount(0)
    expect(browserCommandCount).toBe(0)
    expect(taskByTitle(await snapshot(request), 'MR !921：无变更与脏取消').title).toBe('MR !921：无变更与脏取消')
    expect(errors.pageErrors).toEqual([])
    expect(errors.consoleErrors).toEqual([])
  })
})

async function submitActiveCompletion(page: Page): Promise<CommandResponse> {
  const submitted = page.waitForResponse((response) => response.url().endsWith('/api/commands') && response.request().method() === 'POST')
  await openCardAction(page, '完成任务')
  await page.getByRole('button', { name: '确认完成任务', exact: true }).click()
  const response = await submitted
  expect(response.ok(), await response.text()).toBe(true)
  return await response.json() as CommandResponse
}
