// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAvailability } from '../src/shared/availability'
import { buildAgenda } from '../src/shared/agenda'
import { deriveNextAction } from '../src/web/view-models/next-action'
import { formatAvailabilityReasons, formatCriteriaProgress, formatNextAction, formatTaskStage } from '../src/web/view-models/task-display'
import type { Operation } from '../src/shared/commands'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { TaskInspector, dueLine } from '../src/web/components/inspector/TaskInspector'
import type { CreateRelatedTask } from '../src/web/components/inspector/types'
import { buildSequenceReorderOperations } from '../src/web/components/create/create-operations'
import { useInspectorSubmission } from '../src/web/components/inspector/useInspectorSubmission'
import { clearRecordDrafts } from '../src/web/components/inspector/QuickActions'
import type { AutoSaveItem, AutoSaveStatus } from '../src/web/auto-save-queue'
import { localDateInput, makeEditorDraft } from '../src/web/components/inspector/inspector-operations'
import type { WorkspaceAction } from '../src/web/workspace/types'
import {
  WorkspaceProvider,
  useWorkspace,
  type WorkspaceContextValue,
} from '../src/web/workspace/WorkspaceContext'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { blurTextBoxOnOutsidePress } from '../src/web/workspace/blur-text-box-on-outside-press'
import { makeTask } from './factories'
import { pickTask } from './task-menu-actions'

function localStamp(iso: string): string {
  const date = new Date(iso)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

function successfulSubmit() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function openTaskEditor(user: ReturnType<typeof userEvent.setup>, title: string): Promise<HTMLElement> {
  const row = await screen.findByRole('article', { name: `简洁项：${title}` })
  row.focus()
  await user.keyboard('{Enter}')
  if (!screen.queryByLabelText('任务标题')) {
    await openCardAction(user, '打开完整编辑器')
  }
  return row
}

function liveMedia(initialMatches: boolean) {
  let matches = initialMatches
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const value = {
    get matches() { return matches },
    media: '(max-width: 800px)',
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
  } as unknown as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn(() => value))
  return (nextMatches: boolean) => {
    act(() => {
      matches = nextMatches
      for (const listener of listeners) listener({ matches } as MediaQueryListEvent)
    })
  }
}

const CARD_POSITION_KEY = 'local-workbench.card.pos'
const originalInnerWidth = window.innerWidth
const originalInnerHeight = window.innerHeight
const resizeObserverCallbacks = new Set<() => void>()

function stubResizeObserver() {
  class StubResizeObserver {
    private readonly callback: () => void
    constructor(callback: ResizeObserverCallback) {
      this.callback = () => callback([], this as unknown as ResizeObserver)
    }
    observe(_target: Element) { resizeObserverCallbacks.add(this.callback) }
    unobserve(_target: Element) { /* not needed by the card */ }
    disconnect() { resizeObserverCallbacks.delete(this.callback) }
  }
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
  return () => {
    act(() => {
      for (const callback of [...resizeObserverCallbacks]) callback()
    })
  }
}

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height })
}

interface CardGeometryStub {
  width?: number
  height?: number
  expandedHeight?: number
  /** Height while sections are open, keyed by the number of expanded section heads. */
  heightForExpanded?: (expandedCount: number) => number
  defaultLeft?: number
  defaultTop?: number
}

/** jsdom has no CSS layout: read the real desktop width token from the stylesheet. */
function desktopCardWidth(): number {
  const css = readFileSync('src/web/styles.css', 'utf8')
  const match = css.match(/--card-width:\s*(\d+)px/)
  if (!match) throw new Error('Missing --card-width token in styles.css')
  return Number(match[1])
}

/** 可见即可改：描述显示区保留类名，点击它就进入就地编辑。 */
function descriptionTrigger(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.task-card-desc')
  if (!element) throw new Error('Missing .task-card-desc')
  return element
}

/** jsdom has no layout: give the floating card a realistic rect whose origin follows its inline position. */
function stubCardGeometry(options: CardGeometryStub = {}) {
  // jsdom has no layout: collapse the auto-open section so every drag/clamp pin
  // starts from the same baseline, then scale the stub rect by the live number of
  // expanded section heads. Width is constant; only height grows with sections.
  for (const head of document.querySelectorAll<HTMLElement>('.task-card-section-head[aria-expanded="true"]')) {
    fireEvent.click(head)
  }
  const card = document.querySelector<HTMLElement>('.task-card')!
  const hero = card.querySelector<HTMLElement>('.task-card-hero')!
  const width = options.width ?? desktopCardWidth()
  const height = options.height ?? 400
  const expandedHeight = options.expandedHeight ?? 700
  const defaultLeft = options.defaultLeft ?? 100
  const defaultTop = options.defaultTop ?? 100
  vi.spyOn(card, 'getBoundingClientRect').mockImplementation(() => {
    const rawLeft = Number.parseFloat(card.style.left)
    const rawTop = Number.parseFloat(card.style.top)
    const left = Number.isFinite(rawLeft) ? rawLeft : defaultLeft
    const top = Number.isFinite(rawTop) ? rawTop : defaultTop
    const expandedCount = card.querySelectorAll('.task-card-section-head[aria-expanded="true"]').length
    const actualHeight = expandedCount > 0
      ? options.heightForExpanded?.(expandedCount) ?? expandedHeight
      : height
    return {
      x: left, y: top, left, top,
      right: left + width, bottom: top + actualHeight,
      width, height: actualHeight,
      toJSON: () => ({}),
    } as DOMRect
  })
  Object.defineProperty(hero, 'setPointerCapture', { configurable: true, value: vi.fn() })
  Object.defineProperty(hero, 'releasePointerCapture', { configurable: true, value: vi.fn() })
  return { card, hero }
}

function pointerEvent(type: string, clientX: number, clientY: number, options: { button?: number; pointerType?: string } = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    button: options.button ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  Object.defineProperty(event, 'pointerType', { value: options.pointerType ?? 'mouse' })
  return event
}

function pointerDown(target: Element, clientX: number, clientY: number, options: { button?: number; pointerType?: string } = {}) {
  fireEvent(target, pointerEvent('pointerdown', clientX, clientY, options))
}

function pointerMove(target: Element, clientX: number, clientY: number) {
  fireEvent(target, pointerEvent('pointermove', clientX, clientY))
}

function pointerUp(target: Element, clientX: number, clientY: number) {
  fireEvent(target, pointerEvent('pointerup', clientX, clientY))
}

function pointerCancel(target: Element, clientX: number, clientY: number) {
  fireEvent(target, pointerEvent('pointercancel', clientX, clientY))
}

function commandResponse(snapshot: WorkspaceSnapshot, changedTaskIds: string[]) {
  return {
    result: { revision: snapshot.revision, changeSetId: `change-set-${snapshot.revision}`, changedTaskIds, undoState: { undo: null, redo: null } },
    snapshot,
  }
}

function entry(overrides: Partial<ProgressEntry> = {}): ProgressEntry {
  return {
    id: 'progress-1',
    taskId: 'task-inspected',
    kind: 'human-report',
    summary: '完成接口联调',
    observedStageId: 'build',
    externalRef: null,
    observedAt: '2026-11-19T08:00:00.000Z',
    createdAt: '2026-11-19T08:00:00.000Z',
    conflict: false,
    revision: 1,
    ...overrides,
  }
}

function richFixture() {
  const parent = makeTask({ id: 'goal', title: '工作台交付目标', templateId: 'development', stageId: 'implement' })
  const task = makeTask({
    id: 'task-inspected',
    parentId: parent.id,
    title: '完成受保护接口联调',
    description: '联调真实鉴权链路',
    outcome: '接口在真实环境可用',
    nextAction: '补充失败用例并重新验收',
    templateId: 'development',
    stageId: 'acceptance',
    priority: 'urgent',
    hardDue: '2026-11-25',
    softDue: '2026-11-23',
    plannedStart: '2026-11-18',
    plannedEnd: '2026-11-24',
    estimateMinutes: 480,
    remainingMinutes: 90,
    criteria: [
      { id: 'criterion-required', text: '代码已检视', required: true, satisfied: false },
      { id: 'criterion-optional', text: '文档已更新', required: false, satisfied: false },
    ],
    checklist: [{ id: 'checklist-test', text: '运行集成测试', done: false }],
    externalRefs: [{ kind: 'merge-request', label: 'MR !128：鉴权接口', url: 'https://example.test/mr/128' }],
    updatedAt: '2026-11-19T09:00:00.000Z',
  })
  const child = makeTask({ id: 'child', parentId: task.id, title: '补齐联调记录', nextAction: '上传记录' })
  const predecessor = makeTask({ id: 'predecessor', title: '完成鉴权开发', nextAction: '提交检视' })
  const successor = makeTask({ id: 'successor', title: '发布联调版本', nextAction: '等待建议确认' })
  const snapshot: WorkspaceSnapshot = {
    revision: 7,
    tasks: [parent, task, child, predecessor, successor],
    dependencies: [
      { id: 'dependency-confirmed', predecessorId: predecessor.id, successorId: task.id, kind: 'finish-to-start', source: 'human-report', revision: 1 },
      { id: 'dependency-suggested', predecessorId: task.id, successorId: successor.id, kind: 'finish-to-start', source: 'ai-suggested', revision: 1 },
    ],
    progressEntries: [
      entry(),
      entry({
        id: 'evidence-latest',
        kind: 'external-evidence',
        summary: '流水线通过但覆盖阶段较旧',
        observedStageId: 'build',
        externalRef: { kind: 'ci', label: 'CI 构建 #88', url: 'https://example.test/ci/88', externalId: '88' },
        observedAt: '2026-11-19T10:00:00.000Z',
        createdAt: '2026-11-19T10:01:00.000Z',
        conflict: true,
      }),
    ],
  }
  return { snapshot, task, parent, child, predecessor, successor }
}

interface RenderInspectorOptions {
  action?: WorkspaceAction | null
  task?: Task | null
  snapshot?: WorkspaceSnapshot
  submitCommand?: ReturnType<typeof successfulSubmit>
  submitting?: boolean
  commandError?: string | null
  onActionChange?: (action: WorkspaceAction | null) => void
  onClose?: () => void
  onSelectTask?: (taskId: string) => void
  onShowHistory?: () => void
  onRequestDelete?: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
  openMenu?: boolean
  autoSave?: (item: AutoSaveItem) => void
  autoSaveStatus?: Readonly<Record<string, AutoSaveStatus>>
}

function renderInspector(options: RenderInspectorOptions = {}) {
  const fixture = richFixture()
  const task = options.task === undefined ? fixture.task : options.task
  const snapshot = options.snapshot ?? fixture.snapshot
  const submitCommand = options.submitCommand ?? successfulSubmit()
  const autoSave = options.autoSave ?? vi.fn<(item: AutoSaveItem) => void>()
  const autoSaveStatus = options.autoSaveStatus ?? {}
  const utils = render(
    <TaskInspector
      task={task}
      snapshot={snapshot}
      activeAction={options.action ?? null}
      submitCommand={submitCommand}
      autoSave={autoSave}
      autoSaveStatus={autoSaveStatus}
      submitting={options.submitting}
      commandError={options.commandError}
      onActionChange={options.onActionChange ?? vi.fn()}
      onClose={options.onClose ?? vi.fn()}
      onSelectTask={options.onSelectTask ?? vi.fn()}
      onShowHistory={options.onShowHistory ?? vi.fn()}
      onRequestDelete={options.onRequestDelete}
      onCreateRelated={options.onCreateRelated}
    />,
  )
  // Legacy capability panels live behind ⋯; most existing capability tests open it first.
  if ((options.openMenu ?? true) && task) {
    const more = screen.queryByRole('button', { name: '卡片更多操作' })
    if (more && more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more)
  }
  return { ...utils, fixture, task, snapshot, submitCommand, autoSave }
}

/** Mimics the URL-driven action prop: deep links bypass the card, and onActionChange reverts it. */
function DeepLinkInspector({
  deepLinkAction,
  task,
  snapshot,
  submitCommand,
  autoSave,
  onActionChange,
}: {
  deepLinkAction: WorkspaceAction | null
  task: Task | null
  snapshot: WorkspaceSnapshot
  submitCommand: ReturnType<typeof successfulSubmit>
  autoSave?: (item: AutoSaveItem) => void
  onActionChange: (action: WorkspaceAction | null) => void
}) {
  const [action, setAction] = useState(deepLinkAction)
  const [lastDeepLink, setLastDeepLink] = useState(deepLinkAction)
  if (lastDeepLink !== deepLinkAction) {
    setLastDeepLink(deepLinkAction)
    setAction(deepLinkAction)
  }
  return (
    <TaskInspector
      task={task}
      snapshot={snapshot}
      activeAction={action}
      submitCommand={submitCommand}
      autoSave={autoSave ?? vi.fn()}
      autoSaveStatus={{}}
      onActionChange={(next) => { setAction(next); onActionChange(next) }}
      onClose={vi.fn()}
      onSelectTask={vi.fn()}
      onShowHistory={vi.fn()}
    />
  )
}

const migratedSectionNames: Record<string, string> = {
  '进展与验收': '最近动态',
  '步骤（目标）': '步骤',
}

/** 最近动态 is folded behind ⋯; its toggle replaces the old stack head. */
function openCardMoreMenuSync(): void {
  const more = screen.queryByRole('button', { name: '卡片更多操作' })
  if (more && more.getAttribute('aria-expanded') !== 'true') fireEvent.click(more)
}

function dynamicsToggle(): HTMLElement | null {
  return screen.queryByRole('button', { name: '最近动态' })
}

function cardSectionHead(name: string): HTMLElement {
  const target = migratedSectionNames[name] ?? name
  if (target === '最近动态') {
    openCardMoreMenuSync()
    const toggle = dynamicsToggle()
    if (!toggle) throw new Error('Missing ⋯ 最近动态 entry')
    return toggle
  }
  const head = Array.from(document.querySelectorAll<HTMLElement>('.task-card-section-head'))
    .find((candidate) => candidate.querySelector('.task-card-section-name')?.textContent?.trim() === target)
  if (!head) throw new Error(`Missing card section: ${target}`)
  return head
}

function expandCardSection(name: string): void {
  const head = cardSectionHead(name)
  if (head.getAttribute('aria-expanded') !== 'true') fireEvent.click(head)
}

function openCardComposer(name: string, action: string): void {
  expandCardSection(name)
  fireEvent.click(screen.getByRole('button', { name: action }))
}

async function revealCardComposer(_user: ReturnType<typeof userEvent.setup>, name: string, _action: string): Promise<void> {
  // 可见即可改: expanding the section IS revealing the composer; there is no edit-reveal button.
  expandCardSection(name)
}

function cardBadges(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.task-card-section-badge'))
    .map((badge) => badge.textContent?.trim() ?? '')
}

function cardSectionNames(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.task-card-section-name'))
    .map((name) => name.textContent?.trim() ?? '')
}

async function openCardAction(user: ReturnType<typeof userEvent.setup>, label: string): Promise<void> {
  await openCardMenu(user)
  if (!screen.queryByRole('button', { name: label })) {
    const fullEditor = screen.queryByRole('button', { name: '打开完整编辑器' })
    if (fullEditor) await user.click(fullEditor)
  }
  await user.click(screen.getByRole('button', { name: label }))
}

async function openCardMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const more = screen.getByRole('button', { name: '卡片更多操作' })
  if (more.getAttribute('aria-expanded') !== 'true') await user.click(more)
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  try { window.localStorage.clear() } catch { /* privacy mode may block storage */ }
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  clearRecordDrafts()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resizeObserverCallbacks.clear()
  try { window.localStorage.clear() } catch { /* privacy mode may block storage */ }
  setViewport(originalInnerWidth, originalInnerHeight)
  window.history.replaceState(null, '', '/')
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('task card hero auto-save', () => {
  const titleElement = () => document.querySelector<HTMLElement>('.task-card-title')!

  /** One IME composition update: the browser fires `input` with isComposing. */
  function composingInput(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const prototype = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
  }

  it('saves the committed text of an IME composition, not its half-typed letters', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(titleElement())
    const editor = screen.getByLabelText('卡片标题') as HTMLInputElement
    await user.clear(editor)
    fireEvent.compositionStart(editor)
    composingInput(editor, 'xie')
    composingInput(editor, 'xieda')
    // The browser commits the candidate text with a composing input event, then ends.
    composingInput(editor, '写下')
    expect(autoSave).not.toHaveBeenCalled()
    expect(editor).toHaveValue('写下')

    fireEvent.compositionEnd(editor)
    expect(autoSave).toHaveBeenCalledTimes(1)
    expect(autoSave.mock.calls[0][0].operations).toEqual([
      { type: 'task.update', taskId: task!.id, patch: { title: '写下' } },
    ])
  })

  it('saves each typed title character without a save button', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(titleElement())
    const editor = screen.getByLabelText('卡片标题')
    await user.clear(editor)
    await user.type(editor, '新的标题')

    expect(autoSave).toHaveBeenCalledTimes(4)
    expect(autoSave.mock.calls.map(([item]) => item.operations)).toEqual(
      ['新', '新的', '新的标', '新的标题'].map((title) => [
        { type: 'task.update', taskId: task!.id, patch: { title } },
      ]),
    )
    for (const [item] of autoSave.mock.calls) {
      expect(item.coalesceKey.startsWith(`${task!.id}:title:`)).toBe(true)
      expect(item.reason).toBe('编辑任务标题')
      expect(item.retryable).toBe(true)
    }
    expect(screen.queryByRole('button', { name: '保存标题' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消标题' })).toBeNull()
    // Typing never needs a save click: the editor is still open.
    expect(screen.getByLabelText('卡片标题')).toHaveValue('新的标题')
  })

  it('keeps the last saved title when the field is cleared and left', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(titleElement())
    await user.clear(screen.getByLabelText('卡片标题'))
    await user.click(document.body)

    expect(autoSave).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('卡片标题')).toBeNull()
    expect(titleElement()).toHaveTextContent(task!.title)
  })

  it('sends the trimmed title when the field is left with spaces', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(titleElement())
    const editor = screen.getByLabelText('卡片标题')
    await user.clear(editor)
    await user.type(editor, '  新标题  ')
    await user.click(document.body)

    // Every keystroke saved the raw text; leaving saved the trimmed title once more.
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: task!.id, patch: { title: '新标题' } },
    ])
    expect(screen.queryByLabelText('卡片标题')).toBeNull()
  })

  it('saves the description as it is typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(descriptionTrigger())
    await user.type(screen.getByLabelText('任务描述'), '补充')

    expect(autoSave.mock.calls.map(([item]) => item.operations)).toEqual(
      ['联调真实鉴权链路补', '联调真实鉴权链路补充'].map((description) => [
        { type: 'task.update', taskId: task!.id, patch: { description } },
      ]),
    )
    for (const [item] of autoSave.mock.calls) {
      expect(item.coalesceKey.startsWith(`${task!.id}:description:`)).toBe(true)
      expect(item.reason).toBe('编辑任务描述')
    }
    expect(screen.queryByRole('button', { name: '保存描述' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消描述' })).toBeNull()
  })

  it('saves a changed due date at once', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(document.querySelector<HTMLElement>('.task-card-due')!)
    fireEvent.change(screen.getByLabelText('截止日期'), { target: { value: '2026-12-31' } })

    expect(autoSave).toHaveBeenCalledTimes(1)
    expect(autoSave.mock.calls[0][0]).toMatchObject({
      operations: [{ type: 'task.update', taskId: task!.id, patch: { hardDue: '2026-12-31' } }],
      reason: '编辑任务截止',
    })
    expect(autoSave.mock.calls[0][0].coalesceKey.startsWith(`${task!.id}:due:`)).toBe(true)
    expect(screen.queryByRole('button', { name: '保存截止' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消截止' })).toBeNull()
  })
})

describe('task card full editor auto-save', () => {
  it('saves each field as it changes', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'details', openMenu: false, autoSave })

    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '新标题')
    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      operations: [{ type: 'task.update', taskId: task!.id, patch: { title: '新标题' } }],
      reason: '编辑任务',
    })
    expect(autoSave.mock.calls[0][0].coalesceKey.startsWith(`${task!.id}:title:`)).toBe(true)

    await user.selectOptions(screen.getByLabelText('优先级'), 'high')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: task!.id, patch: { priority: 'high' } },
    ])

    // Inside the planned range (2026-11-18 → 2026-11-24); a start after the end is held back instead.
    fireEvent.change(screen.getByLabelText('计划开始'), { target: { value: '2026-11-20' } })
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: task!.id, patch: { plannedStart: '2026-11-20' } },
    ])

    expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull()
    expect(screen.queryByText('Ctrl/Cmd+S 保存，Esc 取消')).toBeNull()
  })

  it('saves a criterion text as it is typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'details', openMenu: false, autoSave })

    const input = screen.getByLabelText('完成条件 1')
    await user.clear(input)
    await user.type(input, '代码已检视两遍')

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'criterion.upsert', taskId: task!.id,
      criterion: { id: 'criterion-required', text: '代码已检视两遍', required: true },
    }])
  })

  it('marks a criterion satisfied as soon as it is toggled', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'details', openMenu: false, autoSave })

    await user.click(screen.getByLabelText('条件 1 已满足'))

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'criterion.mark', taskId: task!.id, criterionId: 'criterion-required',
      satisfied: true, source: 'human-report',
    }])
  })

  it('adds a criterion only when asked', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'details', openMenu: false, submitCommand, autoSave })

    expect(submitCommand).not.toHaveBeenCalled()
    expect(autoSave).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '添加完成条件' }))
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(submitCommand.mock.calls[0][0]).toEqual([{
      type: 'criterion.upsert', taskId: task!.id,
      criterion: { id: expect.any(String), text: '', required: true },
    }])

    await user.type(screen.getByLabelText('完成条件 3'), '新条件')
    // Typing goes to the save queue, never to the command channel.
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'criterion.upsert', taskId: task!.id,
      criterion: { id: expect.any(String), text: '新条件', required: true },
    }])
  })

  it('shows the whole-number hint without saving', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderInspector({ action: 'details', openMenu: false, autoSave })

    fireEvent.change(screen.getByLabelText('进度当前值'), { target: { value: '1.5' } })

    expect(screen.getByText('请输入非负整数')).toBeVisible()
    expect(autoSave).not.toHaveBeenCalled()
  })

  it('keeps the last saved title when it is cleared and the editor is left', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'details', openMenu: false, autoSave })

    await user.clear(screen.getByLabelText('任务标题'))
    expect(autoSave).not.toHaveBeenCalled()

    await user.click(document.body)
    expect(screen.getByLabelText('任务标题')).toHaveValue(task!.title)
  })
})

