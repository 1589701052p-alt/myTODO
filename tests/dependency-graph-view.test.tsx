// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Dependency, WorkspaceSnapshot } from '../src/shared/model'
import { saveDependencyGraphScene } from '../src/web/components/board/dependency-graph-storage'
import { buildDependencyGraph } from '../src/web/view-models/dependency-graph'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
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

interface WorkspaceRenderProps {
  snapshot?: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  selectedTaskId?: string | null
  onEditTask?: (taskId: string) => void
  onSelectTask?: (taskId: string) => void
  onClearFilters?: () => void
  revealRequest?: { taskId: string; nonce: number }
}

function renderWorkspace({
  snapshot = fixture(),
  visibleTaskIds,
  selectedTaskId,
  onEditTask,
  onSelectTask,
  onClearFilters,
  revealRequest,
}: WorkspaceRenderProps = {}) {
  return render(
    <WorkspaceProvider>
      <WorkspaceView
        snapshot={snapshot}
        visibleTaskIds={visibleTaskIds}
        selectedTaskId={selectedTaskId}
        onEditTask={onEditTask}
        onSelectTask={onSelectTask}
        onClearFilters={onClearFilters}
        revealRequest={revealRequest}
      />
    </WorkspaceProvider>,
  )
}

beforeEach(() => {
  window.sessionStorage.clear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('workspace dependency graph', () => {
  it('keeps graph selection and details alongside the concise list', async () => {
    const onEditTask = vi.fn()
    const onSelectTask = vi.fn()
    const user = userEvent.setup()
    renderWorkspace({ onEditTask, onSelectTask, selectedTaskId: 'b' })

    expect(screen.getByRole('region', { name: '工作台依赖图' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '工作台清单' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /图节点：准备装备/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText(/上游 1/)).toBeInTheDocument()
    expect(screen.getByText(/下游 2/)).toBeInTheDocument()
    expect(screen.getByText(/关联 1/)).toBeInTheDocument()
    expect(document.querySelector('[data-edge-id="b-related"]')).toHaveAttribute('stroke-dasharray', '6 4')
    expect(document.querySelector('[data-edge-id="a-b"]')).toHaveClass('is-completed')
    expect(document.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-selected')

    await user.click(screen.getByRole('button', { name: /图节点：采购食物/ }))
    expect(onSelectTask).toHaveBeenCalledWith('c')
    fireEvent.keyDown(screen.getByRole('button', { name: /图节点：采购食物/ }), { key: 'Enter' })
    expect(onEditTask).toHaveBeenCalledWith('c')

    expect(screen.getByRole('button', { name: /图节点：准备装备/ })).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('.concise-row[data-task-id="b"]')).toHaveClass('is-selected')
  })

  it('draws the related-only root peer edge dashed between separate lane columns', () => {
    const goal = makeTask({ id: 'goal', title: '验收示例目标', order: 0 })
    const first = makeTask({ id: 'step-1', parentId: 'goal', title: '第一步：准备', order: 1 })
    const related = makeTask({ id: 'related', title: '树外关联任务', order: 2 })
    const snapshot: WorkspaceSnapshot = {
      revision: 0,
      tasks: [goal, first, related],
      dependencies: [{ id: 'step-1-related', predecessorId: 'step-1', successorId: 'related', kind: 'related', source: 'human-report', revision: 0 }],
      progressEntries: [],
    }
    renderWorkspace({ snapshot })

    const edge = document.querySelector('[data-edge-id="step-1-related"]')!
    const source = document.querySelector('[data-graph-node="step-1"]')!
    const target = document.querySelector('[data-graph-node="related"]')!
    const columnX = (element: Element) => Number(element.getAttribute('transform')!.match(/translate\(([-\d.]+)/)![1])
    const rowY = (element: Element) => Number(element.getAttribute('transform')!.match(/translate\([^ ]+ ([-\d.]+)/)![1])
    const goalNode = document.querySelector('[data-graph-node="goal"]')!

    expect(edge).toHaveAttribute('stroke-dasharray', '6 4')
    expect(columnX(source)).not.toBe(columnX(target))
    expect(rowY(target)).toBe(rowY(goalNode))
    const group = document.querySelector('.dependency-graph-group[data-group-id="goal"] rect')!
    const groupRight = Number(group.getAttribute('x')!) + Number(group.getAttribute('width')!)
    expect(columnX(target)).toBeGreaterThanOrEqual(groupRight)
  })

  it('renders nested parent sub-boxes with exact DOM membership and confined geometry', () => {
    const goal = makeTask({ id: 'goal', title: '目标', order: 0 })
    const child = makeTask({ id: 'child', parentId: 'goal', title: '子目标', order: 1 })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'child', title: '孙步骤', order: 2 })
    const sibling = makeTask({ id: 'sibling', parentId: 'goal', title: '同级步骤', order: 3 })
    const input: WorkspaceSnapshot = {
      revision: 1, tasks: [goal, child, grandchild, sibling], dependencies: [], progressEntries: [],
    }
    renderWorkspace({ snapshot: input })
    const model = buildDependencyGraph(input)
    const groups = [...document.querySelectorAll<SVGGElement>('.dependency-graph-group[data-group-id]')]
    expect(groups.map((group) => group.getAttribute('data-group-id'))).toEqual(model.groups.map((group) => group.taskId))
    expect(groups.map((group) => group.getAttribute('data-group-task-ids')))
      .toEqual(model.groups.map((group) => group.taskIds.join(',')))

    const childBox = document.querySelector('.dependency-graph-group[data-group-id="child"]')!
    expect(childBox).toHaveAttribute('data-group-kind', 'nested')
    expect(childBox).toHaveAttribute('data-group-task-ids', 'child,grandchild')
    expect(childBox.querySelector('text')).toHaveTextContent('子目标')
    expect(document.querySelector('.dependency-graph-group[data-group-id="goal"]'))
      .toHaveAttribute('data-group-kind', 'root')

    const css = readFileSync('src/web/styles.css', 'utf8')
    expect(css).toMatch(/\.dependency-graph-group\[data-group-kind="nested"\] rect\s*\{[^}]*stroke:/)
    expect(css).toMatch(/\.dependency-graph-group\[data-group-kind="nested"\] text\s*\{[^}]*fill:/)

    const rectOf = (element: Element) => {
      const rect = element.querySelector('rect')!
      const transform = element.getAttribute('transform')?.match(/translate\(([-\d.]+) ([-\d.]+)\)/)
      return {
        x: transform ? Number(transform[1]) : Number(rect.getAttribute('x') ?? 0),
        y: transform ? Number(transform[2]) : Number(rect.getAttribute('y') ?? 0),
        width: Number(rect.getAttribute('width')),
        height: Number(rect.getAttribute('height')),
      }
    }
    const intersects = (left: ReturnType<typeof rectOf>, right: ReturnType<typeof rectOf>) =>
      left.x < right.x + right.width && right.x < left.x + left.width
      && left.y < right.y + right.height && right.y < left.y + left.height
    const nodes = new Map([...document.querySelectorAll('[data-graph-node]')]
      .map((element) => [element.getAttribute('data-graph-node')!, rectOf(element)]))
    const childRect = rectOf(childBox)
    expect(intersects(childRect, nodes.get('sibling')!)).toBe(false)
    expect(intersects(childRect, nodes.get('goal')!)).toBe(false)
    expect(childRect.x).toBeLessThanOrEqual(nodes.get('child')!.x)
    expect(childRect.y).toBeLessThanOrEqual(nodes.get('child')!.y)
    expect(childRect.x + childRect.width).toBeGreaterThanOrEqual(nodes.get('grandchild')!.x + nodes.get('grandchild')!.width)
    expect(childRect.y + childRect.height).toBeGreaterThanOrEqual(nodes.get('grandchild')!.y + nodes.get('grandchild')!.height)
  })

  it('provides bounded zoom, fit, reset, keyboard pan and a minimap', async () => {
    const user = userEvent.setup()
    renderWorkspace()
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
    renderWorkspace({ onSelectTask, selectedTaskId: 'b' })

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
    renderWorkspace({ visibleTaskIds: new Set(['a', 'c']), onClearFilters })

    expect(screen.getByText('2 个关联端点被当前筛选隐藏')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(0)
    expect(onClearFilters).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: '清除筛选以显示隐藏端点' }))
    expect(onClearFilters).toHaveBeenCalledTimes(1)
  })

  it('overrides an offscreen restored transform for an explicit creation reveal', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 900, height: 560, x: 0, y: 0, top: 0, right: 900, bottom: 560, left: 0,
      toJSON: () => ({}),
    } as DOMRect)
    saveDependencyGraphScene({ mode: 'dependencies', scale: 2.5, pan: { x: -10_000, y: -10_000 } })
    renderWorkspace({ selectedTaskId: 'd', revealRequest: { taskId: 'd', nonce: 1 } })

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
    renderWorkspace({ snapshot: input, selectedTaskId: 'b' })

    expect(screen.getByRole('button', { name: /图节点：准备装备.*可推进/ })).toBeInTheDocument()
    expect(screen.getByText(/上游 0 · 下游 0/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'AI 建议前置任务：确认日期（不阻塞）' })).toBeInTheDocument()
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('ai-suggested')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveAttribute('stroke-dasharray', '2 4')
  })

  it('does not mark an AI suggestion as traced when confirmed converging paths highlight both endpoints', () => {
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
    renderWorkspace({ snapshot: input, selectedTaskId: 'b' })

    expect(document.querySelector('[data-edge-id="a-b"]')).toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="c-b"]')).toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('ai-suggested')
    expect(document.querySelector('[data-edge-id="suggested"]')).not.toHaveClass('is-traced')
    expect(document.querySelector('[data-edge-id="suggested"]')).toHaveClass('is-dimmed')
  })

  it('labels an AI-suggested related link as a non-directional association', () => {
    const input: WorkspaceSnapshot = {
      revision: 0,
      tasks: [makeTask({ id: 'a', title: '露营任务' }), makeTask({ id: 'b', title: '装备清单' })],
      dependencies: [{ id: 'suggested-related', predecessorId: 'a', successorId: 'b', kind: 'related', source: 'ai-suggested', revision: 0 }],
      progressEntries: [],
    }
    renderWorkspace({ snapshot: input, selectedTaskId: 'a' })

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
    renderWorkspace({
      snapshot: input,
      visibleTaskIds: new Set(['child']),
      selectedTaskId: 'child',
      onEditTask,
    })

    const reasons = screen.getByRole('region', { name: '阻塞原因' })
    expect(reasons).toHaveTextContent('确认假期')
    expect(reasons).toHaveTextContent('继承自上级任务：准备露营')
    expect(document.querySelectorAll('[data-edge-id]')).toHaveLength(0)
    await user.click(within(reasons).getByRole('button', { name: '打开阻塞前置：确认假期' }))
    expect(onEditTask).toHaveBeenCalledWith('before')
  })

  it('restores zoom and pan from versioned session storage', async () => {
    const user = userEvent.setup()
    const first = renderWorkspace()
    await user.click(screen.getByRole('button', { name: '放大' }))
    fireEvent.keyDown(screen.getByRole('region', { name: '依赖图画布' }), { key: 'ArrowRight' })
    const scale = document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-scale')
    const panX = document.querySelector('svg.dependency-graph-canvas')!.getAttribute('data-pan-x')
    first.unmount()

    renderWorkspace()
    expect(screen.getByRole('region', { name: '依赖图画布' })).toBeInTheDocument()
    expect(document.querySelector('svg.dependency-graph-canvas')).toHaveAttribute('data-scale', scale)
    expect(document.querySelector('svg.dependency-graph-canvas')).toHaveAttribute('data-pan-x', panX)
  })
})
