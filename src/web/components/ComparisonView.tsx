import { useMemo } from 'react'
import type { Task, WorkspaceSnapshot } from '../../shared/model'
import { getAvailability } from '../../shared/availability'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import {
  formatAvailabilityStatus,
  formatBlockingDependencyTitles,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'

export interface ComparisonViewProps {
  snapshot: WorkspaceSnapshot
  taskIds: string[]
  onClose: () => void
}

interface ComparisonValue {
  task: Task | null
  text: string
}

interface ComparisonRow {
  id: string
  label: string
  values: ComparisonValue[]
}

function dueText(task: Task): string {
  const values = [
    task.hardDue ? `硬截止：${task.hardDue}` : null,
    task.softDue ? `软提醒：${task.softDue}` : null,
    !task.hardDue && !task.softDue && task.plannedEnd ? `计划结束：${task.plannedEnd}` : null,
  ].filter((value): value is string => value !== null)
  return values.length > 0 ? values.join('；') : '未设置截止日期'
}

function waitingAndBlockingText(snapshot: WorkspaceSnapshot, task: Task): string {
  const values: string[] = []
  if (task.waitingFor) {
    const waiting = task.waitingFor
    values.push(`等待：${waiting.person}（自 ${waiting.since}${waiting.nextFollowUp ? `；下次跟进 ${waiting.nextFollowUp}` : ''}${waiting.note ? `；${waiting.note}` : ''}）`)
  }
  if (task.blockedPeople.length > 0) values.push(`阻塞人员：${task.blockedPeople.join('、')}`)
  const blockers = formatBlockingDependencyTitles(snapshot, task.id)
  if (blockers.length > 0) values.push(`阻塞依赖：${blockers.join('、')}`)
  return values.length > 0 ? values.join('；') : '无阻塞或等待记录'
}

function evidenceText(snapshot: WorkspaceSnapshot, task: Task): string {
  const evidence = summarizeTaskProgress(snapshot, task.id).latestEvidence
  if (!evidence) return '暂无外部证据'
  return `${evidence.externalRef?.label.trim() || '未注明来源'}；观察时间：${evidence.observedAt}；${evidence.summary}${evidence.conflict ? '；证据存在冲突，需人工核对' : ''}`
}

function criteriaText(task: Task): string {
  const required = task.criteria.filter((criterion) => criterion.required)
  if (required.length === 0) return '未设置必需完成条件'
  return required.map((criterion) => `${criterion.text.trim() || '未命名条件'}（${criterion.satisfied ? '已满足' : '未满足'}）`).join('；')
}

function externalRefsText(task: Task): string {
  if (task.externalRefs.length === 0) return '暂无外部引用'
  return task.externalRefs.map((reference) => {
    const label = reference.label.trim() || '未命名外部引用'
    const externalId = reference.externalId?.trim()
    return externalId && !label.includes(externalId) ? `${label}（${externalId}）` : label
  }).join('；')
}

function buildRows(snapshot: WorkspaceSnapshot, tasks: Array<Task | null>): ComparisonRow[] {
  const definitions: Array<{ id: string; label: string; value: (task: Task) => string }> = [
    { id: 'stage', label: '阶段', value: formatTaskStage },
    { id: 'availability', label: '执行状态', value: (task) => formatAvailabilityStatus(getAvailability(snapshot, task.id).status) },
    { id: 'next-action', label: '下一行动', value: (task) => task.nextAction.trim() || '尚未填写' },
    { id: 'blocking', label: '阻塞 / 等待', value: (task) => waitingAndBlockingText(snapshot, task) },
    { id: 'evidence', label: '最近外部证据', value: (task) => evidenceText(snapshot, task) },
    { id: 'criteria', label: '必需完成条件', value: criteriaText },
    { id: 'due', label: '截止日期', value: dueText },
    { id: 'remaining', label: '剩余工作', value: (task) => task.remainingMinutes === null ? '未填写剩余工作量' : `剩余 ${task.remainingMinutes} 分钟` },
    { id: 'external-refs', label: '外部引用', value: externalRefsText },
  ]
  return definitions.map((definition) => ({
    id: definition.id,
    label: definition.label,
    values: tasks.map((task) => ({ task, text: task ? definition.value(task) : '所选任务已不存在' })),
  }))
}

export function ComparisonView({ snapshot, taskIds, onClose }: ComparisonViewProps) {
  const tasks = useMemo(() => taskIds.map((taskId) => snapshot.tasks.find((task) => task.id === taskId) ?? null), [snapshot, taskIds])
  const rows = useMemo(() => buildRows(snapshot, tasks), [snapshot, tasks])
  return (
    <section id="task-comparison" className="comparison-view" role="region" aria-label="任务比较" tabIndex={-1}>
      <header className="comparison-header">
        <div>
          <p className="view-kicker">完整快照 · 只读</p>
          <h2>任务比较（{taskIds.length} 项）</h2>
          <p>对齐真实任务事实；带“差异”的文字标记不只依赖颜色。面板开关不写入网址，2–4 个任务 ID 仍由网址恢复。</p>
        </div>
        <button type="button" className="secondary-button comparison-close" aria-label="关闭任务比较" autoFocus onClick={onClose}>关闭</button>
      </header>
      <div className="comparison-scroller" role="region" aria-label="任务比较横向滚动区" tabIndex={0}>
        <table className="comparison-table" aria-label={`只读任务比较：${taskIds.length} 项`}>
          <caption>阶段、行动、证据和验收事实逐项对齐；缺失任务和未填写值均明确显示，不生成进度百分比。</caption>
          <thead>
            <tr>
              <th scope="col">比较项目</th>
              {tasks.map((task, index) => (
                <th scope="col" key={taskIds[index]}>{task ? formatTaskTitle(task) : '未找到所选任务'}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const availableValues = row.values.filter((value) => value.task !== null)
              const differs = new Set(availableValues.map((value) => value.text)).size > 1
              return (
                <tr key={row.id} data-comparison-row={row.id}>
                  <th scope="row">{row.label}</th>
                  {row.values.map((value, index) => (
                    <td key={taskIds[index]} data-different={differs && value.task !== null ? 'true' : undefined}>
                      {value.text}
                      {differs && value.task !== null && <span className="comparison-difference">差异</span>}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