describe('task card waiting fields and stage choice', () => {
  function waitingTask(overrides: Partial<Task> = {}): Task {
    return makeTask({ id: 'inline-wait', title: '内联等待', nextAction: '跟进', ...overrides })
  }

  function renderWaiting(task: Task, options: { autoSave?: (item: AutoSaveItem) => void; submitCommand?: ReturnType<typeof successfulSubmit> } = {}) {
    renderInspector({
      task, openMenu: false,
      autoSave: options.autoSave,
      submitCommand: options.submitCommand,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    expandCardSection('等待与阻塞')
  }

  it('saves the waiting fields as they are typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderWaiting(waitingTask(), { autoSave })
    const update = (waitingFor: Record<string, unknown>) => ({
      type: 'task.update', taskId: 'inline-wait', patch: { waitingFor },
    })

    await user.type(screen.getByLabelText('等待谁（人名）'), '王检视')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      update({ person: '王检视', since: localDateInput(new Date()), nextFollowUp: null, note: '' }),
    ])

    fireEvent.change(screen.getByLabelText('等待开始'), { target: { value: '2026-12-01' } })
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      update({ person: '王检视', since: '2026-12-01', nextFollowUp: null, note: '' }),
    ])

    await user.type(screen.getByLabelText('等待说明'), '第二轮意见')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      update({ person: '王检视', since: '2026-12-01', nextFollowUp: null, note: '第二轮意见' }),
    ])

    expect(autoSave.mock.calls[0][0].coalesceKey.startsWith('inline-wait:waiting:')).toBe(true)
    expect(screen.queryByRole('button', { name: '保存等待' })).toBeNull()
  })

  it('waits for the person before saving the rest', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderWaiting(waitingTask(), { autoSave })

    fireEvent.change(screen.getByLabelText('跟进日期'), { target: { value: '2026-12-05' } })
    expect(autoSave).not.toHaveBeenCalled()

    await user.type(screen.getByLabelText('等待谁（人名）'), '王检视')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'inline-wait',
      patch: { waitingFor: { person: '王检视', since: localDateInput(new Date()), nextFollowUp: '2026-12-05', note: '' } },
    }])
  })

  it('clears the wait at once', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderWaiting(waitingTask({
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-12-06', note: '' },
    }), { submitCommand })

    await user.click(screen.getByRole('button', { name: '解除等待' }))

    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.update', taskId: 'inline-wait', patch: { waitingFor: null } },
    ], '更新等待与跟进')
  })

  it('applies a chosen stage at once', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'stage', submitCommand })

    // The fixture task sits at 待验收; choosing an earlier stage records a 退回.
    await user.selectOptions(screen.getByRole('combobox', { name: '调整阶段' }), 'implement')

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: task!.id, stageId: 'implement', source: 'human-report',
      summary: '退回至实现',
    }], '人工退回阶段')
    expect(screen.queryByRole('button', { name: '确认推进' })).toBeNull()
    expect(screen.queryByRole('button', { name: '确认退回' })).toBeNull()
  })

  it('has no 设置等待与跟进 action', () => {
    renderInspector()

    expect(screen.queryByRole('button', { name: /等待与跟进/ })).toBeNull()
    expect(screen.queryByRole('heading', { name: '设置等待与跟进' })).toBeNull()
  })
})

describe('task card relations and inline rename', () => {
  it('applies a chosen parent at once', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    // The fixture's other tasks are its parent, a descendant or dependencies: none may become its parent.
    const fixture = richFixture()
    const other = makeTask({ id: 'other-goal', title: '另一个目标' })
    renderInspector({
      openMenu: false, submitCommand,
      snapshot: { ...fixture.snapshot, tasks: [...fixture.snapshot.tasks, other] },
    })
    expandCardSection('关系')

    await user.click(screen.getByRole('button', { name: '更改上级' }))
    expect(screen.queryByRole('button', { name: '确认' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    await pickTask(user, '上级任务', 'other-goal')

    expect(submitCommand).toHaveBeenCalledWith([
      { type: 'task.move', taskId: 'task-inspected', parentId: 'other-goal', order: 0 },
    ], '更改上级任务')
    expect(submitCommand).toHaveBeenCalledTimes(1)
  })

  it('adds a relation at once', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderInspector({ openMenu: false, submitCommand })
    expandCardSection('关系')

    await user.click(screen.getByRole('button', { name: '＋ 添加关系' }))
    expect(screen.queryByRole('button', { name: '确认' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    // A child of the current task: no dependency type is safe, so it is linked as 关联.
    await pickTask(user, '选择任务', 'child')

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'dependency.add', predecessorId: 'task-inspected', successorId: 'child',
      kind: 'related', role: 'manual', source: 'human-report',
    }], '添加任务关系')
    expect(submitCommand).toHaveBeenCalledTimes(1)
  })

  it('saves a step name as it is typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ openMenu: false, autoSave })
    expandCardSection('步骤')

    await user.click(screen.getByRole('button', { name: '编辑步骤：补齐联调记录' }))
    const input = screen.getByLabelText('步骤名称')
    await user.clear(input)
    await user.type(input, '补齐联调记录与回滚预案')

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: 'child', patch: { title: '补齐联调记录与回滚预案' } },
    ])
    expect(screen.queryByRole('button', { name: '取消' })).toBeNull()
    // Enter collapses the editor; nothing is submitted by it.
    await user.keyboard('{Enter}')
    expect(screen.queryByLabelText('步骤名称')).toBeNull()
    expect(screen.getByRole('button', { name: '编辑步骤：补齐联调记录' })).toBeInTheDocument()
  })

  it('saves a criterion name as it is typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ openMenu: false, autoSave })
    expandCardSection('验收')

    await user.click(screen.getByRole('button', { name: '编辑验收条件：代码已检视' }))
    const input = screen.getByLabelText('验收条件名称')
    await user.clear(input)
    await user.type(input, '代码已检视两遍')

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'criterion.upsert', taskId: 'task-inspected',
      criterion: { id: 'criterion-required', text: '代码已检视两遍', required: true },
    }])
  })

  it('keeps the last saved step name when it is cleared and left', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ openMenu: false, autoSave })
    expandCardSection('步骤')

    await user.click(screen.getByRole('button', { name: '编辑步骤：补齐联调记录' }))
    await user.clear(screen.getByLabelText('步骤名称'))
    await user.click(document.body)

    expect(autoSave).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('步骤名称')).toBeNull()
    expect(screen.getByRole('button', { name: '编辑步骤：补齐联调记录' })).toBeInTheDocument()
  })
})

describe('task card without unsaved confirms, and record drafts', () => {
  it('closes without asking when a record form has text', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderInspector({ action: 'progress', onClose })

    await user.type(screen.getByLabelText('汇报说明'), '还没提交的进展')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('switches task without asking', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    const fixture = richFixture()
    const other = makeTask({ id: 'other-task', title: '另一个任务' })
    const tasks = [fixture.task, other]
    const snapshot: WorkspaceSnapshot = { ...fixture.snapshot, tasks }
    const submitCommand = successfulSubmit()

    // The real switch path: the workspace replaces the selection while the card is open.
    function SwitchHarness() {
      const workspace = useWorkspace()
      const selected = tasks.find((candidate) => candidate.id === workspace.state.selectedTask) ?? null
      const { selectTask } = workspace
      useEffect(() => {
        selectTask(fixture.task.id, { inspector: true, action: 'progress' })
      }, [selectTask])
      return (
        <>
          <button type="button" onClick={() => selectTask(other.id, { inspector: true })}>切到另一个任务</button>
          <TaskInspector
            task={selected}
            snapshot={snapshot}
            activeAction={workspace.state.activeAction}
            submitCommand={submitCommand}
            autoSave={vi.fn()}
            autoSaveStatus={{}}
            onActionChange={vi.fn()}
            onClose={vi.fn()}
            onSelectTask={vi.fn()}
            onShowHistory={vi.fn()}
          />
        </>
      )
    }
    render(<WorkspaceProvider><SwitchHarness /></WorkspaceProvider>)

    await user.type(await screen.findByLabelText('汇报说明'), '还没提交的进展')
    await user.click(screen.getByRole('button', { name: '切到另一个任务' }))

    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByRole('complementary', { name: '任务检查器：另一个任务' })).toBeInTheDocument()
  })

  it('keeps a record draft across close and reopen', async () => {
    const user = userEvent.setup()
    const first = renderInspector({ action: 'progress' })
    await user.type(screen.getByLabelText('汇报说明'), '关掉再打开还在的草稿')
    // Closing the card unmounts it; the typed text stays with the task's record form.
    first.unmount()

    const second = renderInspector({ action: 'progress' })
    expect(screen.getByLabelText('汇报说明')).toHaveValue('关掉再打开还在的草稿')
    await user.click(screen.getByRole('button', { name: '取消操作' }))
    second.unmount()

    renderInspector({ action: 'progress' })
    expect(screen.getByLabelText('汇报说明')).toHaveValue('')
  })

  it('keeps an editor open while its change is unsaved', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({
      openMenu: false,
      autoSave,
      autoSaveStatus: { 'task-inspected:title:0': 'failed' },
    })

    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    const editor = screen.getByLabelText('卡片标题')
    await user.type(editor, '未保存的标题')
    expect(screen.getByRole('status')).toHaveTextContent('未保存')

    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.getByLabelText('卡片标题')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})

describe('hero editor when another action opens', () => {
  it('closes an open hero editor when another action opens', async () => {
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    renderInspector({ onActionChange })

    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    await user.type(screen.getByLabelText('卡片标题'), '已保存的标题')
    await user.click(screen.getByRole('button', { name: '打开完整编辑器' }))

    expect(onActionChange).toHaveBeenCalledWith('details')
    expect(screen.queryByLabelText('卡片标题')).not.toBeInTheDocument()
  })

  it('keeps an unsaved hero editor open when another action opens', async () => {
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    renderInspector({ onActionChange, autoSaveStatus: { 'task-inspected:title:0': 'failed' } })

    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    await user.type(screen.getByLabelText('卡片标题'), '未保存的标题')
    await user.click(screen.getByRole('button', { name: '打开完整编辑器' }))

    expect(onActionChange).toHaveBeenCalledWith('details')
    expect(screen.getByLabelText('卡片标题')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})

describe('hero editor while another control is pressed', () => {
  it('stays in place until a press that started on another hero control is released', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    await user.click(descriptionTrigger())
    const editor = screen.getByLabelText('任务描述')
    await user.type(editor, '已保存的描述')
    const due = document.querySelector<HTMLElement>('.task-card-due')!

    // A real press: pointerdown, focus moves (blur), pointerup, click. Collapsing
    // on the blur would move the button before its click lands.
    fireEvent.pointerDown(due)
    fireEvent.blur(editor, { relatedTarget: due })
    expect(screen.getByLabelText('任务描述')).toBeInTheDocument()

    fireEvent.pointerUp(due)
    fireEvent.click(due)
    expect(screen.getByLabelText('截止日期')).toBeInTheDocument()
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
  })

  it('collapses after a press elsewhere is released', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    await user.click(descriptionTrigger())
    const editor = screen.getByLabelText('任务描述')
    const elsewhere = document.querySelector<HTMLElement>('.task-card-section-head')!

    fireEvent.pointerDown(elsewhere)
    fireEvent.blur(editor, { relatedTarget: null })
    expect(screen.getByLabelText('任务描述')).toBeInTheDocument()

    fireEvent.pointerUp(elsewhere)
    await waitFor(() => expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument())
  })

  it('collapses at once when the keyboard moves focus away', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    await user.click(descriptionTrigger())
    const editor = screen.getByLabelText('任务描述')

    fireEvent.blur(editor, { relatedTarget: document.querySelector<HTMLElement>('.task-card-section-head') })
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
  })
})

describe('planned range and non-retryable edits', () => {
  it('hints and sends nothing when the planned start would fall after the planned end', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderInspector({ action: 'details', autoSave })
    // richFixture: plannedStart 2026-11-18, plannedEnd 2026-11-24.

    fireEvent.change(screen.getByLabelText('计划开始'), { target: { value: '2026-12-01' } })
    expect(screen.getByRole('alert')).toHaveTextContent('计划开始不能晚于计划结束')
    expect(autoSave).not.toHaveBeenCalled()

    // Fixing the other date sends both: the first edit was still unsent.
    fireEvent.change(screen.getByLabelText('计划结束'), { target: { value: '2026-12-20' } })
    expect(screen.queryByText('计划开始不能晚于计划结束')).not.toBeInTheDocument()
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'task-inspected',
      patch: { plannedStart: '2026-12-01', plannedEnd: '2026-12-20' },
    }])
  })

  it('hints and sends nothing when the hero date would break the planned range', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const fixture = richFixture()
    // The only date fact is 计划结束, so the hero edits plannedEnd.
    const task = { ...fixture.task, hardDue: null, softDue: null, plannedEnd: '2026-11-24' }
    renderInspector({
      task,
      snapshot: { ...fixture.snapshot, tasks: fixture.snapshot.tasks.map((candidate) => candidate.id === task.id ? task : candidate) },
      autoSave,
    })
    fireEvent.click(document.querySelector<HTMLElement>('.task-card-due')!)

    fireEvent.change(screen.getByLabelText('截止日期'), { target: { value: '2026-11-01' } })
    expect(screen.getByRole('alert')).toHaveTextContent('计划开始不能晚于计划结束')
    expect(autoSave).not.toHaveBeenCalled()
  })

  it('queues a criterion satisfaction as a non-retryable edit', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ action: 'details', autoSave })

    await user.click(screen.getByRole('checkbox', { name: '条件 1 已满足' }))

    expect(autoSave).toHaveBeenCalledTimes(1)
    expect(autoSave.mock.calls[0][0]).toMatchObject({ retryable: false })
  })
})

describe('task card progress row', () => {
  /** richFixture's task with progress / lifecycle overrides, in a snapshot that carries it. */
  function taskWith(overrides: Partial<Task> = {}) {
    const fixture = richFixture()
    const task = { ...fixture.task, ...overrides }
    return {
      task,
      snapshot: { ...fixture.snapshot, tasks: fixture.snapshot.tasks.map((candidate) => candidate.id === task.id ? task : candidate) },
    }
  }

  function inspectorFor(task: Task, snapshot: WorkspaceSnapshot, autoSave = vi.fn<(item: AutoSaveItem) => void>()) {
    return (
      <TaskInspector
        task={task} snapshot={snapshot} activeAction={null}
        submitCommand={vi.fn()} onActionChange={vi.fn()} onClose={vi.fn()} onSelectTask={vi.fn()} onShowHistory={vi.fn()}
        autoSave={autoSave} autoSaveStatus={{}}
      />
    )
  }

  it('offers ＋ 添加进度 and saves the pair as it is typed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ openMenu: false, autoSave })

    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')
    await user.type(screen.getByLabelText('进度总数'), '5')

    expect(autoSave.mock.calls[0][0].coalesceKey).toMatch(new RegExp(`^${task!.id}:progress:\\d+$`))
    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      reason: '更新进度',
      operations: [{ type: 'task.update', taskId: task!.id, patch: { progressCurrent: 3, progressTotal: 5 } }],
    })
    expect(screen.queryByRole('button', { name: '保存进度' })).toBeNull()
  })

  it('shows the bar with the fraction and reopens the editor with the saved values', async () => {
    const user = userEvent.setup()
    renderInspector(taskWith({ progressCurrent: 3, progressTotal: 5 }))

    const slot = screen.getByRole('button', { name: '进度 3/5' })
    expect(slot.querySelector('.concise-progress-text')).toHaveTextContent('3/5')
    expect(slot.querySelector('.concise-progress-fill')).toHaveStyle({ width: '60%' })

    await user.click(slot)
    expect(screen.getByLabelText('进度当前值')).toHaveValue(3)
    expect(screen.getByLabelText('进度总数')).toHaveValue(5)
  })

  it('removes the progress when both numbers are cleared', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ ...taskWith({ progressCurrent: 3, progressTotal: 5 }), autoSave })

    await user.click(screen.getByRole('button', { name: '进度 3/5' }))
    await user.clear(screen.getByLabelText('进度当前值'))
    await user.clear(screen.getByLabelText('进度总数'))

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: task!.id, patch: { progressCurrent: null, progressTotal: null } },
    ])
  })

  it('hints without saving when a pasted value cannot be parsed', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ autoSave })

    await user.click(screen.getByRole('button', { name: '添加进度' }))
    const current = screen.getByLabelText('进度当前值')
    // A number input reports an empty value for text it cannot parse (a pasted "3/5").
    Object.defineProperty(current, 'validity', { configurable: true, value: { badInput: true } })
    await user.type(current, '3')

    expect(screen.getByRole('alert')).toHaveTextContent('请输入非负整数')
    expect(autoSave).not.toHaveBeenCalled()
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('keeps the editor open with 未保存 while its save failed', async () => {
    const user = userEvent.setup()
    renderInspector({ autoSaveStatus: { 'task-inspected:progress:0': 'failed' } })

    await user.click(screen.getByRole('button', { name: '添加进度' }))
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
    await user.keyboard('{Escape}')
    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
  })

  it('shows no row while the full editor is open, or on a closed task without progress', () => {
    const withBar = renderInspector(taskWith({ lifecycle: 'done', progressCurrent: 5, progressTotal: 5 }))
    expect(screen.getByRole('button', { name: '进度 5/5' })).toBeInTheDocument()
    withBar.unmount()

    const closed = renderInspector(taskWith({ lifecycle: 'done' }))
    expect(screen.queryByRole('button', { name: '添加进度' })).toBeNull()
    closed.unmount()

    renderInspector({ action: 'details' })
    expect(screen.queryByRole('button', { name: '添加进度' })).toBeNull()
  })

  it('starts a fresh editor when the card switches to another task', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const view = renderInspector({ autoSave })
    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')

    const other = makeTask({ id: 'other-task', title: '另一个任务' })
    view.rerender(inspectorFor(other, { revision: 1, tasks: [other], dependencies: [], progressEntries: [] }, autoSave))

    expect(screen.queryByLabelText('进度当前值')).toBeNull()
    expect(screen.getByRole('button', { name: '添加进度' })).toBeInTheDocument()
  })

  it('keeps the text being typed when the saved value changes underneath', async () => {
    const user = userEvent.setup()
    const fixture = richFixture()
    const view = renderInspector({ task: fixture.task, snapshot: fixture.snapshot })
    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')

    const changed = { ...fixture.task, progressCurrent: 1, progressTotal: 2 }
    view.rerender(inspectorFor(changed, { ...fixture.snapshot, tasks: fixture.snapshot.tasks.map((candidate) => candidate.id === changed.id ? changed : candidate) }))

    expect(screen.getByLabelText('进度当前值')).toHaveValue(3)
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: '进度 1/2' })).toBeInTheDocument()
  })
})

describe('command error notice', () => {
  it('offers a retry hint for a failed command but not for a refused auto-save', () => {
    const refusal = renderInspector({ commandError: '服务器未接受这次修改' })
    const notice = document.querySelector('.inspector-command-error')!
    expect(notice).toHaveTextContent('服务器未接受这次修改')
    expect(notice).not.toHaveTextContent('请根据提示重试')
    refusal.unmount()

    renderInspector({ commandError: '命令提交失败，请稍后重试' })
    expect(document.querySelector('.inspector-command-error')).toHaveTextContent('请根据提示重试')
  })
})

