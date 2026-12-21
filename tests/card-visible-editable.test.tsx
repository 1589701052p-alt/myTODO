// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { TaskInspector } from '../src/web/components/inspector/TaskInspector'
import { localDateInput } from '../src/web/components/inspector/inspector-operations'
import type { AutoSaveItem, AutoSaveStatus } from '../src/web/auto-save-queue'
import { makeTask } from './factories'

function successfulSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

function failingSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(false)
}

function entry(overrides: Partial<ProgressEntry> = {}): ProgressEntry {
  return {
    id: 'progress-1', taskId: 'card-task', kind: 'human-report', summary: '完成接口联调',
    observedStageId: 'work', externalRef: null,
    observedAt: '2026-12-01T08:00:00.000Z', createdAt: '2026-12-01T08:00:00.000Z',
    conflict: false, revision: 1, ...overrides,
  }
}

interface CardFixture {
  task: Task
  snapshot: WorkspaceSnapshot
}

function readyGoal(): CardFixture {
  const task = makeTask({
    id: 'card-task', title: '库存接口 MR', description: '为库存服务补批量查询接口。',
    templateId: 'development', stageId: 'implement', hardDue: '2026-12-05',
  })
  const stepA = makeTask({ id: 'step-a', parentId: task.id, title: '拆分接口清单', order: 0, lifecycle: 'done' })
  const stepB = makeTask({ id: 'step-b', parentId: task.id, title: '权限检视', order: 1 })
  return {
    task,
    snapshot: { revision: 1, tasks: [task, stepA, stepB], dependencies: [], progressEntries: [entry()] },
  }
}

function waitingCard(): CardFixture {
  const task = makeTask({
    id: 'wait-task', title: '权限检视 MR', description: '等第二轮意见。',
    templateId: 'development', stageId: 'review',
    waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-06', note: '' },
  })
  return { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } }
}

function blockedCard(): CardFixture {
  const task = makeTask({ id: 'blocked-task', title: '受保护接口联调', templateId: 'development', stageId: 'implement' })
  const predecessor = makeTask({ id: 'pred', title: '网关部署' })
  return {
    task,
    snapshot: {
      revision: 1, tasks: [task, predecessor], progressEntries: [],
      dependencies: [{ id: 'dep', predecessorId: predecessor.id, successorId: task.id, kind: 'finish-to-start', source: 'human-report', revision: 1 }],
    },
  }
}

function closedCard(): CardFixture {
  const task = makeTask({
    id: 'done-task', title: '旧版登录接口', description: '已被新鉴权流程替代。',
    templateId: 'development', stageId: 'acceptance', lifecycle: 'done',
  })
  return { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [entry({ taskId: task.id, summary: '归档' })] } }
}

/** The reported user path: a simple 执行 task whose next stage is the 待验收 owner gate. */
function simpleGateCard(options: { stepDone?: boolean; unsatisfiedCriterion?: boolean; blocked?: boolean } = {}): CardFixture {
  const task = makeTask({
    id: 'simple-task', title: '验收示例目标', templateId: 'simple', stageId: 'work',
    criteria: options.unsatisfiedCriterion
      ? [{ id: 'simple-c1', text: '验收证据齐备', required: true, satisfied: false }]
      : [],
  })
  const step = makeTask({
    id: 'simple-step', parentId: task.id, title: '待完成步骤',
    lifecycle: options.stepDone ? 'done' : 'active',
  })
  const predecessor = makeTask({ id: 'simple-pred', title: '未完成前置' })
  return {
    task,
    snapshot: {
      revision: 1,
      tasks: [task, step, ...(options.blocked ? [predecessor] : [])],
      dependencies: options.blocked
        ? [{
          id: 'simple-dep', predecessorId: predecessor.id, successorId: task.id,
          kind: 'finish-to-start', source: 'human-report', revision: 0,
        }]
        : [],
      progressEntries: [],
    },
  }
}

/** An ordinary (non-gate) next stage with every step and criterion complete. */
function allDoneDevelopmentCard(): CardFixture {
  const source = readyGoal()
  return {
    task: source.task,
    snapshot: {
      ...source.snapshot,
      tasks: source.snapshot.tasks.map((candidate) => candidate.parentId === source.task.id
        ? { ...candidate, lifecycle: 'done' as const }
        : candidate),
    },
  }
}

interface RenderOptions {
  fixture?: CardFixture
  submitCommand?: ReturnType<typeof successfulSubmit>
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
  submitting?: boolean
  onActionChange?: (action: string | null) => void
  onShowHistory?: () => void
  onClose?: () => void
}

function cardElement(fixture: CardFixture, submitCommand: ReturnType<typeof successfulSubmit>, options: RenderOptions = {}) {
  return (
    <TaskInspector
      task={fixture.task}
      snapshot={fixture.snapshot}
      activeAction={null}
      submitCommand={submitCommand}
      autoSave={options.autoSave ?? vi.fn()}
      autoSaveStatus={options.autoSaveStatus ?? {}}
      submitting={options.submitting}
      onActionChange={options.onActionChange ?? vi.fn()}
      onClose={options.onClose ?? vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={options.onShowHistory ?? vi.fn()}
    />
  )
}

function renderCard(options: RenderOptions = {}) {
  const fixture = options.fixture ?? readyGoal()
  const submitCommand = options.submitCommand ?? successfulSubmit()
  const autoSave = options.autoSave ?? vi.fn<(item: AutoSaveItem) => void>()
  const utils = render(cardElement(fixture, submitCommand, { ...options, autoSave }))
  return { ...utils, fixture, submitCommand, autoSave, options }
}

/** Re-render with the saved snapshot; the real app refreshes task data only after a successful command. */
function rerenderSavedCard(
  view: ReturnType<typeof renderCard>,
  fixture: CardFixture,
) {
  view.rerender(cardElement(fixture, view.submitCommand, view.options))
}

function acceptanceCard(): CardFixture {
  const fixture = readyGoal()
  fixture.task = {
    ...fixture.task,
    criteria: [
      { id: 'c1', text: '代码已检视', required: true, satisfied: false },
      { id: 'c2', text: '回归用例全绿', required: true, satisfied: true },
    ],
  }
  return fixture
}

function card(): HTMLElement {
  return document.querySelector<HTMLElement>('.task-card')!
}

/** 最近动态 is folded behind ⋯; the four primary sections stay in the stack. */
function dynamicsEntry(): HTMLElement | null {
  return screen.queryByRole('button', { name: '最近动态' })
}

function openCardMore(): void {
  const more = screen.getByRole('button', { name: '卡片更多操作' })
  if (more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more)
}

function openDynamics(): void {
  openCardMore()
  const entry = dynamicsEntry()
  if (!entry) return
  if (entry.getAttribute('aria-expanded') !== 'true') fireEvent.click(entry)
}

function dynamicsPanel(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.task-card-dynamics-panel')
}

function stackSections(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.task-card-sections > .task-card-section'))
}

/** Arbitrary stage choice stays in the ⋯ stage action; the chip itself advances one stage. */
async function openStageAction(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  openCardMore()
  await user.click(screen.getByRole('button', { name: /^推进阶段$/ }))
}

function section(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`.task-card-section[data-section-id="${id}"]`)
  if (!element) throw new Error(`Missing card section: ${id}`)
  return element
}

