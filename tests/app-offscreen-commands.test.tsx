// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { executeCommand, getChangeSets, getSnapshot } from '../src/web/api'
import type { WorkspaceSnapshot } from '../src/shared/model'
import type { RegisterTaskNavigation } from '../src/web/workspace/task-navigation'
import { parseWorkspaceUrl } from '../src/web/workspace/url-state'
import { makeTask } from './factories'

interface PendingReveal {
  taskId: string
  resolve: (target: HTMLElement | null) => void
}

const harness = vi.hoisted(() => ({
  reveals: [] as PendingReveal[],
}))

vi.mock('../src/web/views/WorkspaceView', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    WorkspaceView: ({ onRegisterTaskNavigation }: { onRegisterTaskNavigation?: RegisterTaskNavigation }) => {
      useLayoutEffect(() => {
        onRegisterTaskNavigation?.({
          taskIds: ['task-a', 'task-b', 'task-c'],
          revealTask: (taskId) => new Promise<HTMLElement | null>((resolve) => {
            harness.reveals.push({ taskId, resolve })
          }),
        })
        return () => onRegisterTaskNavigation?.(null)
      }, [onRegisterTaskNavigation])
      return (
        <section aria-label="受控虚拟清单">
          <article data-primary-task="task-a" data-task-id="task-a" aria-label="简洁项：任务 A" tabIndex={0}>任务 A</article>
        </section>
      )
    },
  }
})

vi.mock('../src/web/views/GanttView', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    GanttView: ({ onRegisterTaskNavigation }: { onRegisterTaskNavigation?: RegisterTaskNavigation }) => {
      useLayoutEffect(() => {
        onRegisterTaskNavigation?.({
          taskIds: ['task-a', 'task-b', 'task-c'],
          revealTask: (taskId) => new Promise<HTMLElement | null>((resolve) => {
            harness.reveals.push({ taskId, resolve })
          }),
        })
        return () => onRegisterTaskNavigation?.(null)
      }, [onRegisterTaskNavigation])
      return <article data-primary-task="task-c" data-task-id="task-c" aria-label="甘特任务 C" tabIndex={0}>任务 C</article>
    },
  }
})

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getChangeSets: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getChangeSetsMock = vi.mocked(getChangeSets)

function fixture(): WorkspaceSnapshot {
  return {
    revision: 11,
    tasks: ['a', 'b', 'c'].map((id, index) => makeTask({
      id: `task-${id}`,
      order: index,
      title: `任务 ${id.toUpperCase()}`,
      nextAction: `行动 ${id.toUpperCase()}`,
    })),
    dependencies: [],
    progressEntries: [],
  }
}

async function renderApp() {
  getSnapshotMock.mockResolvedValue(fixture())
  render(<App />)
  await screen.findByText('当前快照版本：11，共 3 项任务')
  return screen.getByRole('article', { name: '简洁项：任务 A' })
}

function mountedTarget(taskId: string): HTMLElement {
  const target = document.createElement('article')
  target.dataset.primaryTask = taskId
  target.dataset.taskId = taskId
  target.tabIndex = 0
  target.setAttribute('aria-label', `简洁项：${taskId}`)
  document.querySelector('.workspace-view')!.append(target)
  return target
}

async function resolveReveal(index: number, withTarget = true) {
  const reveal = harness.reveals[index]
  expect(reveal, `missing reveal ${index}`).toBeDefined()
  await act(async () => {
    reveal.resolve(withTarget ? mountedTarget(reveal.taskId) : null)
    await Promise.resolve()
  })
}

