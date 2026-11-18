import { useState, type ChangeEvent } from 'react'
import { buildAgenda, type AgendaItem } from '../../shared/agenda'
import type { WorkspaceSnapshot } from '../../shared/model'

export interface AgendaViewProps {
  snapshot: WorkspaceSnapshot
  onEditTask?: (taskId: string) => void
}

const WIP_LIMIT_STORAGE_KEY = 'local-workbench.agenda.wip-limit'
const DEFAULT_WIP_LIMIT = 3

function validWipLimit(value: number): boolean {
  return Number.isInteger(value) && value >= 1
}

function readWipLimit(): number {
  try {
    const stored = window.localStorage.getItem(WIP_LIMIT_STORAGE_KEY)
    if (stored === null) return DEFAULT_WIP_LIMIT
    const value = Number(stored)
    return validWipLimit(value) ? value : DEFAULT_WIP_LIMIT
  } catch {
    return DEFAULT_WIP_LIMIT
  }
}

function displayTitle(title: string): string {
  return title.trim() || '未命名任务'
}

interface AgendaSectionProps {
  title: string
  regionLabel: string
  items: AgendaItem[]
  onEditTask?: (taskId: string) => void
}

function AgendaSection({ title, regionLabel, items, onEditTask }: AgendaSectionProps) {
  return (
    <section className="agenda-section" aria-label={regionLabel}>
      <h3>{title}（{items.length}）</h3>
      {items.length === 0 ? <p className="agenda-empty">暂无任务</p> : (
        <div className="agenda-list">
          {items.map(({ task, reasons }) => {
            const title = displayTitle(task.title)
            return (
              <article className="agenda-card" key={task.id} data-task-id={task.id} aria-label={`执行项：${title}`}>
                <div className="task-card-heading">
                  <h4>{title}</h4>
                  {onEditTask && (
                    <button
                      type="button"
                      className="secondary-button"
                      aria-label={`编辑任务：${title}`}
                      onClick={() => onEditTask(task.id)}
                    >
                      编辑
                    </button>
                  )}
                </div>
                <p>{task.nextAction.trim() ? `下一行动：${task.nextAction}` : '下一行动：尚未填写'}</p>
                {reasons.length > 0 && (
                  <ul className="agenda-reasons" aria-label={`原因：${title}`}>
                    {reasons.map((reason) => <li key={reason}>{reason}</li>)}
                  </ul>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

export function AgendaView({ snapshot, onEditTask }: AgendaViewProps) {
  const [wipLimit, setWipLimit] = useState(readWipLimit)
  const agenda = buildAgenda(snapshot)

  const changeWipLimit = (event: ChangeEvent<HTMLInputElement>) => {
    const nextLimit = event.currentTarget.valueAsNumber
    if (!validWipLimit(nextLimit)) return
    setWipLimit(nextLimit)
    try {
      window.localStorage.setItem(WIP_LIMIT_STORAGE_KEY, String(nextLimit))
    } catch {
      // The preference still applies for this view when browser storage is unavailable.
    }
  }

  return (
    <section className="view-panel agenda-view" aria-label="执行清单内容">
      <p className="view-description">按优先级、硬截止和依赖解锁影响排列具体行动；等待与受阻工作单独列出。</p>
      <div className="agenda-controls">
        <label>
          <span>WIP 上限</span>
          <input
            type="number"
            min="1"
            step="1"
            value={wipLimit}
            onChange={changeWipLimit}
            aria-label="WIP 上限"
          />
        </label>
        <p>这是显示偏好，不会改变任务顺序或阻止工作。</p>
      </div>
      {agenda.ready.length > wipLimit && (
        <p className="wip-warning" role="alert">
          当前可推进工作为 {agenda.ready.length} 项，超过 WIP 上限 {wipLimit} 项；请留意过度并行，清单不会自动隐藏或重排任务。
        </p>
      )}
      <div className="agenda-sections">
        <AgendaSection title="可推进" regionLabel="可推进工作" items={agenda.ready} onEditTask={onEditTask} />
        <AgendaSection title="等待中" regionLabel="等待中的工作" items={agenda.waiting} onEditTask={onEditTask} />
        <AgendaSection title="已阻塞" regionLabel="受阻工作" items={agenda.blocked} onEditTask={onEditTask} />
      </div>
    </section>
  )
}
