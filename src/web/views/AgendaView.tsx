import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import type { WorkspaceSnapshot } from '../../shared/model'
import { CompareTray } from '../components/CompareTray'
import { type ExecutionRowData } from '../components/TaskRow'
import { VirtualTaskList, type VirtualTaskListHandle } from '../components/VirtualTaskList'
import {
  buildExecutionRow,
  groupExecutionRows,
  SECTION_ORDER,
  SECTION_TITLES,
  type ExecutionSections,
} from '../view-models/execution-row'
import { getSnapshotPerformanceSelectors } from '../view-models/performance-selectors'
import { readWipLimit, validWipLimit, writeWipLimit } from '../view-models/wip-limit'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { afterVirtualMount, type RegisterTaskNavigation } from '../workspace/task-navigation'

export interface AgendaViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  showCompareTray?: boolean
  controlsHost?: HTMLElement | null
  onRegisterTaskNavigation?: RegisterTaskNavigation
  getNavigationSequence?: () => number
}

interface ExecutionSectionProps {
  title: string
  regionLabel: string
  rows: ExecutionRowData[]
  onToggleFocus: (taskId: string, focused: boolean) => void
  listRef: (handle: VirtualTaskListHandle | null) => void
  collapsible?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  explanation?: string
  longScene?: boolean
  headingHidden?: boolean
}

function ExecutionSection({
  title,
  regionLabel,
  rows,
  onToggleFocus,
  listRef,
  collapsible = false,
  open,
  onOpenChange,
  explanation,
  longScene = false,
  headingHidden = false,
}: ExecutionSectionProps) {
  if (rows.length === 0) return null
  const explanationId = `execution-section-${regionLabel}`
  const list = (
    <VirtualTaskList ref={listRef} rows={rows} label={`${regionLabel}列表`} onToggleFocus={onToggleFocus} longScene={longScene} />
  )
  return (
    <section className="agenda-section" aria-label={regionLabel} aria-describedby={explanation ? explanationId : undefined}>
      {explanation && <p id={explanationId} className="visually-hidden">{explanation}</p>}
      {collapsible ? (
        <details className="execution-disclosure" open={open} onToggle={(event) => onOpenChange?.(event.currentTarget.open)}>
          <summary>{title}（{rows.length}）</summary>
          {list}
        </details>
      ) : (
        <><h3 className={headingHidden ? 'visually-hidden' : undefined}>{title}（{rows.length}）</h3>{list}</>
      )}
    </section>
  )
}

