// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CommandResponse } from '../src/web/api'
import { ApiError, executeCommand, getSnapshot, getUndoState } from '../src/web/api'
import type { AutoSaveItem } from '../src/web/auto-save-queue'
import { useWorkbench, type Workbench } from '../src/web/useWorkbench'
import { makeTask } from './factories'

vi.mock('../src/web/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/web/api')>()
  return { ...actual, getSnapshot: vi.fn(), executeCommand: vi.fn(), getUndoState: vi.fn() }
})

const getSnapshotMock = vi.mocked(getSnapshot)
const executeCommandMock = vi.mocked(executeCommand)
const getUndoStateMock = vi.mocked(getUndoState)

const EMPTY_UNDO = { undo: null, redo: null }
const snapshot = {
  revision: 0,
  tasks: [makeTask({ id: 'task-1', title: '原标题' })],
  dependencies: [],
  progressEntries: [],
}

function response(overrides: Partial<CommandResponse['result']> = {}): CommandResponse {
  return {
    result: { revision: 1, changeSetId: 'change-set-1', changedTaskIds: ['task-1'], undoState: EMPTY_UNDO, ...overrides },
    snapshot: { ...snapshot, revision: 1 },
  }
}

function item(key: string, title: string): AutoSaveItem {
  return {
    coalesceKey: key,
    operations: [{ type: 'task.update', taskId: 'task-1', patch: { title } }],
    reason: '编辑任务',
    retryable: true,
  }
}

function titleOf(envelope: { operations: unknown[] }): string {
  const operation = envelope.operations[0] as { patch: { title: string } }
  return operation.patch.title
}

function Probe({ onReady }: { onReady: (workbench: Workbench) => void }) {
  const workbench = useWorkbench()
  useEffect(() => onReady(workbench), [workbench, onReady])
  return null
}

/** The hook returns a fresh object on every render, so tests read the latest one. */
async function mount(): Promise<{ current: Workbench }> {
  let latest: Workbench | null = null
  const onReady = (workbench: Workbench) => { latest = workbench }
  render(<Probe onReady={onReady} />)
  await vi.waitFor(() => expect(latest?.snapshot).not.toBeNull())
  return { get current() { return latest as unknown as Workbench } }
}

beforeEach(() => {
  getSnapshotMock.mockReset()
  executeCommandMock.mockReset()
  getUndoStateMock.mockReset()
  getSnapshotMock.mockResolvedValue(snapshot)
  getUndoStateMock.mockResolvedValue(EMPTY_UNDO)
})

afterEach(() => {
  cleanup()
})

