import type { WorkspaceSnapshot } from '../../shared/model'
import { formatTaskReference } from '../view-models/task-display'
import { useWorkspace } from '../workspace/WorkspaceContext'

export interface CompareTrayProps {
  snapshot: WorkspaceSnapshot
}

export function CompareTray({ snapshot }: CompareTrayProps) {
  const { state, setCompareSet } = useWorkspace()
  if (state.compareSet.length === 0) return null

  const count = state.compareSet.length
  return (
    <aside className="compare-tray" aria-label="比较选择">
      <strong>已选 {count} 项</strong>
      <span>{count === 1 ? '再选 1 项即可比较。' : count === 4 ? '已达 4 项上限。' : '可继续选择，最多 4 项。'}</span>
      <ul aria-label="待比较任务">
        {state.compareSet.map((taskId) => <li key={taskId}>{formatTaskReference(snapshot, taskId)}</li>)}
      </ul>
      <button type="button" className="secondary-button" onClick={() => setCompareSet([])}>清除比较选择</button>
    </aside>
  )
}
