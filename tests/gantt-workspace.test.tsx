// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getSnapshot } from '../src/web/api'
import { GanttView } from '../src/web/views/GanttView'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 9, tasks, dependencies, progressEntries: [] }
}

function dependency(id: string, predecessorId: string, successorId: string, source: Dependency['source'] = 'human-report'): Dependency {
  return { id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0 }
}

function scheduled(id: string, title: string, start: string, end: string, overrides: Partial<Task> = {}): Task {
  return makeTask({ id, title, plannedStart: start, plannedEnd: end, nextAction: '推进真实工作', ...overrides })
}

function relationshipFixture() {
  const predecessor = scheduled('gantt-predecessor', '鉴权前置 MR', '2026-11-01', '2026-11-03')
  const successor = scheduled('gantt-successor', '集成后续 MR', '2026-11-03', '2026-11-06')
  return {
    predecessor,
    successor,
    input: snapshot([predecessor, successor], [dependency('confirmed-relation', predecessor.id, successor.id)]),
  }
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  window.localStorage.clear()
  // Zoom is remembered in session storage; without this a later test inherits 按月 from the zoom test.
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('integrated Gantt task rows and truthful schedule states', () => {
  it('keeps gantt guidance screen-reader available but visually hidden', () => {
    render(<GanttView snapshot={snapshot([makeTask({ id: 'g', title: '甘特任务' })])} />)
    expect(screen.getByText(/仅使用明确的 YYYY-MM-DD/)).toHaveClass('visually-hidden')
  })
  it('names the stage once when the stage and the execution status read the same', () => {
    const input = snapshot([
      scheduled('simple-active', '简单流程任务', '2026-11-18', '2026-11-19'),
      scheduled('dev-active', '开发流程任务', '2026-11-18', '2026-11-19', { templateId: 'development', stageId: 'implement' }),
    ])
    render(<GanttView snapshot={input} />)

    const simple = screen.getByRole('listitem', { name: '甘特任务：简单流程任务' }).querySelector('.gantt-task-status')!.textContent!
    expect(simple.startsWith('进行中')).toBe(true)
    expect(simple).not.toContain('进行中 · 进行中')
    const development = screen.getByRole('listitem', { name: '甘特任务：开发流程任务' }).querySelector('.gantt-task-status')!.textContent!
    expect(development).toContain('实现 · 进行中')
  })

  it('names a blocked or waiting row by its status instead of a stage that says 进行中', () => {
    const input = snapshot([
      scheduled('gantt-open', '前置任务', '2026-11-18', '2026-11-19'),
      scheduled('gantt-blocked', '被阻塞的任务', '2026-11-20', '2026-11-21'),
      scheduled('gantt-waiting', '等待中的任务', '2026-11-20', '2026-11-21', { waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: null, note: '' } }),
      scheduled('gantt-dev-blocked', '开发中被阻塞的任务', '2026-11-20', '2026-11-21', { templateId: 'development', stageId: 'implement' }),
    ], [
      dependency('open-blocked', 'gantt-open', 'gantt-blocked'),
      dependency('open-dev-blocked', 'gantt-open', 'gantt-dev-blocked'),
    ])
    render(<GanttView snapshot={input} />)

    const statusOf = (title: string) => screen.getByRole('listitem', { name: `甘特任务：${title}` }).querySelector('.gantt-task-status')!.textContent!
    const blocked = statusOf('被阻塞的任务')
    expect(blocked).toContain('阻塞中')
    expect(blocked).not.toContain('进行中')
    const waiting = statusOf('等待中的任务')
    expect(waiting).toContain('等待中')
    expect(waiting).not.toContain('进行中')
    expect(statusOf('开发中被阻塞的任务')).toContain('实现 · 阻塞中')
    const open = statusOf('前置任务')
    expect(open.startsWith('进行中')).toBe(true)
    expect(open).not.toContain('阻塞')
  })

  it('renders one integrated row per task without legacy duplicate cards or invented unscheduled bars', () => {
    // Catches reintroducing the static card list and fabricating bars for invalid/missing dates.
    const input = snapshot([
      scheduled('scheduled', '有效排期', '2026-11-18', '2026-11-19', { estimateMinutes: 120 }),
      makeTask({ id: 'missing', title: '缺日期任务', estimateMinutes: 600 }),
      makeTask({ id: 'invalid', title: '坏日期任务', plannedStart: '2026-02-30', plannedEnd: '2026-03-01' }),
      makeTask({ id: 'reversed', title: '反向日期任务', plannedStart: '2026-05-10', plannedEnd: '2026-05-01' }),
    ])
    const { container } = render(<GanttView snapshot={input} onEditTask={vi.fn()} />)

    const list = screen.getByRole('list', { name: '甘特任务列表' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(container.querySelectorAll('.gantt-row-list, .gantt-task-row')).toHaveLength(0)
    expect(container.querySelectorAll('.gantt-timeline-row')).toHaveLength(4)
    expect(screen.getAllByRole('button', { name: /^打开任务条：/ })).toHaveLength(1)
    expect(within(list).getByRole('listitem', { name: '甘特任务：缺日期任务' }))
      .toHaveTextContent('未排期：缺少计划开始日期；缺少计划结束日期')
    expect(within(list).getByRole('listitem', { name: '甘特任务：坏日期任务' }))
      .toHaveTextContent('计划开始日期无效：2026-02-30')
    expect(within(list).getByRole('listitem', { name: '甘特任务：反向日期任务' }))
      .toHaveTextContent('计划开始日期晚于计划结束日期')
    expect(container.querySelector('[data-bar-task-id="missing"]')).toBeNull()
    expect(container.querySelector('[data-bar-task-id="invalid"]')).toBeNull()
    expect(container.querySelector('[data-bar-task-id="reversed"]')).toBeNull()
    expect(screen.getByRole('button', { name: '查看未排期任务：缺日期任务' })).toBeInTheDocument()
  })

  it('keeps an explicit empty state and an unscheduled-only integrated workspace', () => {
    // Catches Math.min(...[]) axes and hiding every task when no bars can be drawn.
    const empty = render(<GanttView snapshot={snapshot([])} />)
    expect(screen.getByText('暂无任务可显示。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^打开任务条：/ })).not.toBeInTheDocument()
    empty.unmount()

    render(<GanttView snapshot={snapshot([makeTask({ id: 'only-missing', title: '仅缺日期' })])} />)
    expect(screen.getByRole('listitem', { name: '甘特任务：仅缺日期' })).toHaveTextContent('未排期')
    expect(screen.getByText('暂无已排期日期')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看未排期任务：仅缺日期' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^打开任务条：/ })).not.toBeInTheDocument()
  })

  it('changes zoom as UI-only state without changing task dates or workspace URL', async () => {
    // Catches zoom controls that mutate tasks, URL selection, or use identical tick geometry.
    const input = snapshot([scheduled('zoom-task', '缩放任务', '2026-11-18', '2026-11-19')])
    const user = userEvent.setup()
    render(<GanttView snapshot={input} onEditTask={vi.fn()} />)
    const originalUrl = window.location.href
    const initialBar = screen.getByRole('button', { name: /^打开任务条：缩放任务/ })
    const dayWidth = initialBar.style.width

    await user.click(screen.getByRole('button', { name: '按周显示' }))
    expect(screen.getByRole('button', { name: '按周显示' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^打开任务条：缩放任务/ })).not.toHaveStyle({ width: dayWidth })
    expect(screen.getByText('11月16日')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '按月显示' }))
    expect(screen.getByText('11月1日')).toBeInTheDocument()
    expect(window.location.href).toBe(originalUrl)
    expect(input.tasks[0]).toMatchObject({ plannedStart: '2026-11-18', plannedEnd: '2026-11-19' })
    expect(screen.queryByRole('slider')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

describe('Gantt keyboard, dependency, conflict, and full-domain navigation', () => {
  it('opens the shared callback from native bar Enter/Space and unscheduled detail paths', async () => {
    // Catches non-focusable SVG rects and a separate editor path for unscheduled rows.
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    render(<GanttView snapshot={snapshot([
      scheduled('keyboard', '键盘排期', '2026-11-18', '2026-11-19'),
      makeTask({ id: 'details-missing', title: '键盘未排期' }),
    ])} onEditTask={onEditTask} />)

    const bar = screen.getByRole('button', { name: /^打开任务条：键盘排期/ })
    bar.focus()
    await user.keyboard('{Enter}')
    expect(onEditTask).toHaveBeenLastCalledWith('keyboard')
    await user.keyboard(' ')
    expect(onEditTask).toHaveBeenLastCalledWith('keyboard')
    expect(onEditTask).toHaveBeenCalledTimes(2)
    await user.click(screen.getByRole('button', { name: '查看未排期任务：键盘未排期' }))
    expect(onEditTask).toHaveBeenLastCalledWith('details-missing')
  })

  it('provides titled textual predecessor, successor, and conflict links with actual target IDs', async () => {
    // Catches raw-ID labels, SVG-only relationships, and swapped dependency endpoints.
    const { input } = relationshipFixture()
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    const { container } = render(<GanttView snapshot={input} onEditTask={onEditTask} />)

    await user.click(screen.getByText(/依赖与冲突导航/))
    await user.click(screen.getByRole('button', { name: '打开前置任务：鉴权前置 MR' }))
    expect(onEditTask).toHaveBeenLastCalledWith('gantt-predecessor')
    await user.click(screen.getByRole('button', { name: '打开后续任务：集成后续 MR' }))
    expect(onEditTask).toHaveBeenLastCalledWith('gantt-successor')
    await user.click(screen.getByRole('button', { name: '打开冲突任务：集成后续 MR' }))
    expect(onEditTask).toHaveBeenLastCalledWith('gantt-successor')
    const conflicts = screen.getByRole('region', { name: '排期冲突' })
    expect(conflicts).toHaveTextContent('鉴权前置 MR')
    expect(conflicts).toHaveTextContent('集成后续 MR')
    expect(container).not.toHaveTextContent('gantt-predecessor')
    expect(container).not.toHaveTextContent('gantt-successor')
    expect(container.querySelector('[data-dependency-id="confirmed-relation"]')).toHaveClass('gantt-dependency', 'confirmed', 'conflict')
  })

  it('scopes rows, axis, conflicts and navigation to the visible tasks of the selected level', async () => {
    // Each level is its own chart: nothing from a filtered-out task leaks into it.
    const { input } = relationshipFixture()
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    const { container } = render(<GanttView snapshot={input} visibleTaskIds={new Set(['gantt-successor'])} onEditTask={onEditTask} />)

    const list = screen.getByRole('list', { name: '甘特任务列表' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1)
    expect(within(list).getByRole('listitem', { name: '甘特任务：集成后续 MR' })).toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: '甘特任务：鉴权前置 MR' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^打开任务条：鉴权前置 MR/ })).not.toBeInTheDocument()
    // The axis starts at the visible task, not at the filtered-out predecessor.
    expect(screen.getByText('11月3日', { selector: '.gantt-axis-label' })).toBeInTheDocument()
    expect(screen.queryByText('11月1日', { selector: '.gantt-axis-label' })).not.toBeInTheDocument()
    await user.click(screen.getByText(/依赖与冲突导航/))
    expect(screen.queryByRole('region', { name: '排期冲突' })).not.toBeInTheDocument()
    expect(screen.getByText('暂无依赖关系。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '打开前置任务：鉴权前置 MR' })).not.toBeInTheDocument()
    expect(container).not.toHaveTextContent('gantt-predecessor')
  })

  it('uses the real App Inspector for keyboard entry, dependency/conflict selection, and origin focus', async () => {
    // Catches an alternate editor or navigation path that bypasses Task 6 selection semantics.
    const { input } = relationshipFixture()
    getSnapshotMock.mockResolvedValue(input)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    window.history.replaceState(null, '', '/?view=gantt')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：9，共 2 项任务')

    const successorBar = screen.getByRole('button', { name: /^打开任务条：集成后续 MR/ })
    successorBar.focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('complementary', { name: '任务检查器：集成后续 MR' })).toBeVisible()
    // Cold selection is the clean card, not the legacy SectionEditor wall.
    expect(screen.queryByLabelText('任务标题')).not.toBeInTheDocument()
    expect(document.querySelector('.task-card-title')).toHaveTextContent('集成后续 MR')
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ inspector: true, activeAction: null })
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    await waitFor(() => expect(successorBar).toHaveFocus())

    await user.click(screen.getByText(/依赖与冲突导航/))
    await user.click(screen.getByRole('button', { name: '打开前置任务：鉴权前置 MR' }))
    expect(await screen.findByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeVisible()
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'gantt-predecessor', inspector: true })
    await user.click(screen.getByRole('button', { name: '关闭任务检查器' }))

    await user.click(successorBar)
    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    const title = screen.getByLabelText('卡片标题')
    await user.clear(title)
    await user.type(title, '已排队的后续任务')

    // The title is queued as it is typed, so nothing is unsaved: switching asks nothing.
    await user.click(screen.getByRole('button', { name: '打开冲突任务：鉴权前置 MR' }))
    expect(confirm).not.toHaveBeenCalled()
    expect(await screen.findByRole('complementary', { name: '任务检查器：鉴权前置 MR' })).toBeVisible()
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ selectedTask: 'gantt-predecessor', inspector: true })
  })

  it('passes the full snapshot through App filtering so a searched step keeps its level', async () => {
    // Catches App reverting to visibleSnapshot for Gantt props: a stripped snapshot would call the step 一级.
    const input = snapshot([
      scheduled('gantt-root', '鉴权前置 MR', '2026-11-01', '2026-11-03'),
      scheduled('gantt-step', '集成后续 MR', '2026-11-03', '2026-11-06', { parentId: 'gantt-root' }),
    ])
    getSnapshotMock.mockResolvedValue(input)
    window.history.replaceState(null, '', '/?view=gantt&q=集成后续')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：9，共 2 项任务')

    expect(screen.getAllByRole('listitem', { name: /^甘特任务：/ })).toHaveLength(1)
    expect(screen.getByRole('listitem', { name: '甘特任务：集成后续 MR' })).toBeInTheDocument()
    const levels = screen.getByRole('group', { name: '任务层级' })
    expect(within(levels).getAllByRole('button').map((button) => button.textContent)).toEqual(['二级'])
    expect(within(levels).getByRole('button', { name: '二级' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('never lists a discarded or done row and offers no 隐藏已完成 switch', async () => {
    const input = snapshot([
      scheduled('gantt-active', '活动排期', '2026-11-18', '2026-11-19'),
      scheduled('gantt-done', '完成排期', '2026-11-18', '2026-11-19', { lifecycle: 'done' }),
      scheduled('gantt-discarded', '废弃排期', '2026-11-18', '2026-11-19', { lifecycle: 'discarded' }),
    ])
    getSnapshotMock.mockResolvedValue(input)
    // MIGRATED (已结束的任务不进甘特图): a finished task is never charted, so
    // the switch that would hide it is not offered here.
    window.history.replaceState(null, '', '/?view=gantt')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：9，共 3 项任务')

    expect(screen.getByRole('listitem', { name: '甘特任务：活动排期' })).toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: '甘特任务：完成排期' })).not.toBeInTheDocument()
    expect(screen.queryByRole('listitem', { name: '甘特任务：废弃排期' })).not.toBeInTheDocument()

    await user.click(screen.getByText('更多筛选'))
    expect(screen.queryByRole('checkbox', { name: '隐藏已完成' })).not.toBeInTheDocument()
    // The filters that do change this view stay.
    expect(screen.getByRole('checkbox', { name: '等待超期' })).toBeInTheDocument()
  })

  it('still offers 隐藏已完成 in the task list view', async () => {
    getSnapshotMock.mockResolvedValue(snapshot([scheduled('list-active', '活动排期', '2026-11-18', '2026-11-19')]))
    window.history.replaceState(null, '', '/')
    const user = userEvent.setup()
    render(<App />)
    await screen.findByText('当前快照版本：9，共 1 项任务')

    await user.click(screen.getByText('更多筛选'))
    expect(screen.getByRole('checkbox', { name: '隐藏已完成' })).toBeInTheDocument()
  })
})

describe('Gantt levels', () => {
  function levelFixture(): WorkspaceSnapshot {
    return snapshot([
      scheduled('root', '一级任务', '2026-11-18', '2026-11-19'),
      scheduled('other-root', '另一个一级', '2026-11-20', '2026-11-20'),
      scheduled('child-1', '二级甲', '2026-11-18', '2026-11-19', { parentId: 'root' }),
      scheduled('child-2', '二级乙', '2026-11-19', '2026-11-20', { parentId: 'root' }),
      scheduled('child-3', '二级丙', '2027-03-01', '2027-03-02', { parentId: 'root' }),
      scheduled('grand', '三级任务', '2026-11-18', '2026-11-19', { parentId: 'child-1' }),
    ], [
      dependency('root-child', 'root', 'child-1'),
      dependency('child-link', 'child-1', 'child-2'),
    ])
  }

  function rowLabels(): Array<string | null> {
    return within(screen.getByRole('list', { name: '甘特任务列表' }))
      .getAllByRole('listitem')
      .map((item) => item.getAttribute('aria-label'))
  }

  function levelButtons(): string[] {
    return within(screen.getByRole('group', { name: '任务层级' }))
      .getAllByRole('button')
      .map((button) => button.textContent)
  }

  it('shows only level-one tasks by default', () => {
    const { container } = render(<GanttView snapshot={levelFixture()} />)

    expect(rowLabels()).toEqual(['甘特任务：一级任务', '甘特任务：另一个一级'])
    expect(levelButtons()).toEqual(['一级', '二级', '三级'])
    expect(screen.getByRole('button', { name: '一级' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('button', { name: '四级' })).not.toBeInTheDocument()
    expect(container.querySelectorAll('.gantt-timeline-row')).toHaveLength(2)
  })

  it('leaves a completed task out of the chart', () => {
    const fixture = levelFixture()
    const withDone = {
      ...fixture,
      tasks: fixture.tasks.map((task) => (task.id === 'other-root' ? { ...task, lifecycle: 'done' as const } : task)),
    }
    const { container } = render(<GanttView snapshot={withDone} />)

    expect(rowLabels()).toEqual(['甘特任务：一级任务'])
    expect(container.querySelectorAll('.gantt-timeline-row')).toHaveLength(1)
  })

  it('switches to another level with the toolbar buttons', async () => {
    const user = userEvent.setup()
    render(<GanttView snapshot={levelFixture()} />)

    await user.click(screen.getByRole('button', { name: '二级' }))

    expect(rowLabels()).toEqual(['甘特任务：二级甲', '甘特任务：二级乙', '甘特任务：二级丙'])
    expect(screen.getByRole('button', { name: '二级' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '一级' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('draws only same-level dependency lines', async () => {
    const user = userEvent.setup()
    const { container } = render(<GanttView snapshot={levelFixture()} />)

    // root → child-1 crosses levels: level one draws no dependency line at all.
    expect(container.querySelectorAll('[data-dependency-id]')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: '二级' }))

    expect(Array.from(container.querySelectorAll('[data-dependency-id]'))
      .map((line) => line.getAttribute('data-dependency-id'))).toEqual(['child-link'])
  })

  it('narrows the axis, conflicts and critical path to the selected level', async () => {
    const user = userEvent.setup()
    render(<GanttView snapshot={levelFixture()} />)

    // Level one lives in November 2026; the 2027 step must not stretch its axis.
    expect(screen.getByText('11月18日', { selector: '.gantt-axis-label' })).toBeInTheDocument()
    expect(screen.queryByText('3月1日', { selector: '.gantt-axis-label' })).not.toBeInTheDocument()
    const critical = document.querySelector<HTMLElement>('.gantt-critical-summary')!
    expect(critical).toHaveTextContent('一级任务')
    expect(critical).not.toHaveTextContent('二级乙')
    expect(screen.getByText('本级冲突 0')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '二级' }))

    expect(screen.getByText('3月1日', { selector: '.gantt-axis-label' })).toBeInTheDocument()
    expect(screen.getByText('本级冲突 1')).toBeInTheDocument()
    await user.click(screen.getByText(/依赖与冲突导航/))
    expect(screen.getByRole('region', { name: '排期冲突' })).toHaveTextContent('二级甲')
    expect(screen.getByRole('region', { name: '排期冲突' })).toHaveTextContent('二级乙')
  })

  it('falls back to the lowest level with tasks when the selected level empties', async () => {
    const user = userEvent.setup()
    const input = levelFixture()
    const { rerender } = render(<GanttView snapshot={input} />)
    await user.click(screen.getByRole('button', { name: '二级' }))
    expect(screen.getByRole('button', { name: '二级' })).toHaveAttribute('aria-pressed', 'true')

    rerender(<GanttView snapshot={snapshot(input.tasks.filter((task) => task.parentId === null))} />)

    expect(levelButtons()).toEqual(['一级'])
    expect(screen.getByRole('button', { name: '一级' })).toHaveAttribute('aria-pressed', 'true')
    expect(rowLabels()).toEqual(['甘特任务：一级任务', '甘特任务：另一个一级'])
  })

  it('shows the empty state and no level buttons without tasks', () => {
    render(<GanttView snapshot={snapshot([])} />)

    expect(screen.getByText('暂无任务可显示。')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '任务层级' })).not.toBeInTheDocument()
  })
})
