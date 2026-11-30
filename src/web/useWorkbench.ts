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
}

export interface Workbench {
  snapshot: WorkspaceSnapshot | null
  loading: boolean
  submitting: boolean
  error: string | null
  errorKind: WorkbenchErrorKind | null
  refresh: () => Promise<void>
  submitCommand: (operations: Operation[], reason?: string, options?: WorkbenchSubmitOptions) => Promise<boolean>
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

  const mountedRef = useRef(false)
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
      return true
    } catch (commandError) {
      let message: string
      if (commandError instanceof RevisionConflictError) {
        message = REVISION_CONFLICT_MESSAGE
        showError('command', message)
        await refreshSnapshot(true)
      } else if (commandError instanceof ApiError && commandError.status === 409) {
        message = UNDO_CONFLICT_MESSAGE
        showError('command', message)
      } else {
        message = messageFor(commandError, '命令提交失败，请稍后重试')
        showError('command', message)
      }
      if (options.throwOnError) throw new Error(message)
      return false
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }, [acceptSnapshot, clearError, refreshSnapshot, showError])

  return { snapshot, loading, submitting, error, errorKind, refresh, submitCommand }
}