function head(id: string): HTMLElement {
  return section(id).querySelector<HTMLElement>('.task-card-section-head')!
}

function sectionNames(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.task-card-section-name'))
    .map((name) => name.textContent?.trim() ?? '')
}

function expand(id: string): void {
  if (id === 'dynamics') { openDynamics(); return }
  const button = head(id)
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button)
}

function blockers(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.is-blocker'))
}

beforeEach(() => {
  try { window.localStorage.clear() } catch { /* privacy mode */ }
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  try { window.localStorage.clear() } catch { /* privacy mode */ }
  window.history.replaceState(null, '', '/')
})

function stubMobileMedia(matches: boolean) {
  const media = {
    matches,
    media: '(max-width: 800px)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  vi.stubGlobal('matchMedia', vi.fn(() => media))
}

describe('visible-is-editable hero', () => {
  it('keeps only status, title, description, stage chip, due and ⋯ in the hero', () => {
    renderCard()
    const hero = card().querySelector<HTMLElement>('.task-card-hero')!
    expect(hero.querySelector('.task-card-status-pill')).toBeInTheDocument()
    expect(hero.querySelector('.task-card-title')).toHaveTextContent('库存接口 MR')
    expect(hero.querySelector('.task-card-desc')).toHaveTextContent('为库存服务补批量查询接口。')
    expect(hero.querySelector('.task-card-stage-chip')).toBeInTheDocument()
    expect(hero.querySelector('.task-card-due')).toBeInTheDocument()
    expect(hero.querySelector('.task-card-more')).toBeInTheDocument()
    expect(hero.querySelector('.task-card-close')).toBeInTheDocument()
    expect(hero.querySelector('.task-card-next')).toBeNull()
    expect(hero.querySelector('.task-card-next-chip')).toBeNull()
    expect(hero.querySelector('.task-card-next-add')).toBeNull()
    expect(hero.querySelector('.task-card-primary')).toBeNull()
    expect(card().querySelector('.task-card-actions')).toBeNull()
    expect(card().textContent).not.toContain('自动取自步骤')
    expect(card().textContent).not.toContain('最近：')
  })

  it('labels the stage chip with the human workflow stage', () => {
    renderCard()
    // Dual-state (non-gate): exact visible label with the caret, byte-identical.
    expect(card().querySelector<HTMLElement>('.task-card-stage-chip')!.textContent).toBe('阶段：实现 ▾')
  })

  it('confirms before advancing one workflow stage from the chip with unfinished work', async () => {
    const onActionChange = vi.fn()
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    renderCard({ onActionChange, submitCommand })
    await user.click(card().querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(String(confirm.mock.calls[0][0])).toContain('编译或基础验证')
    expect(String(confirm.mock.calls[0][0])).toContain('仍有 1 个步骤未完成')
    expect(onActionChange).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('调整阶段')).not.toBeInTheDocument()
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'card-task', stageId: 'build',
      source: 'human-report', summary: '推进至编译或基础验证',
    }], '人工推进阶段')
  })

  it('does not offer an advance button or a completion entry for a closed lifecycle task', () => {
    renderCard({ fixture: closedCard() })
    const chip = card().querySelector<HTMLElement>('.task-card-stage-chip')!
    expect(chip.tagName).not.toBe('BUTTON')
    expect(chip).toHaveAttribute('data-static', 'true')
    expect(chip).not.toHaveAttribute('aria-label')
    expect(screen.queryByRole('button', { name: /推进阶段/ })).not.toBeInTheDocument()
    // Gate stage + closed lifecycle must not expose the new completion entry.
    expect(screen.queryByRole('button', { name: '完成任务：当前阶段 待验收' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '完成任务' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '确认完成' })).not.toBeInTheDocument()
  })

  it('keeps an inline draft when the chip advances instantly instead of switching actions', async () => {
    const onActionChange = vi.fn()
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    // All work is done and the next stage is an ordinary stage: no gate confirm.
    renderCard({ fixture: allDoneDevelopmentCard(), onActionChange, submitCommand })
    expand('dynamics')
    await user.type(screen.getByLabelText('记进展'), '未保存的进展草稿')
    await user.click(card().querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).not.toHaveBeenCalled()
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('记进展')).toHaveValue('未保存的进展草稿')
  })

  it('pins truthful notices, nested-row CSS tokens and retired card CSS removal', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    const sectionsSource = readFileSync('src/web/components/inspector/CardSections.tsx', 'utf8')
    const inspectorSource = readFileSync('src/web/components/inspector/TaskInspector.tsx', 'utf8')

    expect(css).toMatch(/\.task-card-desc\s*\{[^}]*color:\s*var\(--text\)/)
    expect(inspectorSource).not.toContain("style={{ color: 'var(--text)' }}")

    // Depth-proportional indent, a nested surface distinct from hover, and no
    // pseudo-content duplicating the visually-hidden hierarchy cue.
    expect(css).toMatch(/\.concise-row\.is-nested\s*\{[^}]*padding-left:\s*calc\([^}]*var\(--nest-depth/)
    expect(css).toMatch(/\.concise-row\.is-nested\s*\{[^}]*background:\s*var\(--nested-surface\)/)
    expect(css).toMatch(/\.concise-row\.is-nested:hover[^{]*\{[^}]*background:\s*var\(--bg\)/)
    expect(css).not.toContain('.concise-next-action')
    expect(css).not.toContain('.focus-toggle')
    expect(css).not.toContain("content: '└ '")
    expect(css).not.toContain('.concise-row.is-nested .concise-title::before')

    // Retired read-only fact/children blocks have no JSX consumers; keep the live ones.
    for (const retired of [
      '.card-facts', '.card-fact-grid', '.card-fact-line', '.card-fact-list', '.card-fact-entry',
      '.goal-children-list', '.goal-children-move', '.goal-children-actions', '.goal-children-awaiting',
      '.task-card-section-body .card-facts',
    ]) expect(css, retired).not.toContain(retired)
    expect(css).toContain('.card-empty')
    expect(css).toContain('.inspector-relation-link')
    expect(css).toContain('.inspector-progress-line')
    expect(css).toContain('.inspector-permission-note')
    expect(css).toContain('.inspector-section-heading')

    // Reporting expansion stays outside React state updaters (purity regression pin).
    const stateUpdater = sectionsSource.match(/setOpenSections\(\(current\) => \{([\s\S]*?)\n\s*\}\)/)?.[1] ?? ''
    expect(stateUpdater).not.toContain('onExpandedChange')
    expect(sectionsSource).toContain('onExpandedChange?.(next.size > 1)')
  })

  it('renders a black description token and compact in-place add affordances for empty fields', async () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toMatch(/\.task-card-desc\s*\{[^}]*color:\s*var\(--text\)/)
    expect(css).toMatch(/\.task-card-desc\s*\{[^}]*white-space:\s*pre-wrap/)

    const user = userEvent.setup()
    const empty = makeTask({ id: 'empty-desc', title: '空描述任务' })
    renderCard({ fixture: { task: empty, snapshot: { revision: 1, tasks: [empty], dependencies: [], progressEntries: [] } } })
    expect(card().querySelector('.task-card-desc')).toBeNull()
    expect(card().querySelector('.task-card-desc-form')).toBeNull()
    expect(card().textContent).not.toContain('暂无描述')
    expect(card().textContent).not.toContain('截止 未设置')

    const addDescription = screen.getByRole('button', { name: /添加描述/ })
    const addDue = screen.getByRole('button', { name: /添加截止/ })
    expect(addDescription).toHaveTextContent('＋ 添加描述')
    expect(addDue).toHaveTextContent('＋ 截止')
    expect(card().querySelector('.task-card-desc-add')).toBe(addDescription)
    expect(card().querySelector('.task-card-due-add')).toBe(addDue)

    // The affordances are real edit targets, not placeholder text: each opens the existing hero editor.
    await user.click(addDescription)
    expect(screen.getByLabelText('任务描述')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(addDue)
    expect(screen.getByLabelText('截止日期')).toBeInTheDocument()
  })

  it('edits the title in place through task.update', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ autoSave })
    await user.click(card().querySelector<HTMLElement>('.task-card-title')!)
    const editor = screen.getByLabelText('卡片标题') as HTMLInputElement
    expect(editor).toHaveValue('库存接口 MR')
    await user.clear(editor)
    await user.type(editor, '库存接口 MR 修订')
    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      operations: [{ type: 'task.update', taskId: 'card-task', patch: { title: '库存接口 MR 修订' } }],
      reason: '编辑任务标题',
    })
    expect(screen.queryByRole('button', { name: '保存标题' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消标题' })).toBeNull()
  })

  it('edits the due date in place and marks an overdue due in red', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ autoSave })
    const due = card().querySelector<HTMLElement>('.task-card-due')!
    expect(due).toHaveTextContent('截止 12月5日')
    await user.click(due)
    const editor = screen.getByLabelText('截止日期')
    await user.clear(editor)
    await user.type(editor, '2026-12-20')
    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      operations: [{ type: 'task.update', taskId: 'card-task', patch: { hardDue: '2026-12-20' } }],
      reason: '编辑任务截止',
    })
    expect(screen.queryByRole('button', { name: '保存截止' })).toBeNull()
  })

  it('swaps hero fields without asking: the draft was saved as it was typed', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ autoSave })
    await user.click(card().querySelector<HTMLElement>('.task-card-desc-trigger')!)
    await user.clear(screen.getByLabelText('任务描述'))
    await user.type(screen.getByLabelText('任务描述'), '已自动保存的描述')

    // Nothing is unsaved, so the due editor opens straight away.
    await user.click(card().querySelector<HTMLElement>('.task-card-due')!)
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByLabelText('截止日期')).toBeInTheDocument()
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'card-task', patch: { description: '已自动保存的描述' },
    }])
  })

  it('writes a displayed soft reminder back to softDue instead of promoting it to hardDue', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const task = makeTask({ id: 'soft-due', title: '软提醒任务', hardDue: null, softDue: '2026-12-06' })
    renderCard({ fixture: { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } }, autoSave })
    const due = card().querySelector<HTMLElement>('.task-card-due')!
    expect(due).toHaveTextContent('软提醒 12月6日')
    await user.click(due)
    expect(screen.getByLabelText('截止日期')).toHaveValue('2026-12-06')
    await user.clear(screen.getByLabelText('截止日期'))
    await user.type(screen.getByLabelText('截止日期'), '2026-12-20')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'soft-due', patch: { softDue: '2026-12-20' },
    }])
  })

  it('writes a displayed 计划结束 back to plannedEnd and clears it in place', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const task = makeTask({ id: 'planned-end', title: '计划结束任务', hardDue: null, plannedEnd: '2026-12-06' })
    renderCard({ fixture: { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } }, autoSave })
    expect(card().querySelector<HTMLElement>('.task-card-due')!).toHaveTextContent('计划结束 12月6日')
    await user.click(card().querySelector<HTMLElement>('.task-card-due')!)
    expect(screen.getByLabelText('截止日期')).toHaveValue('2026-12-06')
    await user.clear(screen.getByLabelText('截止日期'))
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'planned-end', patch: { plannedEnd: null },
    }])
  })

  it('writes a displayed 未来 · 计划开始 back to plannedStart, not hardDue', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const task = makeTask({ id: 'planned-start', title: '未来计划任务', hardDue: null, plannedStart: '2999-12-31' })
    renderCard({ fixture: { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } }, autoSave })
    expect(card().querySelector<HTMLElement>('.task-card-due')!).toHaveTextContent('未来 · 计划开始：12月31日')
    await user.click(card().querySelector<HTMLElement>('.task-card-due')!)
    expect(screen.getByLabelText('截止日期')).toHaveValue('2999-12-31')
    await user.clear(screen.getByLabelText('截止日期'))
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'planned-start', patch: { plannedStart: null },
    }])
  })

  it('writes a displayed 跟进 date back to waitingFor.nextFollowUp only', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const task = makeTask({
      id: 'follow-up', title: '跟进任务', hardDue: null, softDue: null,
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-06', note: '第二轮意见' },
    })
    renderCard({ fixture: { task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } }, autoSave })
    expect(card().querySelector<HTMLElement>('.task-card-due')!).toHaveTextContent('跟进 12月6日')
    await user.click(card().querySelector<HTMLElement>('.task-card-due')!)
    expect(screen.getByLabelText('截止日期')).toHaveValue('2026-12-06')
    await user.clear(screen.getByLabelText('截止日期'))
    await user.type(screen.getByLabelText('截止日期'), '2026-12-20')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'follow-up',
      patch: { waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-20', note: '第二轮意见' } },
    }])

    // Clearing the 跟进 date clears exactly that field; hardDue stays untouched.
    await user.clear(screen.getByLabelText('截止日期'))
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'follow-up',
      patch: { waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '第二轮意见' } },
    }])
  })

  it('flags an overdue due date with a token-based red class', () => {
    const fixture = readyGoal()
    fixture.task = { ...fixture.task, hardDue: '2020-01-01' }
    renderCard({ fixture })
    expect(card().querySelector('.task-card-due')).toHaveClass('is-overdue')
  })

  it('keeps the ⋯ menu button at the right of the meta row', () => {
    renderCard()
    const meta = card().querySelector<HTMLElement>('.task-card-meta')!
    expect(meta.querySelector('.task-card-stage-chip')).toBeInTheDocument()
    expect(meta.querySelector('.task-card-due')).toBeInTheDocument()
    expect(meta.lastElementChild).toHaveClass('task-card-more')
  })

  it('edits title, description and due by tapping on the mobile sheet', async () => {
    stubMobileMedia(true)
    const user = userEvent.setup()
    const empty = makeTask({ id: 'mobile-card', title: '移动端任务' })
    renderCard({ fixture: { task: empty, snapshot: { revision: 1, tasks: [empty], dependencies: [], progressEntries: [] } } })
    expect(card()).toHaveClass('is-mobile')
    expect(card()).not.toHaveClass('is-dragging')

    await user.click(card().querySelector<HTMLElement>('.task-card-title')!)
    expect(screen.getByLabelText('卡片标题')).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: /添加描述/ }))
    expect(screen.getByLabelText('任务描述')).toBeInTheDocument()
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: /添加截止/ }))
    expect(screen.getByLabelText('截止日期')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(card()).not.toHaveClass('is-dragging')
  })
})

