// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/web/App'
import { getSnapshot } from '../src/web/api'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)

beforeEach(() => {
  getSnapshotMock.mockReset()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  window.scrollTo = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('inline progress editor with an open task card', () => {
  it('cancels the editor on Escape and keeps the card open', async () => {
    getSnapshotMock.mockResolvedValue({
      revision: 0,
      tasks: [makeTask({ id: 'task-1', title: '排查任务' })],
      dependencies: [],
      progressEntries: [],
    })
    render(<App />)
    fireEvent.click(await screen.findByRole('article', { name: '简洁项：排查任务' }))
    await screen.findByRole('button', { name: '关闭任务检查器' })

    fireEvent.click(screen.getByRole('button', { name: '进行中，填写进度：排查任务' }))
    const current = screen.getByLabelText('进度当前值')
    fireEvent.change(current, { target: { value: '4' } })
    fireEvent.keyDown(current, { key: 'Escape' })

    // Escape closes the innermost thing first: the editor, not the card.
    expect(screen.getByRole('button', { name: '关闭任务检查器' })).toBeInTheDocument()
    expect(screen.queryByLabelText('进度当前值')).toBeNull()
  })
})