export function AgendaView({ snapshot, visibleTaskIds, showCompareTray = true, controlsHost, onRegisterTaskNavigation, getNavigationSequence }: AgendaViewProps) {
  const { preferences, setTaskFocused } = useWorkspace()
  const viewRef = useRef<HTMLElement>(null)
  const pendingFocusTaskId = useRef<string | null>(null)
  const pendingFocusApplicationSequence = useRef<number | undefined>(undefined)
  const focusSequence = useRef(0)
  const listRefs = useRef<Partial<Record<keyof ExecutionSections, VirtualTaskListHandle | null>>>({})
  const [openSections, setOpenSections] = useState({ waitingBlocked: false, future: false })
  const [wipLimit, setWipLimit] = useState(readWipLimit)
  const selectors = useMemo(() => getSnapshotPerformanceSelectors(snapshot), [snapshot])
  const agenda = selectors.agenda
  const rows = useMemo(() => {
    const now = new Date()
    return [...agenda.ready, ...agenda.waiting, ...agenda.blocked]
      .map((item) => buildExecutionRow(snapshot, selectors, item, now))
  }, [snapshot, agenda, selectors])
  const visibleRows = useMemo(() => visibleTaskIds
    ? rows.filter((row) => visibleTaskIds.has(row.item.task.id))
    : rows, [rows, visibleTaskIds])
  const sections = useMemo(() => groupExecutionRows(visibleRows, preferences.focusTaskIds), [visibleRows, preferences.focusTaskIds])
  const logicalTaskIds = useMemo(() => SECTION_ORDER.flatMap((key) => sections[key].map((row) => row.item.task.id)), [sections])

  const revealTask = useCallback(async (taskId: string, isCurrent: () => boolean = () => true): Promise<HTMLElement | null> => {
    const section = SECTION_ORDER.find((key) => sections[key].some((row) => row.item.task.id === taskId))
    if (!section || !isCurrent()) return null
    if ((section === 'waitingBlocked' || section === 'future') && !openSections[section]) {
      setOpenSections((current) => ({ ...current, [section]: true }))
      await afterVirtualMount()
      if (!isCurrent()) return null
    }
    listRefs.current[section]?.scrollToTask(taskId)
    await afterVirtualMount()
    if (!isCurrent()) return null
    const findTarget = () => Array.from(viewRef.current?.querySelectorAll<HTMLElement>('[data-primary-task]') ?? [])
      .find((candidate) => candidate.dataset.primaryTask === taskId) ?? null
    let target = findTarget()
    let retries = 0
    while (!target && retries < 3) {
      retries += 1
      await afterVirtualMount()
      if (!isCurrent()) return null
      target = findTarget()
    }
    return isCurrent() ? target : null
  }, [sections, openSections])

  useLayoutEffect(() => {
    if (!onRegisterTaskNavigation) return
    onRegisterTaskNavigation({ taskIds: logicalTaskIds, revealTask })
    return () => onRegisterTaskNavigation(null)
  }, [logicalTaskIds, onRegisterTaskNavigation, revealTask])

  useLayoutEffect(() => () => {
    focusSequence.current += 1
  }, [])

  const toggleFocus = (taskId: string, focused: boolean) => {
    pendingFocusTaskId.current = taskId
    pendingFocusApplicationSequence.current = getNavigationSequence?.()
    setTaskFocused(taskId, focused)
  }

  useLayoutEffect(() => {
    const taskId = pendingFocusTaskId.current
    if (!taskId) return
    pendingFocusTaskId.current = null
    const applicationSequence = pendingFocusApplicationSequence.current
    pendingFocusApplicationSequence.current = undefined
    const sequence = ++focusSequence.current
    const mountedRow = Array.from(viewRef.current?.querySelectorAll<HTMLElement>('.execution-row') ?? [])
      .find((candidate) => candidate.dataset.taskId === taskId)
    if (mountedRow) {
      const disclosure = mountedRow.closest<HTMLDetailsElement>('details')
      if (disclosure && !disclosure.open) disclosure.open = true
      mountedRow.querySelector<HTMLElement>('.focus-toggle')?.focus({ preventScroll: true })
      mountedRow.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      return
    }
    const isCurrent = () => sequence === focusSequence.current
      && (getNavigationSequence?.() ?? applicationSequence) === applicationSequence
    void revealTask(taskId, isCurrent).then((row) => {
      if (!isCurrent() || !row?.isConnected || !logicalTaskIds.includes(taskId)) return
      const active = document.activeElement
      if (active instanceof HTMLElement && active.isConnected && active !== document.body) return
      if (!isCurrent()) return
      row.querySelector<HTMLElement>('.focus-toggle')?.focus({ preventScroll: true })
      row.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    })
  }, [preferences.focusTaskIds, revealTask, logicalTaskIds, getNavigationSequence])

  const changeWipLimit = (event: ChangeEvent<HTMLInputElement>) => {
    const nextLimit = event.currentTarget.valueAsNumber
    if (!validWipLimit(nextLimit)) return
    setWipLimit(nextLimit)
    writeWipLimit(nextLimit)
  }

  const rowCount = visibleRows.length
  const firstSection = SECTION_ORDER.find((key) => sections[key].length > 0) ?? null
  const mergedHeading = firstSection !== 'waitingBlocked' && firstSection !== 'future' ? firstSection : null
  const controls = (
    <div className="agenda-controls">
      <strong>当前聚焦 {sections.focus.length} 项</strong>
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
      <p>聚焦仅保存在此浏览器；WIP 只提醒，不隐藏非聚焦工作。</p>
    </div>
  )
  return (
    <section ref={viewRef} className="view-panel agenda-view" aria-label="执行清单内容" data-logical-count={rowCount}>
      <p className="view-description">先处理聚焦与干预，再推进就绪行动。聚焦行或按行内 x 键可加入比较；等待与未来工作默认收起。</p>
      {controlsHost ? createPortal(controls, controlsHost) : controls}
      {sections.focus.length > wipLimit && (
        <p className="wip-warning" role="alert">
          当前聚焦为 {sections.focus.length} 项，超过 WIP 上限 {wipLimit} 项；请减少并行，其他工作仍保留在下方清单中。
        </p>
      )}
      {showCompareTray && <CompareTray snapshot={snapshot} />}
      {rowCount > 0 && (
        <div className="execution-column-header" aria-hidden="true">
          <span>{mergedHeading ? `${SECTION_TITLES[mergedHeading]}（${sections[mergedHeading].length}）` : '现场'}</span><span>任务 / 目标 / 阶段</span><span>下一行动 / 验收</span>
          <span>状态 / 等待</span><span>最近证据</span><span>截止</span><span>行动</span>
        </div>
      )}
      <div className="agenda-sections">
        <ExecutionSection title={SECTION_TITLES.focus} regionLabel="当前聚焦工作" rows={sections.focus} onToggleFocus={toggleFocus} longScene={rowCount > 24} headingHidden={mergedHeading === 'focus'} listRef={(handle) => { listRefs.current.focus = handle }} />
        <ExecutionSection title={SECTION_TITLES.intervention} regionLabel="需要干预的工作" rows={sections.intervention} onToggleFocus={toggleFocus} longScene={rowCount > 24} headingHidden={mergedHeading === 'intervention'} listRef={(handle) => { listRefs.current.intervention = handle }} explanation="需要干预包括依赖阻塞、等待或截止跟进到期、证据过期或冲突，以及排期冲突；分组原因在每行状态和完整说明中提供。" />
        <ExecutionSection title={SECTION_TITLES.clarification} regionLabel="需要澄清的工作" rows={sections.clarification} onToggleFocus={toggleFocus} longScene={rowCount > 24} headingHidden={mergedHeading === 'clarification'} listRef={(handle) => { listRefs.current.clarification = handle }} />
        <ExecutionSection title={SECTION_TITLES.ready} regionLabel="可推进工作" rows={sections.ready} onToggleFocus={toggleFocus} longScene={rowCount > 24} headingHidden={mergedHeading === 'ready'} listRef={(handle) => { listRefs.current.ready = handle }} />
        <ExecutionSection title={SECTION_TITLES.waitingBlocked} regionLabel="等待与受阻工作" rows={sections.waitingBlocked} onToggleFocus={toggleFocus} longScene={rowCount > 24} listRef={(handle) => { listRefs.current.waitingBlocked = handle }} collapsible open={openSections.waitingBlocked} onOpenChange={(open) => setOpenSections((current) => ({ ...current, waitingBlocked: open }))} />
        <ExecutionSection title={SECTION_TITLES.future} regionLabel="未来工作" rows={sections.future} onToggleFocus={toggleFocus} longScene={rowCount > 24} listRef={(handle) => { listRefs.current.future = handle }} collapsible open={openSections.future} onOpenChange={(open) => setOpenSections((current) => ({ ...current, future: open }))} />
      </div>
      {rowCount === 0 && <p className="agenda-empty">当前范围内没有可执行的叶子任务。</p>}
    </section>
  )
}