describe('stage chip target preview and one-confirm gate', () => {
  it('previews the concrete simple-template gate target in title and aria-label', () => {
    renderCard({ fixture: simpleGateCard() })
    const chip = card().querySelector<HTMLElement>('.task-card-stage-chip')!
    expect(chip).toHaveAttribute('title', '点击推进到：待验收')
    expect(chip).toHaveAttribute('aria-label', '推进阶段：进行中 → 待验收')
  })

  it('previews the concrete ordinary development target in title and aria-label', () => {
    renderCard({ fixture: allDoneDevelopmentCard() })
    const chip = card().querySelector<HTMLElement>('.task-card-stage-chip')!
    expect(chip).toHaveAttribute('title', '点击推进到：编译或基础验证')
    expect(chip).toHaveAttribute('aria-label', '推进阶段：实现 → 编译或基础验证')
  })

  it('asks ONE confirm naming 待验收 and its reasons; cancel keeps 执行 without a history push', async () => {
    const submitCommand = successfulSubmit()
    const onActionChange = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ fixture: simpleGateCard(), submitCommand, onActionChange })
    const chip = card().querySelector<HTMLElement>('.task-card-stage-chip')!

    await user.click(chip)
    expect(confirm).toHaveBeenCalledTimes(1)
    const message = String(confirm.mock.calls[0][0])
    expect(message).toContain('待验收')
    expect(message).toContain('该阶段为验收关口')
    expect(message).toContain('仍有 1 个步骤未完成')
    expect(submitCommand).not.toHaveBeenCalled()
    expect(onActionChange).not.toHaveBeenCalled()
    // Dual-state (non-gate): cancel keeps the exact 执行 chip label and its caret.
    expect(chip.textContent).toBe('阶段：进行中 ▾')

    confirm.mockReturnValue(true)
    await user.click(chip)
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'simple-task', stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    }], '人工推进阶段')
  })

  it('still confirms an ALL-DONE advance into the 待验收 owner gate (migrated chip-instant pin)', async () => {
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ fixture: simpleGateCard({ stepDone: true }), submitCommand })
    const chip = card().querySelector<HTMLElement>('.task-card-stage-chip')!

    await user.click(chip)
    expect(confirm).toHaveBeenCalledTimes(1)
    const message = String(confirm.mock.calls[0][0])
    expect(message).toContain('待验收')
    expect(message).toContain('该阶段为验收关口')
    expect(message).not.toContain('个步骤未完成')
    expect(submitCommand).not.toHaveBeenCalled()
    // Dual-state (non-gate): cancel keeps the exact 执行 chip label and its caret.
    expect(chip.textContent).toBe('阶段：进行中 ▾')

    confirm.mockReturnValue(true)
    await user.click(chip)
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'simple-task', stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    }], '人工推进阶段')
  })

  it('advances an ALL-DONE ordinary next stage instantly with no confirm', async () => {
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    renderCard({ fixture: allDoneDevelopmentCard(), submitCommand })
    await user.click(card().querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(confirm).not.toHaveBeenCalled()
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'card-task', stageId: 'build',
      source: 'human-report', summary: '推进至编译或基础验证',
    }], '人工推进阶段')
  })

  it('confirms once for unsatisfied completion criteria on an ordinary next stage', async () => {
    const fixture = allDoneDevelopmentCard()
    fixture.task = {
      ...fixture.task,
      criteria: [{ id: 'card-c1', text: '证据齐备', required: true, satisfied: false }],
    }
    fixture.snapshot = {
      ...fixture.snapshot,
      tasks: fixture.snapshot.tasks.map((candidate) => candidate.id === fixture.task.id ? fixture.task : candidate),
    }
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ fixture, submitCommand })
    await user.click(card().querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(confirm).toHaveBeenCalledTimes(1)
    const message = String(confirm.mock.calls[0][0])
    expect(message).toContain('编译或基础验证')
    expect(message).toContain('仍有 1 项完成条件未满足')
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('folds the blocked exception into the SAME single gate confirm', async () => {
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ fixture: simpleGateCard({ blocked: true }), submitCommand })
    await user.click(card().querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(confirm).toHaveBeenCalledTimes(1)
    const message = String(confirm.mock.calls[0][0])
    expect(message).toContain('待验收')
    expect(message).toContain('该任务仍被前置依赖阻塞')
    expect(message).toContain('确认记录这次异常推进吗')
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('keeps the completion chip AND a stage picker as the two gate entries while ⋯ keeps the inline stage form', async () => {
    const final = makeTask({ id: 'final-task', title: '验收中', templateId: 'simple', stageId: 'acceptance' })
    const fixture: CardFixture = {
      task: final,
      snapshot: { revision: 1, tasks: [final], dependencies: [], progressEntries: [] },
    }
    const onActionChange = vi.fn()
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    renderCard({ fixture, onActionChange, submitCommand })
    const chip = card().querySelector<HTMLElement>('.task-card-stage-chip')!
    // MIGRATED (user ruling 「选阶段和完成任务两个都保留」): the last stage is
    // the owner-completion gate, so the chip says 完成任务, and BOTH entries are
    // present. The chip is still the ONLY chip, and the quiet picker is the ONLY
    // stage entry; each keeps exact labels/markers and its own action channel.
    expect(card().querySelectorAll('.task-card-stage-chip')).toHaveLength(1)
    expect(card().querySelectorAll('.task-card-stage-picker')).toHaveLength(1)
    expect(chip.tagName).toBe('BUTTON')
    // Dual-state (gate): truthful completion name, no caret; accessibility name
    // still contains the visible text (label-in-name) and 当前阶段 context.
    expect(chip.textContent).toBe('完成任务')
    expect(chip).toHaveAttribute('title', '完成任务：当前阶段 待验收')
    expect(chip).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    expect(chip).toHaveAttribute('data-inspector-action', 'complete')
    const picker = card().querySelector<HTMLElement>('.task-card-stage-picker')!
    expect(picker.tagName).toBe('BUTTON')
    expect(picker.textContent).toBe('阶段：待验收 ▾')
    expect(picker).toHaveAttribute('title', '点击选择阶段（可退回更早阶段）')
    expect(picker).toHaveAttribute('aria-label', '选择阶段：待验收（可退回更早阶段）')
    expect(picker).toHaveAttribute('data-inspector-action', 'stage')
    await user.click(chip)
    expect(confirm).not.toHaveBeenCalled()
    expect(submitCommand).not.toHaveBeenCalled()
    expect(onActionChange).toHaveBeenCalledWith('complete')
    // The folded ⋯/inline-form fallback is intact for arbitrary stage choice.
    await openStageAction(user)
    expect(onActionChange).toHaveBeenCalledWith('stage')
    expect(submitCommand).not.toHaveBeenCalled()
  })
})