describe('unsaved auto-save keeps its editor open', () => {
  it('keeps the full editor open while a field is unsaved', async () => {
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    renderInspector({
      action: 'details',
      onActionChange,
      autoSaveStatus: { 'task-inspected:nextAction:0': 'failed' },
    })

    const field = screen.getByLabelText('下一行动')
    await user.type(field, '还没保存')
    expect(screen.getByRole('status')).toHaveTextContent('未保存')

    await user.click(screen.getByRole('button', { name: '关闭编辑器' }))
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(onActionChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('下一行动')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})

describe('record drafts of the other two record forms', () => {
  it('keeps an evidence draft across close and reopen', async () => {
    const user = userEvent.setup()
    const first = renderInspector({ action: 'evidence' })
    await user.type(screen.getByLabelText('进展说明'), '外部来源的草稿')
    first.unmount()

    const second = renderInspector({ action: 'evidence' })
    expect(screen.getByLabelText('进展说明')).toHaveValue('外部来源的草稿')
    await user.click(screen.getByRole('button', { name: '取消操作' }))
    second.unmount()

    renderInspector({ action: 'evidence' })
    expect(screen.getByLabelText('进展说明')).toHaveValue('')
  })

  it('keeps a completion override draft across close and reopen', async () => {
    const user = userEvent.setup()
    const first = renderInspector({ action: 'complete' })
    await user.type(screen.getByLabelText('完成覆盖原因'), '先上线再补测试')
    first.unmount()

    const second = renderInspector({ action: 'complete' })
    expect(screen.getByLabelText('完成覆盖原因')).toHaveValue('先上线再补测试')
    await user.click(screen.getByRole('button', { name: '取消操作' }))
    second.unmount()

    renderInspector({ action: 'complete' })
    expect(screen.getByLabelText('完成覆盖原因')).toHaveValue('')
  })
})

describe('floating task card shell', () => {
  it('presents a visible-is-editable hero with status, black description, stage chip, due and ⋯', () => {
    const { fixture } = renderInspector({ openMenu: false })
    const card = document.querySelector<HTMLElement>('.task-card')
    expect(card).toBeInTheDocument()
    const hero = card!.querySelector<HTMLElement>('.task-card-hero')!
    expect(hero).toBeInTheDocument()
    expect(hero.querySelector('.task-card-status-dot')).toHaveClass('blocked')
    expect(within(hero).getByText('阻塞')).toBeInTheDocument()
    expect(within(hero).getByRole('heading', { name: '完成受保护接口联调' })).toBeInTheDocument()
    const description = hero.querySelector<HTMLElement>('.task-card-desc')!
    expect(description).toHaveTextContent('联调真实鉴权链路')
    expect(description.style.color).toBe('')
    // MIGRATED (label-only increment): the hero task is at the 待验收 owner gate,
    // so the chip reads 「完成任务」 with no ▾; aria-label/title still carry 当前阶段.
    const stageChip = hero.querySelector<HTMLElement>('.task-card-stage-chip')!
    expect(stageChip.textContent).toBe('完成任务')
    expect(stageChip).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    expect(within(hero).getByText(/截止 11月25日/)).toBeInTheDocument()
    expect(hero.querySelector('.task-card-more')).toBeInTheDocument()
    expect(within(hero).getByRole('button', { name: '关闭任务检查器' })).toBeInTheDocument()
    expect(hero.querySelector('.task-card-next')).toBeNull()
    expect(hero.querySelector('.task-card-next-chip')).toBeNull()
    expect(card!.querySelector('.task-card-primary')).toBeNull()
    expect(card!.querySelector('.task-card-actions')).toBeNull()
    expect(hero.textContent).not.toContain('自动取自步骤')
    expect(fixture.task.title).toBe('完成受保护接口联调')
  })

  it('renders the step marker as a truthful status link and keeps completion on the step card', async () => {
    const onSelectTask = vi.fn()
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const ready = richFixture()
    ready.snapshot.dependencies = []
    renderInspector({ onSelectTask, submitCommand, openMenu: false, snapshot: ready.snapshot })

    expandCardSection('步骤')
    const row = document.querySelector<HTMLElement>('.task-card-section[data-section-id="steps"] .is-blocker')!
    expect(row).toHaveAttribute('data-highlight', 'ready')
    expect(row).toHaveTextContent('补齐联调记录')
    const marker = screen.getByRole('button', { name: '打开步骤以推进或完成：补齐联调记录' })
    expect(marker).toHaveAttribute('title', '打开步骤以推进或完成：补齐联调记录')
    expect(marker).toHaveAttribute('data-affordance', 'link')
    expect(marker.querySelector('.card-step-open')).toHaveTextContent('↗')
    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toMatch(/\.card-step-mark\s*\{[^}]*color:\s*var\(--accent\)/)
    expect(css).toMatch(/\.card-step-mark\s*\{[^}]*cursor:\s*pointer/)
    expect(css).toMatch(/\.card-step-mark:hover[^{]*\{[^}]*text-decoration:\s*underline/)
    await user.click(marker)
    expect(onSelectTask).toHaveBeenCalledWith('child')
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('keeps a constant 620px card width at rest / one / two open sections', () => {
    renderInspector({ openMenu: false })
    const heads = Array.from(document.querySelectorAll<HTMLButtonElement>('.task-card-section-head'))
    const openHeads = () => heads.filter((head) => head.getAttribute('aria-expanded') === 'true')
    expect(openHeads()).toHaveLength(1)

    // jsdom has no CSS layout: the stub reads the real --card-width token.
    const { card } = stubCardGeometry()
    expect(openHeads()).toHaveLength(0)
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card.getBoundingClientRect().height).toBe(400)

    fireEvent.click(heads[0])
    expect(openHeads()).toHaveLength(1)
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card.getBoundingClientRect().height).toBeGreaterThan(400)

    fireEvent.click(heads[1])
    expect(openHeads()).toHaveLength(2)
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card).not.toHaveClass('is-expanded')
  })

  it('renders human stage labels instead of raw workflow ids in the expanded dynamics log', async () => {
    const user = userEvent.setup()
    const snapshot = richFixture().snapshot
    snapshot.progressEntries = [entry({ id: 'acceptance-activity', observedStageId: 'acceptance', summary: '验收记录' })]
    renderInspector({ snapshot, openMenu: false })
    expandCardSection('最近动态')
    await user.click(screen.getByRole('button', { name: '显示精确时间' }))
    const dynamics = document.querySelector<HTMLElement>('.task-card-section[data-section-id="dynamics"]')!
    expect(within(dynamics).getByText('观察阶段：待验收')).toBeVisible()
    expect(dynamics.querySelector('.card-dyn-row')!.textContent).not.toContain('acceptance')
  })

  it('keeps an inline add draft through section collapse and re-expand', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderInspector({ openMenu: false, onClose })
    expandCardSection('最近动态')
    const note = screen.getByLabelText('记进展')
    await user.type(note, '未提交的进展草稿')

    // There is no edit-reveal toggle: the form stays mounted-but-hidden while collapsed.
    expect(document.querySelector('.card-section-edit-toggle')).toBeNull()
    const head = cardSectionHead('最近动态')
    await user.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'false')
    expect(note).not.toBeVisible()
    expect(note).toHaveValue('未提交的进展草稿')
    await user.click(head)
    expect(note).toBeVisible()
    expect(note).toHaveValue('未提交的进展草稿')

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows four real section summaries at rest, one auto-open, and a folded dynamics panel on demand', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    const heads = Array.from(document.querySelectorAll<HTMLButtonElement>('.task-card-section-head'))
    expect(cardSectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
    expect(heads).toHaveLength(4)
    expect(heads.filter((head) => head.getAttribute('aria-expanded') === 'true')).toHaveLength(1)
    const badges = cardBadges()
    expect(badges).toHaveLength(4)
    expect(badges.some((badge) => badge.includes('流水线通过但覆盖阶段较旧'))).toBe(false)
    expect(badges.some((badge) => badge.includes('完成鉴权开发'))).toBe(true)
    expect(badges).toContain('0/1 完成')
    expect(badges).toContain('0/2 满足')
    expect(screen.queryByRole('button', { name: '查看完整修改历史' })).not.toBeInTheDocument()
    expect(document.querySelector('.card-section-edit-toggle')).toBeNull()

    expandCardSection('验收')
    expect(cardSectionHead('验收')).toHaveAttribute('aria-expanded', 'true')
    const acceptance = document.querySelector<HTMLElement>('.task-card-section[data-section-id="acceptance"]')!
    expect(within(acceptance).getByText('验收 0/2 满足')).toBeVisible()
    expect(acceptance.querySelector('.card-accept-bar')).toBeInTheDocument()
    expect(acceptance.querySelectorAll('.card-criterion-row')).toHaveLength(2)
    expect(acceptance.querySelector('.card-add-form')).toBeInTheDocument()

    expandCardSection('最近动态')
    expect(dynamicsToggle()).toHaveAttribute('aria-expanded', 'true')
    const dynamics = document.querySelector<HTMLElement>('.task-card-dynamics-panel')!
    expect(dynamics.previousElementSibling).toHaveClass('task-card-sections')
    expect(within(dynamics).getByLabelText('记进展')).toBeVisible()
    expect(within(dynamics).getByText('来源：CI 构建 #88')).toBeVisible()
    expect(within(dynamics).getByText('进展记录存在冲突，需人工核对')).toBeVisible()
    for (const row of dynamics.querySelectorAll('.card-dyn-row')) {
      expect(row.querySelectorAll('time')).toHaveLength(1)
    }
    await user.click(screen.getByRole('button', { name: '显示精确时间' }))
    expect(dynamics.textContent).toContain(localStamp('2026-11-19T10:00:00.000Z'))
  })

  it('keeps strict UTC evidence and a single acceptance progress line readable in the new sections', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    expandCardSection('验收')
    const acceptance = document.querySelector<HTMLElement>('.task-card-section[data-section-id="acceptance"]')!
    expect(acceptance.querySelectorAll('.card-accept-progress')).toHaveLength(1)
    expect(acceptance.querySelector('.card-accept-bar')).toBeInTheDocument()

    expandCardSection('最近动态')
    const dynamics = document.querySelector<HTMLElement>('.task-card-section[data-section-id="dynamics"]')!
    expect(dynamics).toHaveTextContent('完成接口联调')
    expect(dynamics).toHaveTextContent('来源：CI 构建 #88')
    expect(dynamics.querySelector('.card-dyn-list')).toBeInTheDocument()
    for (const row of dynamics.querySelectorAll('.card-dyn-row')) {
      expect(row.querySelectorAll('time')).toHaveLength(1)
      expect(row.querySelector('time')!.getAttribute('title')).toBeTruthy()
    }
    expect(dynamics.textContent).not.toContain('2026-11-19T10:00:00.000Z')
    await user.click(screen.getByRole('button', { name: '显示精确时间' }))
    expect(dynamics).toHaveTextContent(localStamp('2026-11-19T10:00:00.000Z'))
  })

  it('always keeps the four stack sections, with an inline add row for a leaf task with no steps', () => {
    const task = makeTask({ id: 'card-leaf', title: '叶子任务', nextAction: '推进' })
    renderInspector({ task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }, openMenu: false })
    expect(cardSectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
    expect(document.querySelectorAll('.task-card-section-head')).toHaveLength(4)
    expandCardSection('步骤')
    expect(screen.getByLabelText('添加步骤')).toBeVisible()
    expect(document.querySelectorAll('.card-step-row')).toHaveLength(0)
  })

  it('hides empty values but gives empty hero fields real in-place add affordances', async () => {
    const user = userEvent.setup()
    const submitCommand = successfulSubmit()
    const task = makeTask({ id: 'empty-card', title: '空任务', nextAction: '' })
    renderInspector({
      task, submitCommand, openMenu: false,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    const card = document.querySelector<HTMLElement>('.task-card')!
    expect(card.textContent).not.toContain('暂无描述')
    expect(card.textContent).not.toContain('截止 未设置')
    expect(card.textContent).not.toContain('暂无记录')
    expect(card.textContent).not.toContain('暂无等待或阻塞原因')
    expect(card.textContent).not.toContain('下一步：—')
    expect(card.querySelector('.task-card-desc')).toBeNull()
    expect(card.querySelector('.task-card-due')).toBeNull()
    expect(card.querySelector('.task-card-next-add')).toBeNull()
    // 空字段不占位 ≠ 空字段不可改：两个紧凑按钮是真实入口，复用现有 hero 编辑器。
    const addDescription = screen.getByRole('button', { name: '添加描述' })
    const addDue = screen.getByRole('button', { name: '添加截止' })
    expect(addDescription).toHaveTextContent('＋ 添加描述')
    expect(addDue).toHaveTextContent('＋ 截止')
    expect(card.querySelector('.task-card-desc-add')).toBe(addDescription)
    expect(card.querySelector('.task-card-due-add')).toBe(addDue)
    await user.click(addDescription)
    expect(screen.getByLabelText('任务描述')).toBeVisible()
    await user.keyboard('{Escape}')
    await user.click(addDue)
    expect(screen.getByLabelText('截止日期')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(cardSectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
    expect(cardBadges()).toContain('＋ 添加')

    // 可见即可改: the title is a click-to-edit field, and every empty section is an add row.
    await user.click(card.querySelector<HTMLElement>('.task-card-title')!)
    expect(screen.getByLabelText('卡片标题')).toBeVisible()
    await user.keyboard('{Escape}')
    expandCardSection('等待与阻塞')
    expect(screen.getByLabelText('等待谁（人名）')).toBeVisible()
    expandCardSection('验收')
    expect(screen.getByLabelText('添加验收条件')).toBeVisible()
    expandCardSection('最近动态')
    expect(screen.getByLabelText('记进展')).toBeVisible()
  })

  it('retains an inline add draft when its command fails while the banner promises retained drafts', async () => {
    const submitCommand = successfulSubmit()
    submitCommand.mockResolvedValue(false)
    const user = userEvent.setup()
    renderInspector({ openMenu: false, submitCommand, commandError: '命令提交失败，请稍后重试' })
    expect(screen.getByText(/草稿和当前数据已保留/)).toBeInTheDocument()
    const input = screen.getByLabelText('添加步骤')
    await user.type(input, '失败后必须保留的步骤')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('添加步骤')).toHaveValue('失败后必须保留的步骤')

    submitCommand.mockResolvedValue(true)
    fireEvent.keyDown(screen.getByLabelText('添加步骤'), { key: 'Enter' })
    await waitFor(() => expect(submitCommand).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByLabelText('添加步骤')).toHaveValue(''))
  })

  it('writes the displayed hero date back to the field it came from', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const task = makeTask({
      id: 'soft-due-inspector', title: '软提醒任务', description: '软提醒日期',
      hardDue: null, softDue: '2026-12-06',
    })
    renderInspector({
      task, openMenu: false, autoSave,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    const due = document.querySelector<HTMLElement>('.task-card .task-card-due')!
    expect(due).toHaveTextContent('软提醒 12月6日')
    await user.click(due)
    expect(screen.getByLabelText('截止日期')).toHaveValue('2026-12-06')
    await user.clear(screen.getByLabelText('截止日期'))
    await user.type(screen.getByLabelText('截止日期'), '2026-12-20')
    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      operations: [{ type: 'task.update', taskId: 'soft-due-inspector', patch: { softDue: '2026-12-20' } }],
      reason: '编辑任务截止',
    })
    expect(screen.queryByRole('button', { name: '保存截止' })).toBeNull()
  })

  it('uses the shared local day and omits the due line when no date fact exists', () => {
    const localMidnight = new Date(2026, 11, 3, 0, 30)
    const task = makeTask({ id: 'local-day', title: '本地日期', plannedStart: '2026-12-03' })
    expect(dueLine(task, localMidnight)).toBe('')
    expect(dueLine({ ...task, plannedStart: '2026-12-04' }, localMidnight))
      .toBe('未来 · 计划开始：12月4日')
    expect(dueLine({ ...task, hardDue: '2026-12-05' }, localMidnight))
      .toContain('截止 12月5日')
  })

  it('shows a waiting person and follow-up as the section summary when present', () => {
    const task = makeTask({
      id: 'waiting-summary', title: '等待摘要', nextAction: '跟进',
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-11-20', note: '第二轮意见' },
    })
    renderInspector({
      task, openMenu: false,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    expect(cardBadges()).toContain('等待 王检视 · 跟进 11月20日')
  })

  it('keeps every empty section to a clean line plus an always-inline add input', () => {
    const task = makeTask({ id: 'empty-sections', title: '空分区', nextAction: '推进' })
    renderInspector({
      task, openMenu: false,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })

    expandCardSection('最近动态')
    expect(screen.getByText('当前没有进展记录。')).toBeVisible()
    expect(screen.getByLabelText('记进展')).toBeVisible()

    expandCardSection('等待与阻塞')
    expect(screen.getByLabelText('等待谁（人名）')).toBeVisible()
    expect(screen.getByLabelText('跟进日期')).toBeVisible()

    expandCardSection('验收')
    expect(screen.getByText('验收 0/0 满足')).toBeVisible()
    expect(screen.getByLabelText('添加验收条件')).toBeVisible()

    expandCardSection('步骤')
    expect(screen.getByLabelText('添加步骤')).toBeVisible()
    expect(document.querySelector('.card-section-edit-toggle')).toBeNull()
    // 最近动态 is opened through ⋯, so the history entry is now legitimately visible.
    expect(screen.getByRole('button', { name: '查看完整修改历史' })).toBeVisible()
  })

  it('edits the hero description inline through the auto-save queue', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { fixture } = renderInspector({ autoSave })

    await user.click(descriptionTrigger())
    const editor = screen.getByLabelText('任务描述')
    expect(editor).toHaveValue('联调真实鉴权链路')
    await user.clear(editor)
    await user.type(editor, '联调真实鉴权链路与回滚预案')

    expect(autoSave.mock.calls.at(-1)![0]).toMatchObject({
      operations: [{
        type: 'task.update', taskId: fixture.task.id,
        patch: { description: '联调真实鉴权链路与回滚预案' },
      }],
      reason: '编辑任务描述',
    })
    expect(screen.queryByRole('button', { name: '保存描述' })).toBeNull()
    expect(screen.queryByRole('button', { name: '取消描述' })).toBeNull()
  })

  it('closes without asking when the description was saved as it was typed', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ onClose, autoSave })

    await user.click(descriptionTrigger())
    await user.type(screen.getByLabelText('任务描述'), '已自动保存的草稿')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'task-inspected',
      patch: { description: '联调真实鉴权链路已自动保存的草稿' },
    }])
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('never asks about the inline description while the full editor is used', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ action: 'details', autoSave })

    await user.click(descriptionTrigger())
    await user.type(screen.getByLabelText('任务描述'), '已自动保存的描述草稿')
    await user.type(screen.getByLabelText('任务标题'), '刚改好的标题')

    expect(confirm).not.toHaveBeenCalled()
    // The description was queued as it was typed; moving into the form closed its editor.
    expect(autoSave.mock.calls.some(([item]) => JSON.stringify(item.operations)
      .includes('联调真实鉴权链路已自动保存的描述草稿'))).toBe(true)
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()
  })

  it('accepts a deep-link action change without asking: the inline description was saved as it was typed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    const fixture = richFixture()
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const renderWithDeepLink = (deepLinkAction: WorkspaceAction | null) => (
      <DeepLinkInspector
        deepLinkAction={deepLinkAction}
        task={fixture.task}
        snapshot={fixture.snapshot}
        submitCommand={submitCommand}
        autoSave={autoSave}
        onActionChange={onActionChange}
      />
    )
    const view = render(renderWithDeepLink(null))

    await user.click(descriptionTrigger())
    await user.type(screen.getByLabelText('任务描述'), '深链草稿')
    const rerenderWithAction = async (action: WorkspaceAction | null) => {
      await act(async () => { view.rerender(renderWithDeepLink(action)) })
    }

    await rerenderWithAction('progress')
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).not.toHaveBeenCalled()
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'task-inspected', patch: { description: '联调真实鉴权链路深链草稿' },
    }])
    await waitFor(() => expect(screen.getByLabelText('汇报说明')).toBeVisible())
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()

    await rerenderWithAction('evidence')
    expect(confirm).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument())
    expect(screen.getByLabelText('进展来源')).toBeVisible()
  })

  it('leaves no stale focus hand-back or offset when an open description editor is dropped', async () => {
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const setter = vi.spyOn(Element.prototype, 'scrollTop', 'set')
    const fixture = richFixture()
    const renderWith = (action: WorkspaceAction | null, task: Task = fixture.task) => (
      <DeepLinkInspector
        deepLinkAction={action}
        task={task}
        snapshot={fixture.snapshot}
        submitCommand={submitCommand}
        onActionChange={vi.fn()}
      />
    )
    const view = render(renderWith(null))
    const user = userEvent.setup()

    await user.click(descriptionTrigger())
    const editor = screen.getByLabelText('任务描述') as HTMLTextAreaElement
    Object.defineProperty(editor, 'scrollTop', { configurable: true, writable: true, value: 240 })
    fireEvent.scroll(editor)

    // An action change drops the open editor; nothing is unsaved, so nothing is asked.
    await act(async () => { view.rerender(renderWith('details')) })
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByLabelText('任务标题')).toBeInTheDocument()
    expect(screen.queryByLabelText('任务描述')).not.toBeInTheDocument()

    setter.mockClear()
    ;(document.activeElement as HTMLElement | null)?.blur()
    const other = makeTask({ id: 'other-task', title: '另一个任务', description: '另一段描述' })
    await act(async () => { view.rerender(renderWith('details', other)) })

    // The dropped draft's marker must not fire on the NEXT task's display.
    expect(setter).not.toHaveBeenCalledWith(240)
    expect(document.activeElement?.classList.contains('task-card-desc')).toBe(false)
  })

  it('does not steal focus when switching to a task with no description while the editor is open', async () => {
    const first = makeTask({ id: 'focus-a', title: '任务 A', description: '一段描述' })
    const second = makeTask({ id: 'focus-b', title: '任务 B', description: '' })
    const fixture = { revision: 0, tasks: [first, second], dependencies: [], progressEntries: [] }
    const submitCommand = successfulSubmit()
    const renderWith = (task: Task) => (
      <TaskInspector
        task={task} snapshot={fixture} activeAction={null} submitCommand={submitCommand}
        onActionChange={vi.fn()} onClose={vi.fn()} onSelectTask={vi.fn()} onShowHistory={vi.fn()}
       autoSave={vi.fn()} autoSaveStatus={{}} />
    )
    const view = render(renderWith(first))
    const user = userEvent.setup()
    // A's display has focus, then the inline description editor opens from it.
    descriptionTrigger().focus()
    fireEvent.keyDown(descriptionTrigger(), { key: 'Enter' })
    expect(screen.getByLabelText('任务描述')).toBeInTheDocument()
    const probe = document.createElement('button')
    probe.textContent = '外部焦点探针'
    document.body.appendChild(probe)
    probe.focus()

    await act(async () => { view.rerender(renderWith(second)) })
    expect(screen.getByRole('button', { name: '添加描述' })).toBeInTheDocument()
    // The description hand-back belongs to A: it must not jump to B's add button.
    // The pre-existing task-switch effect still focuses 关闭任务检查器 (its deps
    // include task?.id), so "not inside the card" is not reachable here.
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: '添加描述' }))
    expect(document.activeElement?.getAttribute('aria-label')).toBe('关闭任务检查器')
    expect(document.activeElement).not.toBe(probe)
    probe.remove()
  })

  it('switches a programmatic action change without asking and keeps the draft of the form it leaves', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    const fixture = richFixture()
    const submitCommand = successfulSubmit()
    const renderWithDeepLink = (deepLinkAction: WorkspaceAction | null) => (
      <DeepLinkInspector
        deepLinkAction={deepLinkAction}
        task={fixture.task}
        snapshot={fixture.snapshot}
        submitCommand={submitCommand}
        onActionChange={onActionChange}
      />
    )
    const view = render(renderWithDeepLink('progress'))

    await user.type(screen.getByLabelText('汇报说明'), '未提交的进展草稿')
    const rerenderWithAction = async (action: WorkspaceAction | null) => {
      await act(async () => { view.rerender(renderWithDeepLink(action)) })
    }

    await rerenderWithAction('evidence')
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('进展说明')).toBeInTheDocument()

    await rerenderWithAction('progress')
    expect(confirm).not.toHaveBeenCalled()
    expect(screen.getByLabelText('汇报说明')).toHaveValue('未提交的进展草稿')
  })

  it('leaves no consumable confirmation marker after a clean guarded selection change', () => {
    let workspace: WorkspaceContextValue | null = null
    function Probe() {
      const value = useWorkspace()
      workspace = value
      useEffect(() => value.registerSelectionGuard(() => true), [value.registerSelectionGuard])
      return null
    }
    render(<WorkspaceProvider><Probe /></WorkspaceProvider>)

    act(() => workspace!.selectTask('task-1', { inspector: true, action: 'details' }))
    act(() => workspace!.selectTask(null))

    expect(workspace!.consumeConfirmedActionChange('task-1', 'details')).toBe(false)
    expect(workspace!.consumeConfirmedActionChange(null, null)).toBe(false)
  })

  it('leaves the inline description open on Ctrl+S and submits nothing', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ action: 'progress', submitCommand, autoSave })

    const summary = screen.getByLabelText('汇报说明')
    await user.type(summary, '未提交的进展草稿')
    await user.click(descriptionTrigger())
    const descriptionEditor = screen.getByLabelText('任务描述')
    await user.clear(descriptionEditor)
    await user.type(descriptionEditor, '键盘收起的描述')

    fireEvent.keyDown(descriptionEditor, { key: 's', ctrlKey: true })
    // The text was queued as it was typed; Ctrl+S neither submits the record form nor ends the edit.
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: 'task-inspected', patch: { description: '键盘收起的描述' },
    }])
    expect(submitCommand).not.toHaveBeenCalled()
    expect(summary).toHaveValue('未提交的进展草稿')
    expect(screen.getByLabelText('任务描述')).toBeInTheDocument()
  })

  it('shows only hero, ⋯ and collapsed sections at rest, with a real 关系 summary badge', async () => {
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    renderInspector({ onRequestDelete: vi.fn(), onCreateRelated: vi.fn(), onActionChange, openMenu: false })
    const card = document.querySelector<HTMLElement>('.task-card')!

    expect(card.querySelector('.task-card-hero')).toBeInTheDocument()
    expect(card.querySelector('.task-card-actions')).toBeNull()
    expect(card.querySelector('.task-card-meta .task-card-stage-chip')).toBeInTheDocument()
    expect(card.querySelector('.task-card-meta .task-card-more')).toBeInTheDocument()
    expect(card.querySelector('.task-card-section[data-section-id="relations"] .task-card-section-badge'))
      .toHaveTextContent('上游 1 · 下游 1 · 关联 0')
    expect(card.querySelector('.task-card-relations')).toBeNull()
    expect(card.querySelectorAll('.task-card-section-head')).toHaveLength(4)
    expect(screen.queryByRole('heading', { name: '概览与下一行动' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '任务关系与外部引用' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '生命周期' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理关系' })).not.toBeInTheDocument()

    await openCardMenu(user)
    expect(screen.queryByRole('button', { name: '管理关系' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
    expect(screen.getByRole('button', { name: '完成任务' })).toBeVisible()
    expect(screen.getByRole('button', { name: '归档任务' })).toBeVisible()
    // MIGRATED: ⋯ now holds actions only; no overview / second relations landmark.
    expect(screen.queryByRole('heading', { name: '概览与下一行动' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '任务关系与外部引用' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
    expect(document.querySelector('.inspector-overview')).toBeNull()
    expect(screen.getByRole('group', { name: '高级操作' })).toBeVisible()
    expect(document.querySelector('.task-card-section[data-section-id="relations"]')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '生命周期' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '打开完整编辑器' }))
    expect(onActionChange).toHaveBeenCalledWith('details')
  })

  it('⋯ opens actions and the 最近动态 entry with no information panels', async () => {
    const user = userEvent.setup()
    renderInspector({ onRequestDelete: vi.fn(), onCreateRelated: vi.fn(), openMenu: false })

    await openCardMenu(user)
    expect(screen.getByRole('button', { name: '卡片更多操作' })).toHaveAttribute('aria-expanded', 'true')
    // No overview panel, no legacy relations reading surface in the ⋯ expansion.
    expect(screen.queryByRole('heading', { name: '概览与下一行动' })).not.toBeInTheDocument()
    for (const selector of [
      '.inspector-overview', '.inspector-status-line', '.inspector-availability-reasons',
      '.inspector-child-summary', '.inspector-more-menu', '.inspector-relations',
    ]) expect(document.querySelector(selector), selector).toBeNull()
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '任务关系与外部引用' })).not.toBeInTheDocument()

    // Every retained action, the folded dynamics panel and the visible 关系 section stay.
    expect(screen.getByRole('group', { name: '任务操作' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '高级操作' })).toBeInTheDocument()
    for (const label of [
      '最近动态', '重置位置', '打开完整编辑器', '查看完整修改历史', '完成任务', '归档任务',
      '记录进展', '记进展（外部来源）', '推进阶段',
    ]) expect(screen.getByRole('button', { name: label }), label).toBeVisible()
    expect(screen.getByRole('heading', { name: '生命周期' })).toBeVisible()
    expect(document.querySelector('.task-card-dynamics-panel')).toBeInTheDocument()
    expect(document.querySelector('.task-card-section[data-section-id="relations"]')).toBeInTheDocument()

    // Relation management stays where it was, and ⋯ never adds a second landmark.
    expandCardSection('关系')
    expect(screen.getAllByRole('region', { name: '任务关系与外部引用' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: '新建前置任务' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
  })

  it('advances one ALL-DONE ordinary stage directly from the chip while arbitrary stage choice stays in ⋯', async () => {
    const fixture = richFixture()
    // The chip stays instant only when no gate stage and no unfinished work applies.
    const allDoneSnapshot: WorkspaceSnapshot = {
      ...fixture.snapshot,
      tasks: fixture.snapshot.tasks.map((candidate) => candidate.parentId === fixture.parent.id
        ? { ...candidate, lifecycle: 'done' as const }
        : candidate),
    }
    const submitCommand = successfulSubmit()
    const onActionChange = vi.fn()
    const confirm = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    renderInspector({
      task: fixture.parent, snapshot: allDoneSnapshot,
      submitCommand, onActionChange, openMenu: false,
    })
    const meta = document.querySelector<HTMLElement>('.task-card-meta')!
    const chip = meta.querySelector<HTMLElement>('.task-card-stage-chip')!
    // Non-gate dual-state pin: exact visible label, caret included (byte-identical).
    expect(chip.textContent).toBe('阶段：实现 ▾')
    expect(chip).toHaveTextContent('阶段：实现 ▾')
    await user.click(chip)
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('调整阶段')).not.toBeInTheDocument()
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: fixture.parent.id, stageId: 'build',
      source: 'human-report', summary: '推进至编译或基础验证',
    }], '人工推进阶段')
    expect(meta.querySelector('.task-card-more')).toHaveAttribute('aria-expanded', 'false')
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    expect(screen.getByRole('button', { name: /^推进阶段$/ })).toBeVisible()
    expect(screen.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
  })

  it('keeps the blocked-advance confirm for an instant chip advance', async () => {
    const blocked = makeTask({ id: 'blocked-stage', title: '阻塞任务', templateId: 'development', stageId: 'implement' })
    const predecessor = makeTask({ id: 'blocked-pred', title: '未完成前置' })
    const snapshot: WorkspaceSnapshot = {
      revision: 1, tasks: [blocked, predecessor], progressEntries: [],
      dependencies: [{
        id: 'blocked-dep', predecessorId: predecessor.id, successorId: blocked.id,
        kind: 'finish-to-start', source: 'human-report', revision: 0,
      }],
    }
    const submitCommand = successfulSubmit()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderInspector({ task: blocked, snapshot, submitCommand, openMenu: false })

    await user.click(document.querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(confirm).toHaveBeenCalledWith('该任务仍被前置依赖阻塞，确认记录这次异常推进吗？')
    expect(submitCommand).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    await user.click(document.querySelector<HTMLElement>('.task-card-stage-chip')!)
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: blocked.id, stageId: 'build',
      source: 'human-report', summary: '推进至编译或基础验证',
    }], '人工推进阶段')
  })

  it('reopens a done task and restores an archived task from the ⋯ lifecycle menu', async () => {
    const done = makeTask({ id: 'done-card', title: '已完成任务', lifecycle: 'done' })
    const archived = makeTask({ id: 'archived-card', title: '已归档任务', lifecycle: 'archived' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [done, archived], dependencies: [], progressEntries: [] }
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const view = renderInspector({ task: done, snapshot, submitCommand, openMenu: false })

    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    await user.click(screen.getByRole('button', { name: '重开任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.reopen', taskId: 'done-card' }], '重开任务')

    view.rerender(
      <TaskInspector
        task={archived}
        snapshot={snapshot}
        activeAction={null}
        submitCommand={submitCommand}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
       autoSave={vi.fn()} autoSaveStatus={{}} />,
    )
    await user.click(screen.getByRole('button', { name: '恢复任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.restore', taskId: 'archived-card' }], '恢复任务')
  })

  it('keeps the mobile sheet a labeled modal dialog with the scroll lock', () => {
    liveMedia(true)
    renderInspector()
    const dialog = screen.getByRole('dialog', { name: '任务检查器：完成受保护接口联调' })
    expect(dialog).toHaveClass('task-card')
    expect(dialog).toHaveClass('is-mobile')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('clears the selection and highlight when the card is closed', async () => {
    const task = makeTask({ id: 'card-close-task', title: '关闭任务', nextAction: '推进' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    const user = userEvent.setup()
    render(<App />)

    const row = await screen.findByRole('article', { name: '简洁项：关闭任务' })
    row.focus()
    await user.keyboard('{Enter}')
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('card-close-task')
    expect(document.querySelector('.task-card')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: null, inspector: false, activeAction: null })
    expect(document.querySelector('.task-card')).toBeNull()
    expect(row).not.toHaveClass('is-selected')
  })

  it('closes the card and clears the highlight on Escape and on click-away', async () => {
    const taskA = makeTask({ id: 'card-a', title: '卡片任务甲', nextAction: '推进甲' })
    const taskB = makeTask({ id: 'card-b', title: '卡片任务乙', nextAction: '推进乙' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [taskA, taskB], dependencies: [], progressEntries: [] })
    const user = userEvent.setup()
    render(<App />)

    const rowA = await screen.findByRole('article', { name: '简洁项：卡片任务甲' })
    await user.click(rowA)
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('card-a')
    const card = document.querySelector<HTMLElement>('.task-card')!
    fireEvent.keyDown(card, { key: 'Escape' })
    expect(document.querySelector('.task-card')).toBeNull()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    expect(rowA).not.toHaveClass('is-selected')

    await user.click(rowA)
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    fireEvent.click(document.querySelector<HTMLElement>('.view-heading')!)
    expect(document.querySelector('.task-card')).toBeNull()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()

    await user.click(rowA)
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '甘特图' }))
    expect(document.querySelector('.task-card')).toBeNull()
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
  })
})

describe('truthful inspector reading and deep-linked sections', () => {
  it('omits unset facts from the hero while keeping real values in the full editor', () => {
    const bare = makeTask({ id: 'bare', title: '空任务', nextAction: '推进' })
    const snap: WorkspaceSnapshot = { revision: 1, tasks: [bare], dependencies: [], progressEntries: [] }
    const view = renderInspector({ task: bare, snapshot: snap })
    expect(screen.queryByText('未设置')).not.toBeInTheDocument()
    // No read-only facts panel: the empty hero offers a real add entry instead.
    expect(document.querySelector('.inspector-facts')).toBeNull()
    expect(document.querySelector('.task-card-due-add')).toBeInTheDocument()
    expect(formatAvailabilityReasons(snap, 'bare')).toEqual([])
    view.unmount()
    const full = makeTask({ id: 'full', title: '满任务', hardDue: '2026-12-01', estimateMinutes: 60, nextAction: '推进' })
    renderInspector({ task: full, snapshot: { revision: 1, tasks: [full], dependencies: [], progressEntries: [] } })
    expect(screen.getByRole('button', { name: '编辑截止：截止 12月1日' })).toBeVisible()
    // MIGRATED: facts no longer read in ⋯ are the same ones the retained full editor edits.
    expect(makeEditorDraft(full)).toMatchObject({ estimateMinutes: '60', remainingMinutes: '', hardDue: '2026-12-01' })
    expect(makeEditorDraft(bare)).toMatchObject({ estimateMinutes: '', remainingMinutes: '', hardDue: '' })
  })

  it('keeps the legacy outcome in task data but never as a ⋯ read-only panel', () => {
    const task = makeTask({ id: 'legacy', title: '旧任务', outcome: '旧期望结果', nextAction: '旧行动' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
    renderInspector({ task, snapshot })
    const inspector = screen.getByRole('complementary', { name: '任务检查器：旧任务' })
    // FIXTURE DOCUMENTATION (pure unit, no DB): this reads back the value the
    // test itself just seeded into its local `snapshot`; it is NOT a persistence
    // assertion. The behavior pin below is the absence of the retired read-only line.
    // MIGRATED: the removed overview was the only reader of outcome.
    expect(snapshot.tasks[0].outcome).toBe('旧期望结果')
    expect(inspector).not.toHaveTextContent('期望结果（旧）')
    expect(document.querySelector('.inspector-overview')).toBeNull()
  })

  it('omits the legacy outcome line when outcome is empty or whitespace', () => {
    for (const outcome of ['', '   ']) {
      const task = makeTask({ id: 'no-outcome', title: '无结果任务', outcome, nextAction: '行动' })
      const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
      const view = renderInspector({ task, snapshot })
      expect(screen.queryByText(/期望结果（旧）/)).not.toBeInTheDocument()
      view.unmount()
    }
  })
  it('shows real data, latest evidence, execution, relations, and activity without ID substitutes', async () => {
    const user = userEvent.setup()
    const { fixture } = renderInspector()
    // MIGRATED: the ⋯ overview is gone; the always-inline sections own the reading surfaces.
    for (const name of ['步骤', '等待与阻塞', '验收', '关系', '最近动态']) expandCardSection(name)
    await user.click(screen.getByRole('button', { name: '显示精确时间' }))
    const inspector = screen.getByRole('complementary', { name: '任务检查器：完成受保护接口联调' })
    const { task, snapshot } = fixture

    expect(inspector).toHaveTextContent('完成受保护接口联调')
    expect(screen.getByRole('button', { name: '完成任务：当前阶段 待验收' })).toBeVisible()
    expect(inspector.querySelector('.task-card-status-pill')).toHaveTextContent(/^阻塞$/)
    expect(getAvailability(snapshot, task.id)).toMatchObject({ status: 'blocked', blockingDependencyIds: ['dependency-confirmed'] })
    expect(formatAvailabilityReasons(snapshot, task.id).join('；')).toContain('完成鉴权开发')
    expect(deriveNextAction(snapshot, task)).toMatchObject({ label: '补齐联调记录', auto: true })
    expect(formatNextAction({ nextAction: deriveNextAction(snapshot, task).label })).toBe('下一步：补齐联调记录')
    expect(formatTaskStage(task)).toBe('待验收')
    expect(screen.getByRole('button', { name: '编辑截止：截止 11月25日' })).toBeVisible()
    expect(formatCriteriaProgress({
      criteriaRequired: task.criteria.filter((criterion) => criterion.required).length,
      criteriaSatisfied: task.criteria.filter((criterion) => criterion.required && criterion.satisfied).length,
    })).toBe('必需完成条件：0/1 项已满足')
    expect(inspector).toHaveTextContent('来源：CI 构建 #88')
    expect(inspector).toHaveTextContent(localStamp('2026-11-19T10:00:00.000Z'))
    expect(inspector).toHaveTextContent('进展记录存在冲突')
    expect(inspector).toHaveTextContent('验收 0/2 满足')
    expect(inspector).toHaveTextContent('工作台交付目标')
    expect(inspector).toHaveTextContent('补齐联调记录')
    expect(within(inspector).getByRole('heading', { name: '依赖于', level: 4 })).toBeInTheDocument()
    expect(within(inspector).getByRole('heading', { name: '被依赖', level: 4 })).toBeInTheDocument()
    expect(inspector).toHaveTextContent('AI 建议')
    expect(inspector).toHaveTextContent('完成鉴权开发')
    expect(inspector).toHaveTextContent('发布联调版本')
    expect(inspector).toHaveTextContent('MR !128：鉴权接口')
    expect(inspector).toHaveTextContent('完成接口联调')
    expect(inspector).not.toHaveTextContent('dependency-confirmed')
    expect(inspector).not.toHaveTextContent('predecessor')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    expect(fixture.task.title).toBe('完成受保护接口联调')
    // Facts that no longer have a ⋯ panel remain truthful in the retained full editor's draft.
    expect(makeEditorDraft(task)).toMatchObject({
      priority: 'urgent', remainingMinutes: '90', estimateMinutes: '480', hardDue: '2026-11-25',
    })
  })

  it('leaves no dynamics badge in the stack and keeps the folded parent log free of invented rows', () => {
    const fixture = richFixture()
    renderInspector({ task: fixture.parent, snapshot: fixture.snapshot, openMenu: false })
    expect(cardBadges().some((badge) => badge.includes('流水线通过但覆盖阶段较旧'))).toBe(false)
    const cardElement = document.querySelector<HTMLElement>('.task-card')!
    expect(cardElement.querySelector('.task-card-sections [data-section-id="dynamics"]')).toBeNull()
    expandCardSection('最近动态')
    const dynamics = document.querySelector<HTMLElement>('.task-card-dynamics-panel')!
    expect(within(dynamics).getByText('当前没有进展记录。')).toBeVisible()
    expect(dynamics.querySelectorAll('.card-dyn-row')).toHaveLength(0)
    expect(screen.queryByText('暂无任务活动')).not.toBeInTheDocument()
  })

  it('omits empty placeholders while keeping empty facts truthful and actions explicit', () => {
    const task = makeTask({ id: 'empty', title: '空任务', nextAction: '' })
    renderInspector({
      task, openMenu: false,
      snapshot: { revision: 0, tasks: [task], dependencies: [], progressEntries: [] },
    })
    const card = document.querySelector<HTMLElement>('.task-card')!
    expect(card.textContent).not.toContain('暂无')
    expect(card.textContent).not.toContain('未设置')
    expect(card.textContent).not.toContain('可选补一句')
    expect(card.querySelectorAll('.card-fact-entry')).toHaveLength(0)
    expect(card.textContent).not.toContain('dependency-')
    expect(screen.queryByRole('button', { name: /添加下一行动/ })).not.toBeInTheDocument()
    // 不写「暂无描述」占位，但空字段仍必须可改。
    expect(screen.getByRole('button', { name: '添加描述' })).toBeVisible()
    expect(screen.getByRole('button', { name: '添加截止' })).toBeVisible()
    expect(card.querySelector('.task-card-title')).toHaveTextContent('空任务')
    expandCardSection('最近动态')
    expect(screen.getByLabelText('记进展')).toBeVisible()
    expect(screen.queryByRole('button', { name: '记进展' })).not.toBeInTheDocument()
  })

  it('explains a missing selected task and leaves close available without fake actions', async () => {
    const onClose = vi.fn()
    renderInspector({ task: null, onClose })

    expect(screen.getByText('未找到所选任务')).toBeInTheDocument()
    expect(screen.getByText(/可能已被移除或当前数据尚未同步/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '记录进展' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    { action: 'progress' as const, label: '汇报说明', heading: '记录进展' },
    { action: 'evidence' as const, label: '进展来源', heading: '记进展（外部来源）' },
    { action: 'details' as const, label: '任务标题', heading: '编辑任务详情' },
  ])('reveals the real $action section immediately for a deep link', ({ action, label, heading }) => {
    renderInspector({ action })

    expect(screen.getByRole('heading', { name: heading })).toBeVisible()
    expect(screen.getByLabelText(label)).toBeVisible()
  })

  it('navigates to titled dependencies and retains selection when opening real history', async () => {
    const onSelectTask = vi.fn()
    const onShowHistory = vi.fn()
    const user = userEvent.setup()
    renderInspector({ onSelectTask, onShowHistory })
    // MIGRATED: titled dependency links are in the visible 关系 section.
    expandCardSection('关系')

    await user.click(screen.getByRole('button', { name: '依赖于：完成鉴权开发' }))
    expect(onSelectTask).toHaveBeenCalledWith('predecessor')
    await openCardMenu(user)
    await user.click(screen.getByRole('button', { name: '查看完整修改历史' }))
    expect(onShowHistory).toHaveBeenCalledTimes(1)
  })
})

describe('quick action command payloads', () => {
  it('submits a human progress report through the shared command function', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'progress', submitCommand })

    await user.selectOptions(screen.getByLabelText('汇报所达阶段'), 'review')
    await user.type(screen.getByLabelText('汇报说明'), '检视意见已处理')
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'progress.add',
      taskId: task!.id,
      moveToStage: true,
      entry: { kind: 'human-report', summary: '检视意见已处理', observedStageId: 'review' },
    }], '提交人工阶段汇报')
  })

  it('submits external evidence with source, observation time, and stage through the command path', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'evidence', submitCommand })

    await user.type(screen.getByLabelText('进展说明'), '流水线全部通过')
    await user.type(screen.getByLabelText('进展来源'), 'CI 构建 #99')
    await user.selectOptions(screen.getByLabelText('来源类型'), 'ci')
    await user.type(screen.getByLabelText('外部链接'), 'https://example.test/ci/99')
    await user.type(screen.getByLabelText('外部编号'), '99')
    fireEvent.change(screen.getByLabelText('进展记录时间'), { target: { value: '2026-11-19T08:30' } })
    await user.selectOptions(screen.getByLabelText('进展所达阶段'), 'verify')
    await user.click(screen.getByLabelText('按进展更新任务阶段'))
    await user.click(screen.getByRole('button', { name: '提交进展记录' }))

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'progress.add',
      taskId: task!.id,
      moveToStage: true,
      entry: {
        kind: 'external-evidence',
        summary: '流水线全部通过',
        observedStageId: 'verify',
        externalRef: {
          kind: 'ci', label: 'CI 构建 #99', url: 'https://example.test/ci/99', externalId: '99',
        },
        observedAt: new Date('2026-11-19T08:30').toISOString(),
      },
    }], '提交进展记录')
  })

  it('clears evidence dirty state after a successful nondefault-source submission', async () => {
    const submitCommand = successfulSubmit()
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderInspector({ action: 'evidence', submitCommand, onClose })

    await user.type(screen.getByLabelText('进展说明'), '仓库提交已验证')
    await user.type(screen.getByLabelText('进展来源'), '仓库提交 abc')
    await user.selectOptions(screen.getByLabelText('来源类型'), 'repository')
    await user.click(screen.getByRole('button', { name: '提交进展记录' }))
    expect(await screen.findByText('进展记录已提交，来源与时间已保存。')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('shows one acceptance progress line with inline-editable criteria rows', () => {
    renderInspector({ openMenu: false })
    expandCardSection('验收')
    const acceptance = document.querySelector<HTMLElement>('.task-card-section[data-section-id="acceptance"]')!
    expect(within(acceptance).getByText('验收 0/2 满足')).toBeInTheDocument()
    expect(acceptance.querySelector('.card-accept-bar')).toBeInTheDocument()
    expect(acceptance.querySelectorAll('.card-criterion-row input[type="checkbox"]')).toHaveLength(2)
    expect(within(acceptance).getAllByRole('checkbox')).toHaveLength(2)
    expect(screen.getByLabelText('添加验收条件')).toBeVisible()
  })

  it('preserves owner completion override validation before completing', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'complete', submitCommand })

    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('请填写完成覆盖原因')

    await user.type(screen.getByLabelText('完成覆盖原因'), '所有者接受剩余风险')
    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.complete', taskId: task!.id, overrideReason: '所有者接受剩余风险',
    }], '确认任务完成')
  })
})

