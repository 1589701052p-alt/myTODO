import type { ProgressEntry, Task } from '../../../shared/model'
import { formatShortDateTime } from '../../../shared/date-display'
import { formatTaskStage } from '../../view-models/task-display'

const kindLabels: Record<ProgressEntry['kind'], string> = {
  'human-report': '人工汇报',
  'ai-note': 'AI 记录',
  'external-evidence': '外部进展',
  system: '系统自动',
}

export interface InspectorActivityProps {
  task: Task
  entries: ProgressEntry[]
  onShowHistory: () => void
}

export function InspectorActivity({ task, entries, onShowHistory }: InspectorActivityProps) {
  const ordered = [...entries].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))

  return (
    <section className="inspector-section inspector-activity" aria-labelledby="inspector-activity-heading">
      <div className="inspector-section-heading">
        <h3 id="inspector-activity-heading">实际任务活动</h3>
        <button type="button" className="secondary-button" onClick={onShowHistory}>查看完整修改历史</button>
      </div>
      {ordered.length === 0 ? (
        <><p>暂无任务活动</p><p className="inspector-muted">进展、阶段与验收记录将显示在这里。</p></>
      ) : (
        <ol className="inspector-activity-list">
          {ordered.map((entry) => (
            <li key={entry.id}>
              <strong>{kindLabels[entry.kind]}</strong>
              <p>{entry.summary}</p>
              {entry.observedStageId && <span>观察阶段：{formatTaskStage({ ...task, stageId: entry.observedStageId })}</span>}
              {entry.externalRef && <span>来源：{entry.externalRef.label || '未注明来源'}</span>}
              <time dateTime={entry.observedAt}>观察时间：{formatShortDateTime(entry.observedAt)}</time>
              <time dateTime={entry.createdAt}>记录时间：{formatShortDateTime(entry.createdAt)}</time>
              {entry.conflict && <span className="inspector-conflict">进展记录存在冲突，需人工核对</span>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