describe('four visible-is-editable sections and a folded dynamics panel', () => {
  it('renders exactly 步骤 / 等待与阻塞 / 验收 / 关系 in the stack and no 修改历史', () => {
    renderCard()
    expect(sectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
    expect(stackSections()).toHaveLength(4)
    expect(card().querySelector('.task-card-sections [data-section-id="dynamics"]')).toBeNull()
    expect(card().querySelector('.task-card-sections .task-card-section-badge[title*="完成接口联调"]')).toBeNull()
    expect(card().textContent).not.toContain('修改历史')
    expect(screen.queryByRole('region', { name: '实际任务活动' })).not.toBeInTheDocument()
  })

  it('keeps 最近动态 behind ⋯ at rest with a truthful collapsed toggle and hidden panel', () => {
    renderCard()
    expect(dynamicsEntry()).toBeNull()
    openCardMore()
    const entry = dynamicsEntry()
    expect(entry).not.toBeNull()
    expect(entry).toHaveAttribute('aria-expanded', 'false')
    expect(entry!.getAttribute('aria-controls')).toMatch(/^card-dynamics-/)
    const panel = dynamicsPanel()
    expect(panel).not.toBeNull()
    expect(panel).toHaveAttribute('hidden')
    expect(panel!.previousElementSibling).toHaveClass('task-card-sections')
    expect(stackSections()).toHaveLength(4)
  })

  it('opens 最近动态 through ⋯ and shows the existing log and add row below the stack', () => {
    renderCard()
    openDynamics()
    const entry = dynamicsEntry()!
    expect(entry).toHaveAttribute('aria-expanded', 'true')
    const panel = dynamicsPanel()!
    expect(panel).not.toHaveAttribute('hidden')
    expect(panel.previousElementSibling).toHaveClass('task-card-sections')
    expect(within(panel).getByLabelText('记进展')).toBeVisible()
    expect(within(panel).getByText('完成接口联调')).toBeVisible()
    expect(panel.querySelector('.card-dyn-row time')).toHaveAttribute('datetime', '2026-12-01T08:00:00.000Z')
    expect(panel.querySelector('.card-add-form')).toBeInTheDocument()
    expect(sectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
  })

  it('never auto-opens 最近动态 for a closed/inactive task and auto-expands 步骤 instead', () => {
    renderCard({ fixture: closedCard() })
    expect(head('steps')).toHaveAttribute('aria-expanded', 'true')
    for (const id of ['waiting', 'acceptance', 'relations']) {
      expect(head(id)).toHaveAttribute('aria-expanded', 'false')
    }
    expect(card().querySelectorAll('.task-card-section-head[aria-expanded="true"]')).toHaveLength(1)
    openCardMore()
    expect(dynamicsEntry()).toHaveAttribute('aria-expanded', 'false')
    expect(dynamicsPanel()).toHaveAttribute('hidden')
  })

  it('keeps a collapsed dynamics draft and closes without asking', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ onClose })
    openDynamics()
    const note = screen.getByLabelText('记进展')
    await user.type(note, '折叠后仍保留的草稿')
    await user.click(dynamicsEntry()!)
    expect(dynamicsEntry()).toHaveAttribute('aria-expanded', 'false')
    expect(dynamicsPanel()).toHaveAttribute('hidden')
    expect(note).not.toBeVisible()
    expect(note).toHaveValue('折叠后仍保留的草稿')

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('记进展')).toHaveValue('折叠后仍保留的草稿')
  })

  it.each([
    { name: 'ready', fixture: readyGoal(), open: 'steps' },
    { name: 'waiting', fixture: waitingCard(), open: 'waiting' },
    { name: 'blocked', fixture: blockedCard(), open: 'waiting' },
    { name: 'closed', fixture: closedCard(), open: 'steps' },
  ])('auto-expands $name → $open and keeps the other three collapsed with real summaries', ({ fixture, open }) => {
    renderCard({ fixture })
    for (const id of ['steps', 'waiting', 'acceptance', 'relations']) {
      expect(head(id)).toHaveAttribute('aria-expanded', id === open ? 'true' : 'false')
    }
    expect(section(open).querySelector('.task-card-section-badge')).toBeInTheDocument()
    // One auto-open section is the real default; section count no longer changes width.
    expect(card().querySelectorAll('.task-card-section-head[aria-expanded="true"]')).toHaveLength(1)
    expect(card()).not.toHaveClass('is-expanded')
  })

  it('keeps one constant 620px desktop width at rest / one / two open sections', () => {
    const css = readFileSync('src/web/styles.css', 'utf8')
    const inspectorSource = readFileSync('src/web/components/inspector/TaskInspector.tsx', 'utf8')
    expect(css).toMatch(/--card-width:\s*620px/)
    // No expanded-width switch and no dead class left behind for it.
    expect(css).not.toContain('--card-width-expanded')
    expect(css).not.toContain('.task-inspector.is-expanded')
    expect(inspectorSource).not.toContain("' is-expanded'")

    renderCard()
    const openHeads = () => document.querySelectorAll('.task-card-section-head[aria-expanded="true"]')
    expect(openHeads()).toHaveLength(1)
    fireEvent.click(head('steps'))
    expect(openHeads()).toHaveLength(0)
    expect(card()).not.toHaveClass('is-expanded')
    fireEvent.click(head('waiting'))
    fireEvent.click(head('acceptance'))
    expect(openHeads()).toHaveLength(2)
    expect(card()).not.toHaveClass('is-expanded')
  })

  it('lets a manual toggle win over the auto-expanded section', () => {
    renderCard()
    expect(head('steps')).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(head('steps'))
    fireEvent.click(head('acceptance'))
    expect(head('steps')).toHaveAttribute('aria-expanded', 'false')
    expect(head('acceptance')).toHaveAttribute('aria-expanded', 'true')
    cleanup()
    renderCard({ fixture: waitingCard() })
    expect(head('waiting')).toHaveAttribute('aria-expanded', 'true')
  })

  it('shows an empty-waiting ＋ 添加 badge and always-inline inputs when expanded', () => {
    const fixture = readyGoal()
    fixture.task = { ...fixture.task, waitingFor: null }
    renderCard({ fixture })
    expect(section('waiting').querySelector('.task-card-section-badge')).toHaveTextContent('＋ 添加')
    expand('waiting')
    expect(screen.getByLabelText('等待谁（人名）')).toBeVisible()
    expect(screen.getByLabelText('跟进日期')).toBeVisible()
    expect(screen.queryByRole('button', { name: '设置等待' })).not.toBeInTheDocument()
  })

  it('offers inline add rows for empty steps, acceptance and the folded dynamics panel', () => {
    const bare = makeTask({ id: 'bare-task', title: '空白任务' })
    renderCard({ fixture: { task: bare, snapshot: { revision: 1, tasks: [bare], dependencies: [], progressEntries: [] } } })
    for (const id of ['steps', 'acceptance', 'dynamics']) {
      expand(id)
      expect(section(id).querySelector('.card-add-form')).toBeInTheDocument()
    }
    expect(sectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
    expect(dynamicsEntry()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByLabelText('添加步骤')).toBeVisible()
    expect(screen.getByLabelText('添加验收条件')).toBeVisible()
    expect(screen.getByLabelText('记进展')).toBeVisible()
    // The empty-state add row stays the only acceptance affordance until a row exists.
    expect(section('acceptance').querySelectorAll('.card-criterion-delete')).toHaveLength(0)
  })

  it('adds a step from the inline add row using task.create', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue('new-step' as ReturnType<typeof crypto.randomUUID>)
    renderCard({ submitCommand })
    await user.type(screen.getByLabelText('添加步骤'), '合入后验证')
    fireEvent.keyDown(screen.getByLabelText('添加步骤'), { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    const [operations, reason] = submitCommand.mock.calls[0]
    expect(reason).toBe('添加步骤')
    expect(operations[0]).toMatchObject({
      type: 'task.create',
      input: { id: 'new-step', title: '合入后验证', parentId: 'card-task', templateId: 'development', nextAction: '合入后验证' },
    })
    expect(uuid).toHaveBeenCalled()
  })

  it('keeps a typed step name on a failed command and clears it only after success', async () => {
    const submitCommand = failingSubmit()
    const user = userEvent.setup()
    renderCard({ submitCommand })
    const input = screen.getByLabelText('添加步骤')
    await user.type(input, '失败后保留的新步骤')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('添加步骤')).toHaveValue('失败后保留的新步骤')

    // A retry with the retained draft succeeds and only then empties the composer.
    submitCommand.mockResolvedValue(true)
    fireEvent.keyDown(screen.getByLabelText('添加步骤'), { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByLabelText('添加步骤')).toHaveValue(''))
  })

  it('keeps a typed acceptance criterion on a failed command and clears it only after success', async () => {
    const submitCommand = failingSubmit()
    const user = userEvent.setup()
    renderCard({ submitCommand })
    expand('acceptance')
    const input = screen.getByLabelText('添加验收条件')
    await user.type(input, '失败后保留的验收条件')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('添加验收条件')).toHaveValue('失败后保留的验收条件')

    submitCommand.mockResolvedValue(true)
    fireEvent.keyDown(screen.getByLabelText('添加验收条件'), { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByLabelText('添加验收条件')).toHaveValue(''))
  })

  it('saves a renamed step as it is typed and closes on Enter', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ autoSave })
    await user.click(screen.getByRole('button', { name: '编辑步骤：权限检视' }))
    const editor = screen.getByLabelText('步骤名称')
    await user.clear(editor)
    await user.type(editor, '失败后保留的重命名')
    // Every keystroke is queued.
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: 'step-b', patch: { title: '失败后保留的重命名' } },
    ])

    await user.keyboard('{Enter}')
    expect(screen.queryByLabelText('步骤名称')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑步骤：权限检视' })).toBeInTheDocument()
  })

  it('sets and clears an external wait from the always-inline inputs', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const fixture = waitingCard()
    renderCard({ fixture, submitCommand, autoSave })
    expect(screen.getByLabelText('等待谁（人名）')).toHaveValue('王检视')
    await user.clear(screen.getByLabelText('跟进日期'))
    await user.type(screen.getByLabelText('跟进日期'), '2026-12-10')
    // The date is queued as it is typed; there is no save button.
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'wait-task',
      patch: { waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-10', note: '' } },
    }])
    expect(screen.queryByRole('button', { name: '保存等待' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '解除等待' }))
    expect(submitCommand).toHaveBeenLastCalledWith([{
      type: 'task.update', taskId: 'wait-task', patch: { waitingFor: null },
    }], '更新等待与跟进')
  })

  it('shows today when 等待开始 is cleared: a wait always has a start date', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ fixture: waitingCard(), autoSave })
    expand('waiting')

    await user.clear(screen.getByLabelText('等待开始'))

    const today = localDateInput(new Date())
    expect(screen.getByLabelText('等待开始')).toHaveValue(today)
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'wait-task',
      patch: { waitingFor: { person: '王检视', since: today, nextFollowUp: '2026-12-06', note: '' } },
    }])
  })

  it('adds an acceptance criterion from the inline add row', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const uuid = vi.spyOn(crypto, 'randomUUID').mockReturnValue('new-criterion' as ReturnType<typeof crypto.randomUUID>)
    renderCard({ submitCommand })
    expand('acceptance')
    await user.type(screen.getByLabelText('添加验收条件'), '鉴权用例全绿')
    fireEvent.keyDown(screen.getByLabelText('添加验收条件'), { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(submitCommand.mock.calls[0][0]).toEqual([{
      type: 'criterion.upsert', taskId: 'card-task', criterion: { id: 'new-criterion', text: '鉴权用例全绿', required: true },
    }])
    expect(uuid).toHaveBeenCalled()
  })

  it('toggles and renames acceptance criteria inline with the existing operations', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const fixture = readyGoal()
    fixture.task = {
      ...fixture.task,
      criteria: [{ id: 'c1', text: '代码已检视', required: true, satisfied: false }],
    }
    renderCard({ fixture, submitCommand, autoSave })
    expand('acceptance')
    const progress = section('acceptance')
    expect(within(progress).getByText('验收 0/1 满足')).toBeInTheDocument()
    expect(progress.querySelector('.card-accept-bar')).toBeInTheDocument()
    // The new delete affordance does not displace or intercept toggle/rename.
    expect(within(progress).getByRole('button', { name: '删除验收条件：代码已检视' })).toBeInTheDocument()

    await user.click(screen.getByRole('checkbox', { name: '验收条件：代码已检视' }))
    expect(submitCommand).toHaveBeenLastCalledWith([{
      type: 'criterion.mark', taskId: 'card-task', criterionId: 'c1', satisfied: true, source: 'human-report',
    }], '更新验收条件')

    await user.click(screen.getByRole('button', { name: '编辑验收条件：代码已检视' }))
    const editor = screen.getByLabelText('验收条件名称')
    await user.clear(editor)
    await user.type(editor, '代码已双人检视')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'criterion.upsert', taskId: 'card-task', criterion: { id: 'c1', text: '代码已双人检视', required: true },
    }])
    await user.keyboard('{Enter}')
    expect(screen.queryByLabelText('验收条件名称')).not.toBeInTheDocument()
  })

  it('deletes a saved acceptance criterion with criterion.remove, then drops the row and refreshes the badge', async () => {
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    const fixture = acceptanceCard()
    const view = renderCard({ fixture, submitCommand })
    expand('acceptance')
    expect(section('acceptance').querySelectorAll('.card-criterion-row')).toHaveLength(2)
    expect(within(section('acceptance')).getByText('验收 1/2 满足')).toBeInTheDocument()
    expect(section('acceptance').querySelector('.task-card-section-badge')).toHaveTextContent('1/2 满足')

    const removeButton = within(section('acceptance')).getByRole('button', { name: '删除验收条件：代码已检视' })
    expect(removeButton).toHaveAttribute('title', '删除')
    await user.click(removeButton)
    await waitFor(() => expect(submitCommand).toHaveBeenLastCalledWith([{
      type: 'criterion.remove', taskId: 'card-task', criterionId: 'c1',
    }], '删除验收条件'))
    // History undo is the safety net: deleting needs no extra confirm.
    expect(confirm).not.toHaveBeenCalled()

    // Saved-only refresh: the row stays until the app receives the saved snapshot.
    expect(section('acceptance').querySelectorAll('.card-criterion-row')).toHaveLength(2)
    fixture.task = {
      ...fixture.task,
      criteria: fixture.task.criteria.filter((criterion) => criterion.id !== 'c1'),
    }
    rerenderSavedCard(view, fixture)
    const after = section('acceptance')
    expect(after.querySelectorAll('.card-criterion-row')).toHaveLength(1)
    expect(within(after).getByText('验收 1/1 满足')).toBeInTheDocument()
    expect(after.querySelector('.task-card-section-badge')).toHaveTextContent('1/1 满足')
    expect(within(after).queryByRole('button', { name: '删除验收条件：代码已检视' })).not.toBeInTheDocument()
  })

  it('keeps the criterion row when its delete command fails', async () => {
    const submitCommand = failingSubmit()
    const confirm = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    renderCard({ fixture: acceptanceCard(), submitCommand })
    expand('acceptance')
    const removeButton = within(section('acceptance')).getByRole('button', { name: '删除验收条件：代码已检视' })
    await user.click(removeButton)
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(section('acceptance').querySelectorAll('.card-criterion-row')).toHaveLength(2)
    expect(within(section('acceptance')).getByText('验收 1/2 满足')).toBeInTheDocument()
    expect(section('acceptance').querySelector('.task-card-section-badge')).toHaveTextContent('1/2 满足')
    expect(removeButton).toBeEnabled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('disables per-criterion delete while a command is submitting', () => {
    const fixture = acceptanceCard()
    const view = renderCard({ fixture, submitting: true })
    expand('acceptance')
    const removeButton = within(section('acceptance')).getByRole('button', { name: '删除验收条件：代码已检视' })
    expect(removeButton).toBeDisabled()
    expect(screen.getByLabelText('添加验收条件')).toBeDisabled()

    view.rerender(cardElement(fixture, view.submitCommand, { ...view.options, submitting: false }))
    expect(within(section('acceptance')).getByRole('button', { name: '删除验收条件：代码已检视' })).toBeEnabled()
  })

  it('records a note-only progress inline from the dynamics add row', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderCard({ submitCommand })
    expand('dynamics')
    await user.type(screen.getByLabelText('记进展'), '联调已通过')
    fireEvent.keyDown(screen.getByLabelText('记进展'), { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledWith([{
      type: 'progress.add', taskId: 'card-task', moveToStage: false,
      entry: { kind: 'human-report', summary: '联调已通过', observedStageId: 'implement' },
    }], '记进展'))
  })

  it('shows exactly one relative time per dynamics row with the year-less exact time on title/datetime', async () => {
    renderCard()
    expand('dynamics')
    const exact = new Date('2026-12-01T08:00:00.000Z')
    const exactText = `${exact.getMonth() + 1}月${exact.getDate()}日 ${String(exact.getHours()).padStart(2, '0')}:${String(exact.getMinutes()).padStart(2, '0')}`
    const rows = Array.from(section('dynamics').querySelectorAll<HTMLElement>('.card-dyn-row'))
    expect(rows).toHaveLength(1)
    for (const row of rows) {
      const times = row.querySelectorAll('time')
      expect(times).toHaveLength(1)
      expect(times[0]).toHaveAttribute('datetime', '2026-12-01T08:00:00.000Z')
      expect(times[0]).toHaveAttribute('title', exactText)
      expect(row.textContent).not.toContain('2026-12-01T08:00:00.000Z')
    }
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '显示精确时间' }))
    expect(section('dynamics').textContent).toContain(exactText)
    expect(section('dynamics').textContent).not.toContain('2026-12-01T08:00:00.000Z')
  })
})

