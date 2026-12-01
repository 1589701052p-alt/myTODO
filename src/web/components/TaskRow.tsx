import type { KeyboardEvent } from 'react'
import type { AgendaItem } from '../../shared/agenda'
import type { AvailabilityInfo } from '../../shared/availability'
import type { WorkspaceAction } from '../workspace/types'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { FocusToggle } from './FocusToggle'
import { QuickActionButton } from './QuickActionButton'

export interface ExecutionRowData {
  item: AgendaItem
  title: string
  goalLabel: string | null
  stageLabel: string
  nextActionLabel: string
  criteriaLabel: string | null
  impactLabel: string | null
  evidenceLabel: string | null
  evidenceDescription: string
  dueLabel: string | null
  statusLabel: string
  availability: AvailabilityInfo
  availabilityDescription: string
  predecessors: Array<{ id: string; title: string }>
  needsClarification: boolean
  future: boolean
  intervention: boolean
}

export interface TaskRowProps {
  data: ExecutionRowData
  onToggleFocus: (taskId: string, focused: boolean) => void
}

function isEditableTarget(target: EventTarget): boolean {
  if (!(target instanceof Element)) return false
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return target.closest('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]') !== null
}

export function TaskRow({ data, onToggleFocus }: TaskRowProps) {
  const {
    state,
    preferences,
    selectTask,
    toggleCompareTask,
  } = useWorkspace()
  const { task } = data.item
  const focused = preferences.focusTaskIds.includes(task.id)
  const compared = state.compareSet.includes(task.id)
  const detailFacts = [
    task.waitingFor ? `等待 ${task.waitingFor.person}` : null,
    task.waitingFor?.nextFollowUp ? `下次跟进：${task.waitingFor.nextFollowUp}` : null,
    task.blockedPeople.length > 0 ? `阻塞人员：${task.blockedPeople.join('、')}` : null,
    ...data.predecessors.map((predecessor) => `前置任务：${predecessor.title}`),
    data.future && task.plannedStart ? `计划开始：${task.plannedStart}` : null,
  ].filter((fact): fact is string => fact !== null)
  const detailDescription = detailFacts.join('；') || data.availabilityDescription

  const openAction = (action: WorkspaceAction) => {
    selectTask(task.id, { inspector: true, action })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key.toLowerCase() !== 'x' || event.altKey || event.ctrlKey || event.metaKey || isEditableTarget(event.target)) return
    event.preventDefault()
    toggleCompareTask(task.id)
  }

  return (
    <article
      className={`execution-row${focused ? ' is-focused' : ''}${state.selectedTask === task.id ? ' is-selected' : ''}`}
      data-task-id={task.id}
      data-primary-task={task.id}
      aria-label={`执行项：${data.title}`}
      aria-keyshortcuts="x"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="execution-row-toggles" aria-label={`工作现场操作：${data.title}`}>
        <FocusToggle title={data.title} focused={focused} onToggle={() => onToggleFocus(task.id, !focused)} />
        <button
          type="button"
          className="compare-toggle"
          aria-label={`${compared ? '移出' : '加入'}比较：${data.title}`}
          aria-pressed={compared}
          aria-keyshortcuts="x"
          title="加入或移出比较（在行内按 x）"
          onClick={() => toggleCompareTask(task.id)}
        >
          比较
        </button>
      </div>

      <div className="execution-task-cell">
        <h4 title={data.title}>{data.title}</h4>
        <span className="execution-task-context" title={`${data.goalLabel ? `${data.goalLabel}；` : ''}阶段：${data.stageLabel}`}>
          {data.goalLabel && <>{data.goalLabel} · </>}<span className="execution-inline-stage">{data.stageLabel}</span>
        </span>
      </div>
      <div className="execution-stage-cell" data-label="阶段">{data.stageLabel}</div>
      <div className={`execution-next-cell${data.needsClarification ? ' needs-clarification' : ''}`}>
        <span title={data.needsClarification ? '需要澄清：请先补充具体行动' : data.nextActionLabel}>{data.needsClarification ? '需要澄清：请先补充具体行动' : data.nextActionLabel}</span>
        {(data.criteriaLabel || data.impactLabel) && (
          <small title={[data.criteriaLabel, data.impactLabel].filter(Boolean).join('；')}>
            {data.criteriaLabel}
            {data.criteriaLabel && data.impactLabel && <span aria-hidden="true"> · </span>}
            {data.impactLabel && <span className="execution-impact">{data.impactLabel}</span>}
          </small>
        )}
      </div>
      <div className="execution-status-cell" title={detailDescription}>
        <span className={`availability-badge ${data.availability.status}`}>{data.statusLabel}</span>
        <div
          className="execution-status-details"
          role={detailFacts.length > 0 ? 'region' : undefined}
          aria-label={detailFacts.length > 0 ? `状态详情：${data.title}；${detailDescription}` : undefined}
          title={detailFacts.length > 0 ? detailDescription : undefined}
          tabIndex={detailFacts.length > 0 ? 0 : undefined}
        >
          {task.waitingFor && <span>等待 {task.waitingFor.person}</span>}
          {task.waitingFor?.nextFollowUp && <small>下次跟进：{task.waitingFor.nextFollowUp}</small>}
          {task.blockedPeople.length > 0 && <span>阻塞人员：{task.blockedPeople.join('、')}</span>}
          {data.predecessors.map((predecessor) => (
            <button
              type="button"
              className="dependency-link"
              key={predecessor.id}
              aria-label={`前置任务：${predecessor.title}`}
              onClick={() => selectTask(predecessor.id, { inspector: true, action: 'details' })}
            >
              前置任务：{predecessor.title}
            </button>
          ))}
          {data.future && task.plannedStart && <small>计划开始：{task.plannedStart}</small>}
        </div>
      </div>
      <div className="execution-evidence-cell" aria-label={data.evidenceDescription} title={data.evidenceDescription}>
        {data.evidenceLabel && <span>{data.evidenceLabel}</span>}
      </div>
      <div className="execution-due-cell" title={data.dueLabel ?? undefined}>
        {data.dueLabel && <span>{data.dueLabel}</span>}
      </div>
      <div className="execution-row-actions" aria-label={`快速行动：${data.title}`}>
        {!data.needsClarification && <QuickActionButton action="progress" title={data.title} onAction={openAction} />}
        <QuickActionButton action="evidence" title={data.title} onAction={openAction} />
        <QuickActionButton action="waiting" title={data.title} onAction={openAction} />
        <QuickActionButton action="details" title={data.title} clarification={data.needsClarification} onAction={openAction} />
      </div>
    </article>
  )
}
