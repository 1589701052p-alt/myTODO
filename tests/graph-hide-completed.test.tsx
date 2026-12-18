// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { GRAPH_HIDDEN_STORAGE_KEY } from '../src/web/components/board/dependency-graph-storage'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'

const originalGetContext = HTMLCanvasElement.prototype.getContext

function seed(): WorkspaceSnapshot {
  return {
    revision: 0,
    tasks: [
      makeTask({ id: 'goal', title: '目标', order: 0, nextAction: '推进' }),
      makeTask({ id: 'step-done', parentId: 'goal', title: '已完成步骤', order: 0, lifecycle: 'done' }),
      makeTask({ id: 'step-open', parentId: 'goal', title: '未完成步骤', order: 1, nextAction: '继续' }),
      makeTask({ id: 'solo-done', title: '独立已完成任务', order: 1, lifecycle: 'done' }),
      makeTask({ id: 'solo-open', title: '独立未完成任务', order: 2, nextAction: '继续' }),
      makeTask({ id: 'box-done', title: '已完成父框', order: 3, lifecycle: 'done' }),
      makeTask({ id: 'box-step-done', parentId: 'box-done', title: '框内已完成步骤', order: 0, lifecycle: 'done' }),
      makeTask({ id: 'box-step-open', parentId: 'box-done', title: '框内未完成步骤', order: 1, nextAction: '继续' }),
    ],
    dependencies: [],
    progressEntries: [],
  }
}

function withLifecycle(snapshot: WorkspaceSnapshot, taskId: string, lifecycle: Task['lifecycle']): WorkspaceSnapshot {
  return {
    ...snapshot,
    tasks: snapshot.tasks.map((task) => (task.id === taskId ? { ...task, lifecycle } : task)),
  }
}

interface ViewOptions {
  selectedTaskId?: string | null
  revealRequest?: { taskId: string; nonce: number }
}

const onSelectTask = vi.fn<(taskId: string) => void>()
const onEditTask = vi.fn<(taskId: string) => void>()

function workspaceElement(snapshot: WorkspaceSnapshot, { selectedTaskId = null, revealRequest }: ViewOptions = {}) {
  return (
    <WorkspaceProvider>
      <WorkspaceView
        snapshot={snapshot}
        visibleTaskIds={new Set(snapshot.tasks.map((task) => task.id))}
        selectedTaskId={selectedTaskId}
        onSelectTask={onSelectTask}
        onEditTask={onEditTask}
        onClearFilters={() => {}}
        revealRequest={revealRequest}
        onRevealComplete={() => {}}
        onRegisterTaskNavigation={() => {}}
        getNavigationSequence={() => 0}
      />
    </WorkspaceProvider>
  )
}

function renderView(snapshot: WorkspaceSnapshot = seed(), options: ViewOptions = {}) {
  window.history.replaceState(null, '', '/')
  return render(workspaceElement(snapshot, options))
}

function target(taskId: string): Element | null {
  return document.querySelector(`[data-graph-target="${taskId}"]`)
}

function hideButton(taskId: string): Element | null {
  return document.querySelector(`[data-graph-hide="${taskId}"]`)
}

function row(taskId: string): Element | null {
  return document.querySelector(`.concise-row[data-task-id="${taskId}"]`)
}

/** The one toolbar control: a real switch. */
function masterSwitch(): HTMLElement {
  return screen.getByRole('switch', { name: '隐藏已完成' })
}

/** The restore control of an individually hidden task: on its own list row. */
function rowUnhide(title: string): HTMLElement {
  return screen.getByRole('button', { name: `在依赖图里显示：${title}` })
}

function queryRowUnhide(title: string): HTMLElement | null {
  return screen.queryByRole('button', { name: `在依赖图里显示：${title}` })
}

function storedHiddenTaskIds(): string[] {
  const raw = window.localStorage.getItem(GRAPH_HIDDEN_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as { hiddenTaskIds: string[] }).hiddenTaskIds : []
}

async function ready(): Promise<void> {
  await screen.findByRole('region', { name: '工作台依赖图' })
}

beforeEach(() => {
  onSelectTask.mockReset()
  onEditTask.mockReset()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  HTMLCanvasElement.prototype.getContext = originalGetContext
})