describe('current-blocker highlight and drag reorder', () => {
  it('highlights the first unfinished step green for a ready task', () => {
    renderCard()
    const hot = blockers()
    expect(hot).toHaveLength(1)
    expect(hot[0]).toHaveAttribute('data-highlight', 'ready')
    expect(hot[0]).toHaveClass('card-step-row')
    expect(hot[0]).toHaveTextContent('权限检视')
  })

  it('highlights the wait row amber for waiting and red for blocked, none for closed', () => {
    const waiting = renderCard({ fixture: waitingCard() })
    expect(blockers()).toHaveLength(1)
    expect(blockers()[0]).toHaveAttribute('data-highlight', 'waiting')
    expect(blockers()[0]).toHaveClass('card-wait-row')
    waiting.unmount()

    renderCard({ fixture: blockedCard() })
    expect(blockers()).toHaveLength(1)
    expect(blockers()[0]).toHaveAttribute('data-highlight', 'blocked')
    cleanup()

    renderCard({ fixture: closedCard() })
    expect(blockers()).toHaveLength(0)
  })

  it('renames a step in place through task.update', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ autoSave })
    await user.click(screen.getByRole('button', { name: '编辑步骤：权限检视' }))
    const editor = screen.getByLabelText('步骤名称')
    await user.clear(editor)
    await user.type(editor, '双人权限检视')
    await user.keyboard('{Enter}')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'step-b', patch: { title: '双人权限检视' },
    }])
  })

  it('reorders steps by dragging the ⋮ handle using the existing task.move operation', async () => {
    const submitCommand = successfulSubmit()
    renderCard({ submitCommand })
    const rows = Array.from(section('steps').querySelectorAll<HTMLElement>('.card-step-row'))
    const grips = Array.from(section('steps').querySelectorAll<HTMLElement>('.card-step-grip'))
    expect(grips).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /上移步骤|下移步骤/ })).not.toBeInTheDocument()

    fireEvent.dragStart(grips[0])
    fireEvent.dragOver(rows[1])
    fireEvent.drop(rows[1])
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    const [operations, reason] = submitCommand.mock.calls[0]
    expect(reason).toBe('调整步骤顺序')
    expect(operations.every((operation) => operation.type === 'task.move'
      || operation.type === 'dependency.add' || operation.type === 'dependency.remove')).toBe(true)
    expect(operations.filter((operation) => operation.type === 'task.move')).toEqual([
      { type: 'task.move', taskId: 'step-b', parentId: 'card-task', order: 0 },
      { type: 'task.move', taskId: 'step-a', parentId: 'card-task', order: 1 },
    ])
  })

  it('keeps keyboard reorder on the ⋮ handle for accessibility', () => {
    const submitCommand = successfulSubmit()
    renderCard({ submitCommand })
    const grips = Array.from(section('steps').querySelectorAll<HTMLElement>('.card-step-grip'))
    fireEvent.keyDown(grips[0], { key: 'ArrowDown' })
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(submitCommand.mock.calls[0][1]).toBe('调整步骤顺序')
  })
})

