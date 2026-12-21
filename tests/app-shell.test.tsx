// @vitest-environment jsdom

import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandEnvelope, Operation } from '../src/shared/commands'
import type { WorkspaceSnapshot } from '../src/shared/model'
import App from '../src/web/App'
import {
  ApiError,
  RevisionConflictError,
  executeCommand,
  getSnapshot,
} from '../src/web/api'
import { useWorkbench } from '../src/web/useWorkbench'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return {
    ...actual,
    getSnapshot: vi.fn(),
    executeCommand: vi.fn(),
  }
})

const realApi = await vi.importActual<typeof import('../src/web/api')>('../src/web/api')
const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)

const updateOperation: Operation = {
  type: 'task.update',
  taskId: 'task-1',
  patch: { title: '更新后的任务' },
}

function makeSnapshot(revision = 0, title = '原始任务'): WorkspaceSnapshot {
  return {
    revision,
    tasks: [makeTask({ title, revision })],
    dependencies: [],
    progressEntries: [],
  }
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

function WorkbenchProbe() {
  const workbench = useWorkbench()
  const [draft, setDraft] = useState('')
  const [result, setResult] = useState('')

  const submit = async () => {
    const succeeded = await workbench.submitCommand([updateOperation], '测试命令')
    setResult(succeeded ? '命令成功' : '命令失败')
  }

  return (
    <div>
      <p>{workbench.loading ? '正在加载' : `当前快照版本：${workbench.snapshot?.revision ?? '无'}`}</p>
      <p>当前任务：{workbench.snapshot?.tasks[0]?.title ?? '无任务'}</p>
      {workbench.error && <div role="alert">{workbench.error}</div>}
      <label>
        未保存草稿
        <input value={draft} onChange={(event) => setDraft(event.target.value)} />
      </label>
      <button type="button" onClick={submit}>提交测试命令</button>
      <button type="button" onClick={() => { void workbench.refresh() }}>手动刷新</button>
      <span>{result}</span>
    </div>
  )
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('application shell', () => {
  it('exposes exactly five converged workbench views through the main navigation', async () => {
    getSnapshotMock.mockResolvedValue(makeSnapshot())
    const user = userEvent.setup()
    render(<App />)

    const navigation = screen.getByRole('navigation', { name: '主导航' })
    for (const label of ['任务工作台', '甘特图', '每日完成情况', '修改历史', '归档']) {
      expect(within(navigation).getByRole('button', { name: label })).toBeInTheDocument()
    }
    expect(within(navigation).getAllByRole('button')).toHaveLength(5)
    expect(await screen.findByText('当前快照版本：0，共 1 项任务')).toBeInTheDocument()

    await user.click(within(navigation).getByRole('button', { name: '甘特图' }))
    expect(screen.getByRole('heading', { name: '甘特图' })).toBeInTheDocument()
  })
})

describe('Ctrl+S flushes pending auto-saves', () => {
  // An earlier case may have left the app on another view through the URL.
  beforeEach(() => { window.history.replaceState(null, '', '/') })

  it('retries a failed auto-save at once instead of waiting out its retry delay', async () => {
    getSnapshotMock.mockResolvedValue(makeSnapshot())
    executeCommandMock
      .mockRejectedValueOnce(new ApiError('服务暂时不可用', 503))
      .mockResolvedValue({
        result: { revision: 1, changeSetId: 'change-set-1', changedTaskIds: ['task-1'], undoState: { undo: null, redo: null } },
        snapshot: makeSnapshot(1, '改过的标题'),
      })
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('article', { name: '简洁项：原始任务' }))
    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    // One keystroke: the failed save is the only item, so it waits for its retry delay.
    await user.type(screen.getByLabelText('卡片标题'), '！')
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(1))
    expect(screen.getByText('未保存')).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 's', ctrlKey: true })

    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
  })

  it('shows the saving indicator only after one auto-save has been in flight for two seconds', async () => {
    getSnapshotMock.mockResolvedValue(makeSnapshot())
    executeCommandMock.mockReturnValue(new Promise(() => {}))
    const user = userEvent.setup()
    render(<App />)

    await user.click(await screen.findByRole('article', { name: '简洁项：原始任务' }))
    await user.click(document.querySelector<HTMLElement>('.task-card-title')!)
    await user.type(screen.getByLabelText('卡片标题'), '改过的标题')
    await waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(1))
    expect(screen.queryByText('正在保存修改')).toBeNull()

    await waitFor(() => expect(screen.getByText('正在保存修改')).toBeInTheDocument(), { timeout: 4000 })
  })
})

