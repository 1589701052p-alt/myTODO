import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ExternalRef, Task, WorkspaceSnapshot } from '../../shared/model'
import { isClosedLifecycle } from '../../shared/model'
import { getAvailability } from '../../shared/availability'
import { summarizeTaskProgress } from '../../shared/progress-summary'
import {
  formatAvailabilityStatus,
  formatBlockingDependencyTitles,
  formatTaskStage,
  formatTaskTitle,
} from '../view-models/task-display'
import { deriveNextAction, nextActionDisplayText } from '../view-models/next-action'
import { acquireScrollLock } from '../workspace/scroll-lock'
import { useMediaQuery } from '../workspace/use-media-query'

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

const EXTERNAL_REF_KIND_LABELS: Record<ExternalRef['kind'], string> = {
  repository: '代码仓库',
  'merge-request': '合并请求',
  ci: 'CI / 流水线',
  other: '其他来源',
}

function externalRefText(reference: ExternalRef | null): string {
  if (!reference) return '来源：未注明来源；类型：未提供；外部编号：未提供；链接：未提供'
  const label = reference.label.trim() || '未注明来源'
  const externalId = reference.externalId?.trim() || '未提供'
  const url = reference.url?.trim() || '未提供'
  return `类型：${EXTERNAL_REF_KIND_LABELS[reference.kind]}；来源：${label}；外部编号：${externalId}；链接：${url}`
}

function evidenceText(snapshot: WorkspaceSnapshot, task: Task): string {
  const evidence = summarizeTaskProgress(snapshot, task.id).latestEvidence
  if (!evidence) return '暂无进展记录'
  return `${externalRefText(evidence.externalRef)}；观察时间：${evidence.observedAt}；${evidence.summary}${evidence.conflict ? '；进展记录存在冲突，需人工核对' : ''}`
}

function criteriaText(task: Task): string {
  const required = task.criteria.filter((criterion) => criterion.required)
  if (required.length === 0) return '未设置必需完成条件'
  return required.map((criterion) => `${criterion.text.trim() || '未命名条件'}（${criterion.satisfied ? '已满足' : '未满足'}）`).join('；')
}

function nextActionText(snapshot: WorkspaceSnapshot, task: Task): string {
  const derived = deriveNextAction(snapshot, task)
  const missing = !isClosedLifecycle(task.lifecycle)
    && !derived.auto
    && derived.label === ''
  return nextActionDisplayText(derived.label, derived.auto, missing)
}

function externalRefsText(task: Task): string {
  if (task.externalRefs.length === 0) return '暂无外部引用'
  return task.externalRefs.map((reference) => externalRefText(reference)).join('；')
}