describe('stage-advance and completion quick actions', () => {
  it('submits a stage advance through task.stage.change', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const task = makeTask({ id: 'stage-task', title: '推进任务', templateId: 'development', stageId: 'implement', nextAction: '推进' })
    renderInspector({ action: 'stage', task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }, submitCommand })

    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'review')

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'stage-task', stageId: 'review', source: 'human-report', summary: '推进至他人检视',
    }], '人工推进阶段')
  })

  it('confirms before advancing a blocked task to a later stage and aborts on cancel', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const predecessor = makeTask({ id: 'pred', title: '前置任务', templateId: 'development', stageId: 'implement' })
    const task = makeTask({ id: 'blocked-task', title: '受阻任务', templateId: 'development', stageId: 'implement', nextAction: '推进' })
    const snapshot: WorkspaceSnapshot = {
      revision: 1, tasks: [predecessor, task],
      dependencies: [{ id: 'dep', predecessorId: 'pred', successorId: 'blocked-task', kind: 'finish-to-start', source: 'human-report', revision: 1 }],
      progressEntries: [],
    }
    renderInspector({ action: 'stage', task, snapshot, submitCommand })

    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'review')

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('accepts a confirmed blocked forward stage change and never confirms backward rework', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const predecessor = makeTask({ id: 'pred', title: '前置任务', templateId: 'development', stageId: 'implement' })
    const task = makeTask({ id: 'blocked-task', title: '受阻任务', templateId: 'development', stageId: 'implement', nextAction: '推进' })
    const snapshot: WorkspaceSnapshot = {
      revision: 1, tasks: [predecessor, task],
      dependencies: [{ id: 'dep', predecessorId: 'pred', successorId: 'blocked-task', kind: 'finish-to-start', source: 'human-report', revision: 1 }],
      progressEntries: [],
    }
    const view = renderInspector({ action: 'stage', task, snapshot, submitCommand })

    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'review')

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(submitCommand).toHaveBeenNthCalledWith(1, [{
      type: 'task.stage.change', taskId: 'blocked-task', stageId: 'review', source: 'human-report', summary: '推进至他人检视',
    }], '人工推进阶段')

    const atAcceptance: Task = { ...task, stageId: 'acceptance' }
    const nextSnapshot: WorkspaceSnapshot = { ...snapshot, tasks: [predecessor, atAcceptance] }
    view.rerender(
      <TaskInspector
        task={atAcceptance}
        snapshot={nextSnapshot}
        activeAction="stage"
        submitCommand={submitCommand}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
       autoSave={vi.fn()} autoSaveStatus={{}} />,
    )

    // A backward choice is a regression: the summary and reason carry the truthful
    // 退回 wording, and no second confirm is asked for it.
    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'rework')

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(submitCommand).toHaveBeenCalledTimes(2)
    expect(submitCommand).toHaveBeenNthCalledWith(2, [{
      type: 'task.stage.change', taskId: 'blocked-task', stageId: 'rework', source: 'human-report', summary: '退回至按意见修改',
    }], '人工退回阶段')
  })

  it('advancing to acceptance changes stage without completing the task', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const task = makeTask({ id: 'acc-task', title: '验收任务', templateId: 'development', stageId: 'verify', nextAction: '推进' })
    renderInspector({ action: 'stage', task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }, submitCommand })

    await user.selectOptions(screen.getByLabelText('调整阶段', { selector: 'select' }), 'acceptance')

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'acc-task', stageId: 'acceptance', source: 'human-report', summary: '推进至待验收',
    }], '人工推进阶段')
    expect(submitCommand.mock.calls[0][0].some((operation) => operation.type === 'task.complete')).toBe(false)
  })

  it('requires an override reason before completing with unsatisfied required criteria', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'complete', submitCommand })

    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('请填写完成覆盖原因')

    await user.type(screen.getByLabelText('完成覆盖原因'), '所有者接受剩余风险')
    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.complete', taskId: task!.id, overrideReason: '所有者接受剩余风险',
    }], '确认任务完成')
  })

  it('completes directly when required criteria are satisfied', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const task = makeTask({ id: 'ready-task', title: '可完成任务', templateId: 'simple', stageId: 'acceptance', nextAction: '完成', criteria: [{ id: 'c', text: '条件', required: true, satisfied: true }] })
    renderInspector({ action: 'complete', task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }, submitCommand })

    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.complete', taskId: 'ready-task' }], '确认任务完成')
  })

  it('offers the completion lifecycle action only for open acceptance tasks in ⋯', async () => {
    const user = userEvent.setup()
    const acceptance = makeTask({ id: 'acc', title: '待验收', templateId: 'simple', stageId: 'acceptance', nextAction: '完成' })
    const view = renderInspector({ task: acceptance, snapshot: { revision: 1, tasks: [acceptance], dependencies: [], progressEntries: [] }, openMenu: false })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    expect(screen.getByRole('button', { name: '完成任务' })).toBeInTheDocument()
    view.unmount()
    const working = makeTask({ id: 'work', title: '执行中', templateId: 'simple', stageId: 'work', nextAction: '做' })
    renderInspector({ task: working, snapshot: { revision: 1, tasks: [working], dependencies: [], progressEntries: [] }, openMenu: false })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    expect(screen.queryByRole('button', { name: '完成任务' })).not.toBeInTheDocument()
  })
})

