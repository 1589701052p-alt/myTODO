import { useCallback, useEffect, useRef } from 'react'
import type { Operation } from '../../../shared/commands'
import type { AutoSaveItem, AutoSaveStatus } from '../../auto-save-queue'

/**
 * Step numbers are unique per mounted editor and per page load. The server merges
 * same-key steps for five minutes, so a number a later editor reused (after a
 * remount or a reload) would fold a new burst into an older undo step.
 */
let nextSession = Math.floor(Math.random() * 0x1_0000_0000)

export interface FieldAutoSave {
  /** One edit: queued at once under the current step's key. */
  change: (operations: Operation[], reason: string, options?: { retryable?: boolean }) => void
  /** Ends the current step: the next change starts a new undo step. */
  commit: () => void
  status: 'idle' | AutoSaveStatus
}

/**
 * Auto-save for one field. Every change is queued immediately; changes share
 * one coalesce key (one undo step) until the field is committed or left idle.
 */
export function useFieldAutoSave(
  coalesceKey: string,
  autoSave: (item: AutoSaveItem) => void,
  autoSaveStatus: Readonly<Record<string, AutoSaveStatus>>,
  idleMs = 3000,
): FieldAutoSave {
  // A ref, not state: the next change must see a rotation made in the same tick.
  const sessionRef = useRef(-1)
  if (sessionRef.current < 0) sessionRef.current = nextSession++
  const timerRef = useRef<number | null>(null)
  // The callbacks stay stable while the props they read stay fresh.
  const latest = useRef({ autoSave, coalesceKey, idleMs })
  latest.current = { autoSave, coalesceKey, idleMs }

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
  }, [])

  const change = useCallback((operations: Operation[], reason: string, options?: { retryable?: boolean }) => {
    clearTimer()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      sessionRef.current = nextSession++
    }, latest.current.idleMs)
    latest.current.autoSave({
      coalesceKey: `${latest.current.coalesceKey}:${sessionRef.current}`,
      operations,
      reason,
      retryable: options?.retryable ?? true,
    })
  }, [clearTimer])

  const commit = useCallback(() => {
    clearTimer()
    sessionRef.current = nextSession++
  }, [clearTimer])

  useEffect(() => clearTimer, [clearTimer])

  const own = autoSaveStatus[`${coalesceKey}:${sessionRef.current}`]
  // An earlier step of this field keeps failing after the idle window rotated the key.
  const earlierFailed = own === undefined && Object.keys(autoSaveStatus).some((key) =>
    key.startsWith(`${coalesceKey}:`) && autoSaveStatus[key] === 'failed')

  return {
    change,
    commit,
    status: own ?? (earlierFailed ? 'failed' : 'idle'),
  }
}

/**
 * The element under the pointer between a press inside the page and its
 * release (null otherwise), so a blur can tell leaving a field from the window
 * losing focus.
 */
export function usePagePointerDown(): { current: Element | null } {
  const pressed = useRef<Element | null>(null)
  useEffect(() => {
    const press = (event: Event) => {
      pressed.current = event.target instanceof Element ? event.target : null
    }
    const release = () => { pressed.current = null }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('blur', release)
    }
  }, [])
  return pressed
}
