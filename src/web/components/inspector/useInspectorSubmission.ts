import { useCallback, useEffect, useRef, useState } from 'react'
import type { Operation } from '../../../shared/commands'

export function useInspectorSubmission(
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>,
  submitting: boolean,
) {
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const mountedRef = useRef(false)
  const submittingRef = useRef(submitting)
  submittingRef.current = submitting

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const submit = useCallback(async (operations: Operation[], reason: string): Promise<boolean> => {
    if (pendingRef.current || submittingRef.current) return false
    pendingRef.current = true
    setPending(true)
    try {
      const saved = await submitCommand(operations, reason)
      if (!mountedRef.current) return false
      return saved
    } finally {
      pendingRef.current = false
      if (mountedRef.current) setPending(false)
    }
  }, [submitCommand])

  return { pending, submit }
}
