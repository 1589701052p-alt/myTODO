// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import type { ExternalRef, ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return {
    ...actual,
    getSnapshot: vi.fn(),
    executeCommand: vi.fn(),
    getChangeSets: vi.fn(),
  }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)

function evidence(taskId: string, id: string, label: string, observedAt: string): ProgressEntry {
  return {
    id,
    taskId,
    kind: 'external-evidence',
    summary: `${label}已记录`,
    observedStageId: 'implement',
    externalRef: { kind: 'ci', label, externalId: id },
    observedAt,
    createdAt: observedAt,
    conflict: false,
    revision: 0,
  }
}

function comparisonFixture(): WorkspaceSnapshot {
  const common = { templateId: 'development' as const, remainingMinutes: 45 }
  const ready = makeTask({
    ...common,
    id: 'mr-ready',
    order: 1,
    title: 'MR !101：批量查询接口',
    nextAction: '补充批量查询测试',
    stageId: 'implement',
    hardDue: '2026-12-01',
    criteria: [{ id: 'ready-criterion', text: '批量查询测试通过', required: true, satisfied: false }],
    externalRefs: [{ kind: 'merge-request', label: 'MR !101：批量查询接口', externalId: '!101' }],
  })
  const waiting = makeTask({
    ...common,
    id: 'mr-waiting',
    order: 2,
    title: 'MR !102：权限检视',
    nextAction: '处理权限检视意见',
    stageId: 'review',
    softDue: '2026-12-03',
    waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-11-21', note: '等待第二轮意见' },
    criteria: [{ id: 'waiting-criterion', text: '权限测试通过', required: true, satisfied: true }],
    externalRefs: [{ kind: 'merge-request', label: 'MR !102：权限检视', externalId: '!102' }],
  })
  const predecessor = makeTask({ id: 'auth-predecessor', order: 3, title: '鉴权前置任务', nextAction: '完成鉴权改造' })
  const blocked = makeTask({
    ...common,
    id: 'mr-blocked',
    order: 4,
    title: 'MR !103：受保护接口联调',
    nextAction: '',
    stageId: 'acceptance',
    blockedPeople: ['鉴权负责人'],
    externalRefs: [{ kind: 'merge-request', label: 'MR !103：受保护接口联调', externalId: '!103' }],
  })
  const extra = makeTask({ id: 'extra-task', order: 5, title: '额外验证任务', nextAction: '执行额外验证' })
  return {
    revision: 9,
    tasks: [ready, waiting, predecessor, blocked, extra],
    dependencies: [{
      id: 'auth-before-mr', predecessorId: predecessor.id, successorId: blocked.id,
      kind: 'finish-to-start', source: 'human-report', revision: 0,
    }],
    progressEntries: [
      evidence(ready.id, 'ready-evidence', 'CI 就绪 #101', '2026-11-19T08:00:00.000Z'),
      evidence(waiting.id, 'waiting-evidence', 'CI 等待 #102', '2026-11-18T08:00:00.000Z'),
    ],
  }
}

function simpleFixture(count = 3): WorkspaceSnapshot {
  return {
    revision: 3,
    tasks: Array.from({ length: count }, (_, index) => makeTask({
      id: `task-${index + 1}`,
      order: index,
      title: `任务 ${index + 1}`,
      nextAction: `行动 ${index + 1}`,
      plannedStart: '2026-11-20',
      plannedEnd: '2026-11-21',
      remainingMinutes: 30,
    })),
    dependencies: [],
    progressEntries: [],
  }
}

async function renderWorkspace(snapshot: WorkspaceSnapshot) {
  getSnapshotMock.mockResolvedValue(snapshot)
  const utils = render(<App />)
  await screen.findByText(`当前快照版本：${snapshot.revision}，共 ${snapshot.tasks.length} 项任务`)
  return utils
}

function successfulCommand(snapshot: WorkspaceSnapshot, changedTaskIds: string[]) {
  return {
    result: { revision: snapshot.revision, changeSetId: `change-${snapshot.revision}`, changedTaskIds },
    snapshot,
  }
}

function primaryTaskId(): string | null {
  const active = document.activeElement
  return active instanceof HTMLElement ? active.dataset.primaryTask ?? null : null
}