describe('shared workbench synchronization', () => {
  it('submits the current revision and refreshes the snapshot after a successful command', async () => {
    const refreshed = makeSnapshot(1, '服务器刷新后的任务')
    getSnapshotMock
      .mockResolvedValueOnce(makeSnapshot())
      .mockResolvedValueOnce(refreshed)
    executeCommandMock.mockResolvedValue({
      result: { revision: 1, changeSetId: 'change-set-1', changedTaskIds: ['task-1'], undoState: { undo: null, redo: null } },
      snapshot: refreshed,
    })
    const user = userEvent.setup()
    render(<WorkbenchProbe />)

    expect(await screen.findByText('当前任务：原始任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '提交测试命令' }))

    expect(await screen.findByText('当前任务：服务器刷新后的任务')).toBeInTheDocument()
    expect(screen.getByText('当前快照版本：1')).toBeInTheDocument()
    expect(screen.getByText('命令成功')).toBeInTheDocument()
    expect(executeCommandMock).toHaveBeenCalledWith({
      expectedRevision: 0,
      reason: '测试命令',
      operations: [updateOperation],
    })
    expect(getSnapshotMock).toHaveBeenCalledTimes(2)
  })

  it('shows the revision-conflict message, refreshes, and preserves an unsaved draft', async () => {
    getSnapshotMock
      .mockResolvedValueOnce(makeSnapshot(2))
      .mockResolvedValueOnce(makeSnapshot(3, '其他窗口更新后的任务'))
    executeCommandMock.mockRejectedValue(new RevisionConflictError(2, 3))
    const user = userEvent.setup()
    render(<WorkbenchProbe />)

    expect(await screen.findByText('当前任务：原始任务')).toBeInTheDocument()
    const draft = screen.getByLabelText('未保存草稿')
    await user.type(draft, '尚未保存的编辑内容')
    await user.click(screen.getByRole('button', { name: '提交测试命令' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('数据已被其他窗口更新，请重试')
    expect(await screen.findByText('当前任务：其他窗口更新后的任务')).toBeInTheDocument()
    expect(draft).toHaveValue('尚未保存的编辑内容')
    expect(screen.getByText('命令失败')).toBeInTheDocument()
  })

  it('keeps non-conflict command errors visible without erasing the draft', async () => {
    getSnapshotMock.mockResolvedValue(makeSnapshot())
    executeCommandMock.mockRejectedValue(new ApiError('Invalid command envelope', 400))
    const user = userEvent.setup()
    render(<WorkbenchProbe />)

    expect(await screen.findByText('当前任务：原始任务')).toBeInTheDocument()
    const draft = screen.getByLabelText('未保存草稿')
    await user.type(draft, '保留这段内容')
    await user.click(screen.getByRole('button', { name: '提交测试命令' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid command envelope')
    expect(draft).toHaveValue('保留这段内容')
    expect(getSnapshotMock).toHaveBeenCalledTimes(1)
  })

  it('keeps a newer command error through an older deferred manual refresh until an explicit retry', async () => {
    const pendingRefresh = deferred<WorkspaceSnapshot>()
    getSnapshotMock
      .mockResolvedValueOnce(makeSnapshot())
      .mockReturnValueOnce(pendingRefresh.promise)
      .mockResolvedValueOnce(makeSnapshot(2, '重试后的任务'))
    executeCommandMock.mockRejectedValue(new ApiError('Invalid command envelope', 400))
    const user = userEvent.setup()
    render(<WorkbenchProbe />)

    expect(await screen.findByText('当前任务：原始任务')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '手动刷新' }))
    expect(getSnapshotMock).toHaveBeenCalledTimes(2)
    await user.click(screen.getByRole('button', { name: '提交测试命令' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid command envelope')

    await act(async () => {
      pendingRefresh.resolve(makeSnapshot(1, '延迟刷新的任务'))
      await pendingRefresh.promise
    })
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid command envelope')

    await user.click(screen.getByRole('button', { name: '手动刷新' }))
    expect(await screen.findByText('当前任务：重试后的任务')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('refreshes every three seconds and stops polling after unmount', async () => {
    vi.useFakeTimers()
    getSnapshotMock.mockResolvedValue(makeSnapshot())
    const view = render(<WorkbenchProbe />)
    await act(async () => { await Promise.resolve() })
    expect(getSnapshotMock).toHaveBeenCalledTimes(1)

    act(() => { vi.advanceTimersByTime(2_999) })
    expect(getSnapshotMock).toHaveBeenCalledTimes(1)
    await act(async () => {
      vi.advanceTimersByTime(1)
      await Promise.resolve()
    })
    expect(getSnapshotMock).toHaveBeenCalledTimes(2)

    view.unmount()
    act(() => { vi.advanceTimersByTime(9_000) })
    expect(getSnapshotMock).toHaveBeenCalledTimes(2)
  })

  it('refreshes on window focus and removes the focus listener after unmount', async () => {
    getSnapshotMock.mockResolvedValue(makeSnapshot())
    const view = render(<WorkbenchProbe />)
    expect(await screen.findByText('当前快照版本：0')).toBeInTheDocument()

    fireEvent.focus(window)
    await waitFor(() => expect(getSnapshotMock).toHaveBeenCalledTimes(2))

    view.unmount()
    fireEvent.focus(window)
    expect(getSnapshotMock).toHaveBeenCalledTimes(2)
  })

  it('does not let an older read response overwrite a newer snapshot', async () => {
    const older = deferred<WorkspaceSnapshot>()
    const newer = deferred<WorkspaceSnapshot>()
    getSnapshotMock
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise)
    render(<WorkbenchProbe />)

    fireEvent.focus(window)
    await act(async () => { newer.resolve(makeSnapshot(4, '最新任务')); await newer.promise })
    expect(await screen.findByText('当前任务：最新任务')).toBeInTheDocument()

    await act(async () => { older.resolve(makeSnapshot(2, '过期任务')); await older.promise })
    expect(screen.getByText('当前任务：最新任务')).toBeInTheDocument()
    expect(screen.queryByText('当前任务：过期任务')).not.toBeInTheDocument()
  })

  it('shows read failures and recovers on a later focus refresh', async () => {
    getSnapshotMock
      .mockRejectedValueOnce(new ApiError('暂时无法读取快照', 500))
      .mockResolvedValueOnce(makeSnapshot(1, '恢复后的任务'))
    render(<WorkbenchProbe />)

    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法读取快照')
    fireEvent.focus(window)

    expect(await screen.findByText('当前任务：恢复后的任务')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('typed HTTP API client', () => {
  it('posts the exact command envelope and returns the typed result and snapshot', async () => {
    const envelope: CommandEnvelope = {
      expectedRevision: 0,
      reason: '浏览器编辑',
      operations: [updateOperation],
    }
    const payload = {
      result: { revision: 1, changeSetId: 'change-set-1', changedTaskIds: ['task-1'], undoState: { undo: null, redo: null } },
      snapshot: makeSnapshot(1, '更新后的任务'),
    }
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(realApi.executeCommand(envelope)).resolves.toEqual(payload)
    expect(fetchMock).toHaveBeenCalledWith('/api/commands', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(envelope),
    })
  })

  it('distinguishes revision conflicts from other HTTP 409 failures', async () => {
    const envelope: CommandEnvelope = { expectedRevision: 2, operations: [updateOperation] }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        error: 'Expected workspace revision 2, found 3',
        expectedRevision: 2,
        actualRevision: 3,
      }), { status: 409, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Cannot undo changeset change-set-1' }), {
        status: 409,
        headers: { 'content-type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(realApi.executeCommand(envelope)).rejects.toBeInstanceOf(realApi.RevisionConflictError)
    await expect(realApi.executeCommand(envelope)).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      message: 'Cannot undo changeset change-set-1',
    })
  })
})