describe('full history and inline add row drafts', () => {
  it('reaches the real change history through the ⋯ menu', async () => {
    const onShowHistory = vi.fn()
    const user = userEvent.setup()
    renderCard({ onShowHistory })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    await user.click(screen.getByRole('button', { name: '查看完整修改历史' }))
    expect(onShowHistory).toHaveBeenCalledTimes(1)
  })

  it('closes without asking when an inline add row has text', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ onClose })
    expand('dynamics')
    await user.type(screen.getByLabelText('记进展'), '未提交的进展草稿')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('记进展')).toHaveValue('未提交的进展草稿')
  })

  it('keeps an inline add draft when another action opens', async () => {
    const onActionChange = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderCard({ onActionChange })
    expand('dynamics')
    const note = screen.getByLabelText('记进展')
    await user.type(note, '未提交的进展草稿')

    await openStageAction(user)
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).toHaveBeenCalledWith('stage')
    expect(screen.getByLabelText('记进展')).toHaveValue('未提交的进展草稿')
  })

  it('keeps the waiting fields when another action opens: they were saved as they were typed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onActionChange = vi.fn()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderCard({ onActionChange, autoSave })
    expand('waiting')
    const person = screen.getByLabelText('等待谁（人名）')
    await user.type(person, '等王检视')
    expect(person).toHaveValue('等王检视')
    expect(autoSave).toHaveBeenCalled()
    await openStageAction(user)
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByLabelText('等待谁（人名）')).toHaveValue('等王检视')
  })

})

describe('waiting fields with an unsaved change', () => {
  it('marks the waiting fields when their save failed', async () => {
    const user = userEvent.setup()
    renderCard({ autoSaveStatus: { 'card-task:waiting:0': 'failed' } })
    expand('waiting')

    await user.type(screen.getByLabelText('等待谁（人名）'), '王检视')

    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})

describe('inline rename with an unsaved change', () => {
  it('keeps the rename editor open while its change is unsaved', async () => {
    const user = userEvent.setup()
    renderCard({ autoSaveStatus: { 'step-name-step-b:0': 'failed' } })

    await user.click(screen.getByRole('button', { name: '编辑步骤：权限检视' }))
    const editor = screen.getByLabelText('步骤名称')
    await user.type(editor, '还没保存')
    expect(screen.getByRole('status')).toHaveTextContent('未保存')

    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.getByLabelText('步骤名称')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})