async function openCardMenu(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const more = screen.getByRole('button', { name: '卡片更多操作' })
  if (more.getAttribute('aria-expanded') !== 'true') await user.click(more)
}

async function openTaskEditor(user: ReturnType<typeof userEvent.setup>, taskId: string): Promise<HTMLElement> {
  const primary = document.querySelector<HTMLElement>(`[data-primary-task="${taskId}"]`)!
  primary.focus()
  await user.keyboard('{Enter}')
  if (!screen.queryByLabelText('任务标题')) {
    await openCardMenu(user)
    await user.click(screen.getByRole('button', { name: '打开完整编辑器' }))
  }
  return primary
}

function stubMobileMedia() {
  let matches = true
  const listeners = new Set<(event: MediaQueryListEvent) => void>()
  const media = {
    get matches() { return matches },
    media: '(max-width: 800px)',
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
  } as unknown as MediaQueryList
  vi.stubGlobal('matchMedia', vi.fn(() => media))
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getChangeSetsMock.mockReset()
  getChangeSetsMock.mockResolvedValue([])
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('aligned read-only comparison', () => {
  it('aligns three real MRs, marks only meaningful differences, and keeps full-snapshot identities after filtering', async () => {
    const fixture = comparisonFixture()
    window.history.replaceState(null, '', '/?q=没有任何匹配&compare=mr-ready&compare=mr-waiting&compare=mr-blocked')
    const user = userEvent.setup()
    await renderWorkspace(fixture)

    expect(screen.getByText('没有匹配的任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '打开比较（3 项）' }))
    const comparison = screen.getByRole('dialog', { name: '任务比较' })
    const table = within(comparison).getByRole('table', { name: '只读任务比较：3 项' })
    expect(within(table).getAllByRole('columnheader')).toHaveLength(4)
    expect(table).toHaveTextContent('MR !101：批量查询接口')
    expect(table).toHaveTextContent('MR !102：权限检视')
    expect(table).toHaveTextContent('MR !103：受保护接口联调')

    const row = (label: string) => within(table).getByRole('rowheader', { name: label }).closest('tr')!
    expect(within(row('阶段')).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      '实现差异', '他人检视差异', '待验收差异',
    ])
    expect(within(row('执行状态')).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      '可推进差异', '等待中差异', '阻塞差异',
    ])
    expect(row('下一行动')).toHaveTextContent('下一行动：补充批量查询测试')
    expect(row('下一行动')).toHaveTextContent('下一行动：处理权限检视意见')
    expect(row('下一行动')).toHaveTextContent('下一行动：可选补一句')
    expect(row('阻塞 / 等待')).toHaveTextContent('王检视')
    expect(row('阻塞 / 等待')).toHaveTextContent('鉴权负责人')
    expect(row('阻塞 / 等待')).toHaveTextContent('鉴权前置任务')
    expect(row('最近进展记录')).toHaveTextContent('CI 就绪 #101')
    expect(row('最近进展记录')).toHaveTextContent('CI 等待 #102')
    expect(row('最近进展记录')).toHaveTextContent('暂无进展记录')
    expect(row('必需完成条件')).toHaveTextContent('批量查询测试通过（未满足）')
    expect(row('必需完成条件')).toHaveTextContent('权限测试通过（已满足）')
    expect(row('必需完成条件')).toHaveTextContent('未设置必需完成条件')
    expect(row('截止日期')).toHaveTextContent('硬截止：2026-12-01')
    expect(row('截止日期')).toHaveTextContent('软提醒：2026-12-03')
    expect(row('截止日期')).toHaveTextContent('未设置截止日期')
    expect(within(row('剩余工作')).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      '剩余 45 分钟', '剩余 45 分钟', '剩余 45 分钟',
    ])
    expect(within(row('剩余工作')).queryByText('差异')).not.toBeInTheDocument()
    expect(row('外部引用')).toHaveTextContent('MR !101：批量查询接口')
    expect(row('外部引用')).toHaveTextContent('MR !102：权限检视')
    expect(row('外部引用')).toHaveTextContent('MR !103：受保护接口联调')

    expect(comparison.querySelector('form, input, select, textarea')).toBeNull()
    expect(within(comparison).getAllByRole('button')).toHaveLength(1)
    expect(executeCommandMock).not.toHaveBeenCalled()
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      search: '没有任何匹配', compareSet: ['mr-ready', 'mr-waiting', 'mr-blocked'],
    })
    expect(window.location.search).not.toContain('panel')
  })

  it.each([
    {
      field: 'kind',
      first: { kind: 'merge-request', label: '相同来源', url: 'https://example.test/same', externalId: 'same' } as ExternalRef,
      second: { kind: 'ci', label: '相同来源', url: 'https://example.test/same', externalId: 'same' } as ExternalRef,
      expected: ['合并请求', 'CI / 流水线'],
    },
    {
      field: 'URL',
      first: { kind: 'repository', label: '相同来源', url: 'https://example.test/first', externalId: 'same' } as ExternalRef,
      second: { kind: 'repository', label: '相同来源', url: 'https://example.test/second', externalId: 'same' } as ExternalRef,
      expected: ['https://example.test/first', 'https://example.test/second'],
    },
    {
      field: 'externalId',
      first: { kind: 'other', label: '相同来源 repeated-id', url: 'https://example.test/same', externalId: 'repeated-id' } as ExternalRef,
      second: { kind: 'other', label: '相同来源 repeated-id', url: 'https://example.test/same', externalId: 'different-id' } as ExternalRef,
      expected: ['外部编号：repeated-id', '外部编号：different-id'],
    },
  ])('marks matching labels different when the external-ref $field differs in references and latest evidence', async ({ first, second, expected }) => {
    const references = [first, second]
    const tasks = references.map((reference, index) => makeTask({
      id: `ref-${index}`, order: index, title: `引用任务 ${index}`, nextAction: '相同行动', externalRefs: [reference],
    }))
    const progressEntries = references.map((externalRef, index) => ({
      ...evidence(tasks[index].id, `ref-evidence-${index}`, '相同来源', '2026-11-19T08:00:00.000Z'),
      summary: '相同证据', externalRef,
    }))
    window.history.replaceState(null, '', '/?compare=ref-0&compare=ref-1')
    await renderWorkspace({ revision: 10, tasks, dependencies: [], progressEntries })
    await userEvent.click(screen.getByRole('button', { name: '打开比较（2 项）' }))

    for (const rowId of ['external-refs', 'evidence']) {
      const cells = document.querySelector('#task-comparison')!
        .querySelector(`[data-comparison-row="${rowId}"]`)!.querySelectorAll('td')
      expect(cells).toHaveLength(2)
      cells.forEach((cell, index) => {
        expect(cell).toHaveAttribute('data-different', 'true')
        expect(cell).toHaveTextContent(expected[index])
        expect(cell).toHaveTextContent('差异')
      })
    }
  })

  it('shows explicit missing external-ref fields without inventing values', async () => {
    const first = makeTask({
      id: 'empty-ref-a', title: '空引用 A', externalRefs: [{ kind: 'other', label: '未附链接来源' }],
    })
    const second = makeTask({ id: 'empty-ref-b', title: '空引用 B', externalRefs: [] })
    const progressEntries = [{
      ...evidence(first.id, 'empty-ref-evidence', '未附链接来源', '2026-11-19T08:00:00.000Z'),
      externalRef: { kind: 'other' as const, label: '未附链接来源' },
    }]
    window.history.replaceState(null, '', '/?compare=empty-ref-a&compare=empty-ref-b')
    await renderWorkspace({ revision: 10, tasks: [first, second], dependencies: [], progressEntries })
    await userEvent.click(screen.getByRole('button', { name: '打开比较（2 项）' }))

    const comparison = document.querySelector('#task-comparison')!
    const references = comparison.querySelector('[data-comparison-row="external-refs"]')!
    const latestEvidence = comparison.querySelector('[data-comparison-row="evidence"]')!
    expect(references).toHaveTextContent('类型：其他来源')
    expect(references).toHaveTextContent('外部编号：未提供')
    expect(references).toHaveTextContent('链接：未提供')
    expect(references).toHaveTextContent('暂无外部引用')
    expect(latestEvidence).toHaveTextContent('外部编号：未提供')
    expect(latestEvidence).toHaveTextContent('链接：未提供')
    expect(latestEvidence).toHaveTextContent('暂无进展记录')
  })

  it('shows an explicit missing-task column without inventing values or marking equal values different', async () => {
    window.history.replaceState(null, '', '/?compare=mr-ready&compare=deleted-mr&compare=mr-waiting')
    await renderWorkspace(comparisonFixture())
    await userEvent.click(screen.getByRole('button', { name: '打开比较（3 项）' }))

    const comparison = screen.getByRole('dialog', { name: '任务比较' })
    expect(comparison).toHaveTextContent('未找到所选任务')
    expect(within(comparison).getAllByText('所选任务已不存在').length).toBeGreaterThan(0)
    expect(comparison).toHaveTextContent('MR !101：批量查询接口')
    expect(comparison).toHaveTextContent('MR !102：权限检视')
  })

  it('opens only for 2–4 IDs, closes back to its invoker, and keeps exactly three navigation items', async () => {
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture(5))
    const navigation = screen.getByRole('navigation', { name: '主导航' })
    expect(within(navigation).getAllByRole('button')).toHaveLength(3)

    const firstRow = screen.getByRole('article', { name: '简洁项：任务 1' })
    firstRow.focus()
    await user.keyboard('x')
    expect(screen.getByRole('button', { name: '打开比较（1 项）' })).toBeDisabled()
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual([])
    await user.keyboard('j')
    await user.keyboard('x')
    const open = screen.getByRole<HTMLButtonElement>('button', { name: '打开比较（2 项）' })
    await user.click(open)
    expect(screen.getByRole('dialog', { name: '任务比较' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '任务比较' })).not.toBeInTheDocument()
    expect(open).toHaveFocus()

    for (const taskNumber of [3, 4, 5]) {
      const row = screen.getByRole('article', { name: `简洁项：任务 ${taskNumber}` })
      row.focus()
      await user.keyboard('x')
    }
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2', 'task-3', 'task-4'])
    expect(screen.getByRole('button', { name: '打开比较（4 项）' })).toBeEnabled()
  })

  it('traps repeated Tab cycles, locks background interaction and scroll, and restores exact close focus', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?compare=task-1&compare=task-2')
    await renderWorkspace(simpleFixture())
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'clip'
    const open = screen.getByRole<HTMLButtonElement>('button', { name: '打开比较（2 项）' })
    open.focus()
    await user.click(open)

    const comparison = screen.getByRole('dialog', { name: '任务比较' })
    const close = within(comparison).getByRole('button', { name: '关闭任务比较' })
    const scroller = within(comparison).getByRole('region', { name: '任务比较横向滚动区' })
    expect(comparison).toHaveAttribute('aria-modal', 'true')
    expect(document.querySelector('.workspace-background')).toHaveAttribute('inert')
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')
    expect(close).toHaveFocus()
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await user.tab()
      expect(scroller).toHaveFocus()
      await user.tab()
      expect(close).toHaveFocus()
      await user.tab({ shift: true })
      expect(scroller).toHaveFocus()
      await user.tab({ shift: true })
      expect(close).toHaveFocus()
    }

    await user.keyboard('/2jkx')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ view: 'workspace', compareSet: ['task-1', 'task-2'] })
    expect(screen.getByLabelText('搜索任务')).not.toHaveFocus()
    expect(comparison).toBeInTheDocument()
    fireEvent.keyDown(close, { key: 'Escape', isComposing: true })
    expect(comparison).toBeInTheDocument()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: '任务比较' })).not.toBeInTheDocument()
    expect(open).toHaveFocus()
    expect(document.body.style.overflow).toBe('clip')
    expect(document.documentElement.style.overflow).toBe('clip')
  })

  it('uses an enabled primary task instead of a disabled comparison invoker', async () => {
    window.history.replaceState(null, '', '/?compare=task-1&compare=task-2')
    await renderWorkspace(simpleFixture())
    const open = screen.getByRole<HTMLButtonElement>('button', { name: '打开比较（2 项）' })
    await userEvent.click(open)
    expect(document.querySelector('#task-comparison')).not.toBeNull()
    const disabledFocus = vi.spyOn(open, 'focus')
    open.disabled = true
    await userEvent.keyboard('{Escape}')

    await waitFor(() => expect(document.querySelector('#task-comparison')).toBeNull())
    const fallback = screen.getByRole('article', { name: '简洁项：任务 1' })
    await waitFor(() => expect(fallback).toHaveFocus())
    expect(open).toBeDisabled()
    expect(disabledFocus).not.toHaveBeenCalled()
    expect(open).not.toHaveFocus()
    expect(document.body).not.toHaveFocus()
  })
})

