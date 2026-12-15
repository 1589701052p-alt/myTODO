import type { Task, WorkspaceSnapshot } from '../../shared/model'
import type { Workbench } from '../useWorkbench'

export interface ArchivePanelProps {
  snapshot: WorkspaceSnapshot
  submitCommand: Workbench['submitCommand']
  submitting?: boolean
}

const GROUPS = [
  { lifecycle: 'archived', label: '已归档' },
  { lifecycle: 'discarded', label: '已废弃' },
] as const

function formatTimestamp(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

/** Most recently closed first; ids keep tied timestamps deterministic. */
function byRecency(left: Task, right: Task): number {
  if (left.updatedAt !== right.updatedAt) return left.updatedAt < right.updatedAt ? 1 : -1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

/**
 * The dedicated place for archived and discarded tasks. They never appear in
 * the list, the dependency graph or the Gantt view, so this view ignores the
 * search and filters entirely and always shows both groups.
 */
export function ArchivePanel({ snapshot, submitCommand, submitting = false }: ArchivePanelProps) {
  return (
    <section className="archive-panel" aria-label="归档内容">
      <p className="archive-panel-hint">
        已归档和已废弃的任务不会出现在清单、依赖图和甘特图里，在这里恢复。
      </p>
      {GROUPS.map(({ lifecycle, label }) => {
        const tasks = snapshot.tasks
          .filter((task) => task.lifecycle === lifecycle)
          .sort(byRecency)
        return (
          <section key={lifecycle} className="archive-group" aria-label={label}>
            <h3>{label}（{tasks.length}）</h3>
            {tasks.length === 0 ? (
              <p className="archive-empty">暂无</p>
            ) : (
              <ul className="archive-list">
                {tasks.map((task) => (
                  <li key={task.id} className="archive-row" data-archive-task-id={task.id}>
                    <span className="archive-row-title">{task.title || '未命名任务'}</span>
                    <time dateTime={task.updatedAt}>{formatTimestamp(task.updatedAt)}</time>
                    <button
                      type="button"
                      className="secondary-button"
                      aria-label={`恢复：${task.title || '未命名任务'}`}
                      disabled={submitting}
                      onClick={() => { void submitCommand([{ type: 'task.restore', taskId: task.id }], '恢复任务') }}
                    >
                      恢复
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </section>
  )
}