describe('stage chip as the visible completion entry at the owner gate', () => {
  /** URL-driven action state, so the chip can actually open the real QuickActions panel. */
  function renderLiveCard(options: {
    task: Task
    snapshot?: WorkspaceSnapshot
    submitCommand?: ReturnType<typeof successfulSubmit>
    onActionChange?: (action: WorkspaceAction | null) => void
  }) {
    const onActionChange = options.onActionChange ?? vi.fn()
    const submitCommand = options.submitCommand ?? successfulSubmit()
    const snapshot = options.snapshot ?? {
      revision: 1, tasks: [options.task], dependencies: [], progressEntries: [],
    }
    const view = render(
      <DeepLinkInspector
        deepLinkAction={null}
        task={options.task}
        snapshot={snapshot}
        submitCommand={submitCommand}
        onActionChange={onActionChange}
      />,
    )
    return { ...view, onActionChange, submitCommand, snapshot }
  }

  function chip(): HTMLElement {
    return document.querySelector<HTMLElement>('.task-card-stage-chip')!
  }

  function gateTask(overrides: Partial<Task> = {}): Task {
    return makeTask({
      id: 'gate-task', title: '待验收任务', templateId: 'simple', stageId: 'acceptance',
      nextAction: '核对结果', ...overrides,
    })
  }

  it('labels only the gate chip 完成任务 (no ▾); non-gate and closed chips keep their exact labels', () => {
    // RED pin (label-only increment): the gate is the owner completion entry, so
    // its visible text must say so and must not imply a dropdown that never existed.
    const gate = renderLiveCard({ task: gateTask() })
    expect(chip().tagName).toBe('BUTTON')
    expect(chip().textContent).toBe('完成任务')
    expect(chip().textContent).not.toContain('▾')
    expect(chip()).toHaveAttribute('title', '完成任务：当前阶段 待验收')
    expect(chip()).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    expect(chip()).toHaveAttribute('data-inspector-action', 'complete')
    gate.unmount()

    // Dual-state: an ordinary stage chip stays byte-identical, caret included.
    const work = renderLiveCard({
      task: makeTask({ id: 'label-work', title: '执行任务', templateId: 'simple', stageId: 'work' }),
    })
    expect(chip().tagName).toBe('BUTTON')
    expect(chip().textContent).toBe('阶段：进行中 ▾')
    expect(chip()).toHaveAttribute('data-inspector-action', 'stage')
    work.unmount()

    // Dual-state: a closed task renders the unchanged static span, caret included.
    const closed = renderLiveCard({ task: gateTask({ lifecycle: 'done' }) })
    expect(chip().tagName).toBe('SPAN')
    expect(chip()).toHaveAttribute('data-static', 'true')
    expect(chip().textContent).toBe('阶段：待验收 ▾')
    expect(chip()).not.toHaveAttribute('aria-label')
    closed.unmount()
  })

  it('opens the existing 确认完成 panel from the keyboard-operated gate chip through the same action channel', async () => {
    const user = userEvent.setup()
    const onActionChange = vi.fn()
    const submitCommand = successfulSubmit()
    renderLiveCard({ task: gateTask(), onActionChange, submitCommand })
    expect(chip().tagName).toBe('BUTTON')
    expect(chip()).not.toHaveAttribute('data-static')
    // MIGRATED (label-only increment): gate chip says 完成任务, and the caret
    // that implied a nonexistent dropdown is gone; accessibility name is unchanged.
    expect(chip().textContent).toBe('完成任务')
    expect(chip()).toHaveTextContent('完成任务')
    expect(chip()).not.toHaveTextContent('▾')
    expect(chip()).toHaveAttribute('aria-label', '完成任务：当前阶段 待验收')
    expect(chip()).toHaveAttribute('data-inspector-action', 'complete')
    // MIGRATED (user ruling 「选阶段和完成任务两个都保留」): the meta row keeps
    // exact children, now with BOTH entries — the completion chip and the quiet
    // stage picker immediately after it. Exact list stays exhaustive, not looser.
    const meta = document.querySelector<HTMLElement>('.task-card-meta')!
    expect([...meta.children].map((child) => child.className)).toEqual([
      'task-card-stage-chip', 'task-card-stage-picker', 'task-card-due-add', 'secondary-button task-card-more',
    ])

    chip().focus()
    expect(document.activeElement).toBe(chip())
    await user.keyboard('{Enter}')
    expect(onActionChange).toHaveBeenCalledWith('complete')
    expect(screen.getByRole('heading', { name: '确认完成' })).toBeVisible()
    expect(screen.getByRole('button', { name: '确认完成任务' })).toBeVisible()
    expect(screen.queryByLabelText('调整阶段')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认推进' })).not.toBeInTheDocument()
    expect(document.querySelectorAll('.task-card-stage-chip')).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.complete', taskId: 'gate-task' }], '确认任务完成')
  })

  it('shows the existing 完成覆盖原因 input when required criteria are unsatisfied', async () => {
    const user = userEvent.setup()
    const submitCommand = successfulSubmit()
    const task = gateTask({
      criteria: [{ id: 'gate-c1', text: '证据齐备', required: true, satisfied: false }],
    })
    renderLiveCard({ task, submitCommand })
    await user.click(chip())
    const reason = screen.getByLabelText('完成覆盖原因')
    expect(reason).toBeVisible()
    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(screen.getByRole('alert')).toHaveTextContent('请填写完成覆盖原因')
    expect(submitCommand).not.toHaveBeenCalled()
    await user.type(reason, '所有者接受剩余风险')
    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.complete', taskId: 'gate-task', overrideReason: '所有者接受剩余风险',
    }], '确认任务完成')
  })

  it('uses the same action channel as ⋯ → 完成任务, never a parallel state or a second panel', async () => {
    const user = userEvent.setup()
    const onActionChange = vi.fn()
    renderLiveCard({ task: gateTask(), onActionChange })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    await user.click(screen.getByRole('button', { name: '完成任务' }))
    expect(onActionChange).toHaveBeenCalledWith('complete')
    expect(screen.getByRole('heading', { name: '确认完成' })).toBeVisible()
    await user.click(chip())
    expect(onActionChange).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('heading', { name: '确认完成' })).toHaveLength(1)
    expect(document.querySelectorAll('.task-card-stage-chip')).toHaveLength(1)
  })

  it('keeps the non-gate chip byte-identical: advance label, title and exact stage operation', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submitCommand = successfulSubmit()
    const onActionChange = vi.fn()
    const task = makeTask({ id: 'work-task', title: '执行任务', templateId: 'simple', stageId: 'work' })
    renderLiveCard({ task, submitCommand, onActionChange })
    expect(chip().tagName).toBe('BUTTON')
    expect(chip().textContent).toBe('阶段：进行中 ▾')
    expect(chip()).toHaveAttribute('title', '点击推进到：待验收')
    expect(chip()).toHaveAttribute('aria-label', '推进阶段：进行中 → 待验收')
    expect(chip()).toHaveAttribute('data-inspector-action', 'stage')
    await user.click(chip())
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onActionChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: '确认完成' })).not.toBeInTheDocument()
    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'task.stage.change', taskId: 'work-task', stageId: 'acceptance',
      source: 'human-report', summary: '推进至待验收',
    }], '人工推进阶段')
  })

  it('offers no completion entry for a closed task', async () => {
    const user = userEvent.setup()
    const task = gateTask({ lifecycle: 'done' })
    renderLiveCard({ task })
    expect(chip().tagName).toBe('SPAN')
    expect(chip().textContent).toBe('阶段：待验收 ▾')
    expect(chip()).toHaveAttribute('data-static', 'true')
    expect(chip()).not.toHaveAttribute('aria-label')
    expect(screen.queryByRole('button', { name: '完成任务：当前阶段 待验收' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认完成任务' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '确认完成' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    expect(screen.queryByRole('button', { name: '完成任务' })).not.toBeInTheDocument()
  })

  it('opens completion from the gate chip without asking and keeps the inline draft', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submitCommand = successfulSubmit()
    const onActionChange = vi.fn()
    const task = gateTask({
      criteria: [{ id: 'gate-c1', text: '证据齐备', required: true, satisfied: true }],
    })
    renderLiveCard({ task, submitCommand, onActionChange })
    openCardMoreMenuSync()
    await user.click(screen.getByRole('button', { name: '最近动态' }))
    await user.type(screen.getByLabelText('记进展'), '未提交的进展草稿')

    await user.click(chip())
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).toHaveBeenCalledWith('complete')
    expect(screen.getByRole('heading', { name: '确认完成' })).toBeVisible()
    expect(screen.getByLabelText('记进展')).toHaveValue('未提交的进展草稿')
    await user.click(screen.getByRole('button', { name: '确认完成任务' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(submitCommand).toHaveBeenCalledWith([{ type: 'task.complete', taskId: 'gate-task' }], '确认任务完成')
  })
})

describe('goal detail step reordering by dragging the ⋮ handle', () => {
  function goalFixture() {
    const goal = makeTask({ id: 'goal', title: '交付目标', templateId: 'development', stageId: 'implement' })
    const stepA = makeTask({ id: 'step-a', parentId: 'goal', title: '步骤A', order: 0 })
    const stepB = makeTask({ id: 'step-b', parentId: 'goal', title: '步骤B', order: 1 })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [goal, stepA, stepB], dependencies: [], progressEntries: [] }
    return { goal, stepA, stepB, snapshot }
  }

  function stepHandles() {
    const section = document.querySelector<HTMLElement>('.task-card-section[data-section-id="steps"]')!
    return {
      rows: Array.from(section.querySelectorAll<HTMLElement>('.card-step-row')),
      grips: Array.from(section.querySelectorAll<HTMLElement>('.card-step-grip')),
    }
  }

  it('reorders goal steps through task.move by dragging the ⋮ handle', () => {
    const submitCommand = successfulSubmit()
    const { goal, snapshot } = goalFixture()
    renderInspector({ task: goal, snapshot, submitCommand, openMenu: false })
    expandCardSection('步骤')
    const { rows, grips } = stepHandles()
    expect(screen.queryByRole('button', { name: /上移步骤|下移步骤/ })).not.toBeInTheDocument()

    fireEvent.dragStart(grips[0])
    fireEvent.dragOver(rows[1])
    fireEvent.drop(rows[1])
    expect(submitCommand).toHaveBeenCalledWith(buildSequenceReorderOperations(snapshot, 'goal', ['step-b', 'step-a']), '调整步骤顺序')
  })

  it('ignores keyboard reorder at the boundaries', () => {
    const submitCommand = successfulSubmit()
    const { goal, snapshot } = goalFixture()
    renderInspector({ task: goal, snapshot, submitCommand, openMenu: false })
    expandCardSection('步骤')
    const { grips } = stepHandles()
    fireEvent.keyDown(grips[0], { key: 'ArrowUp' })
    fireEvent.keyDown(grips[1], { key: 'ArrowDown' })
    expect(submitCommand).not.toHaveBeenCalled()
    fireEvent.keyDown(grips[0], { key: 'ArrowDown' })
    expect(submitCommand).toHaveBeenCalledTimes(1)
  })

  it('disables all step grips while submitting', () => {
    const { goal, snapshot } = goalFixture()
    renderInspector({ task: goal, snapshot, submitting: true, openMenu: false })
    expandCardSection('步骤')
    for (const grip of stepHandles().grips) expect(grip).toBeDisabled()
  })

  it('nudges owner completion when all leaf steps are done', () => {
    const goal = makeTask({ id: 'goal', title: '交付目标', lifecycle: 'active' })
    const step = makeTask({ id: 'step', parentId: 'goal', title: '步骤', order: 0, lifecycle: 'done', stageId: 'acceptance' })
    renderInspector({ task: goal, snapshot: { revision: 1, tasks: [goal, step], dependencies: [], progressEntries: [] }, openMenu: false })
    expandCardSection('步骤')
    expect(screen.getByText('所有步骤已完成，待确认完成')).toBeInTheDocument()
  })
})

describe('intervention facts and closed-lifecycle gating', () => {
  it('keeps waiting facts in the 等待与阻塞 section and blocked people in agenda data', () => {
    const task = makeTask({
      id: 'waiting-task', title: '等待任务', nextAction: '跟进',
      waitingFor: { person: '客户张三', since: '2026-11-18', nextFollowUp: '2026-11-20', note: '等回复' },
      blockedPeople: ['法务李四'],
    })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [task], dependencies: [], progressEntries: [] }
    renderInspector({ task, snapshot })
    // MIGRATED: ⋯ no longer reads facts; the waiting section and the agenda projection do.
    expandCardSection('等待与阻塞')
    const waiting = document.querySelector<HTMLElement>('.task-card-section[data-section-id="waiting"]')!
    expect(waiting.querySelector('.card-wait-label')).toHaveTextContent('卡在：')
    expect(within(waiting).getByRole('button', { name: '编辑等待：客户张三' })).toBeVisible()
    expect(waiting.querySelector('.card-row-when')).toHaveTextContent('11月20日')
    expect(getAvailability(snapshot, task.id)).toMatchObject({ status: 'waiting', reasons: ['等待 客户张三'] })
    expect(buildAgenda(snapshot).waiting[0].reasons).toContain('阻塞人员：法务李四')
    expect(document.querySelector('.inspector-overview')).toBeNull()
  })

  it('hides stage and completion quick actions for closed-lifecycle tasks', () => {
    for (const lifecycle of ['done', 'discarded', 'archived'] as const) {
      const task = makeTask({ id: 'closed', title: '已结束任务', templateId: 'simple', stageId: 'acceptance', lifecycle, nextAction: 'x' })
      const view = renderInspector({ task, snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] } })
      expect(screen.queryByRole('button', { name: '推进阶段' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: '完成' })).not.toBeInTheDocument()
      view.unmount()
    }
  })
})

