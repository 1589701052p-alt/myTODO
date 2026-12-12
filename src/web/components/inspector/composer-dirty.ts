import { createContext, useContext, useEffect } from 'react'

/** Every inline form reports its own draft so the card's one-confirm broker sees the union. */
export type DirtyReporter = (id: string, dirty: boolean) => void

export const ComposerContext = createContext<DirtyReporter>(() => {})

export function useComposerDirty(id: string, dirty: boolean): void {
  const report = useContext(ComposerContext)
  useEffect(() => {
    report(id, dirty)
    return () => report(id, false)
  }, [id, dirty, report])
}
