import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import type { WorkspaceSnapshot } from '../../shared/model'
import { relatedTaskIds } from '../view-models/relation-candidates'

export interface RelationPick {
  /** The task whose add-relation form is open, or null. */
  pickingTaskId: string | null
  /** Tasks a pick must ignore: the source itself and the tasks already related to it. */
  ineligibleIds: ReadonlySet<string>
  start: (taskId: string) => void
  stop: (taskId: string) => void
  /** The latest task picked in the graph, with a number that never repeats. */
  picked: { taskId: string; otherId: string; nonce: number } | null
  pick: (taskId: string, otherId: string) => void
}

const NO_PICK: RelationPick = {
  pickingTaskId: null,
  ineligibleIds: new Set<string>(),
  start: () => {},
  stop: () => {},
  picked: null,
  pick: () => {},
}

const RelationPickContext = createContext<RelationPick>(NO_PICK)

/**
 * Connects the card's add-relation form with the dependency graph: while the
 * form is open for a task, clicking a task in the graph picks it for that form.
 */
export function RelationPickProvider({ snapshot, children }: { snapshot: WorkspaceSnapshot | null; children: ReactNode }) {
  const [pickingTaskId, setPickingTaskId] = useState<string | null>(null)
  const [picked, setPicked] = useState<RelationPick['picked']>(null)
  const nonce = useRef(0)

  const start = useCallback((taskId: string) => {
    setPickingTaskId(taskId)
    // A pick belongs to the form that was open when it was made: a form that
    // opens later must never act on it.
    setPicked(null)
  }, [])
  const stop = useCallback((taskId: string) => {
    setPickingTaskId((current) => current === taskId ? null : current)
    setPicked((current) => current?.taskId === taskId ? null : current)
  }, [])
  const pick = useCallback((taskId: string, otherId: string) => {
    nonce.current += 1
    setPicked({ taskId, otherId, nonce: nonce.current })
  }, [])

  const ineligibleIds = useMemo(() => {
    if (!pickingTaskId) return NO_PICK.ineligibleIds
    const ids = snapshot ? relatedTaskIds(snapshot, pickingTaskId) : new Set<string>()
    ids.add(pickingTaskId)
    return ids
  }, [pickingTaskId, snapshot])

  const value = useMemo(() => ({ pickingTaskId, ineligibleIds, start, stop, picked, pick }),
    [ineligibleIds, pick, picked, pickingTaskId, start, stop])

  return <RelationPickContext.Provider value={value}>{children}</RelationPickContext.Provider>
}

/** Without a provider nothing is picked and nothing happens. */
export function useRelationPick(): RelationPick {
  return useContext(RelationPickContext)
}
