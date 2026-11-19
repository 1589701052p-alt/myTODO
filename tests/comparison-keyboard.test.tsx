// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../src/shared/model'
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
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('aligned read-only comparison', () => {
  it('aligns three real MRs, marks only meaningful differences, and keeps full-snapshot identities after filtering', async () => {
    const fixture = comparisonFixture()
    window.history.replaceState(null, '', '/?q=没有任何匹配&compare=mr-ready&compare=mr-waiting&compare=mr-blocked')
    const user = userEvent.setup()
    await renderWorkspace(fixture)

    expect(screen.getByText('没有匹配的任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '打开比较（3 项）' }))
    const comparison = screen.getByRole('region', { name: '任务比较' })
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
      '可推进差异', '等待中差异', '已阻塞差异',
    ])
    expect(row('下一行动')).toHaveTextContent('补充批量查询测试')
    expect(row('下一行动')).toHaveTextContent('处理权限检视意见')
    expect(row('下一行动')).toHaveTextContent('尚未填写')
    expect(row('阻塞 / 等待')).toHaveTextContent('王检视')
    expect(row('阻塞 / 等待')).toHaveTextContent('鉴权负责人')
    expect(row('阻塞 / 等待')).toHaveTextContent('鉴权前置任务')
    expect(row('最近外部证据')).toHaveTextContent('CI 就绪 #101')
    expect(row('最近外部证据')).toHaveTextContent('CI 等待 #102')
    expect(row('最近外部证据')).toHaveTextContent('暂无外部证据')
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

  it('shows an explicit missing-task column without inventing values or marking equal values different', async () => {
    window.history.replaceState(null, '', '/?compare=mr-ready&compare=deleted-mr&compare=mr-waiting')
    await renderWorkspace(comparisonFixture())
    await userEvent.click(screen.getByRole('button', { name: '打开比较（3 项）' }))

    const comparison = screen.getByRole('region', { name: '任务比较' })
    expect(comparison).toHaveTextContent('未找到所选任务')
    expect(within(comparison).getAllByText('所选任务已不存在').length).toBeGreaterThan(0)
    expect(comparison).toHaveTextContent('MR !101：批量查询接口')
    expect(comparison).toHaveTextContent('MR !102：权限检视')
  })

  it('opens only for 2–4 IDs, closes back to its invoker, and never adds a sixth navigation item', async () => {
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture(5))
    const navigation = screen.getByRole('navigation', { name: '主导航' })
    expect(within(navigation).getAllByRole('button')).toHaveLength(5)

    const firstRow = screen.getByRole('article', { name: '执行项：任务 1' })
    firstRow.focus()
    await user.keyboard('x')
    expect(screen.getByRole('button', { name: '打开比较（1 项）' })).toBeDisabled()
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual([])
    await user.keyboard('j')
    await user.keyboard('x')
    const open = screen.getByRole('button', { name: '打开比较（2 项）' })
    await user.click(open)
    expect(screen.getByRole('region', { name: '任务比较' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '任务比较' })).not.toBeInTheDocument()
    expect(open).toHaveFocus()

    for (const taskNumber of [3, 4, 5]) {
      const row = screen.getByRole('article', { name: `执行项：任务 ${taskNumber}` })
      row.focus()
      await user.keyboard('x')
    }
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2', 'task-3', 'task-4'])
    expect(screen.getByRole('button', { name: '打开比较（4 项）' })).toBeEnabled()
  })
})

describe('central keyboard workflow', () => {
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
    expect(screen.getAllByRole('article', { name: /执行项：/ })).toHaveLength(1)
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
    const row = screen.getByRole('article', { name: '执行项：任务 1' })
    row.focus()
    await user.keyboard('{Enter}')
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
    const row = screen.getByRole('article', { name: '执行项：任务 1' })
    row.focus()
    await user.keyboard('{Enter}')
    const title = screen.getByLabelText('任务标题')
    await user.type(title, '草稿')

    await user.keyboard('{Escape}')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(title).toHaveValue('任务 1草稿')
    expect(parseWorkspaceUrl(window.location.href).activeAction).toBe('details')
    confirm.mockReturnValue(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑详情' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: '打开比较（2 项）' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: '任务比较' })).not.toBeInTheDocument()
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
    expect(parseWorkspaceUrl(window.location.href).view).toBe('execution')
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
    expect(parseWorkspaceUrl(window.location.href).view).toBe('execution')
    editable.remove()

    const firstRow = screen.getByRole('article', { name: '执行项：任务 1' })
    firstRow.focus()
    fireEvent.keyDown(firstRow, { key: 'j', isComposing: true })
    expect(primaryTaskId()).toBe('task-1')
    const compare = screen.getByRole('button', { name: '加入比较：任务 1' })
    compare.focus()
    await user.keyboard('{Enter}')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ compareSet: [], inspector: false })
    expect(screen.getByRole('complementary', { name: '比较选择' })).toHaveTextContent('已选 1 项')
  })

  it('switches all five views in order and exposes exactly one visible primary target per task', async () => {
    const user = userEvent.setup()
    await renderWorkspace(simpleFixture())
    for (const [key, view, selector] of [
      ['2', 'board', '.board-card[data-primary-task]'],
      ['3', 'map', '.map-node[data-primary-task]'],
      ['4', 'gantt', '.gantt-task-open[data-primary-task]'],
    ] as const) {
      await user.keyboard(key)
      expect(parseWorkspaceUrl(window.location.href).view).toBe(view)
      await waitFor(() => expect(primaryTaskId()).toBe('task-1'))
      expect(document.querySelectorAll(selector)).toHaveLength(3)
      expect(new Set([...document.querySelectorAll<HTMLElement>('[data-primary-task]')]
        .map((element) => element.dataset.primaryTask)).size).toBe(3)
    }
    await user.keyboard('5')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('history')
    expect(document.querySelectorAll('[data-primary-task]')).toHaveLength(0)
    expect(screen.getByRole('heading', { name: '修改历史' })).toHaveFocus()
    await user.keyboard('1')
    expect(parseWorkspaceUrl(window.location.href).view).toBe('execution')
    await waitFor(() => expect(primaryTaskId()).toBe('task-1'))
  })

  it('keeps comparison open across number-key scene switches without putting visibility in the URL', async () => {
    const user = userEvent.setup()
    window.history.replaceState(null, '', '/?compare=task-1&compare=task-2&compare=task-3')
    await renderWorkspace(simpleFixture())
    await user.click(screen.getByRole('button', { name: '打开比较（3 项）' }))
    for (const [key, view] of [['2', 'board'], ['3', 'map'], ['4', 'gantt'], ['5', 'history'], ['1', 'execution']] as const) {
      await user.keyboard(key)
      expect(parseWorkspaceUrl(window.location.href).view).toBe(view)
      expect(screen.getByRole('region', { name: '任务比较' })).toBeInTheDocument()
    }
    expect(window.location.search).not.toContain('panel')
    expect(parseWorkspaceUrl(window.location.href).compareSet).toEqual(['task-1', 'task-2', 'task-3'])
  })
})
