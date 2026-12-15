// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSnapshot } from '../src/shared/model'
import { recenteredPan } from '../src/web/components/board/DependencyGraph'
import { WorkspaceView } from '../src/web/views/WorkspaceView'
import { WorkspaceProvider } from '../src/web/workspace/WorkspaceContext'
import { makeTask } from './factories'
import { menuItems, taskTrigger } from './task-menu-actions'

// 依赖图界面大小（放大 / 放大到全屏 / 还原）。设计：docs/superpowers/specs/2026-12-14-graph-size-controls-design.md

function fixture(): WorkspaceSnapshot {
  const tasks = [
    makeTask({ id: 'goal', title: '目标', order: 0 }),
    makeTask({ id: 'first', parentId: 'goal', title: '第一步', order: 1 }),
    makeTask({ id: 'second', parentId: 'goal', title: '第二步', order: 2 }),
  ]
  return { revision: 0, tasks, dependencies: [], progressEntries: [] }
}

/** The real shell around the graph: header, nav, page chrome, inspector, a dialog. */
function renderShell() {
  return render(
    <WorkspaceProvider>
      <div className="app-shell">
        <div className="workspace-background">
          <header className="app-header" />
          <div className="app-body">
            <nav className="app-nav" />
            <main className="app-main">
              <div className="workspace-layout">
                <div className="workspace-primary">
                  <div className="view-heading" />
                  <div className="workspace-statuses" />
                  <div className="workspace-view"><WorkspaceView snapshot={fixture()} /></div>
                  <p className="snapshot-summary" />
                </div>
                <aside className="task-inspector" aria-label="任务检查器：第一步" />
              </div>
            </main>
          </div>
        </div>
        <div role="dialog" aria-label="对话框占位" />
      </div>
    </WorkspaceProvider>,
  )
}

const panel = () => document.querySelector<HTMLElement>('.dependency-graph')!
const enlarge = () => screen.getByRole('button', { name: '放大界面' })
const fullscreen = () => screen.getByRole('button', { name: '放大到全屏' })
const restore = () => screen.getByRole('button', { name: '还原' })
const inert = (selector: string) => document.querySelector(selector)!.hasAttribute('inert')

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
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('dependency graph size controls', () => {
  it('offers the three size buttons and disables 还原 while normal', () => {
    renderShell()

    expect(screen.getByRole('group', { name: '界面大小' })).toBeInTheDocument()
    expect(enlarge()).toHaveAttribute('aria-pressed', 'false')
    expect(fullscreen()).toHaveAttribute('aria-pressed', 'false')
    expect(restore()).toBeDisabled()
    expect(restore()).not.toHaveAttribute('aria-pressed')
    expect(panel()).not.toHaveClass('is-enlarged')
    expect(panel()).not.toHaveClass('is-fullscreen')
  })

  it('switches the panel class between normal, enlarged and fullscreen', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(enlarge())
    expect(panel()).toHaveClass('is-enlarged')
    expect(panel()).not.toHaveClass('is-fullscreen')
    expect(enlarge()).toHaveAttribute('aria-pressed', 'true')
    expect(fullscreen()).toHaveAttribute('aria-pressed', 'false')
    expect(restore()).toBeEnabled()

    await user.click(fullscreen())
    expect(panel()).toHaveClass('is-fullscreen')
    expect(panel()).not.toHaveClass('is-enlarged')
    expect(enlarge()).toHaveAttribute('aria-pressed', 'false')
    expect(fullscreen()).toHaveAttribute('aria-pressed', 'true')

    await user.click(enlarge())
    expect(panel()).toHaveClass('is-enlarged')
    expect(panel()).not.toHaveClass('is-fullscreen')

    await user.click(restore())
    expect(panel()).not.toHaveClass('is-enlarged')
    expect(panel()).not.toHaveClass('is-fullscreen')
    expect(enlarge()).toHaveAttribute('aria-pressed', 'false')
    expect(fullscreen()).toHaveAttribute('aria-pressed', 'false')
    expect(restore()).toBeDisabled()
  })

  it('restores with Escape while focus is inside the graph', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(fullscreen())
    expect(document.activeElement).toBe(fullscreen())
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(panel()).not.toHaveClass('is-fullscreen')
    expect(restore()).toBeDisabled()
  })

  it('ignores Escape when focus is outside the graph', async () => {
    const user = userEvent.setup()
    renderShell()
    const outside = document.createElement('button')
    document.body.append(outside)

    await user.click(enlarge())
    outside.focus()
    fireEvent.keyDown(outside, { key: 'Escape' })
    expect(panel()).toHaveClass('is-enlarged')

    outside.remove()
  })

  it('keeps the size when Escape closes an open task menu', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(enlarge())
    await user.click(taskTrigger('选择追溯任务'))
    const items = menuItems(0)
    expect(items.length).toBeGreaterThan(1)
    fireEvent.keyDown(items[1], { key: 'Escape' })

    expect(screen.queryAllByRole('menu')).toHaveLength(0)
    expect(panel()).toHaveClass('is-enlarged')
  })

  it('makes covered panels inert and restores them', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(enlarge())
    // 放大 keeps the header and nav usable; everything else under the panel is covered.
    expect(inert('.workspace-list')).toBe(true)
    expect(inert('.view-heading')).toBe(true)
    expect(inert('.workspace-statuses')).toBe(true)
    expect(inert('.snapshot-summary')).toBe(true)
    expect(inert('.app-header')).toBe(false)
    expect(inert('.app-nav')).toBe(false)

    await user.click(fullscreen())
    expect(inert('.app-header')).toBe(true)
    expect(inert('.app-nav')).toBe(true)
    expect(inert('.workspace-list')).toBe(true)

    await user.click(restore())
    for (const selector of ['.workspace-list', '.view-heading', '.workspace-statuses', '.snapshot-summary', '.app-header', '.app-nav']) {
      expect(inert(selector), selector).toBe(false)
    }
  })

  it('leaves the task inspector and dialogs interactive', async () => {
    const user = userEvent.setup()
    renderShell()

    await user.click(enlarge())
    await user.click(fullscreen())
    expect(inert('.app-header')).toBe(true)
    const inspector = document.querySelector('.task-inspector')!
    expect(inspector.hasAttribute('inert')).toBe(false)
    expect(inspector.closest('[inert]')).toBeNull()
    const dialog = screen.getByRole('dialog', { name: '对话框占位' })
    expect(dialog.hasAttribute('inert')).toBe(false)
    expect(dialog.closest('[inert]')).toBeNull()
  })

  it('removes the inert it added when the graph unmounts', async () => {
    const user = userEvent.setup()
    const { unmount } = renderShell()
    const list = document.querySelector('.workspace-list')!

    await user.click(fullscreen())
    expect(list.hasAttribute('inert')).toBe(true)
    unmount()
    expect(list.hasAttribute('inert')).toBe(false)
  })
})

describe('recenteredPan', () => {
  it('keeps the world point under the viewport centre', () => {
    const from = { width: 800, height: 500 }
    const to = { width: 1200, height: 900 }
    const pan = recenteredPan({ x: 40, y: -30 }, 1.5, from, to)

    expect((to.width / 2 - pan.x) / 1.5).toBeCloseTo((from.width / 2 - 40) / 1.5, 9)
    expect((to.height / 2 - pan.y) / 1.5).toBeCloseTo((from.height / 2 + 30) / 1.5, 9)
  })

  it('is a no-op when the viewport does not change', () => {
    const size = { width: 900, height: 560 }
    expect(recenteredPan({ x: 12, y: -7 }, 0.8, size, { ...size })).toEqual({ x: 12, y: -7 })
  })
})