beforeEach(() => {
  harness.reveals.length = 0
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getChangeSetsMock.mockReset()
  getChangeSetsMock.mockResolvedValue([])
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(async () => {
  for (const reveal of harness.reveals.splice(0)) reveal.resolve(null)
  await act(async () => { await Promise.resolve() })
  cleanup()
  vi.restoreAllMocks()
  document.body.style.overflow = ''
  document.documentElement.style.overflow = ''
})

describe('logical commands during deferred offscreen reveals', () => {
  it('captures repeated rapid j/k then Enter on the final logical task without stale completion', async () => {
    const origin = await renderApp()
    origin.focus()

    fireEvent.keyDown(origin, { key: 'j' })
    fireEvent.keyDown(origin, { key: 'j' })
    fireEvent.keyDown(origin, { key: 'k' })
    fireEvent.keyDown(origin, { key: 'Enter' })

    expect(harness.reveals.map((reveal) => reveal.taskId)).toEqual(['task-b', 'task-c', 'task-b'])
    await resolveReveal(2)
    await resolveReveal(1)
    await resolveReveal(0)

    await waitFor(() => expect(parseWorkspaceUrl(window.location.href).selectedTask).toBe('task-b'))
    expect(parseWorkspaceUrl(window.location.href)).toMatchObject({ inspector: true, activeAction: null })
    expect(document.querySelector('.task-card-title')).toHaveTextContent('任务 B')
    expect(document.querySelector('.section-editor')).toBeNull()
    expect(screen.queryByRole('region', { name: '编辑任务：任务 A' })).not.toBeInTheDocument()
  })

  it('captures same-tick j+x on the logical destination rather than the old DOM row', async () => {
    const origin = await renderApp()
    origin.focus()

    fireEvent.keyDown(origin, { key: 'j' })
    fireEvent.keyDown(origin, { key: 'x' })
    await resolveReveal(0)

    const tray = screen.getByRole('complementary', { name: '比较选择' })
    await waitFor(() => expect(tray).toHaveTextContent('任务 B'))
    expect(tray).not.toHaveTextContent('任务 A')
    expect(screen.getByRole('button', { name: '打开比较（1 项）' })).toBeInTheDocument()
  })
})

describe('canceled Inspector-origin reveal', () => {
  it('does not run a stale focus fallback after the user explicitly focuses search', async () => {
    const origin = await renderApp()
    origin.focus()
    fireEvent.keyDown(origin, { key: 'Enter' })
    expect(screen.getByRole('complementary', { name: '任务检查器：任务 A' })).toBeInTheDocument()
    origin.remove()

    fireEvent.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(harness.reveals.at(-1)?.taskId).toBe('task-a')
    const search = screen.getByLabelText('搜索任务')
    search.focus()
    await resolveReveal(harness.reveals.length - 1, false)

    await waitFor(() => expect({
      activeLabel: document.activeElement?.getAttribute('aria-label'),
      activeTag: document.activeElement?.tagName,
    }).toEqual({ activeLabel: '搜索任务', activeTag: 'INPUT' }))
    expect(search).toHaveFocus()
  })

  it('does not run a stale Inspector fallback over a newer BODY-active view reveal', async () => {
    const origin = await renderApp()
    origin.focus()
    fireEvent.keyDown(origin, { key: 'Enter' })
    expect(screen.getByRole('complementary', { name: '任务检查器：任务 A' })).toBeInTheDocument()
    origin.remove()

    fireEvent.click(screen.getByRole('button', { name: '关闭任务检查器' }))
    expect(harness.reveals.map((reveal) => reveal.taskId)).toEqual(['task-a'])
    expect(document.activeElement).toBe(document.body)
    fireEvent.keyDown(document.body, { key: '2' })
    expect(harness.reveals.map((reveal) => reveal.taskId)).toEqual(['task-a', 'task-a'])
    expect(screen.getByRole('article', { name: '甘特任务 C' })).toBeInTheDocument()

    await resolveReveal(0, false)
    const staleFallback = {
      activeTask: document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>('[data-primary-task]')?.dataset.primaryTask ?? null
        : null,
      activeTag: document.activeElement?.tagName,
    }
    await resolveReveal(1, true)

    expect({
      staleFallback,
      finalTask: document.activeElement instanceof HTMLElement
        ? document.activeElement.closest<HTMLElement>('[data-primary-task]')?.dataset.primaryTask ?? null
        : null,
      finalView: parseWorkspaceUrl(window.location.href).view,
    }).toEqual({
      staleFallback: { activeTask: null, activeTag: 'BODY' },
      finalTask: 'task-a',
      finalView: 'gantt',
    })
  })
})
