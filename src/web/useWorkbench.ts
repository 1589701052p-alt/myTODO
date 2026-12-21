import { useCallback, useEffect, useRef, useState } from 'react'
import { STALE_UNDO_MESSAGE } from '../shared/commands'
import type { Operation, UndoState } from '../shared/commands'
import type { WorkspaceSnapshot } from '../shared/model'
import type { CommandResponse } from './api'
import {
  ApiError,
  RevisionConflictError,
  UNDO_CONFLICT_MESSAGE,
  executeCommand,
  getSnapshot,
  getUndoState,
} from './api'
import {
  AUTO_SAVE_REJECTED_MESSAGE,
  createAutoSaveQueue,
  type AutoSaveItem,
  type AutoSaveQueue,
  type AutoSaveResult,
  type AutoSaveStatus,
} from './auto-save-queue'

export { STALE_UNDO_MESSAGE }

export const REVISION_CONFLICT_MESSAGE = '数据已被其他窗口更新，请重试'

export type WorkbenchErrorKind = 'read' | 'command'

export interface WorkbenchSubmitOptions {
  throwOnError?: boolean
  /** Undo reports its own honest notice instead of the generic 保存失败 banner. */
  suppressError?: boolean
  /** Re-undoing the last undo's changeset (Ctrl+Y): adopts it as the new undo target. */
  redo?: boolean
}

/** The step Ctrl+Z would undo right now, as the server's persistent stack has it. */
export interface UndoTarget {
  changeSetId: string
  label: string
  /** Operation count of the originating batch, for the quiet strip suffix. */
  operationCount?: number
  /** Distinct operation labels in first-appearance order, for the strip suffix. */
  operationLabels?: string[]
}

export interface UndoStatus {
  kind: 'success' | 'error'
  message: string
}

export interface Workbench {
  snapshot: WorkspaceSnapshot | null
  loading: boolean
  submitting: boolean
  error: string | null
  errorKind: WorkbenchErrorKind | null
  lastUndoable: UndoTarget | null
  redoTarget: string | null
  undoStatus: UndoStatus | null
  /** Per coalesce key: an edit that is waiting or whose save failed. */
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>
  /** One auto-save has been in flight for more than two seconds. */
  autoSaveSlow: boolean
  refresh: () => Promise<void>
  submitCommand: (operations: Operation[], reason?: string, options?: WorkbenchSubmitOptions) => Promise<boolean>
  autoSave: (item: AutoSaveItem) => void
  flushAutoSave: (options?: { keepalive?: boolean }) => Promise<void>
  undoLast: () => Promise<boolean>
  redoLast: () => Promise<boolean>
  clearUndoStatus: () => void
}

export const UNDO_NOTICE = '已撤销 · 重做 (Ctrl+Y)'
export const REDO_NOTICE = '已重做'
/** A history-page undo drops the redo stack, so its notice promises no Ctrl+Y. */
export const HISTORY_UNDO_NOTICE = '已撤销此操作'

const OPERATION_LABELS: Record<string, string> = {
  'task.create': '创建任务',
  'task.update': '编辑任务',
  'task.stage.change': '推进阶段',
  'task.complete': '完成任务',
  'task.archive': '归档任务',
  'task.discard': '废弃任务',
  'task.restore': '恢复任务',
  'task.reopen': '重开任务',
  'criterion.upsert': '编辑完成标准',
  'criterion.mark': '标记完成标准',
  'checklist.upsert': '编辑检查清单',
  'dependency.add': '添加依赖',
  'dependency.remove': '删除依赖',
  'progress.add': '记录进展',
}

/** 修改历史's per-operation rows reuse the card's existing operation labels. */
const HISTORY_OPERATION_LABELS: Record<string, string> = {
  ...OPERATION_LABELS,
  'task.move': '移动任务',
  'task.delete': '永久删除任务',
  'criterion.remove': '删除完成标准',
  'checklist.remove': '删除检查清单',
  'changeset.undo': '撤销变更',
}

export function operationLabel(operation: Operation): string {
  return HISTORY_OPERATION_LABELS[operation.type] ?? operation.type
}

/** Distinct labels in first-appearance order; the strip lists at most 3. */
export function distinctOperationLabels(operations: Operation[]): string[] {
  return Array.from(new Set(operations.map(operationLabel)))
}

