import type { Task } from '../../../shared/model'
import type { ProgressSummary } from '../../../shared/progress-summary'
import { formatShortDateTime } from '../../../shared/date-display'
import { formatEvidenceAge, formatLatestEvidence } from '../../view-models/task-display'

export interface InspectorProgressProps {
  task: Task
  summary: ProgressSummary
}

export function InspectorProgress({ task, summary }: InspectorProgressProps) {
  const latestEvidence = summary.latestEvidence
  const checklistDone = task.checklist.filter((item) => item.done).length
  const criteriaSatisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const requiredTotal = task.criteria.filter((criterion) => criterion.required).length
  const requiredSatisfied = task.criteria.filter((criterion) => criterion.required && criterion.satisfied).length

  return (
    <section className="inspector-section inspector-progress" aria-labelledby="inspector-progress-heading">
      <h3 id="inspector-progress-heading">真实进展与验收</h3>
      <div className="inspector-latest-evidence">
        <h4>最近进展记录</h4>
        {latestEvidence ? (
          <>
            <p>{formatLatestEvidence(latestEvidence, new Date())}</p>
            <p>进展说明：{latestEvidence.summary}</p>
            <p>来源：{latestEvidence.externalRef?.label || '未注明来源'}</p>
            <p>观察时间：{formatShortDateTime(latestEvidence.observedAt)}（{formatEvidenceAge(latestEvidence.observedAt, new Date())}）</p>
            {latestEvidence.conflict && <p className="inspector-conflict">进展记录存在冲突，需人工核对</p>}
          </>
        ) : <p>暂无进展记录</p>}
      </div>
      {task.checklist.length > 0 && (
        <p className="inspector-progress-line">执行清单：{checklistDone}/{task.checklist.length} 已完成</p>
      )}
      {task.criteria.length > 0 && (
        <p className="inspector-progress-line">
          完成条件：{criteriaSatisfied}/{task.criteria.length} 已满足
          {requiredTotal > 0 && `（必需 ${requiredSatisfied}/${requiredTotal}）`}
        </p>
      )}
      <p className="inspector-permission-note">
        完成只能由本地所有者确认；AI 自动推进中间阶段：{task.allowAiStageAdvance ? '已允许' : '未允许'}。
      </p>
    </section>
  )
}