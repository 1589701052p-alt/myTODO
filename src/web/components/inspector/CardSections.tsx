import { useEffect, useId, useState, type ReactNode } from 'react'
import type { Operation } from '../../../shared/commands'
import { getAvailability } from '../../../shared/availability'
import type { ProgressEntry, Task, WorkspaceSnapshot } from '../../../shared/model'
import type { ProgressSummary } from '../../../shared/progress-summary'
import { formatAvailabilityReasons } from '../../view-models/task-display'
import { orderedSteps } from '../../view-models/next-action'
import { GoalChildren } from './GoalChildren'
import { InspectorActivity } from './InspectorActivity'
import { InspectorProgress } from './InspectorProgress'

export interface CardSectionsProps {
  task: Task
  snapshot: WorkspaceSnapshot
  summary: ProgressSummary
  entries: ProgressEntry[]
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  onSelectTask: (taskId: string) => void
  onShowHistory: () => void
}

function WaitingFacts({ snapshot, task, headingId }: { snapshot: WorkspaceSnapshot; task: Task; headingId: string }) {
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const waiting = task.waitingFor
  return (
    <section className="inspector-section card-waiting-facts" aria-labelledby={headingId}>
      <h3 id={headingId}>等待与阻塞事实</h3>
      {getAvailability(snapshot, task.id).status === 'blocked' && (
        <p>当前状态：被未完成的前置任务阻塞</p>
      )}
      {reasons.length > 0
        ? reasons.map((reason) => <p key={reason}>原因：{reason}</p>)
        : <p>暂无等待或阻塞原因</p>}
      {waiting && (
        <p>
          等待对象：{waiting.person} · 开始于 {waiting.since} · 下次跟进：{waiting.nextFollowUp ?? '未设置'}
          {waiting.note ? ` · ${waiting.note}` : ''}
        </p>
      )}
      {task.blockedPeople.length > 0 && <p>受阻的人或工作：{task.blockedPeople.join('、')}</p>}
    </section>
  )
}

export function CardSections({
  task,
  snapshot,
  summary,
  entries,
  submitCommand,
  submitting,
  onSelectTask,
  onShowHistory,
}: CardSectionsProps) {
  const baseId = useId().replace(/:/g, '')
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => setOpenSections(new Set()), [task.id])

  const steps = orderedSteps(snapshot, task.id)
  const criteriaSatisfied = task.criteria.filter((criterion) => criterion.satisfied).length
  const checklistDone = task.checklist.filter((item) => item.done).length
  const reasons = formatAvailabilityReasons(snapshot, task.id)
  const progressBadge = task.criteria.length > 0
    ? `${criteriaSatisfied}/${task.criteria.length} 条件`
    : task.checklist.length > 0
      ? `${checklistDone}/${task.checklist.length} 清单`
      : '暂无记录'
  const waitingBadge = task.waitingFor
    ? `等待 ${task.waitingFor.person}`
    : reasons.length > 0 ? `阻塞 ${reasons.length}` : '无'
  const sections: Array<{
    id: string
    name: string
    badge: string
    content: ReactNode
  }> = [
    {
      id: 'progress',
      name: '进展与验收',
      badge: progressBadge,
      content: <InspectorProgress task={task} summary={summary} />,
    },
    {
      id: 'waiting',
      name: '等待与阻塞',
      badge: waitingBadge,
      content: <WaitingFacts snapshot={snapshot} task={task} headingId={`${baseId}-waiting-heading`} />,
    },
    {
      id: 'steps',
      name: '步骤（目标）',
      badge: `${steps.filter((step) => step.lifecycle === 'done').length}/${steps.length} 完成`,
      content: (
        <GoalChildren
          task={task}
          snapshot={snapshot}
          submitCommand={submitCommand}
          submitting={submitting}
          onSelectTask={onSelectTask}
        />
      ),
    },
    {
      id: 'activity',
      name: '修改历史',
      badge: entries.length > 0 ? `${Math.min(entries.length, 3)} 条记录` : '暂无记录',
      content: <InspectorActivity task={task} entries={entries} onShowHistory={onShowHistory} />,
    },
  ].filter((section) => section.id !== 'steps' || steps.length > 0)

  const toggle = (id: string) => {
    setOpenSections((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="task-card-sections">
      {sections.map((section) => {
        const isOpen = openSections.has(section.id)
        const bodyId = `${baseId}-${section.id}-body`
        return (
          <section className="task-card-section" key={section.id}>
            <button
              type="button"
              className="task-card-section-head"
              aria-expanded={isOpen}
              aria-controls={bodyId}
              onClick={() => toggle(section.id)}
            >
              <span className="task-card-section-caret" aria-hidden="true">▶</span>
              <span className="task-card-section-name">{section.name}</span>
              <span className="task-card-section-badge">{section.badge}</span>
            </button>
            <div id={bodyId} className="task-card-section-body" hidden={!isOpen}>
              {section.content}
            </div>
          </section>
        )
      })}
    </div>
  )
}