describe('read-only default detail and more menu', () => {
  it('keeps the default card visible-is-editable with a stage chip and legacy writes behind ⋯', async () => {
    const user = userEvent.setup()
    renderInspector({ onRequestDelete: vi.fn(), onCreateRelated: vi.fn(), openMenu: false })
    const inspector = screen.getByRole('complementary', { name: '任务检查器：完成受保护接口联调' })
    expect(inspector.querySelector('.task-card-section[data-section-id="relations"] .task-card-section-badge'))
      .toHaveTextContent('上游 1 · 下游 1 · 关联 0')
    expect(screen.queryByRole('button', { name: '查看完整修改历史' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认完成任务' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '清单项：运行集成测试' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建子任务' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '移除关系：依赖于完成鉴权开发' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '完成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '推进阶段' })).not.toBeInTheDocument()
    expect(document.querySelector('.task-card-stage-chip')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '打开完整编辑器' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    expect(screen.queryByRole('button', { name: '管理关系' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
    expect(screen.getByRole('button', { name: '查看完整修改历史' })).toBeVisible()
    // MIGRATED: no overview panel; the next action is derived data, not a ⋯ reading surface.
    expect(document.querySelector('.inspector-overview')).toBeNull()
    expect(screen.queryByRole('heading', { name: '概览与下一行动' })).not.toBeInTheDocument()
    const fixture = richFixture()
    expect(formatNextAction({ nextAction: deriveNextAction(fixture.snapshot, fixture.task).label }))
      .toBe('下一步：补齐联调记录')
    expect(screen.getByRole('group', { name: '高级操作' })).toBeVisible()
    expect(screen.getByRole('button', { name: '记录进展' })).toBeVisible()
    expect(screen.getByRole('button', { name: '记进展（外部来源）' })).toBeVisible()
    expect(screen.getByRole('button', { name: '推进阶段' })).toBeVisible()
  })

  it('reveals relation writes by expanding the always-visible 关系 section', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderInspector({ onCreateRelated: vi.fn(), submitCommand, openMenu: false })

    expandCardSection('关系')
    const relations = document.querySelector<HTMLElement>('.task-card-section[data-section-id="relations"]')!
    expect(relations.querySelector('.task-card-section-head')).toHaveAttribute('aria-expanded', 'true')
    expect(within(relations).getByRole('button', { name: '新建子任务' })).toBeVisible()
    await user.click(within(relations).getByRole('button', { name: '移除关系：依赖于完成鉴权开发' }))
    expect(submitCommand).toHaveBeenCalledWith([{ type: 'dependency.remove', dependencyId: 'dependency-confirmed' }], '移除任务关系')
  })
})

describe('lifecycle entry gating', () => {
  it('renders no lifecycle entries when the delete callback is absent', () => {
    renderInspector()

    expect(screen.queryByRole('heading', { name: '生命周期' })).not.toBeInTheDocument()
    for (const label of ['归档', '废弃', '恢复', '重开', '永久删除任务']) {
      expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument()
    }
  })

  it('closes without asking while a discard reason is drafted', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderInspector({ onClose, onRequestDelete: vi.fn() })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '尚未确认的废弃原因')

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('废弃原因（可选）')).toHaveValue('尚未确认的废弃原因')
  })

  it('opens a quick action over a discard draft without asking', async () => {
    const onActionChange = vi.fn()
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    const view = renderInspector({ onActionChange, onClose, onRequestDelete: vi.fn() })

    await user.click(screen.getByRole('button', { name: '废弃' }))
    await user.type(screen.getByLabelText('废弃原因（可选）'), '切换行动前的草稿')
    await openCardAction(user, '记录进展')

    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).toHaveBeenCalledWith('progress')

    const rerenderWithAction = (action: WorkspaceAction | null) => view.rerender(
      <TaskInspector
        task={view.task}
        snapshot={view.snapshot}
        activeAction={action}
        submitCommand={view.submitCommand}
        onActionChange={onActionChange}
        onClose={onClose}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
        onRequestDelete={vi.fn()}
        autoSave={vi.fn()}
        autoSaveStatus={{}}
      />,
    )
    rerenderWithAction('progress')
    expect(screen.queryByRole('button', { name: '永久删除任务' })).not.toBeInTheDocument()
    rerenderWithAction(null)
    expect(screen.queryByLabelText('废弃原因（可选）')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('section editing, keyboard, and concurrency', () => {
  it.each([{ key: 's', ctrlKey: true }, { key: 's', metaKey: true }])('sends no command for $ctrlKey$metaKey in the full editor: the edit is already queued', async (modifier) => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const { task } = renderInspector({ action: 'details', submitCommand, autoSave })
    const nextAction = screen.getByLabelText('下一行动')
    await user.clear(nextAction)
    await user.type(nextAction, '键盘保存的新行动')

    fireEvent.keyDown(nextAction, { key: modifier.key, ctrlKey: modifier.ctrlKey, metaKey: modifier.metaKey })

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: task!.id, patch: { nextAction: '键盘保存的新行动' },
    }])
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('queues nothing until a field changes, and keeps one step per field', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ action: 'details', autoSave })

    // Opening the editor saves nothing and shows no notice.
    expect(autoSave).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存修改' })).toBeNull()

    const nextAction = screen.getByLabelText('下一行动')
    await user.clear(nextAction)
    await user.type(nextAction, '只提交一次')
    // Every keystroke is queued at once, under the one key of this typing burst.
    expect(autoSave.mock.calls.length).toBeGreaterThan(0)
    const keys = autoSave.mock.calls.map(([item]) => item.coalesceKey)
    expect(keys[0]).toMatch(/:nextAction:\d+$/)
    // One key for the whole typing burst.
    expect(new Set(keys).size).toBe(1)
    for (const [item] of autoSave.mock.calls) {
      expect(item.operations).toHaveLength(1)
    }
  })

  it('ignores composition Escape before section exit, close, or dirty confirmation', async () => {
    const onActionChange = vi.fn()
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    renderInspector({ action: 'details', onActionChange, onClose })
    const title = screen.getByLabelText('任务标题')
    await user.type(title, '输入法草稿')

    fireEvent.keyDown(title, { key: 'Escape', isComposing: true })
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(title).toHaveValue('完成受保护接口联调输入法草稿')
    expect(screen.getByRole('complementary', { name: /任务检查器/ })).toBeInTheDocument()
  })

  it('leaves the full editor with Escape without asking: the title was saved as it was typed', async () => {
    const onActionChange = vi.fn()
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    renderInspector({ action: 'details', onActionChange, onClose, autoSave })

    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '已自动保存的标题')
    fireEvent.keyDown(title, { key: 'Escape' })
    expect(confirm).not.toHaveBeenCalled()
    expect(onActionChange).toHaveBeenCalledWith(null)
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    cleanup()
    const cleanClose = vi.fn()
    renderInspector({ onClose: cleanClose })
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' })
    expect(cleanClose).toHaveBeenCalledTimes(1)
  })

  it('keeps deliberate evidence time and source-type edits as a draft and closes without asking', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    const view = renderInspector({ action: 'evidence', onClose })
    const observedAt = screen.getByLabelText('进展记录时间')
    const originalTime = (observedAt as HTMLInputElement).value
    expect(originalTime).not.toBe('2026-11-20T09:30')

    fireEvent.change(observedAt, { target: { value: '2026-11-20T09:30' } })
    await user.selectOptions(screen.getByLabelText('来源类型'), 'repository')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)

    // Reopening the form brings the deliberate edits back.
    view.unmount()
    renderInspector({ action: 'evidence' })
    expect(screen.getByLabelText('进展记录时间')).toHaveValue('2026-11-20T09:30')
    expect(screen.getByLabelText('来源类型')).toHaveValue('repository')
  })

  it('never sends fields the edit did not touch', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const opening = makeTask({
      id: 'concurrent', title: '原始标题', description: '原始说明', outcome: '原始结果', nextAction: '原始行动',
      criteria: [{ id: 'criterion', text: '原始条件', required: true, satisfied: false }],
      checklist: [{ id: 'item', text: '原始清单', done: false }],
    })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [opening], dependencies: [], progressEntries: [] }
    const view = renderInspector({ action: 'details', task: opening, snapshot, autoSave })
    const nextAction = screen.getByLabelText('下一行动')
    await user.clear(nextAction)
    await user.type(nextAction, '本地修改的行动')

    // Another window saved its own changes to every other field meanwhile.
    const refreshed = makeTask({
      ...opening,
      title: '其他窗口标题', description: '其他窗口说明', outcome: '其他窗口结果', revision: 2,
      criteria: [{ id: 'criterion', text: '其他窗口条件', required: false, satisfied: true }],
      checklist: [{ id: 'item', text: '其他窗口清单', done: true }],
    })
    view.rerender(
      <TaskInspector
        task={refreshed}
        snapshot={{ ...snapshot, revision: 2, tasks: [refreshed] }}
        activeAction="details"
        submitCommand={view.submitCommand}
        autoSave={autoSave}
        autoSaveStatus={{}}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
      />,
    )
    await user.type(screen.getByLabelText('补充说明（可选）'), '本地修改的说明')

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'task.update', taskId: opening.id, patch: { description: '原始说明本地修改的说明' },
    }])
    // Each edit carried its own field only: the other window's work is never overwritten.
    const sent = autoSave.mock.calls.map(([item]) => {
      const operation = item.operations[0]
      return operation.type === 'task.update' ? Object.keys(operation.patch) : [operation.type]
    })
    expect(sent.every((keys) => keys.length === 1)).toBe(true)
    expect([...new Set(sent.map((keys) => keys[0]))]).toEqual(['nextAction', 'description'])
  })

  it('uses the latest stage for an untouched progress target after polling', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const opening = makeTask({ id: 'stage-task', templateId: 'development', stageId: 'build' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [opening], dependencies: [], progressEntries: [] }
    const view = renderInspector({ action: 'progress', task: opening, snapshot, submitCommand })
    const refreshed = { ...opening, stageId: 'review', revision: 2 }

    view.rerender(
      <TaskInspector
        task={refreshed} snapshot={{ ...snapshot, revision: 2, tasks: [refreshed] }} activeAction="progress"
        submitCommand={submitCommand} onActionChange={vi.fn()} onClose={vi.fn()}
        onSelectTask={vi.fn()} onShowHistory={vi.fn()}
       autoSave={vi.fn()} autoSaveStatus={{}} />,
    )
    await user.type(screen.getByLabelText('汇报说明'), '同步新阶段')
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'progress.add', taskId: opening.id, moveToStage: true,
      entry: { kind: 'human-report', summary: '同步新阶段', observedStageId: 'review' },
    }], '提交人工阶段汇报')
  })

  it('preserves a deliberate progress target across polling and keeps failed drafts', async () => {
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(false)
    const user = userEvent.setup()
    const opening = makeTask({ id: 'stage-task', templateId: 'development', stageId: 'build' })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [opening], dependencies: [], progressEntries: [] }
    const view = renderInspector({ action: 'progress', task: opening, snapshot, submitCommand, commandError: '保存失败，草稿已保留' })
    await user.selectOptions(screen.getByLabelText('汇报所达阶段'), 'self-review')
    await user.type(screen.getByLabelText('汇报说明'), '保留用户选择和说明')
    const refreshed = { ...opening, stageId: 'merge', revision: 2 }

    view.rerender(
      <TaskInspector
        task={refreshed} snapshot={{ ...snapshot, revision: 2, tasks: [refreshed] }} activeAction="progress"
        submitCommand={submitCommand} commandError="保存失败，草稿已保留"
        onActionChange={vi.fn()} onClose={vi.fn()} onSelectTask={vi.fn()} onShowHistory={vi.fn()}
       autoSave={vi.fn()} autoSaveStatus={{}} />,
    )
    await user.click(screen.getByRole('button', { name: '提交人工汇报' }))

    expect(submitCommand).toHaveBeenCalledWith([{
      type: 'progress.add', taskId: opening.id, moveToStage: true,
      entry: { kind: 'human-report', summary: '保留用户选择和说明', observedStageId: 'self-review' },
    }], '提交人工阶段汇报')
    expect(screen.getByLabelText('汇报说明')).toHaveValue('保留用户选择和说明')
    expect(screen.getAllByText('保存失败，草稿已保留').length).toBeGreaterThan(0)
  })
})

describe('round-one submission and navigation regressions', () => {
  it.each([
    { action: 'progress' as const, label: '汇报说明', initial: '提交时说明', submit: '提交人工汇报' },
    { action: 'evidence' as const, label: '进展说明', initial: '提交时证据', submit: '提交进展记录' },
  ])('freezes the entire $action draft until a deferred submission settles', async ({ action, label, initial, submit }) => {
    const submission = deferred<boolean>()
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
      .mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderInspector({ action, submitCommand })
    const summary = screen.getByLabelText(label)
    await user.type(summary, initial)
    if (action === 'evidence') await user.type(screen.getByLabelText('进展来源'), 'CI #100')

    const save = screen.getByRole('button', { name: submit })
    fireEvent.click(save)
    fireEvent.click(save)
    expect(submitCommand).toHaveBeenCalledTimes(1)
    const form = summary.closest('form')!
    await waitFor(() => {
      for (const control of form.querySelectorAll('input, select, textarea')) expect(control).toBeDisabled()
    })
    await user.type(summary, '提交后不应写入')
    expect(summary).toHaveValue(initial)

    await act(async () => { submission.resolve(true); await submission.promise })
    await waitFor(() => expect(summary).toHaveValue(''))
    expect(summary).not.toHaveValue('提交后不应写入')
    expect(submitCommand).toHaveBeenCalledTimes(1)
  })

  it('freezes the completion override and ignores duplicate completion while pending', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const submission = deferred<boolean>()
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
      .mockReturnValue(submission.promise)
    const user = userEvent.setup()
    renderInspector({ action: 'complete', submitCommand })
    const override = screen.getByLabelText('完成覆盖原因')
    await user.type(override, '所有者接受风险')
    const complete = screen.getByRole('button', { name: '确认完成任务' })
    fireEvent.click(complete)
    fireEvent.click(complete)
    expect(submitCommand).toHaveBeenCalledTimes(1)

    await waitFor(() => expect(override).toBeDisabled())
    await user.type(override, '提交后不应写入')
    expect(override).toHaveValue('所有者接受风险')
    await act(async () => { submission.resolve(true); await submission.promise })
    await waitFor(() => expect(override).toHaveValue(''))
    expect(submitCommand).toHaveBeenCalledTimes(1)
  })

  it('saves each criterion and checklist edit as it is made, and adds only when asked', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const task = makeTask({
      id: 'authoring-task',
      title: '原始标题',
      criteria: [{ id: 'existing-criterion', text: '原条件', required: true, satisfied: false }],
      checklist: [{ id: 'existing-item', text: '原清单', done: false }],
    })
    const uuid = vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce('new-criterion' as ReturnType<typeof crypto.randomUUID>)
      .mockReturnValueOnce('new-item' as ReturnType<typeof crypto.randomUUID>)
    renderInspector({ action: 'details', task, submitCommand, autoSave })
    const lastQueued = () => autoSave.mock.calls.at(-1)![0].operations

    await user.clear(screen.getByLabelText('完成条件 1'))
    await user.type(screen.getByLabelText('完成条件 1'), '修改后的条件')
    expect(lastQueued()).toEqual([
      { type: 'criterion.upsert', taskId: task.id, criterion: { id: 'existing-criterion', text: '修改后的条件', required: true } },
    ])
    await user.click(screen.getByLabelText('条件 1 为必需'))
    expect(lastQueued()).toEqual([
      { type: 'criterion.upsert', taskId: task.id, criterion: { id: 'existing-criterion', text: '修改后的条件', required: false } },
    ])
    await user.click(screen.getByLabelText('条件 1 已满足'))
    expect(lastQueued()).toEqual([
      { type: 'criterion.mark', taskId: task.id, criterionId: 'existing-criterion', satisfied: true, source: 'human-report' },
    ])
    await user.clear(screen.getByLabelText('清单项 1'))
    await user.type(screen.getByLabelText('清单项 1'), '修改后的清单')
    expect(lastQueued()).toEqual([
      { type: 'checklist.upsert', taskId: task.id, item: { id: 'existing-item', text: '修改后的清单', done: false } },
    ])
    await user.click(screen.getByLabelText('清单项 1 已完成'))
    expect(lastQueued()).toEqual([
      { type: 'checklist.upsert', taskId: task.id, item: { id: 'existing-item', text: '修改后的清单', done: true } },
    ])

    // Adding a record is an explicit command; the text typed afterwards is auto-saved.
    expect(submitCommand).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '添加完成条件' }))
    expect(submitCommand).toHaveBeenCalledTimes(1)
    expect(submitCommand).toHaveBeenLastCalledWith([
      { type: 'criterion.upsert', taskId: task.id, criterion: { id: 'new-criterion', text: '', required: true } },
    ], '编辑任务')
    await user.type(screen.getByLabelText('完成条件 2'), '新增条件')
    expect(lastQueued()).toEqual([
      { type: 'criterion.upsert', taskId: task.id, criterion: { id: 'new-criterion', text: '新增条件', required: true } },
    ])
    await user.click(screen.getByLabelText('条件 2 已满足'))
    expect(lastQueued()).toEqual([
      { type: 'criterion.mark', taskId: task.id, criterionId: 'new-criterion', satisfied: true, source: 'human-report' },
    ])
    await user.click(screen.getByRole('button', { name: '添加清单项' }))
    expect(submitCommand).toHaveBeenCalledTimes(2)
    expect(submitCommand).toHaveBeenLastCalledWith([
      { type: 'checklist.upsert', taskId: task.id, item: { id: 'new-item', text: '', done: false } },
    ], '编辑任务')
    await user.type(screen.getByLabelText('清单项 2'), '新增清单')
    expect(lastQueued()).toEqual([
      { type: 'checklist.upsert', taskId: task.id, item: { id: 'new-item', text: '新增清单', done: false } },
    ])
    await user.click(screen.getByLabelText('清单项 2 已完成'))
    expect(lastQueued()).toEqual([
      { type: 'checklist.upsert', taskId: task.id, item: { id: 'new-item', text: '新增清单', done: true } },
    ])
    expect(uuid).toHaveBeenCalledTimes(2)
  })
})

describe('live responsive editor continuity', () => {
  it.each([
    {
      action: 'progress' as const,
      edit: async () => {
        await userEvent.selectOptions(screen.getByLabelText('汇报所达阶段'), 'review')
        await userEvent.type(screen.getByLabelText('汇报说明'), '跨断点进展草稿')
      },
      assert: () => {
        expect(screen.getByLabelText('汇报所达阶段')).toHaveValue('review')
        expect(screen.getByLabelText('汇报说明')).toHaveValue('跨断点进展草稿')
      },
    },
    {
      action: 'evidence' as const,
      edit: async () => {
        await userEvent.type(screen.getByLabelText('进展说明'), '跨断点证据草稿')
        await userEvent.type(screen.getByLabelText('进展来源'), 'CI 跨断点 #200')
        fireEvent.change(screen.getByLabelText('进展记录时间'), { target: { value: '2030-01-02T03:04' } })
      },
      assert: () => {
        expect(screen.getByLabelText('进展说明')).toHaveValue('跨断点证据草稿')
        expect(screen.getByLabelText('进展来源')).toHaveValue('CI 跨断点 #200')
        expect(screen.getByLabelText('进展记录时间')).toHaveValue('2030-01-02T03:04')
      },
    },
  ])('keeps one mounted $action form and exact dirty values across desktop/mobile transitions', async ({ action, edit, assert }) => {
    const setMobile = liveMedia(false)
    renderInspector({ action })
    const originalForm = document.querySelector('.task-inspector form.inspector-action-form')!
    await edit()

    setMobile(true)
    expect(screen.getByRole('dialog', { name: /任务检查器/ })).toBeInTheDocument()
    assert()
    expect(document.querySelector('.task-inspector form.inspector-action-form')).toBe(originalForm)

    setMobile(false)
    expect(screen.getByRole('complementary', { name: /任务检查器/ })).toBeInTheDocument()
    assert()
    expect(document.querySelector('.task-inspector form.inspector-action-form')).toBe(originalForm)
  })

  it('keeps one mounted full editor and its exact values across live transitions', async () => {
    const setMobile = liveMedia(false)
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const view = renderInspector({ action: 'details', autoSave })
    const originalForm = document.querySelector('.task-inspector form.inspector-action-form')!
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '跨断点本地标题')
    await user.clear(screen.getByLabelText('完成条件 1'))
    await user.type(screen.getByLabelText('完成条件 1'), '跨断点完成条件')
    await user.clear(screen.getByLabelText('清单项 1'))
    await user.type(screen.getByLabelText('清单项 1'), '跨断点清单')

    setMobile(true)
    setMobile(false)
    expect(document.querySelector('.task-inspector form.inspector-action-form')).toBe(originalForm)
    expect(screen.getByLabelText('任务标题')).toHaveValue('跨断点本地标题')
    expect(screen.getByLabelText('完成条件 1')).toHaveValue('跨断点完成条件')
    expect(screen.getByLabelText('清单项 1')).toHaveValue('跨断点清单')

    const refreshed = makeTask({
      ...view.fixture.task,
      title: '其他窗口标题',
      outcome: '其他窗口结果',
      revision: 8,
    })
    view.rerender(
      <TaskInspector
        task={refreshed}
        snapshot={{ ...view.snapshot, revision: 8, tasks: view.snapshot.tasks.map((task) => task.id === refreshed.id ? refreshed : task) }}
        activeAction="details"
        submitCommand={view.submitCommand}
        autoSave={autoSave}
        autoSaveStatus={{}}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
      />,
    )
    // A snapshot arriving from elsewhere never resets what the user typed.
    expect(screen.getByLabelText('任务标题')).toHaveValue('跨断点本地标题')
    expect(screen.getByLabelText('任务标题')).not.toBeDisabled()

    // Only the edited fields were ever queued, one operation each.
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([{
      type: 'checklist.upsert', taskId: view.fixture.task.id, item: { id: 'checklist-test', text: '跨断点清单', done: false },
    }])
    for (const [item] of autoSave.mock.calls) expect(item.operations).toHaveLength(1)
  })
})

describe('submission hook instance lifetime', () => {
  it('returns false for a late command resolution after the submitting instance unmounts', async () => {
    const submission = deferred<boolean>()
    const submitCommand = vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>()
      .mockReturnValue(submission.promise)
    const { result, unmount } = renderHook(() => useInspectorSubmission(submitCommand, false))
    let save!: Promise<boolean>
    act(() => { save = result.current.submit([], '测试提交') })
    expect(result.current.pending).toBe(true)

    unmount()
    await act(async () => { submission.resolve(true); await save })

    await expect(save).resolves.toBe(false)
  })
})

describe('late completion identity at the application boundary', () => {
  it('keeps a confirmed-closed inspector closed when its details save resolves late', async () => {
    const task = makeTask({ id: 'task-a', title: '任务 A', nextAction: '行动 A' })
    const snapshot: WorkspaceSnapshot = { revision: 0, tasks: [task], dependencies: [], progressEntries: [] }
    const submission = deferred<ReturnType<typeof commandResponse>>()
    getSnapshotMock.mockResolvedValue(snapshot)
    executeCommandMock.mockReturnValue(submission.promise)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)

    await openTaskEditor(user, '任务 A')
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '任务 A 的已排队标题')
    // The first keystroke is in flight; the rest waits behind it.
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(screen.queryByRole('complementary', { name: /任务检查器/ })).not.toBeInTheDocument()

    const saved = { ...snapshot, revision: 1, tasks: [{ ...task, title: '任务 A 的已排队标题', revision: 1 }] }
    await act(async () => { submission.resolve(commandResponse(saved, [task.id])); await submission.promise })
    await waitFor(() => expect(screen.queryByRole('complementary', { name: /任务检查器/ })).not.toBeInTheDocument())
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: null, inspector: false, activeAction: null })
  })

  it('keeps a newer details draft after A→evidence→A when the first details save resolves', async () => {
    const task = makeTask({ id: 'task-a', title: '任务 A', nextAction: '行动 A' })
    const snapshot: WorkspaceSnapshot = { revision: 0, tasks: [task], dependencies: [], progressEntries: [] }
    const submission = deferred<ReturnType<typeof commandResponse>>()
    getSnapshotMock.mockResolvedValue(snapshot)
    executeCommandMock.mockReturnValue(submission.promise)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)

    await openTaskEditor(user, '任务 A')
    const firstTitle = screen.getByLabelText('任务标题')
    await user.clear(firstTitle)
    await user.type(firstTitle, '任务 A 的首次提交标题')
    // The first keystroke is in flight; the rest waits behind it.
    expect(executeCommandMock).toHaveBeenCalledTimes(1)

    await openCardAction(user, '记进展（外部来源）')
    await openCardAction(user, '打开完整编辑器')
    const newerTitle = screen.getByLabelText('任务标题')
    await user.clear(newerTitle)
    await user.type(newerTitle, '返回详情后必须保留的新标题')

    const saved = { ...snapshot, revision: 1, tasks: [{ ...task, title: '任务 A 的首次提交标题', revision: 1 }] }
    await act(async () => { submission.resolve(commandResponse(saved, [task.id])); await submission.promise })
    await waitFor(() => {
      const currentTitle = screen.queryByLabelText('任务标题') as HTMLInputElement | null
      expect({
        draft: currentTitle?.value ?? null,
        activeAction: parseWorkspaceUrl(window.location.href).activeAction,
      }).toEqual({ draft: '返回详情后必须保留的新标题', activeAction: 'details' })
    })
  })

  it.each([
    { sameTask: true, otherTitle: '任务 A' },
    { sameTask: false, otherTitle: '任务 B' },
  ])('does not cancel a newer $otherTitle evidence draft when an older details save resolves', async ({ sameTask }) => {
    const taskA = makeTask({ id: 'task-a', title: '任务 A', nextAction: '行动 A' })
    const taskB = makeTask({ id: 'task-b', title: '任务 B', nextAction: '行动 B' })
    const snapshot: WorkspaceSnapshot = { revision: 0, tasks: [taskA, taskB], dependencies: [], progressEntries: [] }
    const submission = deferred<ReturnType<typeof commandResponse>>()
    getSnapshotMock.mockResolvedValue(snapshot)
    executeCommandMock.mockReturnValue(submission.promise)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<App />)

    await openTaskEditor(user, '任务 A')
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '任务 A 的已提交标题')
    if (!sameTask) {
      await user.click(screen.getByRole('article', { name: '简洁项：任务 B' }))
    }
    await openCardAction(user, '记进展（外部来源）')
    const summary = screen.getByLabelText('进展说明')
    await user.type(summary, sameTask ? '同任务的新证据草稿' : '任务 B 的新证据草稿')
    await user.type(screen.getByLabelText('进展来源'), 'CI #101')

    const saved = { ...snapshot, revision: 1, tasks: [{ ...taskA, title: '任务 A 的已提交标题', revision: 1 }, taskB] }
    await act(async () => { submission.resolve(commandResponse(saved, [taskA.id])); await submission.promise })
    await waitFor(() => expect(screen.getByLabelText('进展说明')).toHaveValue(sameTask ? '同任务的新证据草稿' : '任务 B 的新证据草稿'))
    expect(screen.getByLabelText('进展来源')).toHaveValue('CI #101')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      selectedTask: sameTask ? taskA.id : taskB.id,
      inspector: true,
      activeAction: 'evidence',
    })
  })
})