function messageFor(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function useWorkbench(): Workbench {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [errorKind, setErrorKind] = useState<WorkbenchErrorKind | null>(null)
  const [undoState, setUndoState] = useState<UndoState>({ undo: null, redo: null })
  const [undoStatus, setUndoStatus] = useState<UndoStatus | null>(null)
  const [autoSaveStatus, setAutoSaveStatus] = useState<Record<string, AutoSaveStatus>>({})
  const [autoSaveSlow, setAutoSaveSlow] = useState(false)

  const mountedRef = useRef(false)
  const undoStateRef = useRef<UndoState>({ undo: null, redo: null })
  const undoSequenceRef = useRef(0)
  const undoKnownRevisionRef = useRef(-1)
  const slowTimerRef = useRef<number | null>(null)
  const snapshotRef = useRef<WorkspaceSnapshot | null>(null)
  const readSequenceRef = useRef(0)
  const errorKindRef = useRef<WorkbenchErrorKind | null>(null)
  const errorGenerationRef = useRef(0)
  const submittingRef = useRef(false)
  /** The revision the auto-save request in flight was sent against. */
  const autoSaveRevisionRef = useRef(-1)
  /** The field (`taskId:field`) of the last refused auto-save, and the notice text on screen. */
  const refusedFieldRef = useRef<string | null>(null)
  const errorMessageRef = useRef<string | null>(null)

  const showError = useCallback((kind: WorkbenchErrorKind, message: string) => {
    if (!mountedRef.current) return
    errorKindRef.current = kind
    errorMessageRef.current = message
    errorGenerationRef.current += 1
    setErrorKind(kind)
    setError(message)
  }, [])

  const clearError = useCallback(() => {
    if (!mountedRef.current) return
    errorKindRef.current = null
    errorMessageRef.current = null
    setErrorKind(null)
    setError(null)
  }, [])

  const acceptUndoState = useCallback((next: UndoState) => {
    undoSequenceRef.current += 1
    undoStateRef.current = next
    if (mountedRef.current) setUndoState(next)
  }, [])

  const refreshUndoState = useCallback(async () => {
    const sequence = undoSequenceRef.current
    try {
      const next = await getUndoState()
      // A command response that landed meanwhile is newer than this read.
      if (!mountedRef.current || sequence !== undoSequenceRef.current) return
      undoKnownRevisionRef.current = snapshotRef.current?.revision ?? -1
      acceptUndoState(next)
    } catch {
      // The stack tops are a convenience; a failed read keeps the last known ones.
    }
  }, [acceptUndoState])

  const acceptSnapshot = useCallback((next: WorkspaceSnapshot) => {
    if (!mountedRef.current) return
    const current = snapshotRef.current
    if (current && next.revision < current.revision) return
    snapshotRef.current = next
    setSnapshot(next)
  }, [])

  const refreshSnapshot = useCallback(async (preserveCommandError: boolean) => {
    const sequence = ++readSequenceRef.current
    const errorGeneration = errorGenerationRef.current
    const previousRevision = snapshotRef.current?.revision
    if (!snapshotRef.current) setLoading(true)

    try {
      const next = await getSnapshot()
      if (!mountedRef.current || sequence !== readSequenceRef.current) return
      acceptSnapshot(next)
      // Another window moved the workspace on: its stack tops are now ours too.
      if (previousRevision !== undefined && next.revision > undoKnownRevisionRef.current) {
        void refreshUndoState()
      }
      if (errorGeneration !== errorGenerationRef.current) return
      if (!preserveCommandError || errorKindRef.current !== 'command') clearError()
    } catch (readError) {
      if (!mountedRef.current || sequence !== readSequenceRef.current) return
      if (errorGeneration !== errorGenerationRef.current) return
      if (preserveCommandError && errorKindRef.current === 'command') return
      showError('read', messageFor(readError, '无法加载工作台数据，请稍后重试'))
    } finally {
      if (mountedRef.current && sequence === readSequenceRef.current) setLoading(false)
    }
  }, [acceptSnapshot, clearError, refreshUndoState, showError])

  const refresh = useCallback(() => refreshSnapshot(false), [refreshSnapshot])

  useEffect(() => {
    mountedRef.current = true
    void refreshSnapshot(true)
    void refreshUndoState()

    const refreshInBackground = () => { void refreshSnapshot(true) }
    const interval = window.setInterval(refreshInBackground, 3_000)
    window.addEventListener('focus', refreshInBackground)
    // Nothing typed may be lost because the tab was switched or the page closed.
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') void queueRef.current?.flush()
    }
    const flushOnPageHide = () => { void queueRef.current?.flush({ keepalive: true }) }
    document.addEventListener('visibilitychange', flushWhenHidden)
    window.addEventListener('pagehide', flushOnPageHide)

    return () => {
      mountedRef.current = false
      readSequenceRef.current += 1
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshInBackground)
      document.removeEventListener('visibilitychange', flushWhenHidden)
      window.removeEventListener('pagehide', flushOnPageHide)
      if (slowTimerRef.current !== null) window.clearTimeout(slowTimerRef.current)
    }
  }, [refreshSnapshot, refreshUndoState])

  // Success notices clear themselves after ~10s (same window as the card strip).
  // Error notices stay until acknowledged or the next successful command.
  useEffect(() => {
    if (undoStatus?.kind !== 'success') return
    const timer = window.setTimeout(() => {
      if (mountedRef.current) setUndoStatus(null)
    }, 10_000)
    return () => window.clearTimeout(timer)
  }, [undoStatus])

  /** A last-chance batch can overtake the request in flight: never step back to an older revision. */
  const adoptResponse = useCallback((response: CommandResponse): void => {
    if (response.snapshot.revision < (snapshotRef.current?.revision ?? -1)) return
    acceptSnapshot(response.snapshot)
    undoKnownRevisionRef.current = response.snapshot.revision
    acceptUndoState(response.result.undoState)
  }, [acceptSnapshot, acceptUndoState])

  const sendAutoSave = useCallback(async (
    item: AutoSaveItem,
    sendOptions: { keepalive: boolean },
  ): Promise<AutoSaveResult> => {
    const attempt = async (): Promise<boolean> => {
      const current = snapshotRef.current
      if (!current) return false
      autoSaveRevisionRef.current = current.revision
      const response = await executeCommand({
        expectedRevision: current.revision,
        reason: item.reason,
        coalesceKey: item.coalesceKey,
        operations: item.operations,
      }, { keepalive: sendOptions.keepalive })
      adoptResponse(response)
      return true
    }
    // A refusal (bad input, a task that is gone) would be refused again: retrying only jams the queue.
    const refused = (commandError: unknown): AutoSaveResult =>
      commandError instanceof ApiError && commandError.status >= 400 && commandError.status < 500
        && commandError.status !== 408 && commandError.status !== 429
        ? 'rejected'
        : false
    try {
      return await attempt()
    } catch (commandError) {
      if (!(commandError instanceof RevisionConflictError)) return refused(commandError)
      // The 3 s poll or another window moved the revision on: re-read, send once more.
      await refreshSnapshot(true)
      try {
        return await attempt()
      } catch (retryError) {
        // A second conflict means another window keeps moving: that is transient, never a refusal.
        return retryError instanceof RevisionConflictError ? false : refused(retryError)
      }
    }
  }, [adoptResponse, refreshSnapshot])

  /** The page is being torn down: every waiting edit in one request that outlives the page. */
  const sendAutoSaveBatch = useCallback(async (
    items: AutoSaveItem[],
    batchOptions: { keepalive: boolean; inFlight: boolean },
  ): Promise<boolean> => {
    const current = snapshotRef.current
    if (!current) return false
    const single = items.length === 1
    try {
      const response = await executeCommand({
        // One past the request in flight: a poll may already have shown its revision.
        expectedRevision: batchOptions.inFlight ? autoSaveRevisionRef.current + 1 : current.revision,
        reason: single ? items[0].reason : '编辑任务',
        ...(single ? { coalesceKey: items[0].coalesceKey } : {}),
        operations: items.flatMap((item) => item.operations),
      }, { keepalive: batchOptions.keepalive })
      adoptResponse(response)
      return true
    } catch {
      return false
    }
  }, [adoptResponse])

  const handleAutoSaveStatus = useCallback((key: string, status: AutoSaveStatus | 'saved') => {
    if (status === 'pending') {
      if (slowTimerRef.current === null) {
        slowTimerRef.current = window.setTimeout(() => {
          slowTimerRef.current = null
          if (mountedRef.current) setAutoSaveSlow(true)
        }, 2_000)
      }
    } else {
      if (slowTimerRef.current !== null) {
        window.clearTimeout(slowTimerRef.current)
        slowTimerRef.current = null
      }
      if (mountedRef.current) setAutoSaveSlow(false)
    }
    if (!mountedRef.current) return
    if (status === 'saved' && refusedFieldRef.current !== null && key.startsWith(`${refusedFieldRef.current}:`)) {
      // The refused field has a saved value again: its notice goes with the mark.
      refusedFieldRef.current = null
      if (errorMessageRef.current === AUTO_SAVE_REJECTED_MESSAGE) clearError()
    }
    setAutoSaveStatus((current) => {
      if (status === 'saved') {
        // The field's latest edit is in: an older step's failure no longer describes it.
        const prefix = key.slice(0, key.lastIndexOf(':') + 1)
        const next = Object.fromEntries(Object.entries(current).filter(([other]) =>
          other !== key && !(other.startsWith(prefix) && current[other] === 'failed')))
        return Object.keys(next).length === Object.keys(current).length ? current : next
      }
      if (current[key] === status) return current
      return { ...current, [key]: status }
    })
  }, [clearError])

  const sendRef = useRef(sendAutoSave)
  sendRef.current = sendAutoSave
  const sendBatchRef = useRef(sendAutoSaveBatch)
  sendBatchRef.current = sendAutoSaveBatch
  const queueRef = useRef<AutoSaveQueue | null>(null)
  if (queueRef.current === null) {
    queueRef.current = createAutoSaveQueue({
      send: (item, sendOptions) => sendRef.current(item, sendOptions),
      sendBatch: (items, batchOptions) => sendBatchRef.current(items, batchOptions),
      onStatus: handleAutoSaveStatus,
      onError: (item, message) => {
        // A retrying save is already marked on its field; a refusal is what the user has to know about.
        if (message !== AUTO_SAVE_REJECTED_MESSAGE) return
        refusedFieldRef.current = item.coalesceKey.slice(0, item.coalesceKey.lastIndexOf(':'))
        showError('command', message)
      },
    })
  }

  const submitCommand = useCallback(async (
    operations: Operation[],
    reason?: string,
    options: WorkbenchSubmitOptions = {},
  ): Promise<boolean> => {
    // An explicit command never overtakes an edit that is still waiting to be saved.
    await queueRef.current?.flush()
    const current = snapshotRef.current
    if (!current) {
      showError('command', '数据尚未加载完成，请稍后重试')
      return false
    }
    if (submittingRef.current) return false

    // The NEW paths (per-operation undo, redo) report the server's diagnosis
    // honestly; the pre-existing whole-changeset undo keeps its generic mapping.
    const undoOperation = operations.length === 1 && operations[0].type === 'changeset.undo'
      ? operations[0]
      : null
    const isUndo = undoOperation !== null
    const isPerOperationUndo = undoOperation !== null && typeof undoOperation.operationIndex === 'number'
    const isRedo = options.redo === true && isUndo
    const honestConflict = isPerOperationUndo || isRedo

    submittingRef.current = true
    setSubmitting(true)
    clearError()

    try {
      const response = await executeCommand({
        expectedRevision: current.revision,
        reason,
        operations,
      })
      acceptSnapshot(response.snapshot)
      undoKnownRevisionRef.current = response.snapshot.revision
      acceptUndoState(response.result.undoState)
      await refreshSnapshot(true)
      // Any successful command clears an older notice (including undo errors).
      // Redo and history per-operation undo replace it with their own success line.
      if (mountedRef.current) {
        if (isRedo) setUndoStatus({ kind: 'success', message: REDO_NOTICE })
        else if (isPerOperationUndo) setUndoStatus({ kind: 'success', message: HISTORY_UNDO_NOTICE })
        else setUndoStatus(null)
      }
      return true
    } catch (commandError) {
      let message: string
      if (commandError instanceof RevisionConflictError) {
        // Workspace-level revision conflicts stay localized even on the NEW
        // honest paths; the English store.ts text must never reach the user.
        message = REVISION_CONFLICT_MESSAGE
        if (!options.suppressError) showError('command', message)
        await refreshSnapshot(true)
      } else if (commandError instanceof ApiError && commandError.status === 409) {
        // A stale stack top is not an undo conflict: it says so and is re-read.
        const stale = commandError.message === STALE_UNDO_MESSAGE
        message = stale
          ? STALE_UNDO_MESSAGE
          : honestConflict
            ? messageFor(commandError, UNDO_CONFLICT_MESSAGE)
            : UNDO_CONFLICT_MESSAGE
        if (!options.suppressError) showError('command', message)
      } else {
        message = messageFor(commandError, '命令提交失败，请稍后重试')
        if (!options.suppressError) showError('command', message)
      }
      if (options.throwOnError) throw new Error(message)
      return false
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }, [acceptSnapshot, acceptUndoState, clearError, refreshSnapshot, showError])

  const undoLast = useCallback(async (): Promise<boolean> => {
    // An edit still waiting to be saved is the step the user means: it lands first, then it is picked.
    await queueRef.current?.flush()
    const target = undoStateRef.current.undo
    if (!target || submittingRef.current) return false
    try {
      // SOLE operation: the server's undo stack top, and only while it is the top.
      const undone = await submitCommand(
        [{ type: 'changeset.undo', changeSetId: target.changeSetId, fromStack: 'undo' }],
        undefined,
        { throwOnError: true, suppressError: true },
      )
      if (undone && mountedRef.current) {
        setUndoStatus({ kind: 'success', message: UNDO_NOTICE })
      }
      return undone
    } catch (undoError) {
      // Conflicts are never silent. A stale stack top is re-read, not retried blind.
      if (mountedRef.current) {
        const stale = undoError instanceof Error && undoError.message === STALE_UNDO_MESSAGE
        setUndoStatus({
          kind: 'error',
          message: stale ? STALE_UNDO_MESSAGE : `无法撤销：${messageFor(undoError, '请检查当前数据后重试')}`,
        })
        if (stale) void refreshUndoState()
      }
      return false
    }
  }, [refreshUndoState, submitCommand])

  const redoLast = useCallback(async (): Promise<boolean> => {
    // A waiting edit can push the redo target down: the stack is read after it lands.
    await queueRef.current?.flush()
    const target = undoStateRef.current.redo
    if (!target || submittingRef.current) return false
    try {
      // SOLE operation: redo re-applies the original by undoing its undo record.
      return await submitCommand(
        [{ type: 'changeset.undo', changeSetId: target.changeSetId, fromStack: 'redo' }],
        undefined,
        { throwOnError: true, suppressError: true, redo: true },
      )
    } catch (redoError) {
      // Keep the redo target for a retry; surface the server's diagnosis honestly.
      if (mountedRef.current) {
        const stale = redoError instanceof Error && redoError.message === STALE_UNDO_MESSAGE
        setUndoStatus({
          kind: 'error',
          message: stale ? STALE_UNDO_MESSAGE : `无法重做：${messageFor(redoError, '请检查当前数据后重试')}`,
        })
        if (stale) void refreshUndoState()
      }
      return false
    }
  }, [refreshUndoState, submitCommand])

  const clearUndoStatus = useCallback(() => {
    if (mountedRef.current) setUndoStatus(null)
  }, [])

  const lastUndoable: UndoTarget | null = undoState.undo
    ? {
        changeSetId: undoState.undo.changeSetId,
        label: undoState.undo.reason || '上一步变更',
        operationCount: undoState.undo.operationCount,
        operationLabels: undoState.undo.operationTypes.map((type) => operationLabel({ type } as Operation)),
      }
    : null
  const redoTarget = undoState.redo?.changeSetId ?? null

  return {
    snapshot, loading, submitting, error, errorKind,
    lastUndoable, redoTarget, undoStatus, autoSaveStatus, autoSaveSlow, refresh,
    submitCommand, undoLast, redoLast, clearUndoStatus,
    autoSave: (item: AutoSaveItem) => { queueRef.current?.enqueue(item) },
    flushAutoSave: (options?: { keepalive?: boolean }) => queueRef.current?.flush(options) ?? Promise.resolve(),
  }
}