describe('dependency graph hide controls', () => {
  it('offers 隐藏 on completed graph targets only and shows one switch, no help text', async () => {
    renderView()
    await ready()

    for (const id of ['solo-done', 'step-done', 'box-done', 'box-step-done']) {
      expect(hideButton(id), id).not.toBeNull()
    }
    for (const id of ['goal', 'step-open', 'solo-open', 'box-step-open']) {
      expect(hideButton(id), id).toBeNull()
    }
    expect(hideButton('solo-done')?.getAttribute('aria-label')).toBe('隐藏已完成节点：独立已完成任务')
    expect(hideButton('box-done')?.getAttribute('aria-label')).toBe('隐藏已完成节点：已完成父框')
    expect(masterSwitch()).toHaveAttribute('aria-checked', 'false')
    // The switch is the only toolbar control for hiding: no 已隐藏 button next to it.
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /^已隐藏/ })).toBeNull()
    // Nothing lists hidden tasks above the canvas, and the help paragraph is gone.
    expect(screen.queryByText(/已单独隐藏/)).toBeNull()
    expect(document.querySelector('.dependency-graph-help')).toBeNull()
    for (const title of ['独立已完成任务', '已完成步骤', '已完成父框', '框内已完成步骤']) {
      expect(queryRowUnhide(title), title).toBeNull()
    }
  })

  it('hides a completed node without selecting it or touching the list', async () => {
    renderView()
    await ready()

    fireEvent.click(hideButton('solo-done')!)

    expect(target('solo-done')).toBeNull()
    expect(target('solo-open')).not.toBeNull()
    expect(onSelectTask).not.toHaveBeenCalled()
    expect(onEditTask).not.toHaveBeenCalled()
    expect(row('solo-done')).not.toBeNull()
    // The row itself now offers the way back.
    expect(rowUnhide('独立已完成任务')).toBeInTheDocument()
    expect(screen.queryByText(/已单独隐藏/)).toBeNull()
  })

  it('remembers hidden nodes across a reload', async () => {
    const first = renderView()
    await ready()
    fireEvent.click(hideButton('solo-done')!)
    expect(target('solo-done')).toBeNull()
    first.unmount()

    renderView()
    await ready()

    expect(target('solo-done')).toBeNull()
    expect(target('solo-open')).not.toBeNull()
    expect(rowUnhide('独立已完成任务')).toBeInTheDocument()
  })

  it('master switch hides every completed node and leaves the hidden set untouched', async () => {
    renderView()
    await ready()
    fireEvent.click(hideButton('solo-done')!)

    fireEvent.click(masterSwitch())
    expect(masterSwitch()).toHaveAttribute('aria-checked', 'true')
    for (const id of ['solo-done', 'step-done', 'box-done', 'box-step-done']) {
      expect(target(id), id).toBeNull()
    }
    for (const id of ['goal', 'step-open', 'solo-open', 'box-step-open']) {
      expect(target(id), id).not.toBeNull()
    }

    fireEvent.click(masterSwitch())
    expect(masterSwitch()).toHaveAttribute('aria-checked', 'false')
    for (const id of ['step-done', 'box-done', 'box-step-done']) {
      expect(target(id), id).not.toBeNull()
    }
    expect(target('solo-done')).toBeNull()
    expect(rowUnhide('独立已完成任务')).toBeInTheDocument()
    expect(storedHiddenTaskIds()).toEqual(['solo-done'])
  })

  it('shows the hidden task on its list row and restores it from there', async () => {
    renderView()
    await ready()
    fireEvent.click(hideButton('solo-done')!)
    expect(target('solo-done')).toBeNull()

    fireEvent.click(rowUnhide('独立已完成任务'))

    expect(target('solo-done')).not.toBeNull()
    expect(queryRowUnhide('独立已完成任务')).toBeNull()
    expect(onSelectTask).not.toHaveBeenCalled()
    expect(storedHiddenTaskIds()).toEqual([])
  })

  it('hides the completed steps inside a hidden box and keeps the unfinished ones', async () => {
    renderView()
    await ready()

    fireEvent.click(hideButton('box-done')!)

    expect(target('box-done')).toBeNull()
    expect(target('box-step-done')).toBeNull()
    expect(target('box-step-open')).not.toBeNull()
    // The steps come back with their box, so only the box's row offers the way back.
    expect(rowUnhide('已完成父框')).toBeInTheDocument()
    expect(queryRowUnhide('框内已完成步骤')).toBeNull()
    expect(storedHiddenTaskIds()).toEqual(['box-done'])

    fireEvent.click(rowUnhide('已完成父框'))
    expect(target('box-done')).not.toBeNull()
    expect(target('box-step-done')).not.toBeNull()
    expect(queryRowUnhide('已完成父框')).toBeNull()
  })

  it('keeps the row control while the master switch is on', async () => {
    renderView()
    await ready()
    fireEvent.click(hideButton('solo-done')!)
    fireEvent.click(masterSwitch())

    fireEvent.click(rowUnhide('独立已完成任务'))

    // Its own record is gone; the switch still hides every completed node.
    expect(queryRowUnhide('独立已完成任务')).toBeNull()
    expect(target('solo-done')).toBeNull()
    expect(storedHiddenTaskIds()).toEqual([])
  })

  it('keeps the band title and progress bar clear of the hide chip on a completed box', async () => {
    const input = seed()
    input.tasks = input.tasks.map((task) => (
      task.id === 'box-done' ? { ...task, progressCurrent: 12, progressTotal: 345 } : task
    ))
    renderView(input)
    await ready()

    const chip = hideButton('box-done')!.querySelector('rect.dependency-graph-hide-hit')!
    const chipLeft = Number(chip.getAttribute('x'))
    const band = document.querySelector('[data-graph-band="box-done"]')!
    const title = band.querySelector('.dependency-graph-band-title')!
    const track = band.querySelector('.dependency-progress-track')!
    const barRight = Number(track.getAttribute('x')) + Number(track.getAttribute('width'))
    const textRight = Number(band.querySelector('.dependency-progress-text')!.getAttribute('x'))
    const titleRight = Number(title.getAttribute('data-graph-band-title-x'))
      + Number(title.getAttribute('data-graph-band-title-width'))
    // Bar and number are right-anchored before the chip; the title stops before the bar.
    expect(band.querySelector('.dependency-graph-band-meta')).toBeNull()
    expect(barRight).toBeLessThanOrEqual(chipLeft)
    expect(textRight).toBeLessThanOrEqual(chipLeft)
    expect(titleRight + 8).toBeLessThanOrEqual(barRight - Number(track.getAttribute('width')))
  })

  it('unhides a reopened task', async () => {
    const view = renderView()
    await ready()
    fireEvent.click(hideButton('solo-done')!)
    expect(target('solo-done')).toBeNull()

    view.rerender(workspaceElement(withLifecycle(seed(), 'solo-done', 'active')))

    await waitFor(() => expect(target('solo-done')).not.toBeNull())
    expect(hideButton('solo-done')).toBeNull()
    expect(queryRowUnhide('独立已完成任务')).toBeNull()
    expect(storedHiddenTaskIds()).toEqual([])
  })

  it('reveals a hidden task on request', async () => {
    const view = renderView()
    await ready()
    fireEvent.click(hideButton('solo-done')!)
    expect(target('solo-done')).toBeNull()

    view.rerender(workspaceElement(seed(), { revealRequest: { taskId: 'solo-done', nonce: 1 } }))

    await waitFor(() => expect(target('solo-done')).not.toBeNull())
    expect(storedHiddenTaskIds()).toEqual([])
  })

  it('shows 所选任务已隐藏 with 取消隐藏 when the selection is hidden', async () => {
    renderView(seed(), { selectedTaskId: 'solo-done' })
    await ready()

    fireEvent.click(hideButton('solo-done')!)

    expect(screen.getByText('所选任务已隐藏')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '取消隐藏' }))

    expect(target('solo-done')).not.toBeNull()
    expect(screen.queryByText('所选任务已隐藏')).toBeNull()
    expect(storedHiddenTaskIds()).toEqual([])
  })

  it('turns the master switch off when the selection is hidden by it', async () => {
    renderView(seed(), { selectedTaskId: 'step-done' })
    await ready()
    fireEvent.click(hideButton('solo-done')!)
    fireEvent.click(masterSwitch())
    expect(screen.getByText('所选任务已隐藏')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '取消隐藏' }))

    expect(masterSwitch()).toHaveAttribute('aria-checked', 'false')
    expect(target('step-done')).not.toBeNull()
    expect(target('solo-done')).toBeNull()
    expect(storedHiddenTaskIds()).toEqual(['solo-done'])
  })
})