describe('global Escape dismissal is scoped to the action cancel control', () => {
  /** A real App with the URL-driven action panel open, as a keyboard user reaches it. */
  function renderActionPanel(action: 'complete' | 'stage', taskId: string) {
    const gate = makeTask({
      id: 'escape-gate', title: '验收中的任务', templateId: 'simple', stageId: 'acceptance', nextAction: '核对',
    })
    const work = makeTask({
      id: 'escape-work', title: '执行中的任务', templateId: 'simple', stageId: 'work', nextAction: '推进',
    })
    getSnapshotMock.mockResolvedValue({
      revision: 0, tasks: [gate, work], dependencies: [], progressEntries: [],
    })
    window.history.replaceState(null, '', `/?selected=${taskId}&inspector=1&action=${action}`)
    return render(<App />)
  }

  function backgroundSearch(): HTMLInputElement {
    const search = document.querySelector<HTMLInputElement>('.workspace-search input[type="search"]')
    if (!search) throw new Error('Missing background search control')
    return search
  }

  it('dismisses the 确认完成 panel with Escape from a background control outside the card', async () => {
    const user = userEvent.setup()
    renderActionPanel('complete', 'escape-gate')
    await screen.findByRole('heading', { name: '确认完成' })
    expect(screen.getByRole('button', { name: '确认完成任务' })).toBeVisible()
    const chip = document.querySelector<HTMLElement>('.task-card-stage-chip')!
    expect(chip).toHaveAttribute('data-inspector-action', 'complete')
    const search = backgroundSearch()
    search.focus()
    expect(search).toHaveFocus()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '确认完成' })).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '确认完成任务' })).not.toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBeNull()
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    expect(executeCommandMock).not.toHaveBeenCalled()
  })

  it('keeps Escape inside the card dismissing the panel through the inspector handler', async () => {
    const user = userEvent.setup()
    renderActionPanel('complete', 'escape-gate')
    const confirm = await screen.findByRole('button', { name: '确认完成任务' })
    confirm.focus()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '确认完成' })).not.toBeInTheDocument())
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBeNull()
    expect(document.querySelector('.task-card')).toBeInTheDocument()
    expect(executeCommandMock).not.toHaveBeenCalled()
  })

  it('keeps non-gate chips byte-identical while Escape from the background cancels the stage action', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderActionPanel('stage', 'escape-work')
    await screen.findByRole('heading', { name: '调整阶段' })
    const chip = document.querySelector<HTMLElement>('.task-card-stage-chip')!
    expect(chip).toHaveAttribute('title', '点击推进到：待验收')
    expect(chip).toHaveAttribute('aria-label', '推进阶段：进行中 → 待验收')
    expect(chip).toHaveAttribute('data-inspector-action', 'stage')
    expect(document.querySelectorAll('.task-card-stage-chip')).toHaveLength(1)
    const search = backgroundSearch()
    search.focus()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('heading', { name: '调整阶段' })).not.toBeInTheDocument())
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBeNull()
    expect(screen.queryByLabelText('调整阶段')).not.toBeInTheDocument()
    expect(chip).toHaveAttribute('aria-label', '推进阶段：进行中 → 待验收')
    expect(confirm).not.toHaveBeenCalled()
    expect(executeCommandMock).not.toHaveBeenCalled()
  })
})

describe('selection switches and origin restoration', () => {
  it('switches to an external concise-row selection without asking after a typed title', async () => {
    const taskA = makeTask({ id: 'task-a', title: '任务 A', nextAction: '行动 A' })
    const taskB = makeTask({ id: 'task-b', title: '任务 B', nextAction: '行动 B' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [taskA, taskB], dependencies: [], progressEntries: [] })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<App />)

    await openTaskEditor(user, '任务 A')
    const title = screen.getByLabelText('任务标题')
    await user.clear(title)
    await user.type(title, '已自动保存的任务 A')
    // The title was queued as it was typed, so nothing is unsaved: switching asks nothing.
    const targetRow = screen.getByRole('article', { name: '简洁项：任务 B' })
    await user.click(targetRow)
    expect(confirm).not.toHaveBeenCalled()
    if (!screen.queryByLabelText('任务标题')) {
      await openCardAction(user, '打开完整编辑器')
    }
    expect(await screen.findByLabelText('任务标题')).toHaveValue('任务 B')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: taskB.id, activeAction: 'details' })
  })

  it.each([
    { route: 'relation' as const, button: '上级任务：目标 B' },
    { route: 'history' as const, button: '查看完整修改历史' },
  ])('navigates by $route without asking while a discard reason is drafted', async ({ route, button }) => {
    const goal = makeTask({ id: 'goal-b', title: '目标 B' })
    const task = makeTask({
      id: 'task-a', parentId: goal.id, title: '任务 A', nextAction: '行动 A',
      templateId: 'development', stageId: 'acceptance',
      criteria: [{ id: 'required', text: '必需验收', required: true, satisfied: false }],
    })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [goal, task], dependencies: [], progressEntries: [] })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<App />)

    await openTaskEditor(user, '任务 A')
    await user.click(screen.getByRole('button', { name: '关闭编辑器' }))
    await openCardMenu(user)
    await user.click(screen.getByRole('button', { name: '废弃' }))
    // MIGRATED: relation navigation starts from the visible 关系 section.
    if (route === 'relation') expandCardSection('关系')
    await user.type(screen.getByLabelText('废弃原因（可选）'), '尚未提交的废弃原因')
    await user.click(screen.getByRole('button', { name: button }))
    expect(confirm).not.toHaveBeenCalled()
    if (route === 'relation') {
      expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: goal.id, inspector: true, activeAction: null })
      expect(screen.getByRole('complementary', { name: '任务检查器：目标 B' })).toBeInTheDocument()
    } else {
      expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: task.id, view: 'history', inspector: false, activeAction: null })
      expect(screen.queryByRole('complementary', { name: /任务检查器/ })).not.toBeInTheDocument()
    }
  })

  it('falls back to a remounted concise row after filtering detaches the origin row', async () => {
    const task = makeTask({ id: 'remount-task', title: '重挂载任务', nextAction: '验证焦点' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    Element.prototype.scrollIntoView = vi.fn()
    const user = userEvent.setup()
    render(<App />)

    const originalRow = await openTaskEditor(user, '重挂载任务')
    // Filter without a real pointer click: click-away now intentionally dismisses on outside controls.
    const search = screen.getByLabelText('搜索任务')
    fireEvent.change(search, { target: { value: '完全无匹配' } })
    expect(originalRow.isConnected).toBe(false)
    fireEvent.change(search, { target: { value: '' } })

    const replacementRow = await screen.findByRole('article', { name: '简洁项：重挂载任务' })
    expect(replacementRow).not.toBe(originalRow)
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    await waitFor(() => expect(replacementRow).toHaveFocus())
    expect(originalRow).not.toHaveFocus()
  })

  it('falls back to an enabled primary task when the Inspector origin was filtered away', async () => {
    const taskA = makeTask({ id: 'origin-a', title: '来源任务 A', nextAction: '行动 A' })
    const taskB = makeTask({ id: 'remaining-b', title: '保留任务 B', nextAction: '行动 B' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [taskA, taskB], dependencies: [], progressEntries: [] })
    const user = userEvent.setup()
    render(<App />)

    await openTaskEditor(user, '来源任务 A')
    await user.click(screen.getByRole('button', { name: '关闭编辑器' }))
    // Keep the card open for the focus-origin test by filtering without an outside pointer click.
    fireEvent.change(screen.getByLabelText('搜索任务'), { target: { value: '保留任务 B' } })
    expect(screen.queryByRole('article', { name: '简洁项：来源任务 A' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    const fallback = screen.getByRole('article', { name: '简洁项：保留任务 B' })
    await waitFor(() => expect(fallback).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })

  it('falls back to the view heading when a missing Inspector origin has no primary task', async () => {
    const task = makeTask({ id: 'visible-task', title: '其他任务' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    window.history.replaceState(null, '', '/?q=完全无匹配&selected=deleted-task&inspector=1')
    render(<App />)
    expect(await screen.findByText('未找到所选任务')).toBeVisible()
    expect(document.querySelectorAll('[data-primary-task]')).toHaveLength(0)

    await userEvent.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    const heading = screen.getByRole('heading', { name: '任务工作台', level: 2 })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })

  it('returns focus to a workspace concise row through the shared openTask path', async () => {
    const task = makeTask({ id: 'board-task', title: '看板任务', nextAction: '验证看板焦点' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    const user = userEvent.setup()
    render(<App />)
    const row = await openTaskEditor(user, '看板任务')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    await waitFor(() => expect(row).toHaveFocus())
  })
})

describe('application inspector integration', () => {
  it('restores the originating concise-row focus and scroll after mobile return', async () => {
    const task = makeTask({ id: 'mobile-task', title: '移动返回任务', nextAction: '验证返回' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(260)
    Element.prototype.scrollIntoView = vi.fn()
    const user = userEvent.setup()
    render(<App />)

    const row = await openTaskEditor(user, '移动返回任务')
    expect(screen.getByLabelText('任务标题')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    await waitFor(() => expect(row).toHaveFocus())
    expect(scrollTo).toHaveBeenCalledWith({ top: 260, behavior: 'auto' })
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: null, inspector: false, activeAction: null })
  })

  it('restores a URL-selected quick action and renders a missing selection explicitly', async () => {
    const task = makeTask({ id: 'deep-task', title: '深链任务', nextAction: '验证深链' })
    getSnapshotMock.mockResolvedValue({ revision: 0, tasks: [task], dependencies: [], progressEntries: [] })
    window.history.replaceState(null, '', '/?selected=deep-task&inspector=1&action=evidence')
    const first = render(<App />)
    expect(await screen.findByLabelText('进展来源')).toBeVisible()
    first.unmount()

    window.history.replaceState(null, '', '/?selected=missing&inspector=1&action=details')
    render(<App />)
    expect(await screen.findByText('未找到所选任务')).toBeVisible()
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
  })
})

describe('card inline editing, gated lifecycle menu and relation management', () => {
  it('records a note-only progress inline and an optional link through the existing progress commands', async () => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    const { task } = renderInspector({ submitCommand, openMenu: false })
    await revealCardComposer(user, '进展与验收', '记进展')

    const note = screen.getByLabelText('记进展')
    const link = screen.getByLabelText('进展链接（可选）')
    expect(note).toBeVisible()
    expect(link).toBeVisible()
    await user.type(note, '联调已通过')
    await user.click(screen.getByRole('button', { name: '提交进展' }))
    expect(submitCommand).toHaveBeenLastCalledWith([{
      type: 'progress.add',
      taskId: task!.id,
      moveToStage: false,
      entry: { kind: 'human-report', summary: '联调已通过', observedStageId: task!.stageId },
    }], '记进展')
    expect(note).toHaveValue('')

    await user.type(screen.getByLabelText('记进展'), '截图已归档')
    await user.type(screen.getByLabelText('进展链接（可选）'), 'https://example.test/ci/901')
    await user.click(screen.getByRole('button', { name: '提交进展' }))
    const [operations, reason] = submitCommand.mock.calls.at(-1)!
    expect(reason).toBe('记进展')
    expect(operations).toHaveLength(1)
    expect(operations[0]).toMatchObject({
      type: 'progress.add',
      taskId: task!.id,
      moveToStage: false,
      entry: {
        kind: 'external-evidence',
        summary: '截图已归档',
        observedStageId: task!.stageId,
        externalRef: { kind: 'other', label: 'https://example.test/ci/901', url: 'https://example.test/ci/901' },
        observedAt: expect.any(String),
      },
    })
  })

  it('closes without asking with an inline progress draft open', async () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    renderInspector({ onClose, openMenu: false })
    await revealCardComposer(user, '进展与验收', '记进展')
    const note = screen.getByLabelText('记进展')
    await user.type(note, '未提交的进展')

    await user.click(descriptionTrigger())
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(note).toHaveValue('未提交的进展')
  })

  it('follows an external waitingFor change in the inline waiting fields', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const initial = makeTask({
      id: 'resync-wait', title: '等待同步', nextAction: '跟进',
      waitingFor: { person: '原等待人', since: '2026-11-18', nextFollowUp: '2026-11-20', note: '' },
    })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [initial], dependencies: [], progressEntries: [] }
    const view = renderInspector({ task: initial, snapshot, submitCommand, autoSave, openMenu: false })
    await revealCardComposer(user, '等待与阻塞', '设置等待')
    expect(screen.getByLabelText('等待谁（人名）')).toHaveValue('原等待人')

    const external = {
      ...initial,
      waitingFor: { person: '外部更新人', since: '2026-11-18', nextFollowUp: '2026-12-06', note: '外部表单更新' },
    }
    view.rerender(
      <TaskInspector
        task={external}
        snapshot={snapshot}
        activeAction={null}
        submitCommand={submitCommand}
        autoSave={autoSave}
        autoSaveStatus={{}}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('等待谁（人名）')).toHaveValue('外部更新人')
    expect(screen.getByLabelText('跟进日期')).toHaveValue('2026-12-06')
    expect(screen.getByLabelText('等待说明')).toHaveValue('外部表单更新')
    // The external change is already saved: nothing is queued or submitted for it.
    expect(autoSave).not.toHaveBeenCalled()
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it('follows an external waitingFor change even while a newer wait is queued', async () => {
    const submitCommand = successfulSubmit()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const initial = makeTask({
      id: 'dirty-wait', title: '等待草稿', nextAction: '跟进',
      waitingFor: { person: '原等待人', since: '2026-11-18', nextFollowUp: '2026-11-20', note: '' },
    })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [initial], dependencies: [], progressEntries: [] }
    const view = renderInspector({ task: initial, snapshot, submitCommand, autoSave, openMenu: false })
    await revealCardComposer(user, '等待与阻塞', '设置等待')
    await user.clear(screen.getByLabelText('等待谁（人名）'))
    await user.type(screen.getByLabelText('等待谁（人名）'), '内联草稿人')
    expect(autoSave).toHaveBeenCalled()

    const external = {
      ...initial,
      waitingFor: { person: '外部更新人', since: '2026-11-18', nextFollowUp: '2026-12-06', note: '外部表单更新' },
    }
    view.rerender(
      <TaskInspector
        task={external}
        snapshot={snapshot}
        activeAction={null}
        submitCommand={submitCommand}
        autoSave={autoSave}
        autoSaveStatus={{}}
        onActionChange={vi.fn()}
        onClose={vi.fn()}
        onSelectTask={vi.fn()}
        onShowHistory={vi.fn()}
      />,
    )
    // The fields show what the task holds now; the queued edit is the server's to land.
    expect(screen.getByLabelText('等待谁（人名）')).toHaveValue('外部更新人')
    expect(screen.getByLabelText('等待说明')).toHaveValue('外部表单更新')
    expect(submitCommand).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'Ctrl', keyOptions: { ctrlKey: true } },
    { name: 'Cmd', keyOptions: { metaKey: true } },
  ])('does not submit a focused inline composer with $name+S', async ({ keyOptions }) => {
    const submitCommand = successfulSubmit()
    const user = userEvent.setup()
    renderInspector({ submitCommand, openMenu: false })
    await revealCardComposer(user, '进展与验收', '记进展')
    const note = screen.getByLabelText('记进展')
    await user.type(note, '键盘保存的进展')

    fireEvent.keyDown(note, { key: 's', ...keyOptions })
    expect(submitCommand).not.toHaveBeenCalled()
    expect(note).toHaveValue('键盘保存的进展')
  })

  it('reorders goal steps by dragging the ⋮ handle that still emits task.move', () => {
    const submitCommand = successfulSubmit()
    const goal = makeTask({ id: 'arrow-goal', title: '箭头目标', templateId: 'development' })
    const stepA = makeTask({ id: 'arrow-a', parentId: 'arrow-goal', title: '步骤甲', order: 0 })
    const stepB = makeTask({ id: 'arrow-b', parentId: 'arrow-goal', title: '步骤乙', order: 1 })
    const snapshot: WorkspaceSnapshot = { revision: 1, tasks: [goal, stepA, stepB], dependencies: [], progressEntries: [] }
    renderInspector({ task: goal, snapshot, submitCommand, openMenu: false })
    expandCardSection('步骤')
    const section = document.querySelector<HTMLElement>('.task-card-section[data-section-id="steps"]')!
    const rows = Array.from(section.querySelectorAll<HTMLElement>('.card-step-row'))
    const grips = Array.from(section.querySelectorAll<HTMLElement>('.card-step-grip'))
    expect(grips[0]).toHaveTextContent('⋮⋮')
    expect(screen.queryByRole('button', { name: /上移步骤|下移步骤/ })).not.toBeInTheDocument()

    fireEvent.dragStart(grips[0])
    fireEvent.dragOver(rows[1])
    fireEvent.drop(rows[1])
    expect(submitCommand).toHaveBeenCalledWith(
      buildSequenceReorderOperations(snapshot, 'arrow-goal', ['arrow-b', 'arrow-a']), '调整步骤顺序',
    )
  })

  it.each([
    {
      lifecycle: 'done' as const, present: ['重开任务', '卡片永久删除'], absent: ['完成任务', '归档任务', '恢复任务', '废弃任务'],
    },
    {
      lifecycle: 'active' as const, present: ['完成任务', '归档任务', '废弃任务', '卡片永久删除'], absent: ['恢复任务', '重开任务'],
    },
    {
      lifecycle: 'archived' as const, present: ['恢复任务', '废弃任务', '卡片永久删除'], absent: ['完成任务', '归档任务', '重开任务'],
    },
    {
      lifecycle: 'discarded' as const, present: ['恢复任务', '卡片永久删除'], absent: ['完成任务', '归档任务', '废弃任务', '重开任务'],
    },
  ])('shows only legal lifecycle actions for $lifecycle', async ({ lifecycle, present, absent }) => {
    const user = userEvent.setup()
    const task = makeTask({ id: `gated-${lifecycle}`, title: '门控任务', lifecycle, stageId: 'acceptance', templateId: 'development' })
    renderInspector({
      task, openMenu: false, onRequestDelete: vi.fn(),
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    for (const label of present) expect(screen.getByRole('button', { name: label })).toBeVisible()
    for (const label of absent) expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理关系' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '打开完整编辑器' })).toBeVisible()
  })

  it('requires a second confirmation before the danger delete reaches the dialog', async () => {
    const onRequestDelete = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    const task = makeTask({ id: 'danger-task', title: '危险任务', stageId: 'acceptance', templateId: 'development' })
    renderInspector({
      task, onRequestDelete, openMenu: false,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    const danger = screen.getByRole('button', { name: '卡片永久删除' })
    expect(danger).toHaveClass('card-menu-danger')
    await user.click(danger)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(onRequestDelete).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    await user.click(danger)
    expect(onRequestDelete).toHaveBeenCalledWith('danger-task')
  })

  it('opens the full editor from the ⋯ menu', async () => {
    const onActionChange = vi.fn()
    const user = userEvent.setup()
    renderInspector({ onActionChange, openMenu: false })
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    await user.click(screen.getByRole('button', { name: '打开完整编辑器' }))
    expect(onActionChange).toHaveBeenCalledWith('details')
  })

  it('adds and removes dependencies through the always-visible 关系 section', async () => {
    const submitCommand = successfulSubmit()
    const onCreateRelated = vi.fn()
    const user = userEvent.setup()
    const { fixture } = renderInspector({ submitCommand, onCreateRelated, openMenu: false })

    expandCardSection('关系')
    const relations = document.querySelector<HTMLElement>('.task-card-section[data-section-id="relations"]')!
    expect(within(relations).getByRole('button', { name: '新建前置任务' })).toBeVisible()
    expect(relations).toBeVisible()

    await user.click(within(relations).getByRole('button', { name: '移除关系：依赖于完成鉴权开发' }))
    expect(submitCommand).toHaveBeenCalledWith(
      [{ type: 'dependency.remove', dependencyId: 'dependency-confirmed' }], '移除任务关系',
    )
    await user.click(within(relations).getByRole('button', { name: '新建前置任务' }))
    expect(onCreateRelated).toHaveBeenCalledWith('predecessor', fixture.task.id)
  })

  it('scrubs jargon, separates related links in the hint, and keeps the folded activity log truthful', () => {
    const task = makeTask({ id: 'scrub-task', title: '干净任务', nextAction: '' })
    const related = makeTask({ id: 'scrub-related', title: '关联任务' })
    const entries = Array.from({ length: 5 }, (_, index) => entry({
      id: `scrub-entry-${index}`, taskId: 'scrub-task', summary: `第 ${index} 条进展`,
    }))
    renderInspector({
      task, openMenu: false,
      snapshot: {
        revision: 1,
        tasks: [task, related],
        dependencies: [{ id: 'scrub-link', predecessorId: task.id, successorId: related.id, kind: 'related', source: 'human-report', revision: 0 }],
        progressEntries: entries,
      },
    })
    const card = document.querySelector<HTMLElement>('.task-card')!
    expect(card.textContent).not.toContain('添加证据')
    expect(card.textContent).not.toContain('需要澄清')
    expect(card.textContent).not.toContain('尚未填写')
    expect(card.querySelector('.task-card-section[data-section-id="relations"] .task-card-section-badge'))
      .toHaveTextContent('关联 1')
    expect(card.querySelector('.task-card-section[data-section-id="relations"] .task-card-section-badge'))
      .not.toHaveTextContent('上游 1')
    expect(card.querySelector('.task-card-section-badge')).toBeInTheDocument()
    expect(cardBadges()).not.toContain('第 4 条进展')
    expandCardSection('最近动态')
    const dynamics = document.querySelector<HTMLElement>('.task-card-dynamics-panel')!
    expect(within(dynamics).getByText('第 4 条进展')).toBeVisible()
    expect(cardSectionNames()).toEqual(['步骤', '等待与阻塞', '验收', '关系'])
  })

  it('omits the status pill when the selected task is unavailable', () => {
    renderInspector({ task: null, openMenu: false })
    expect(document.querySelector('.task-card-status-pill')).toBeNull()
    expect(screen.getByText('所选任务不可用')).toBeInTheDocument()
  })

  it('renders only one relations landmark when the 关系 section and ⋯ are both open', async () => {
    const user = userEvent.setup()
    renderInspector({ onCreateRelated: vi.fn(), openMenu: false })
    expandCardSection('关系')
    await openCardMenu(user)
    const landmarks = screen.getAllByRole('region', { name: '任务关系与外部引用' })
    expect(landmarks).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '更多任务操作' })).not.toBeInTheDocument()
    const headings = Array.from(document.querySelectorAll<HTMLElement>('.inspector-relations h3'))
    expect(headings).toHaveLength(1)
    expect(headings[0].id).not.toBe('')
  })
})

describe('draggable floating card', () => {
  const interactiveCases: Array<{ name: string; target: (hero: HTMLElement) => HTMLElement }> = [
    { name: 'button', target: () => screen.getByRole('button', { name: '关闭任务检查器' }) },
    {
      name: 'textarea',
      target: () => {
        fireEvent.click(descriptionTrigger())
        return screen.getByLabelText('任务描述')
      },
    },
    { name: 'input', target: (hero) => {
      const input = document.createElement('input')
      hero.appendChild(input)
      return input
    } },
    { name: 'select', target: (hero) => {
      const select = document.createElement('select')
      hero.appendChild(select)
      return select
    } },
    { name: 'link', target: (hero) => {
      const link = document.createElement('a')
      link.href = '#'
      link.textContent = '链接'
      hero.appendChild(link)
      return link
    } },
    { name: 'contenteditable', target: (hero) => {
      const editable = document.createElement('div')
      editable.setAttribute('contenteditable', 'true')
      editable.textContent = '可编辑'
      hero.appendChild(editable)
      return editable
    } },
  ]

  it.each(interactiveCases)('does not start a drag from a hero $name', ({ target }) => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    // Positive control: a non-interactive hero target really does start the drag.
    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('290px')
    fireEvent.doubleClick(title)
    expect(card.style.left).toBe('')
    expect(window.localStorage.getItem(CARD_POSITION_KEY)).toBeNull()

    pointerDown(target(hero), 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('')
    expect(card.style.top).toBe('')
    expect(card).not.toHaveClass('is-dragging')
    expect(window.localStorage.getItem(CARD_POSITION_KEY)).toBeNull()
  })

  it('ignores a non-left mouse button on the hero', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('290px')
    fireEvent.doubleClick(title)
    expect(card.style.left).toBe('')

    pointerDown(title, 110, 110, { button: 2 })
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('')
    expect(card).not.toHaveClass('is-dragging')
  })

  it('moves the card to inline left/top through hero pointer events and toggles is-dragging', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    expect(card).not.toHaveClass('is-dragging')

    pointerDown(title, 110, 110)
    expect(card).toHaveClass('is-dragging')
    pointerMove(hero, 300, 250)
    expect(card.style.position).toBe('fixed')
    expect(card.style.left).toBe('290px')
    expect(card.style.top).toBe('240px')
    expect(card.style.right).toBe('auto')
    pointerUp(hero, 300, 250)
    expect(card).not.toHaveClass('is-dragging')
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 290, y: 240 })
  })

  it('clamps a dragged card to 8px inside every viewport edge', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, -4000, 110)
    expect(card.style.left).toBe('8px')
    pointerMove(hero, 5000, 110)
    expect(card.style.left).toBe('572px')
    pointerMove(hero, 110, -4000)
    expect(card.style.top).toBe('8px')
    expect(card.style.left).toBe('100px')
    pointerMove(hero, 110, 5000)
    expect(card.style.top).toBe('492px')
    pointerUp(hero, 110, 5000)
    expect(card.style.right).toBe('auto')
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 100, y: 492 })
  })

  it('ends a drag on pointercancel and persists the last clamped position', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 240)
    pointerCancel(hero, 300, 240)
    expect(card).not.toHaveClass('is-dragging')
    expect(card.style.left).toBe('290px')
    expect(card.style.top).toBe('230px')
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 290, y: 230 })
  })

  it('persists a dragged position and restores it on remount', () => {
    setViewport(1200, 900)
    const view = renderInspector({ openMenu: false })
    const { hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 290, y: 240 })

    view.unmount()
    renderInspector({ openMenu: false })
    const restored = document.querySelector<HTMLElement>('.task-card')!
    expect(restored.style.left).toBe('290px')
    expect(restored.style.top).toBe('240px')
    expect(restored.style.right).toBe('auto')
    expect(restored.style.position).toBe('fixed')
  })

  it.each([
    { name: 'absent', raw: null },
    { name: 'malformed JSON', raw: 'not-json' },
    { name: 'string coordinates', raw: JSON.stringify({ x: '120', y: 140 }) },
    { name: 'missing y', raw: JSON.stringify({ x: 120 }) },
    { name: 'non-finite y', raw: JSON.stringify({ x: 120, y: null }) },
    { name: 'array', raw: JSON.stringify([120, 140]) },
  ])('ignores an $name stored position', ({ raw }) => {
    setViewport(1200, 900)
    window.localStorage.setItem(CARD_POSITION_KEY, JSON.stringify({ x: 120, y: 140 }))
    const valid = renderInspector({ openMenu: false })
    expect(document.querySelector<HTMLElement>('.task-card')!.style.left).toBe('120px')
    valid.unmount()
    window.localStorage.removeItem(CARD_POSITION_KEY)

    if (raw !== null) window.localStorage.setItem(CARD_POSITION_KEY, raw)
    renderInspector({ openMenu: false })
    const card = document.querySelector<HTMLElement>('.task-card')!
    expect(card.style.left).toBe('')
    expect(card.style.top).toBe('')
    expect(card.style.position).toBe('')
  })

  it('resets a stored position on a non-interactive hero double-click', () => {
    setViewport(1200, 900)
    window.localStorage.setItem(CARD_POSITION_KEY, JSON.stringify({ x: 120, y: 140 }))
    renderInspector({ openMenu: false })
    const card = document.querySelector<HTMLElement>('.task-card')!
    expect(card.style.left).toBe('120px')
    fireEvent.doubleClick(card.querySelector<HTMLElement>('.task-card-title')!)
    expect(card.style.left).toBe('')
    expect(card.style.top).toBe('')
    expect(card.style.right).toBe('')
    expect(card.style.position).toBe('')
    expect(window.localStorage.getItem(CARD_POSITION_KEY)).toBeNull()
  })

  it('resets a stored position from the ⋯ 重置位置 entry', async () => {
    setViewport(1200, 900)
    window.localStorage.setItem(CARD_POSITION_KEY, JSON.stringify({ x: 120, y: 140 }))
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    const card = document.querySelector<HTMLElement>('.task-card')!
    expect(card.style.left).toBe('120px')
    await user.click(screen.getByRole('button', { name: '卡片更多操作' }))
    await user.click(screen.getByRole('button', { name: '重置位置' }))
    expect(card.style.left).toBe('')
    expect(card.style.top).toBe('')
    expect(card.style.right).toBe('')
    expect(card.style.position).toBe('')
    expect(window.localStorage.getItem(CARD_POSITION_KEY)).toBeNull()
  })

  it('places a focusable grip before the status pill and moves the card with arrow keys', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card } = stubCardGeometry()
    const grip = screen.getByRole('button', { name: '拖动卡片' }) as HTMLButtonElement
    const heroTop = card.querySelector<HTMLElement>('.task-card-hero-top')!
    expect(grip.tagName).toBe('BUTTON')
    expect(grip.type).toBe('button')
    expect(heroTop.firstElementChild).toBe(grip)
    expect(grip.textContent).toContain('⋮⋮')

    expect(fireEvent.keyDown(grip, { key: 'ArrowRight' })).toBe(false)
    expect(card.style.left).toBe('116px')
    expect(card.style.top).toBe('100px')
    expect(fireEvent.keyDown(grip, { key: 'ArrowDown', shiftKey: true })).toBe(false)
    expect(card.style.top).toBe('148px')
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 116, y: 148 })
  })

  it('clamps grip arrow-key moves at viewport edges and persists the clamped position', () => {
    setViewport(560, 460)
    renderInspector({ openMenu: false })
    const { card } = stubCardGeometry()
    const grip = screen.getByRole('button', { name: '拖动卡片' })
    expect(fireEvent.keyDown(grip, { key: 'ArrowRight' })).toBe(false)
    expect(fireEvent.keyDown(grip, { key: 'ArrowDown', shiftKey: true })).toBe(false)
    expect(card.style.left).toBe('8px')
    expect(card.style.top).toBe('52px')
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 8, y: 52 })
  })

  it('re-clamps an out-of-viewport position when section bodies grow, with constant width', () => {
    const triggerResize = stubResizeObserver()
    setViewport(1000, 600)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry({ expandedHeight: 700 })
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 460, 190)
    pointerUp(hero, 460, 190)
    expect(card.style.left).toBe('372px')
    expect(card.style.top).toBe('180px')

    // Width is constant at 620px; growing height alone re-clamps the top edge.
    const heads = document.querySelectorAll<HTMLElement>('.task-card-section-head')
    fireEvent.click(heads[0])
    triggerResize()
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card.style.left).toBe('372px')
    expect(card.style.top).toBe('8px')

    fireEvent.click(heads[1])
    triggerResize()
    expect(heads[1]).toHaveAttribute('aria-expanded', 'true')
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card.style.left).toBe('372px')
    expect(card.style.top).toBe('8px')
  })

  it('re-clamps a dragged position on window resize', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 610, 410)
    pointerUp(hero, 610, 410)
    expect(card.style.left).toBe('572px')
    expect(card.style.top).toBe('400px')

    setViewport(800, 500)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(card.style.left).toBe('172px')
    expect(card.style.top).toBe('92px')
  })

  it('keeps the mobile sheet inert to dragging and ignores a stored position', () => {
    const setMobile = liveMedia(false)
    setViewport(1200, 900)
    window.localStorage.setItem(CARD_POSITION_KEY, JSON.stringify({ x: 120, y: 140 }))
    const desktop = renderInspector({ openMenu: false })
    expect(document.querySelector<HTMLElement>('.task-card')!.style.left).toBe('120px')
    expect(screen.getByRole('button', { name: '拖动卡片' })).toBeInTheDocument()
    desktop.unmount()

    setViewport(390, 844)
    setMobile(true)
    renderInspector({ openMenu: false })
    const card = document.querySelector<HTMLElement>('.task-card')!
    const hero = card.querySelector<HTMLElement>('.task-card-hero')!
    const title = card.querySelector<HTMLElement>('.task-card-title')!
    expect(screen.queryByRole('button', { name: '拖动卡片' })).not.toBeInTheDocument()
    expect(card.style.left).toBe('')
    expect(card.style.top).toBe('')
    expect(card.style.position).toBe('')

    pointerDown(title, 60, 80)
    pointerMove(hero, 200, 240)
    pointerUp(hero, 200, 240)
    expect(card.style.left).toBe('')
    expect(card).not.toHaveClass('is-dragging')
    expect(window.localStorage.getItem(CARD_POSITION_KEY)).toBe(JSON.stringify({ x: 120, y: 140 }))
    expect(document.body.style.overflow).toBe('hidden')
  })

  it('degrades to default geometry when localStorage is unavailable', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(getItem).toHaveBeenCalled()
    expect(setItem).toHaveBeenCalled()
    expect(card.style.left).toBe('290px')
  })

  it('keeps a drag from closing or confirming while a later click-away still closes', () => {
    const onClose = vi.fn()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    setViewport(1200, 900)
    renderInspector({ onClose, openMenu: false })
    const { hero } = stubCardGeometry()
    const background = document.createElement('div')
    background.className = 'workspace-background'
    document.body.appendChild(background)
    const title = hero.querySelector<HTMLElement>('.task-card-title')!

    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    fireEvent.click(background, { detail: 1 })
    expect(onClose).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()

    fireEvent.click(background, { detail: 1 })
    expect(onClose).toHaveBeenCalledWith('click-away')
    background.remove()
  })

  it('re-clamps when a second section expands and the card grows again', () => {
    const triggerResize = stubResizeObserver()
    setViewport(1000, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry({
      height: 400,
      heightForExpanded: (count) => count === 1 ? 520 : 700,
    })
    const title = hero.querySelector<HTMLElement>('.task-card-title')!
    pointerDown(title, 110, 110)
    pointerMove(hero, 310, 490)
    pointerUp(hero, 310, 490)
    expect(card.style.top).toBe('480px')

    const heads = document.querySelectorAll<HTMLElement>('.task-card-section-head')
    fireEvent.click(heads[0])
    triggerResize()
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card.getBoundingClientRect().height).toBe(520)
    expect(card.style.left).toBe('300px')
    expect(card.style.top).toBe('372px')
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(892)

    fireEvent.click(heads[1])
    triggerResize()
    expect(heads[1]).toHaveAttribute('aria-expanded', 'true')
    expect(card.getBoundingClientRect().width).toBe(620)
    expect(card.getBoundingClientRect().height).toBe(700)
    expect(card.style.left).toBe('300px')
    expect(card.style.top).toBe('192px')
    expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(892)
  })

  it('clears the drag-click guard after pointercancel so a later click-away closes', () => {
    const onClose = vi.fn()
    setViewport(1200, 900)
    renderInspector({ onClose, openMenu: false })
    const { hero } = stubCardGeometry()
    const background = document.createElement('div')
    background.className = 'workspace-background'
    document.body.appendChild(background)
    const title = hero.querySelector<HTMLElement>('.task-card-title')!

    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerCancel(hero, 300, 250)
    fireEvent.click(background, { detail: 0 })
    expect(onClose).toHaveBeenCalledWith('click-away')
    background.remove()
  })

  it('does not swallow a keyboard-originated background click after a drag', () => {
    const onClose = vi.fn()
    const activated = vi.fn()
    setViewport(1200, 900)
    renderInspector({ onClose, openMenu: false })
    const { hero } = stubCardGeometry()
    const background = document.createElement('div')
    background.className = 'workspace-background'
    const control = document.createElement('button')
    control.type = 'button'
    control.textContent = '键盘背景控件'
    control.addEventListener('click', activated)
    background.appendChild(control)
    document.body.appendChild(background)
    const title = hero.querySelector<HTMLElement>('.task-card-title')!

    pointerDown(title, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    fireEvent.click(control, { detail: 0 })
    expect(activated).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledWith('click-away')
    background.remove()
  })

  it('starts a mouse drag from the grip but not from another hero button', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const grip = screen.getByRole('button', { name: '拖动卡片' })
    const close = screen.getByRole('button', { name: '关闭任务检查器' })

    pointerDown(close, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('')
    expect(card).not.toHaveClass('is-dragging')

    pointerDown(grip, 110, 110)
    expect(card).toHaveClass('is-dragging')
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('290px')
    expect(card.style.top).toBe('240px')
    expect(JSON.parse(window.localStorage.getItem(CARD_POSITION_KEY)!)).toEqual({ x: 290, y: 240 })
  })

  it('resets through a grip double-click consistently with the hero', () => {
    setViewport(1200, 900)
    renderInspector({ openMenu: false })
    const { card, hero } = stubCardGeometry()
    const grip = screen.getByRole('button', { name: '拖动卡片' })
    pointerDown(grip, 110, 110)
    pointerMove(hero, 300, 250)
    pointerUp(hero, 300, 250)
    expect(card.style.left).toBe('290px')

    fireEvent.doubleClick(grip)
    expect(card.style.left).toBe('')
    expect(card.style.top).toBe('')
    expect(window.localStorage.getItem(CARD_POSITION_KEY)).toBeNull()
  })
})

