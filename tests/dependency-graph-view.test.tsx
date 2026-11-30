// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Operation } from '../src/shared/commands'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { BoardView } from '../src/web/views/BoardView'
import { saveDependencyGraphScene } from '../src/web/components/board/dependency-graph-storage'
import { makeTask } from './factories'

function fixture(): WorkspaceSnapshot {
  const tasks = [
    makeTask({ id: 'a', title: '确认日期', lifecycle: 'done' }),
    makeTask({ id: 'b', title: '准备装备' }),
    makeTask({ id: 'c', title: '采购食物' }),
    makeTask({ id: 'd', title: '装车出发' }),
    makeTask({ id: 'related', title: '露营清单' }),
  ]
  const dependencies: Dependency[] = [
    { id: 'a-b', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'b-c', predecessorId: 'b', successorId: 'c', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'c-d', predecessorId: 'c', successorId: 'd', kind: 'finish-to-start', source: 'human-report', revision: 0 },
    { id: 'b-related', predecessorId: 'b', successorId: 'related', kind: 'related', source: 'human-report', revision: 0 },
  ]
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function submitCommand() {
  return vi.fn<(operations: Operation[], reason?: string) => Promise<boolean>>().mockResolvedValue(true)
}

beforeEach(() => window.sessionStorage.clear())
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('board dependency overview', () => {
  it('switches between stages and the graph while preserving shared selection and details', async () => {
    const onEditTask = vi.fn()
    const onSelectTask = vi.fn()
    const user = userEvent.setup()
    render(<BoardView snapshot={fixture()} submitCommand={submitCommand()} onEditTask={onEditTask} onSelectTask={onSelectTask} selectedTaskId="b" />)

    await user.click(screen.getByRole('tab', { name: '依赖总览' }))
    expect(screen.getByRole('region', { name: '依赖图画布' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '简单流程看板' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /图节点：准备装备/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/上游 1/)).toBeInTheDocument()
    expect(screen.getByText(/下游 2/)).toBeInTheDocument()
    expect(screen.getByText(/关联 1/)).toBeInTheDocument()
    expect(document.querySelector('[data-edge-id="b-related"]')).toHaveAttribute('stroke-dasharray', '6 4')
    expect(document.querySelector('[data-edge-id="a-b"]')).toHaveClass('is-completed')

    await user.click(screen.getByRole('button', { name: /图节点：采购食物/ }))
    expect(onSelectTask).toHaveBeenCalledWith('c')
    fireEvent.keyDown(screen.getByRole('button', { name: /图节点：采购食物/ }), { key: 'Enter' })
    expect(onEditTask).toHaveBeenCalledWith('c')

    await user.click(screen.getByRole('tab', { name: '阶段看板' }))
    expect(screen.getByRole('region', { name: '简单流程看板' })).toBeInTheDocument()
    expect(screen.getByRole('article', { name: '任务卡片：准备装备' })).toHaveAttribute('data-selected', 'true')
  })

  it('provides bounded zoom, fit, reset, keyboard pan and a minimap', async () => {
    const user = userEvent.setup()
    render(<BoardView snapshot={fixture()} submitCommand={submitCommand()} />)
    await user.click(screen.getByRole('tab', { name: '依赖总览' }))
    const viewport = screen.getByRole('region', { name: '依赖图画布' })
    const svg = viewport.querySelector('svg.dependency-graph-canvas')!

    const initialScale = Number(svg.getAttribute('data-scale'))
    fireEvent.wheel(viewport, { deltaY: -100, ctrlKey: true })
    expect(Number(svg.getAttribute('data-scale'))).toBeGreaterThan(initialScale)
    await user.click(screen.getByRole('button', { name: '重置视图' }))
    await user.click(screen.getByRole('button', { name: '适应画布' }))
    const fittedScale = Number(svg.getAttribute('data-scale'))
    await user.click(screen.getByRole('button', { name: '放大' }))
    expect(Number(svg.getAttribute('data-scale'))).toBeGreaterThan(fittedScale)
    await user.click(screen.getByRole('button', { name: '缩小' }))
    expect(Number(svg.getAttribute('data-scale'))).toBeCloseTo(fittedScale)

    fireEvent.keyDown(viewport, { key: 'ArrowRight' })
    expect(Number(svg.getAttribute('data-pan-x'))).not.toBe(0)
    fireEvent.keyDown(viewport, { key: 'ArrowDown' })
    expect(Number(svg.getAttribute('data-pan-y'))).not.toBe(0)
    await user.click(screen.getByRole('button', { name: '重置视图' }))
    expect(svg).toHaveAttribute('data-scale', '1')
    expect(svg).toHaveAttribute('data-pan-x', '0')
    expect(svg).toHaveAttribute('data-pan-y', '0')

    await user.click(screen.getByRole('button', { name: '适应画布' }))
    expect(Number(svg.getAttribute('data-scale'))).toBeLessThanOrEqual(1)
    const minimap = screen.getByRole('button', { name: /小地图/ })
    fireEvent.keyDown(minimap, { key: 'Enter' })
    expect(minimap.querySelector('svg')).toBeInTheDocument()
  })

  it('offers direct/all tracing and a keyboard-equivalent relation list', async () => {
    const onSelectTask = vi.fn()
    const user = userEvent.setup()
    render(<BoardView snapshot={fixture()} submitCommand={submitCommand()} onSelectTask={onSelectTask} selectedTaskId="b" />)
    await user.click(screen.getByRole('tab', { name: '依赖总览' }))

    await user.selectOptions(screen.getByLabelText('追溯范围'), 'direct')
    expect(screen.getByText(/下游 1/)).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('追溯范围'), 'all')
    expect(screen.getByText(/下游 2/)).toBeInTheDocument()
    const list = screen.getByRole('region', { name: '依赖关系列表' })
    expect(within(list).getByRole('button', { name: '该任务依赖于：确认日期' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '采购食物 依赖于该任务' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '关联任务：露营清单' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '全部上游任务：确认日期' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '全部下游任务：采购食物' })).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: '全部下游任务：装车出发' })).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('选择追溯任务'), 'c')
    expect(onSelectTask).toHaveBeenLastCalledWith('c')
  })

  it('reports hidden endpoints without inventing direct edges and clears filters only on request', async () => {
    const onClearFilters = vi.fn()
    const user = userEvent.setup()
    render(<BoardView
      snapshot={fixture()}
      visibleTaskIds={new Set(['a', 'c'])}
      submitCommand={submitCommand()}
      onClearFilters={onClearFilters}
    />)
    await user.click(screen.getByRole('tab', { name: '依赖总览' }))

    expect(screen.getByText('2 个关联端点被当前筛选隐藏')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(0)
    expect(onClearFilters).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '清除筛选以显示隐藏端点' }))
    expect(onClearFilters).toHaveBeenCalledTimes(1)
  })

  it('clears Board-local workflow filters when revealing hidden graph endpoints', async () => {
    const input = fixture()
    input.tasks = input.tasks.map((task) => task.id === 'b'
      ? { ...task, templateId: 'development' as const, stageId: 'implement' }
      : task)
    const onClearFilters = vi.fn()
    const user = userEvent.setup()
    render(<BoardView snapshot={input} submitCommand={submitCommand()} onClearFilters={onClearFilters} />)
    await user.selectOptions(screen.getByLabelText('按工作流筛选'), 'simple')
    await user.click(screen.getByRole('tab', { name: '依赖总览' }))
    await user.click(screen.getByRole('button', { name: '清除筛选以显示隐藏端点' }))

    expect(onClearFilters).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('按工作流筛选')).toHaveValue('all')
    expect(screen.queryByText(/个关联端点被当前筛选隐藏/)).not.toBeInTheDocument()
  })

  it('overrides an offscreen restored transform for an explicit creation reveal', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 900, height: 560, x: 0, y: 0, top: 0, right: 900, bottom: 560, left: 0,
      toJSON: () => ({}),
    } as DOMRect)
    saveDependencyGraphScene({ mode: 'dependencies', scale: 2.5, pan: { x: -10_000, y: -10_000 } })
    render(<BoardView
      snapshot={fixture()}
      submitCommand={submitCommand()}
      selectedTaskId="d"
      revealRequest={{ taskId: 'd', nonce: 1 }}
    />)

    const svg = document.querySelector('svg.dependency-graph-canvas')!
    await waitFor(() => expect(svg).toHaveAttribute('data-revealed-task', 'd'))
    expect(svg).not.toHaveAttribute('data-pan-x', '-10000')
    expect(svg).not.toHaveAttribute('data-pan-y', '-10000')
    expect(Number(svg.getAttribute('data-scale'))).toBeLessThanOrEqual(1)
  })

  it('labels AI suggestions as non-blocking and excludes them from execution traces', async () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [makeTask({ id: 'a', title: '确认日期' }), makeTask({ id: 'b', title: '准备装备' })],
      dependencies: [{ id: 'suggested', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'ai-suggested', revision: 0 }],
      progressEntries: [],
    }
    render(<BoardView snapshot={input} submitCommand={submitCommand()} selectedTaskId="b" />)
    await userEvent.click(screen.getByRole('tab', { name: '依赖总览' }))

    expect(screen.getByRole('button', { name: /图节点：准备装备.*可推进/ })).toBeInTheDocument()
    expect(screen.getByText(/上游 0 · 下游 0/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 建议前置任务：确认日期（不阻塞）' })).toBeInTheDocument()
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('ai-suggested')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveAttribute('stroke-dasharray', '2 4')
  })

  it('does not mark an AI suggestion as traced when confirmed converging paths highlight both endpoints', async () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [
        makeTask({ id: 'a', title: '确认日期' }),
        makeTask({ id: 'b', title: '准备装备' }),
        makeTask({ id: 'c', title: '采购食物' }),
      ],
      dependencies: [
        { id: 'a-b', predecessorId: 'a', successorId: 'b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
        { id: 'c-b', predecessorId: 'c', successorId: 'b', kind: 'finish-to-start', source: 'human-report', revision: 0 },
        { id: 'suggested', predecessorId: 'a', successorId: 'c', kind: 'finish-to-start', source: 'ai-suggested', revision: 0 },
      ],
      progressEntries: [],
    }
    render(<BoardView snapshot={input} submitCommand={submitCommand()} selectedTaskId="b" />)
    await userEvent.click(screen.getByRole('tab', { name: '依赖总览' }))

    expect(document.querySelector('[data-edge-id="a-b"]')).toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="c-b"]')).toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('ai-suggested')
    expect(document.querySelector('[data-edge-id="suggested"]')).not.toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('is-dimmed')
  })

  it('labels an AI-suggested related link as a non-directional association', async () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [makeTask({ id: 'a', title: '露营任务' }), makeTask({ id: 'b', title: '装备清单' })],
      dependencies: [{ id: 'suggested-related', predecessorId: 'a', successorId: 'b', kind: 'related', source: 'ai-suggested', revision: 0 }],
      progressEntries: [],
    }
    render(<BoardView snapshot={input} submitCommand={submitCommand()} selectedTaskId="a" />)
    await userEvent.click(screen.getByRole('tab', { name: '依赖总览' }))

    expect(screen.getByRole('button', { name: 'AI 建议关联任务：装备清单（不阻塞）' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /AI 建议后续任务/ })).not.toBeInTheDocument()
  })

  it('names a hidden inherited blocker without inventing a direct child edge', async () => {
    const parent = makeTask({ id: 'parent', title: '准备露营' })
    const child = makeTask({ id: 'child', parentId: 'parent', title: '准备装备' })
    const predecessor = makeTask({ id: 'before', title: '确认假期' })
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [parent, child, predecessor],
      dependencies: [{ id: 'before-parent', predecessorId: 'before', successorId: 'parent', kind: 'finish-to-start', source: 'human-report', revision: 0 }],
      progressEntries: [],
    }
    const onEditTask = vi.fn()
    const user = userEvent.setup()
    render(<BoardView
      snapshot={input}
      visibleTaskIds={new Set(['child'])}
      submitCommand={submitCommand()}
      selectedTaskId="child"
      onEditTask={onEditTask}
    />)
    await user.click(screen.getByRole('tab', { name: '依赖总览' }))

    const reasons = screen.getByRole('region', { name: '阻塞原因' })
    expect(reasons).toHaveTextContent('确认假期')
    expect(reasons).toHaveTextContent('继承自上级任务：准备露营')
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(0)
    await user.click(within(reasons).getByRole('button', { name: '打开阻塞前置：确认假期' }))
    expect(onEditTask).toHaveBeenCalledWith('before')
  })

  it('restores graph mode, zoom and pan from versioned session storage', async () => {
    const user = userEvent.setup()
    const first = render(<BoardView snapshot={fixture()} submitCommand={submitCommand()} />)
    await user.click(screen.getByRole('tab', { name: '依赖总览' }))
    await user.click(screen.getByRole('button', { name: '放大' }))
    fireEvent.keyDown(screen.getByRole('region', { name: '依赖图画布' }), { key: 'ArrowRight' })
    const scale = document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-scale')
    const panX = document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-pan-x')
    first.unmount()

    render(<BoardView snapshot={fixture()} submitCommand={submitCommand()} />)
    expect(screen.getByRole('tab', { name: '依赖总览' })).toHaveAttribute('aria-selected', 'true')
    expect(document.querySelector('svg.dependency-graph-canvas')).toHaveAttribute('data-scale', scale)
    expect(document.querySelector('svg.dependency-graph-canvas')).toHaveAttribute('data-pan-x', panX)
  })
})