describe('nested mobile scroll-lock history regressions', () => {
  it.each([
    { mountFirst: 'comparison', closeFirst: 'comparison' },
    { mountFirst: 'comparison', closeFirst: 'inspector' },
    { mountFirst: 'inspector', closeFirst: 'comparison' },
    { mountFirst: 'inspector', closeFirst: 'inspector' },
  ] as const)('preserves originals when $mountFirst mounts first and $closeFirst closes first', async ({ mountFirst, closeFirst }) => {
    stubMobileMedia()
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?compare=task-1&compare=task-2')
    await renderWorkspace(simpleFixture())
    document.body.style.overflow = 'clip'
    document.documentElement.style.overflow = 'auto'

    await openTaskEditor(user, 'task-1')
    expect(screen.getByLabelText('任务标题')).toBeInTheDocument()
    if (mountFirst === 'comparison') {
      await act(async () => { window.history.back() })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /任务检查器/ })).not.toBeInTheDocument())
    }
    await user.click(screen.getByRole('button', { name: '打开比较（2 项）' }))
    expect(screen.getByRole('dialog', { name: '任务比较' })).toBeInTheDocument()
    if (mountFirst === 'comparison') {
      await act(async () => { window.history.forward() })
      await waitFor(() => expect(screen.getByRole('dialog', { name: /任务检查器/ })).toBeInTheDocument())
    }
    expect(document.body.style.overflow).toBe('hidden')
    expect(document.documentElement.style.overflow).toBe('hidden')

    if (closeFirst === 'comparison') {
      await user.click(screen.getByRole('button', { name: '关闭任务比较' }))
    } else {
      await act(async () => { window.history.back() })
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /任务检查器/ })).not.toBeInTheDocument())
    }
    const intermediate = {
      body: document.body.style.overflow,
      document: document.documentElement.style.overflow,
      comparison: screen.queryByRole('dialog', { name: '任务比较' }) !== null,
      inspector: screen.queryByRole('dialog', { name: /任务检查器/ }) !== null,
    }

    if (closeFirst === 'comparison') {
      const survivingInspector = screen.getByRole('dialog', { name: /任务检查器/ })
      expect({
        activeTag: document.activeElement?.tagName,
        activeLabel: document.activeElement?.getAttribute('aria-label'),
        insideInspector: survivingInspector.contains(document.activeElement),
        bodyFocused: document.activeElement === document.body,
      }).toMatchObject({ insideInspector: true, bodyFocused: false })
      const controls = [...survivingInspector.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex="0"]')]
        .filter((element) => !element.closest('[hidden], [inert]'))
      const first = controls[0]
      const last = controls.at(-1)!
      for (let cycle = 0; cycle < 2; cycle += 1) {
        last.focus()
        await user.tab()
        expect(first).toHaveFocus()
        await user.tab({ shift: true })
        expect(last).toHaveFocus()
      }
    }

    if (closeFirst === 'comparison') await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    else await user.click(screen.getByRole('button', { name: '关闭任务比较' }))

    expect({
      intermediate,
      finalBody: document.body.style.overflow,
      finalDocument: document.documentElement.style.overflow,
      finalComparison: screen.queryByRole('dialog', { name: '任务比较' }) !== null,
      finalInspector: screen.queryByRole('dialog', { name: /任务检查器/ }) !== null,
    }).toEqual({
      intermediate: {
        body: 'hidden',
        document: closeFirst === 'comparison' ? 'auto' : 'hidden',
        comparison: closeFirst === 'inspector',
        inspector: closeFirst === 'comparison',
      },
      finalBody: 'clip',
      finalDocument: 'auto',
      finalComparison: false,
      finalInspector: false,
    })
  })
})