describe('task card progress fields', () => {
  function progressTask(overrides: Partial<Task> = {}): Task {
    return makeTask({ id: 'progress-card', title: '排查任务', ...overrides })
  }

  function renderProgressEditor(task: Task, autoSave: (item: AutoSaveItem) => void) {
    renderInspector({
      action: 'details',
      openMenu: false,
      task,
      autoSave,
      snapshot: { revision: 1, tasks: [task], dependencies: [], progressEntries: [] },
    })
    return screen.getByRole('region', { name: `编辑任务：${task.title}` })
  }

  it('edits progress in the task card', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const editor = renderProgressEditor(progressTask(), autoSave)

    const current = within(editor).getByLabelText('进度当前值')
    const total = within(editor).getByLabelText('进度总数')
    expect(current).toHaveValue(null)
    expect(total).toHaveValue(null)
    await user.type(current, '3')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: 'progress-card', patch: { progressCurrent: 3 } },
    ])
    await user.type(total, '5')
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: 'progress-card', patch: { progressTotal: 5 } },
    ])
  })

  it('leaves a task stored without progress fields unchanged in the full editor', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const task = makeTask({ id: 'legacy-card', title: '旧任务' })
    delete (task as Partial<Task>).progressCurrent
    delete (task as Partial<Task>).progressTotal
    const editor = renderProgressEditor(task, autoSave)

    expect(within(editor).getByLabelText('进度当前值')).toHaveValue(null)
    expect(autoSave).not.toHaveBeenCalled()
    expect(within(editor).queryByRole('status')).not.toBeInTheDocument()
  })

  it('sends the total alone when the current is empty; the server pairs it with zero', async () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const user = userEvent.setup()
    const editor = renderProgressEditor(progressTask(), autoSave)

    await user.type(within(editor).getByLabelText('进度总数'), '5')

    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: 'progress-card', patch: { progressTotal: 5 } },
    ])
  })

  it('hints without saving when a progress value cannot be parsed', () => {
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    const editor = renderProgressEditor(progressTask({ progressCurrent: 3, progressTotal: 5 }), autoSave)

    // A number input reads as empty for text it cannot parse (a typed "3e").
    const current = within(editor).getByLabelText('进度当前值')
    Object.defineProperty(current, 'validity', { configurable: true, value: { badInput: true } })
    fireEvent.change(current, { target: { value: '' } })

    expect(within(editor).getByRole('alert')).toHaveTextContent('请输入非负整数')
    expect(autoSave).not.toHaveBeenCalled()
  })
})


describe('editors exit on a press outside a text box', () => {
  // The App installs this rule once; a standalone card gets it here.
  let stopBlurRule: (() => void) | null = null

  beforeEach(() => { stopBlurRule = blurTextBoxOnOutsidePress() })
  afterEach(() => { stopBlurRule?.(); stopBlurRule = null })

  it('closes the title editor once a press on the card header is released', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    expect(screen.getByLabelText('卡片标题')).toBeInTheDocument()
    const header = document.querySelector<HTMLElement>('.task-card-hero-top')!

    // The header's drag handler cancels the browser's own focus move, so no blur arrives by itself.
    fireEvent.pointerDown(header)
    expect(screen.getByLabelText('卡片标题')).toBeInTheDocument()

    fireEvent.pointerUp(header)
    await waitFor(() => expect(screen.queryByLabelText('卡片标题')).not.toBeInTheDocument())
    expect(document.querySelector('.task-card-title')).toHaveTextContent('完成受保护接口联调')
  })

  it('closes the card progress editor at once when the header is pressed', async () => {
    const user = userEvent.setup()
    const { autoSave, task } = renderInspector({ openMenu: false })
    await user.click(screen.getByRole('button', { name: '添加进度' }))
    await user.type(screen.getByLabelText('进度当前值'), '3')

    fireEvent.pointerDown(document.querySelector<HTMLElement>('.task-card-status-pill')!)

    expect(screen.queryByLabelText('进度当前值')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '添加进度' })).toBeInTheDocument()
    expect(autoSave).toHaveBeenCalledWith(expect.objectContaining({
      operations: [{ type: 'task.update', taskId: task!.id, patch: { progressCurrent: 3, progressTotal: null } }],
    }))
  })

  it('closes the step name editor when the header is pressed', async () => {
    const user = userEvent.setup()
    const autoSave = vi.fn<(item: AutoSaveItem) => void>()
    renderInspector({ openMenu: false, autoSave })
    fireEvent.click(document.querySelector<HTMLElement>('.task-card-section[data-section-id="steps"] .task-card-section-head')!)
    await user.click(screen.getByRole('button', { name: '编辑步骤：补齐联调记录' }))
    await user.type(screen.getByLabelText('步骤名称'), '改')

    fireEvent.pointerDown(document.querySelector<HTMLElement>('.task-card-hero-top')!)

    expect(screen.queryByLabelText('步骤名称')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑步骤：补齐联调记录' })).toBeInTheDocument()
    expect(autoSave.mock.calls.at(-1)![0].operations).toEqual([
      { type: 'task.update', taskId: 'child', patch: { title: '补齐联调记录改' } },
    ])
  })

  it('keeps the progress editor open while the press lands inside it', async () => {
    const user = userEvent.setup()
    renderInspector({ openMenu: false })
    await user.click(screen.getByRole('button', { name: '添加进度' }))

    fireEvent.pointerDown(screen.getByLabelText('进度总数'))
    fireEvent.pointerDown(document.querySelector<HTMLElement>('.concise-progress-editor > span[aria-hidden="true"]')!)

    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
    expect(screen.getByLabelText('进度总数')).toBeInTheDocument()
  })

  it('keeps an unsaved progress editor open when the header is pressed', async () => {
    const user = userEvent.setup()
    const { id } = richFixture().task
    renderInspector({ openMenu: false, autoSaveStatus: { [`${id}:progress:failed`]: 'failed' } })
    await user.click(screen.getByRole('button', { name: '添加进度' }))

    fireEvent.pointerDown(document.querySelector<HTMLElement>('.task-card-status-pill')!)

    expect(screen.getByLabelText('进度当前值')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('未保存')
  })
})
