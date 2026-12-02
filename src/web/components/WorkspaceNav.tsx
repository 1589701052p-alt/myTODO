import { useWorkspace } from '../workspace/WorkspaceContext'
import type { WorkspaceView } from '../workspace/types'

export const WORKSPACE_NAV_ITEMS: ReadonlyArray<{ id: WorkspaceView; label: string }> = [
  { id: 'execution', label: '执行清单' },
  { id: 'board', label: '看板' },
  { id: 'map', label: '任务地图' },
  { id: 'gantt', label: '甘特图' },
  { id: 'history', label: '修改历史' },
  { id: 'workspace', label: '任务工作台' },
]

export function WorkspaceNav({ onBeforeViewChange }: { onBeforeViewChange?: () => void } = {}) {
  const { state, setView } = useWorkspace()
  return (
    <nav className="app-nav" aria-label="主导航">
      {WORKSPACE_NAV_ITEMS.map((view) => (
        <button
          key={view.id}
          type="button"
          className={view.id === state.view ? 'nav-button active' : 'nav-button'}
          aria-current={view.id === state.view ? 'page' : undefined}
          onClick={() => {
            onBeforeViewChange?.()
            setView(view.id)
          }}
        >
          {view.label}
        </button>
      ))}
    </nav>
  )
}