describe('central keyboard workflow', () => {
  it.each([
    { key: '1', view: 'workspace', nav: null },
    { key: '2', view: 'gantt', nav: '甘特图' },
  ] as const)('keeps a same-view $view shortcut a no-op without stealing editor focus', async ({ key, view, nav }) => {
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture())
    if (nav) await user.click(screen.getByRole('button', { name: nav }))
    expect(parseWorkspaceUrl(window.location.href).view).toBe(view)
    await openTaskEditor(user, 'task-1')
    const title = screen.getByLabelText('任务标题')
    title.focus()
    await user.keyboard(key)
    expect(title).toHaveFocus()
    expect(parseWorkspaceUrl(window.location.href).view).toBe(view)
  })

  it('searches, moves focus without selecting, opens the guarded editor, and saves once with Ctrl+S', async () => {
    const initial = simpleFixture()
    let current = initial
    getSnapshotMock.mockImplementation(() => Promise.resolve(current))
    executeCommandMock.mockImplementation(async () => {
      current = {
        ...initial,
        revision: 4,
        tasks: initial.tasks.map((task, index) => index === 0 ? { ...task, nextAction: '键盘保存的行动', revision: 1 } : task),
      }
      return successfulCommand(current, ['task-1'])
    })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：3，共 3 项任务')

    await user.keyboard('/')
    const search = screen.getByLabelText('搜索任务')
    expect(search).toHaveFocus()
    await user.type(search, '任务 2')
    expect(screen.getAllByRole('article', { name: /简洁项：/ })).toHaveLength(1)
    await user.keyboard('j')
    expect(primaryTaskId()).toBeNull()
    await user.clear(search)
    search.blur()

    await user.keyboard('j')
    expect(primaryTaskId()).toBe('task-1')
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    await user.keyboard('j')
    expect(primaryTaskId()).toBe('task-2')
    await user.keyboard('k')
    expect(primaryTaskId()).toBe('task-1')
    await user.keyboard('x')
    expect(parseWorkspaceUrl(window.location.href).selectedTask).toBeNull()
    await user.keyboard('{Enter}')
    if (!screen.queryByLabelText('任务标题')) {
      await openCardMenu(user)
      await user.click(screen.getByRole('button', { name: '打开完整编辑器' }))
    }
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      selectedTask: 'task-1', inspector: true, activeAction: 'details',
    })

    const nextAction = screen.getByLabelText('下一行动')
    await user.clear(nextAction)
    await user.type(nextAction, '键盘保存的行动')
    fireEvent.keyDown(nextAction, { key: 's', ctrlKey: true })
    fireEvent.keyDown(nextAction, { key: 's', ctrlKey: true })
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(parseWorkspaceUrl(window.location.href).activeAction).toBeNull())
    expect(executeCommandMock).toHaveBeenCalledWith(expect.objectContaining({
      operations: [{ type: 'task.update', taskId: 'task-1', patch: { nextAction: '键盘保存的行动' } }],
      reason: '编辑任务',
    }))
  })

  it('reports no-change, retains a routed failure draft, and never saves outside an active section', async () => {
    const initial = simpleFixture(1)
    executeCommandMock.mockRejectedValue(new Error('路由保存失败'))
    const user = userEvent.setup()
    await renderWorkspace(initial)
    const row = await openTaskEditor(user, 'task-1')
    const title = screen.getByLabelText('任务标题')

    fireEvent.keyDown(title, { key: 's', metaKey: true })
    expect(await screen.findByText('没有需要保存的修改')).toBeInTheDocument()
    expect(executeCommandMock).not.toHaveBeenCalled()

    await user.type(title, '未保存成功')
    fireEvent.keyDown(title, { key: 's', metaKey: true })
    expect(await screen.findByText('路由保存失败')).toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
    expect(title).toHaveValue('任务 1未保存成功')
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBe('details')

    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 's', ctrlKey: true })
    expect(executeCommandMock).toHaveBeenCalledTimes(1)
  })

  it('prioritizes comparison Escape, protects dirty edits, and restores action-exit then origin focus', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const windowScrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?compare=task-1&compare=task-2')
    await renderWorkspace(simpleFixture())
    const row = await openTaskEditor(user, 'task-1')
    const title = screen.getByLabelText('任务标题')
    await user.type(title, '草稿')

    await user.keyboard('{Escape}')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(title).toHaveValue('任务 1草稿')
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBe('details')
    confirm.mockReturnValue(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    // The action form closes ⋯; focus returns to the ⋯ button itself.
    expect(screen.getByRole('button', { name: '卡片更多操作' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: '打开比较（2 项）' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '任务比较' })).not.toBeInTheDocument()
    expect(parseWorkspaceUrl(window.location.href).inspector).toBe(true)
    await user.keyboard('{Escape}')
    expect(parseWorkspaceUrl(window.location.href).inspector).toBe(false)
    await waitFor(() => expect(row).toHaveFocus())
    expect(windowScrollTo).not.toHaveBeenCalled()
  })

  it('ignores single-key shortcuts in edited and composing contexts and preserves native button Enter', async () => {
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture())
    const search = screen.getByLabelText('搜索任务')
    search.focus()
    await user.keyboard('2xjk/')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('workspace')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual([])

    await user.clear(search)
    const editable = document.createElement('div')
    editable.contentEditable = 'true'
    editable.setAttribute('contenteditable', 'true')
    editable.tabIndex = 0
    editable.textContent = '编辑中'
    document.body.appendChild(editable)
    editable.focus()
    fireEvent.keyDown(editable, { key: '3' })
    fireEvent.keyDown(editable, { key: 'x' })
    expect(parseWorkspaceUrl(window.location.href).view).toBe('workspace')
    editable.remove()

    const firstRow = screen.getByRole('article', { name: '简洁项：任务 1' })
    firstRow.focus()
    fireEvent.keyDown(firstRow, { key: 'j', isComposing: true })
    expect(primaryTaskId()).toBe('task-1')
    const compare = screen.getByRole('button', { name: '加入比较：任务 1' })
    compare.focus()
    await user.keyboard('{Enter}')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ compareSet: [], inspector: false })
    expect(screen.getByRole('complementary', { name: '比较选择' })).toHaveTextContent('已选 1 项')
  })

  it('switches all three views in order and exposes exactly one visible primary target per task', async () => {
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture())
    await waitFor(() => expect(primaryTaskId()).toBe('task-1'))
    expect(document.querySelectorAll('.concise-row[data-primary-task]')).toHaveLength(3)

    await user.keyboard('2')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('gantt')
    await waitFor(() => expect(primaryTaskId()).toBe('task-1'))
    expect(document.querySelectorAll('.gantt-task-open[data-primary-task]')).toHaveLength(3)
    expect(new Set([...document.querySelectorAll<HTMLElement>('[data-primary-task]')]
      .map((element) => element.dataset.primaryTask)).size).toBe(3)

    await user.keyboard('3')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('history')
    expect(document.querySelectorAll('[data-primary-task]')).toHaveLength(0)
    expect(screen.getByRole('heading', { name: '修改历史' })).toHaveFocus()

    await user.keyboard('1')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('workspace')
    await waitFor(() => expect(primaryTaskId()).toBe('task-1'))
    expect(document.querySelectorAll('.concise-row[data-primary-task]')).toHaveLength(3)
  })

  it('keeps the modal comparison scene and focus unchanged for background number and task shortcuts', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?compare=task-1&compare=task-2&compare=task-3')
    await renderWorkspace(simpleFixture())
    await user.click(screen.getByRole('button', { name: '打开比较（3 项）' }))
    const close = screen.getByRole('button', { name: '关闭任务比较' })
    for (const key of ['2', '3', '4', '5', '1', 'j', 'k', 'x', '/']) {
      close.focus()
      await user.keyboard(key)
      expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
        view: 'workspace', compareSet: ['task-1', 'task-2', 'task-3'], inspector: false,
      })
      expect(screen.getByRole('dialog', { name: '任务比较' })).toBeInTheDocument()
      expect(close).toHaveFocus()
    }
    expect(window.location.search).not.toContain('panel')
  })
})

describe('dirty Inspector browser history', () => {
  it('cancels and then accepts Back without losing the draft or growing history', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture())
    const originalUrl = window.location.href
    await openTaskEditor(user, 'task-1')
    const editorUrl = window.location.href
    const originalHistoryLength = window.history.length
    const title = screen.getByLabelText('任务标题')
    await user.type(title, '：浏览器历史草稿')

    await act(async () => { window.history.back() })
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    expect(window.location.href).toBe(editorUrl)
    expect(window.history.length).toBe(originalHistoryLength)
    expect(title).toHaveValue('任务 1：浏览器历史草稿')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({
      selectedTask: 'task-1', inspector: true, activeAction: 'details',
    })

    confirm.mockReturnValue(true)
    await act(async () => { window.history.back() })
    await waitFor(() => expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument())
    expect(window.location.href).toBe(originalUrl)
    expect(window.history.length).toBe(originalHistoryLength)
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})
