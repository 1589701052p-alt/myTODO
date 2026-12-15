import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Task } from '../../../shared/model'
import {
  hideTask,
  resolveGraphHidden,
  unhideTask,
  type GraphHiddenState,
} from '../../view-models/graph-hidden'
import { loadGraphHidden, saveGraphHidden } from './dependency-graph-storage'

export type GraphHiddenKind = 'individual' | 'completed'

export interface GraphHiddenController {
  /** Individually hidden tasks (top-most hidden boxes). */
  explicit: ReadonlySet<string>
  /** Done descendants that sit inside an explicitly hidden box. */
  derived: ReadonlySet<string>
  /** Everything the graph leaves out right now. */
  excluded: ReadonlySet<string>
  hideCompleted: boolean
  /** Individually hidden tasks only; the master switch's nodes are not counted. */
  hiddenCount: number
  /** Why a task is not drawn right now, or null when it is visible. */
  hiddenKind: (taskId: string) => GraphHiddenKind | null
  hide: (taskId: string) => void
  unhide: (taskId: string) => void
  setHideCompleted: (next: boolean) => void
}

/**
 * The dependency graph's own hide state, kept in localStorage. Toggling the
 * master switch never changes the individual records; reopening or deleting a
 * task drops its record.
 */
export function useGraphHidden(tasks: readonly Task[]): GraphHiddenController {
  const [state, setState] = useState<GraphHiddenState>(() => loadGraphHidden())
  const resolved = useMemo(() => resolveGraphHidden(tasks, state), [tasks, state])

  // A reopened or deleted task is no longer hidden: prune its record for good.
  useEffect(() => {
    if (resolved.pruned.hiddenTaskIds.length !== state.hiddenTaskIds.length) {
      setState(resolved.pruned)
    }
  }, [resolved.pruned, state.hiddenTaskIds.length])

  useEffect(() => {
    saveGraphHidden(state)
  }, [state])

  const individuallyHidden = useMemo(
    () => new Set([...resolved.explicit, ...resolved.derived]),
    [resolved.derived, resolved.explicit],
  )

  const hiddenKind = useCallback((taskId: string): GraphHiddenKind | null => {
    if (!resolved.effective.has(taskId)) return null
    return individuallyHidden.has(taskId) ? 'individual' : 'completed'
  }, [individuallyHidden, resolved.effective])

  const hide = useCallback((taskId: string) => {
    setState((current) => hideTask(current, tasks, taskId))
  }, [tasks])

  const unhide = useCallback((taskId: string) => {
    // Acts on why the task is hidden: drop its own record (or its box's), or
    // turn the master switch off when only that hides it.
    if (!resolved.effective.has(taskId)) return
    if (individuallyHidden.has(taskId)) setState((current) => unhideTask(current, tasks, taskId))
    else setState((current) => ({ ...current, hideCompleted: false }))
  }, [individuallyHidden, resolved.effective, tasks])

  const setHideCompleted = useCallback((next: boolean) => {
    setState((current) => ({ ...current, hideCompleted: next }))
  }, [])

  return {
    explicit: resolved.explicit,
    derived: resolved.derived,
    excluded: resolved.effective,
    hideCompleted: state.hideCompleted,
    hiddenCount: resolved.explicit.size,
    hiddenKind,
    hide,
    unhide,
    setHideCompleted,
  }
}
