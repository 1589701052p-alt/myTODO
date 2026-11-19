import { useCallback, useRef, useState } from 'react'
import type { Operation } from '../../../shared/commands'

export function useInspectorSubmission(
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>,
  submitting: boolean,
) {
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const submittingRef = useRef(submitting)
  submittingRef.current = submitting

  const submit = useCallback(async (operations: Operation[], reason: string): Promise<boolean> => {
    if (pendingRef.current || submittingRef.current) return false
    pendingRef.current = true
    setPending(true)
    try {
      return await submitCommand(operations, reason)
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }, [submitCommand])

  return { pending, submit }
}