describe('useWorkbench auto-save and persistent undo', () => {
  it('sends each change through the queue with its coalesce key', async () => {
    executeCommandMock.mockResolvedValue(response())
    const workbench = await mount()

    act(() => {
      workbench.current.autoSave(item('task-1:title:1', 'a'))
      workbench.current.autoSave(item('task-1:description:1', 'b'))
    })

    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[0][0]).toMatchObject({
      expectedRevision: 0,
      reason: '编辑任务',
      coalesceKey: 'task-1:title:1',
    })
    expect(executeCommandMock.mock.calls[1][0]).toMatchObject({ coalesceKey: 'task-1:description:1' })
  })

  it('merges changes to one key while a request is in flight', async () => {
    let release!: (value: CommandResponse) => void
    executeCommandMock
      .mockImplementationOnce(() => new Promise<CommandResponse>((resolve) => { release = resolve }))
      .mockResolvedValue(response())
    const workbench = await mount()

    act(() => { workbench.current.autoSave(item('task-1:title:1', 'a')) })
    act(() => {
      workbench.current.autoSave(item('task-1:title:1', 'b'))
      workbench.current.autoSave(item('task-1:title:1', 'c'))
    })
    await act(async () => { release(response()) })

    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(titleOf(executeCommandMock.mock.calls[1][0])).toBe('c')
  })

  it('sends what is left with keepalive when the page hides', async () => {
    let release!: (value: CommandResponse) => void
    executeCommandMock
      .mockImplementationOnce(() => new Promise<CommandResponse>((resolve) => { release = resolve }))
      .mockResolvedValue(response())
    const workbench = await mount()

    act(() => {
      workbench.current.autoSave(item('a', '1'))
      workbench.current.autoSave(item('b', '2'))
    })
    let flushed!: Promise<void>
    act(() => { flushed = workbench.current.flushAutoSave({ keepalive: true }) })
    await act(async () => {
      release(response())
      await flushed
    })

    expect(executeCommandMock).toHaveBeenCalledTimes(2)
    expect(executeCommandMock.mock.calls[1][1]).toEqual({ keepalive: true })
  })

  it('does not retry an edit the server rejected and lets other keys through', async () => {
    executeCommandMock
      .mockRejectedValueOnce(new ApiError('plannedStart must be on or before plannedEnd', 400))
      .mockResolvedValue(response())
    const workbench = await mount()

    act(() => {
      workbench.current.autoSave(item('task-1:plannedStart:0', 'a'))
      workbench.current.autoSave(item('task-1:title:0', 'b'))
    })
    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(workbench.current.autoSaveStatus['task-1:plannedStart:0']).toBe('failed')

    // The next edit goes out at once; the rejected one is never sent again.
    act(() => { workbench.current.autoSave(item('task-1:description:0', 'c')) })
    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    expect(executeCommandMock.mock.calls[2][0]).toMatchObject({ coalesceKey: 'task-1:description:0' })
    await act(async () => { await workbench.current.flushAutoSave() })
    expect(executeCommandMock).toHaveBeenCalledTimes(3)
  })

  it('sends every waiting edit as one keepalive batch when the page is torn down mid-request', async () => {
    let release!: (value: CommandResponse) => void
    executeCommandMock
      .mockImplementationOnce(() => new Promise<CommandResponse>((resolve) => { release = resolve }))
      .mockResolvedValue(response())
    const workbench = await mount()

    act(() => {
      workbench.current.autoSave(item('task-1:title:0', 'a'))
      workbench.current.autoSave(item('task-1:title:0', 'b'))
      workbench.current.autoSave(item('task-1:description:0', 'c'))
    })
    expect(executeCommandMock).toHaveBeenCalledTimes(1)

    act(() => { window.dispatchEvent(new Event('pagehide')) })

    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[1][0]).toMatchObject({
      expectedRevision: 1,
      operations: [
        { type: 'task.update', taskId: 'task-1', patch: { title: 'b' } },
        { type: 'task.update', taskId: 'task-1', patch: { title: 'c' } },
      ],
    })
    expect(executeCommandMock.mock.calls[1][1]).toEqual({ keepalive: true })
    await act(async () => { release(response()) })
  })

  it('lets a waiting auto-save land before it picks the step to undo', async () => {
    let release!: (value: CommandResponse) => void
    executeCommandMock
      .mockImplementationOnce(() => new Promise<CommandResponse>((resolve) => { release = resolve }))
      .mockResolvedValue(response())
    getUndoStateMock.mockResolvedValue({
      undo: { changeSetId: 'change-set-1', reason: '编辑任务', operationCount: 1, operationTypes: ['task.update'] },
      redo: null,
    })
    const workbench = await mount()
    act(() => { workbench.current.autoSave(item('task-1:title:0', 'a')) })

    let undone!: Promise<boolean>
    act(() => { undone = workbench.current.undoLast() })
    await act(async () => {
      release(response({
        changeSetId: 'change-set-2',
        undoState: {
          undo: { changeSetId: 'change-set-2', reason: '编辑任务', operationCount: 1, operationTypes: ['task.update'] },
          redo: null,
        },
      }))
      await undone
    })

    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(executeCommandMock.mock.calls[1][0].operations).toEqual([
      { type: 'changeset.undo', changeSetId: 'change-set-2', fromStack: 'undo' },
    ])
  })

  it('aims the last-chance batch one past the request in flight, whatever the poll showed meanwhile', async () => {
    let release!: (value: CommandResponse) => void
    executeCommandMock
      .mockImplementationOnce(() => new Promise<CommandResponse>((resolve) => { release = resolve }))
      .mockResolvedValue(response())
    const workbench = await mount()
    act(() => {
      workbench.current.autoSave(item('task-1:title:0', 'a'))
      workbench.current.autoSave(item('task-1:description:0', 'b'))
    })
    expect(executeCommandMock.mock.calls[0][0]).toMatchObject({ expectedRevision: 0 })

    // The 3 s poll lands while the save is still in flight: the workspace reads one revision further on.
    getSnapshotMock.mockResolvedValue({ ...snapshot, revision: 1 })
    await act(async () => { await workbench.current.refresh() })
    expect(workbench.current.snapshot?.revision).toBe(1)

    act(() => { window.dispatchEvent(new Event('pagehide')) })

    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    // The server is at 1: the batch aims at 1, not at the polled revision plus one.
    expect(executeCommandMock.mock.calls[1][0]).toMatchObject({ expectedRevision: 1 })
    await act(async () => { release(response()) })
  })

  it('clears the refusal notice once the refused field is saved again', async () => {
    executeCommandMock
      .mockRejectedValueOnce(new ApiError('plannedStart must be on or before plannedEnd', 400))
      .mockResolvedValue(response())
    const workbench = await mount()
    act(() => { workbench.current.autoSave(item('task-1:plannedStart:0', 'a')) })
    await vi.waitFor(() => expect(workbench.current.error).toBe('服务器未接受这次修改'))

    // Another field saving does not speak for the refused one.
    act(() => { workbench.current.autoSave(item('task-1:title:0', 'b')) })
    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(2))
    expect(workbench.current.error).toBe('服务器未接受这次修改')

    act(() => { workbench.current.autoSave(item('task-1:plannedStart:1', 'c')) })
    await vi.waitFor(() => expect(executeCommandMock).toHaveBeenCalledTimes(3))
    expect(workbench.current.error).toBeNull()
  })

  it('undoes the server\'s top step after a reload', async () => {
    getUndoStateMock.mockResolvedValue({
      undo: { changeSetId: 'change-set-9', reason: '编辑任务', operationCount: 1, operationTypes: ['task.update'] },
      redo: null,
    })
    executeCommandMock.mockResolvedValue(response({
      changeSetId: 'change-set-10',
      undoState: {
        undo: null,
        redo: { changeSetId: 'change-set-10', reason: '', operationCount: 1, operationTypes: ['changeset.undo'] },
      },
    }))
    const workbench = await mount()
    await vi.waitFor(() => expect(workbench.current.lastUndoable?.changeSetId).toBe('change-set-9'))

    await act(async () => { await workbench.current.undoLast() })

    expect(executeCommandMock.mock.calls.at(-1)?.[0].operations).toEqual([
      { type: 'changeset.undo', changeSetId: 'change-set-9', fromStack: 'undo' },
    ])
    expect(workbench.current.lastUndoable).toBeNull()
    expect(workbench.current.redoTarget).toBe('change-set-10')
  })

  it('reports a stale stack undo instead of undoing something else', async () => {
    getUndoStateMock.mockResolvedValue({
      undo: { changeSetId: 'change-set-9', reason: '编辑任务', operationCount: 1, operationTypes: ['task.update'] },
      redo: null,
    })
    executeCommandMock.mockRejectedValue(new ApiError('撤销记录已变化，请再按一次', 409))
    const workbench = await mount()
    await vi.waitFor(() => expect(workbench.current.lastUndoable).not.toBeNull())

    await act(async () => { await workbench.current.undoLast() })

    expect(workbench.current.undoStatus).toEqual({ kind: 'error', message: '撤销记录已变化，请再按一次' })
    expect(getUndoStateMock).toHaveBeenCalledTimes(2)
  })

  it('keeps explicit commands behind the queue', async () => {
    let release!: (value: CommandResponse) => void
    executeCommandMock
      .mockImplementationOnce(() => new Promise<CommandResponse>((resolve) => { release = resolve }))
      .mockResolvedValue(response())
    const workbench = await mount()

    act(() => { workbench.current.autoSave(item('a', '1')) })
    let submitted!: Promise<boolean>
    act(() => {
      submitted = workbench.current.submitCommand(
        [{ type: 'task.update', taskId: 'task-1', patch: { title: '显式' } }],
        '编辑任务',
      )
    })
    expect(executeCommandMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      release(response())
      await submitted
    })
    expect(executeCommandMock).toHaveBeenCalledTimes(2)
  })
})