function buildRows(snapshot: WorkspaceSnapshot, tasks: Array<Task | null>): ComparisonRow[] {
  const definitions: Array<{ id: string; label: string; value: (task: Task) => string }> = [
    { id: 'stage', label: '阶段', value: formatTaskStage },
    { id: 'availability', label: '执行状态', value: (task) => formatAvailabilityStatus(getAvailability(snapshot, task.id).status) },
    { id: 'next-action', label: '下一行动', value: (task) => nextActionText(snapshot, task) },
    { id: 'blocking', label: '阻塞 / 等待', value: (task) => waitingAndBlockingText(snapshot, task) },
    { id: 'evidence', label: '最近进展记录', value: (task) => evidenceText(snapshot, task) },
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
  const dialogRef = useRef<HTMLElement | null>(null)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const mobile = useMediaQuery('(max-width: 800px)')
  const [currentTaskIndex, setCurrentTaskIndex] = useState(0)
  const tasks = useMemo(() => taskIds.map((taskId) => snapshot.tasks.find((task) => task.id === taskId) ?? null), [snapshot, taskIds])
  const rows = useMemo(() => buildRows(snapshot, tasks), [snapshot, tasks])
  const activeTaskIndex = Math.min(currentTaskIndex, Math.max(0, taskIds.length - 1))

  useLayoutEffect(() => acquireScrollLock({ documentElement: true }), [])

  const updatePosition = () => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const sticky = scroller.querySelector<HTMLElement>('.comparison-table thead th:first-child')
    if (!sticky) return
    const headers = Array.from(scroller.querySelectorAll<HTMLElement>('[data-comparison-task-index]'))
    const maximum = Math.max(0, scroller.scrollWidth - scroller.clientWidth)
    let nearestIndex = 0
    let nearestDistance = Number.POSITIVE_INFINITY
    for (const header of headers) {
      const index = Number(header.dataset.comparisonTaskIndex)
      const reachableLeft = Math.max(0, Math.min(maximum, header.offsetLeft - sticky.offsetWidth))
      const distance = Math.abs(reachableLeft - scroller.scrollLeft)
      if (distance < nearestDistance) {
        nearestDistance = distance
        nearestIndex = index
      }
    }
    setCurrentTaskIndex(nearestIndex)
  }

  const scrollToTask = (index: number) => {
    const scroller = scrollerRef.current
    const sticky = scroller?.querySelector<HTMLElement>('.comparison-table thead th:first-child')
    const header = scroller?.querySelector<HTMLElement>(`[data-comparison-task-index="${index}"]`)
    if (!scroller || !sticky || !header) return
    const maximum = scroller.scrollWidth - scroller.clientWidth
    const left = Math.max(0, Math.min(maximum, header.offsetLeft - sticky.offsetWidth))
    scroller.scrollTo({ left, behavior: 'auto' })
    setCurrentTaskIndex(index)
  }

  const trapFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return
    const dialog = dialogRef.current
    if (!dialog) return
    const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.closest('[hidden], [inert]'))
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (!first || !last) {
      event.preventDefault()
      dialog.focus({ preventScroll: true })
      return
    }
    const active = document.activeElement
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault()
      last.focus({ preventScroll: true })
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault()
      first.focus({ preventScroll: true })
    }
  }

  return (
    <section ref={dialogRef} id="task-comparison" className="comparison-view" role="dialog" aria-modal="true" aria-label="任务比较" tabIndex={-1} onKeyDown={trapFocus}>
      <header className="comparison-header">
        <div>
          <p className="view-kicker">完整快照 · 只读</p>
          <h2>任务比较（{taskIds.length} 项）</h2>
          <p>对齐真实任务事实；带“差异”的文字标记不只依赖颜色。面板开关不写入网址，2–4 个任务 ID 仍由网址恢复。</p>
        </div>
        <button type="button" className="secondary-button comparison-close" aria-label="关闭任务比较" autoFocus onClick={onClose}>关闭</button>
      </header>
      {mobile && (
        <nav className="comparison-mobile-navigation" aria-label="比较任务位置" aria-controls="task-comparison-scroll-region">
          <button
            type="button"
            className="secondary-button"
            aria-label="上一个比较任务"
            aria-controls="task-comparison-scroll-region"
            disabled={activeTaskIndex === 0}
            onClick={() => scrollToTask(activeTaskIndex - 1)}
          >上一个比较任务</button>
          <output className="comparison-mobile-position" aria-live="polite" aria-atomic="true">
            第 {activeTaskIndex + 1} / {taskIds.length} 项
          </output>
          <button
            type="button"
            className="secondary-button"
            aria-label="下一个比较任务"
            aria-controls="task-comparison-scroll-region"
            disabled={activeTaskIndex >= taskIds.length - 1}
            onClick={() => scrollToTask(activeTaskIndex + 1)}
          >下一个比较任务</button>
        </nav>
      )}
      <div
        ref={scrollerRef}
        id="task-comparison-scroll-region"
        className="comparison-scroller"
        role="region"
        aria-label="任务比较横向滚动区"
        tabIndex={0}
        onScroll={updatePosition}
      >
        <table className="comparison-table" aria-label={`只读任务比较：${taskIds.length} 项`}>
          <caption>阶段、行动、进展和验收事实逐项对齐；缺失任务和未设置值均明确显示，不生成进度百分比。</caption>
          <thead>
            <tr>
              <th scope="col">比较项目</th>
              {tasks.map((task, index) => (
                <th scope="col" key={taskIds[index]} data-comparison-task-index={index}>{task ? formatTaskTitle(task) : '未找到所选任务'}</th>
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
