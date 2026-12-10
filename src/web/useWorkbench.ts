import { useCallback, useEffect, useRef, useState } from 'react'
import type { Operation } from '../shared/commands'
import type { WorkspaceSnapshot } from '../shared/model'
import {
  ApiError,
  RevisionConflictError,
  UNDO_CONFLICT_MESSAGE,
  executeCommand,
  getSnapshot,
} from './api'

export const REVISION_CONFLICT_MESSAGE = '数据已被其他窗口更新，请重试'

export type WorkbenchErrorKind = 'read' | 'command'

export interface WorkbenchSubmitOptions {
  throwOnError?: boolean
  /** Undo reports its own honest notice instead of the generic 保存失败 banner. */
  suppressError?: boolean
  /** Re-undoing the last undo's changeset (Ctrl+Y): adopts it as the new undo target. */
  redo?: boolean
}

/** The most recent successful user command of THIS session; never an undo command. */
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
  refresh: () => Promise<void>
  submitCommand: (operations: Operation[], reason?: string, options?: WorkbenchSubmitOptions) => Promise<boolean>
  undoLast: () => Promise<boolean>
  redoLast: () => Promise<boolean>
  clearUndoStatus: () => void
}

export const UNDO_NOTICE = '已撤销 · 重做 (Ctrl+Y)'
export const REDO_NOTICE = '已重做'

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

function undoLabel(operations: Operation[], reason?: string): string {
  const label = reason?.trim()
  if (label) return label
  return OPERATION_LABELS[operations[0]?.type ?? ''] ?? '上一步变更'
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
  const [lastUndoable, setLastUndoable] = useState<UndoTarget | null>(null)
  const [redoTarget, setRedoTarget] = useState<string | null>(null)
  const [undoStatus, setUndoStatus] = useState<UndoStatus | null>(null)

  const mountedRef = useRef(false)
  const lastUndoableRef = useRef<UndoTarget | null>(null)
  const redoTargetRef = useRef<string | null>(null)
  const snapshotRef = useRef<WorkspaceSnapshot | null>(null)
  const readSequenceRef = useRef(0)
  const errorKindRef = useRef<WorkbenchErrorKind | null>(null)
  const errorGenerationRef = useRef(0)
  const submittingRef = useRef(false)

  const showError = useCallback((kind: WorkbenchErrorKind, message: string) => {
    if (!mountedRef.current) return
    errorKindRef.current = kind
    errorGenerationRef.current += 1
    setErrorKind(kind)
    setError(message)
  }, [])

  const clearError = useCallback(() => {
    if (!mountedRef.current) return
    errorKindRef.current = null
    setErrorKind(null)
    setError(null)
  }, [])

  const acceptTarget = useCallback((target: UndoTarget | null) => {
    lastUndoableRef.current = target
    if (mountedRef.current) setLastUndoable(target)
  }, [])

  const acceptRedoTarget = useCallback((target: string | null) => {
    redoTargetRef.current = target
    if (mountedRef.current) setRedoTarget(target)
  }, [])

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
    if (!snapshotRef.current) setLoading(true)

    try {
      const next = await getSnapshot()
      if (!mountedRef.current || sequence !== readSequenceRef.current) return
      acceptSnapshot(next)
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
  }, [acceptSnapshot, clearError, showError])

  const refresh = useCallback(() => refreshSnapshot(false), [refreshSnapshot])

  useEffect(() => {
    mountedRef.current = true
    void refreshSnapshot(true)

    const refreshInBackground = () => { void refreshSnapshot(true) }
    const interval = window.setInterval(refreshInBackground, 3_000)
    window.addEventListener('focus', refreshInBackground)

    return () => {
      mountedRef.current = false
      readSequenceRef.current += 1
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshInBackground)
    }
  }, [refreshSnapshot])

  // Success notices clear themselves after ~10s (same window as the card strip).
  // Error notices stay until acknowledged or the next successful command.
  useEffect(() => {
    if (undoStatus?.kind !== 'success') return
    const timer = window.setTimeout(() => {
      if (mountedRef.current) setUndoStatus(null)
    }, 10_000)
    return () => window.clearTimeout(timer)
  }, [undoStatus])

  const submitCommand = useCallback(async (
    operations: Operation[],
    reason?: string,
    options: WorkbenchSubmitOptions = {},
  ): Promise<boolean> => {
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
      await refreshSnapshot(true)
      // Slot flow: normal command → new undoTarget; ANY undo → only a redoTarget;
      // redo → the redo's changeset becomes the undoTarget (Z↔Y alternation).
      // The undo changeset is never adopted by the "normal command" rule.
      if (isRedo) {
        acceptTarget({
          changeSetId: response.result.changeSetId,
          label: undoLabel(operations, reason),
          operationCount: 1,
        })
        acceptRedoTarget(null)
      } else if (isUndo) {
        acceptTarget(null)
        acceptRedoTarget(response.result.changeSetId)
      } else {
        acceptTarget({
          changeSetId: response.result.changeSetId,
          label: undoLabel(operations, reason),
          operationCount: operations.length,
          operationLabels: distinctOperationLabels(operations),
        })
        acceptRedoTarget(null)
      }
      // Any successful command clears an older notice (including undo errors).
      // Redo and history per-operation undo replace it with their own success line.
      if (mountedRef.current) {
        if (isRedo) setUndoStatus({ kind: 'success', message: REDO_NOTICE })
        else if (isPerOperationUndo) setUndoStatus({ kind: 'success', message: UNDO_NOTICE })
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
        message = honestConflict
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
  }, [acceptSnapshot, acceptTarget, acceptRedoTarget, clearError, refreshSnapshot, showError])

  const undoLast = useCallback(async (): Promise<boolean> => {
    const target = lastUndoableRef.current
    if (!target || submittingRef.current) return false
    try {
      // SOLE operation, same command shape as 修改历史's per-entry undo.
      const undone = await submitCommand(
        [{ type: 'changeset.undo', changeSetId: target.changeSetId }],
        undefined,
        { throwOnError: true, suppressError: true },
      )
      // Only the SESSION's last-change undo earns this wording; 修改历史's
      // per-entry undo adds no status line at all.
      if (undone && mountedRef.current) {
        setUndoStatus({ kind: 'success', message: UNDO_NOTICE })
      }
      return undone
    } catch (undoError) {
      // Conflicts are never silent: keep the target, show the generic conflict notice.
      if (mountedRef.current) {
        setUndoStatus({ kind: 'error', message: `无法撤销：${messageFor(undoError, '请检查当前数据后重试')}` })
      }
      return false
    }
  }, [submitCommand])

  const redoLast = useCallback(async (): Promise<boolean> => {
    const target = redoTargetRef.current
    if (!target || submittingRef.current) return false
    try {
      // SOLE operation: redo is a whole changeset.undo of the last undo's record.
      return await submitCommand(
        [{ type: 'changeset.undo', changeSetId: target }],
        undefined,
        { throwOnError: true, suppressError: true, redo: true },
      )
    } catch (redoError) {
      // Keep the redo target for a retry; surface the server's diagnosis honestly.
      if (mountedRef.current) {
        setUndoStatus({ kind: 'error', message: `无法重做：${messageFor(redoError, '请检查当前数据后重试')}` })
      }
      return false
    }
  }, [submitCommand])

  const clearUndoStatus = useCallback(() => {
    if (mountedRef.current) setUndoStatus(null)
  }, [])

  return {
    snapshot, loading, submitting, error, errorKind,
    lastUndoable, redoTarget, undoStatus, refresh,
    submitCommand, undoLast, redoLast, clearUndoStatus,
  }
}
