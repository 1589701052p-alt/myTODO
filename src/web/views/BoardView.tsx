import {
  DndContext,
  useDraggable,
  useDroppable,
  type DragEndEvent,
} from '@dnd-kit/core'
import { useState, type CSSProperties } from 'react'
import type { Operation } from '../../shared/commands'
import { getAvailability, type Availability } from '../../shared/availability'
import type { Task, WorkflowId, WorkspaceSnapshot } from '../../shared/model'
import { getTaskMap, type TaskMapNode } from '../../shared/task-map'
import { WORKFLOWS, getWorkflow } from '../../shared/workflows'

export interface BoardViewProps {
  snapshot: WorkspaceSnapshot
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  onEditTask?: (taskId: string) => void
}

type StageChange = (taskId: string, templateId: WorkflowId, stageId: string) => void

const availabilityLabels: Record<Availability, string> = {
  ready: '可推进',
  waiting: '等待中',
  blocked: '已阻塞',
  inactive: '已结束',
}

function displayTitle(title: string): string {
  return title.trim() || '未命名任务'
}

function elapsedDays(dateValue: string, dateOnly: boolean): number | null {
  const parsed = Date.parse(dateOnly ? `${dateValue}T00:00:00.000Z` : dateValue)
  if (!Number.isFinite(parsed)) return null
  return Math.max(0, Math.floor((Date.now() - parsed) / 86_400_000))
}

function TaskStatus({ task, snapshot }: { task: Task; snapshot: WorkspaceSnapshot }) {
  const availability = getAvailability(snapshot, task.id)
  const taskTitle = (taskId: string) => displayTitle(
    snapshot.tasks.find((candidate) => candidate.id === taskId)?.title ?? `未知任务 ${taskId}`,
  )
  const blockers = availability.blockingDependencyIds.map((dependencyId) => {
    const dependency = snapshot.dependencies.find((candidate) => candidate.id === dependencyId)
    return dependency ? taskTitle(dependency.predecessorId) : `未知依赖 ${dependencyId}`
  })
  const evidence = snapshot.progressEntries
    .filter((entry) => entry.taskId === task.id && entry.kind === 'external-evidence')
    .sort((left, right) => right.observedAt.localeCompare(left.observedAt)
      || right.createdAt.localeCompare(left.createdAt)
      || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  const latestEvidence = evidence[0]
  const evidenceDays = latestEvidence ? elapsedDays(latestEvidence.observedAt, false) : null
  const waitingDays = task.waitingFor ? elapsedDays(task.waitingFor.since, true) : null

  return (
    <div className="board-task-status">
      <p>执行状态：{availabilityLabels[availability.status]}</p>
      {blockers.length > 0 && <p>阻塞依赖：{blockers.join('、')}</p>}
      {task.blockedPeople.length > 0 && <p>阻塞人员：{task.blockedPeople.join('、')}</p>}
      {task.waitingFor && (
        <>
          <p>等待对象：{task.waitingFor.person}</p>
          <p>
            {waitingDays === null
              ? `等待时长：无法计算（自 ${task.waitingFor.since}）`
              : `等待时长：${waitingDays} 天（自 ${task.waitingFor.since}）`}
          </p>
        </>
      )}
      {task.externalRefs.length > 0 && (
        <p>外部引用：{task.externalRefs.map((reference) => reference.label).join('、')}</p>
      )}
      <p>
        {latestEvidence
          ? `最近外部证据：${latestEvidence.observedAt.slice(0, 10)}${evidenceDays === null ? '' : `（${evidenceDays} 天前）`}`
          : '最近外部证据：暂无外部证据'}
      </p>
      {evidence.some((entry) => entry.conflict) && <p className="field-error">证据存在冲突</p>}
    </div>
  )
}

function ChecklistDetails({ task }: { task: Task }) {
  const done = task.checklist.filter((item) => item.done).length
  const summary = task.checklist.length > 0
    ? `执行清单（${done}/${task.checklist.length} 项完成）`
    : '执行清单（0 项）'

  return (
    <details className="board-checklist">
      <summary>{summary}</summary>
      {task.checklist.length > 0 && (
        <ul>
          {task.checklist.map((item) => (
            <li key={item.id}>{item.done ? '已完成' : '未完成'}：{item.text}</li>
          ))}
        </ul>
      )}
    </details>
  )
}

function ChildRollup({
  node, snapshot, submitting, onStageChange, onEditTask,
}: BoardCardProps) {
  if (node.children.length === 0) return null

  return (
    <section className="child-rollup" aria-label={`子任务汇总：${displayTitle(node.task.title)}`}>
      <h5>子任务汇总：{node.children.length} 项</h5>
      <ul>
        {node.children.map((child) => (
          <li key={child.task.id} data-rollup-task-id={child.task.id}>
            <BoardCard
              node={child}
              snapshot={snapshot}
              submitting={submitting}
              onStageChange={onStageChange}
              onEditTask={onEditTask}
              showWorkflowStage
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

interface BoardCardProps {
  node: TaskMapNode
  snapshot: WorkspaceSnapshot
  submitting: boolean
  onStageChange: StageChange
  onEditTask?: (taskId: string) => void
  showWorkflowStage?: boolean
}

function BoardCard({
  node, snapshot, submitting, onStageChange, onEditTask, showWorkflowStage = false,
}: BoardCardProps) {
  const { task } = node
  const title = displayTitle(task.title)
  const workflow = getWorkflow(task.templateId)
  const stage = workflow.stages.find((candidate) => candidate.id === task.stageId)
  const heading = showWorkflowStage
    ? `${title}（${workflow.label} · ${stage?.label ?? task.stageId}）`
    : title
  const inactive = task.lifecycle === 'done' || task.lifecycle === 'archived'
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: task.id,
    data: { taskId: task.id, templateId: task.templateId },
    disabled: submitting || inactive,
  })
  const style: CSSProperties = {
    transform: transform
      ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
      : undefined,
  }
  const required = task.criteria.filter((criterion) => criterion.required)
  const satisfied = required.filter((criterion) => criterion.satisfied).length

  return (
    <article
      ref={setNodeRef}
      style={style}
      className={isDragging ? 'board-card dragging' : 'board-card'}
      aria-label={`任务卡片：${title}`}
      data-task-id={task.id}
    >
      <div className="task-card-heading">
        <h5>{heading}</h5>
        <button
          type="button"
          className="drag-handle"
          aria-label={`拖动任务：${title}`}
          disabled={submitting || inactive}
          {...listeners}
          {...attributes}
        >
          拖动
        </button>
      </div>
      <p>{task.nextAction.trim() ? `下一行动：${task.nextAction}` : '下一行动：尚未填写'}</p>
      <TaskStatus task={task} snapshot={snapshot} />
      <p>必需完成条件：{satisfied}/{required.length} 项已满足</p>
      <ChildRollup
        node={node}
        snapshot={snapshot}
        submitting={submitting}
        onStageChange={onStageChange}
        onEditTask={onEditTask}
      />
      <ChecklistDetails task={task} />

      <div className="board-card-actions">
        <label>
          <span className="visually-hidden">调整阶段：{title}</span>
          <select
            aria-label={`调整阶段：${title}`}
            value={task.stageId}
            disabled={submitting || inactive}
            onChange={(event) => onStageChange(task.id, task.templateId, event.target.value)}
          >
            {workflow.stages.map((stage) => (
              <option key={stage.id} value={stage.id}>{stage.label}</option>
            ))}
          </select>
        </label>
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
    </article>
  )
}

interface StageColumnProps {
  workflowId: WorkflowId
  stageId: string
  label: string
  nodes: TaskMapNode[]
  snapshot: WorkspaceSnapshot
  submitting: boolean
  onStageChange: StageChange
  onEditTask?: (taskId: string) => void
}

function StageColumn({
  workflowId, stageId, label, nodes, snapshot, submitting, onStageChange, onEditTask,
}: StageColumnProps) {
  const workflow = getWorkflow(workflowId)
  const { setNodeRef, isOver } = useDroppable({
    id: `${workflowId}:${stageId}`,
    data: { templateId: workflowId, stageId },
    disabled: submitting,
  })

  return (
    <section
      ref={setNodeRef}
      className={isOver ? 'board-column drag-over' : 'board-column'}
      aria-label={`${workflow.label}：${label}`}
    >
      <h4>{label}</h4>
      <div className="board-column-cards">
        {nodes.length === 0 ? <p className="empty-column">暂无任务</p> : nodes.map((node) => (
          <BoardCard
            key={node.task.id}
            node={node}
            snapshot={snapshot}
            submitting={submitting}
            onStageChange={onStageChange}
            onEditTask={onEditTask}
          />
        ))}
      </div>
    </section>
  )
}

function subtreeTaskIds(snapshot: WorkspaceSnapshot, rootId: string): Set<string> {
  const ids = new Set<string>()
  const pending = [rootId]
  while (pending.length > 0) {
    const taskId = pending.pop()
    if (!taskId || ids.has(taskId)) continue
    ids.add(taskId)
    for (const task of snapshot.tasks) {
      if (task.parentId === taskId) pending.push(task.id)
    }
  }
  return ids
}

export function BoardView({
  snapshot,
  submitCommand,
  submitting = false,
  onEditTask,
}: BoardViewProps) {
  const [rootFilter, setRootFilter] = useState('all')
  const [templateFilter, setTemplateFilter] = useState<'all' | WorkflowId>('all')
  const allRoots = getTaskMap(snapshot).map((node) => node.task)
  const selectedRoot = allRoots.some((task) => task.id === rootFilter) ? rootFilter : 'all'
  const rootIds = selectedRoot === 'all'
    ? new Set(snapshot.tasks.map((task) => task.id))
    : subtreeTaskIds(snapshot, selectedRoot)
  const visibleTasks = snapshot.tasks.filter((task) => rootIds.has(task.id)
    && (templateFilter === 'all' || task.templateId === templateFilter))
  const visibleSnapshot = { ...snapshot, tasks: visibleTasks }
  const boardRoots = getTaskMap(visibleSnapshot)

  const changeStage: StageChange = (taskId, templateId, stageId) => {
    if (submitting) return
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
    const stage = getWorkflow(templateId).stages.find((candidate) => candidate.id === stageId)
    if (!task || task.templateId !== templateId || !stage || task.stageId === stageId
      || task.lifecycle === 'done' || task.lifecycle === 'archived') return
    void submitCommand([{
      type: 'task.stage.change',
      taskId,
      stageId,
      source: 'human-report',
      summary: `看板移动至${stage.label}`,
    }], '看板调整任务阶段')
  }

  const dragEnd = (event: DragEndEvent) => {
    const taskId = event.active.data.current?.taskId
    const templateId = event.active.data.current?.templateId
    const targetTemplateId = event.over?.data.current?.templateId
    const stageId = event.over?.data.current?.stageId
    if (typeof taskId !== 'string' || event.active.id !== taskId) return
    if (templateId !== 'development' && templateId !== 'simple') return
    if (targetTemplateId !== templateId || typeof stageId !== 'string') return
    if (event.over?.id !== `${templateId}:${stageId}`) return
    changeStage(taskId, templateId, stageId)
  }

  return (
    <div className="board-view">
      <div className="board-filters" aria-label="看板筛选">
        <label>
          按目标筛选
          <select value={selectedRoot} onChange={(event) => setRootFilter(event.target.value)}>
            <option value="all">全部目标</option>
            {allRoots.map((task) => (
              <option key={task.id} value={task.id}>{displayTitle(task.title)}</option>
            ))}
          </select>
        </label>
        <label>
          按工作流筛选
          <select
            value={templateFilter}
            onChange={(event) => setTemplateFilter(event.target.value as 'all' | WorkflowId)}
          >
            <option value="all">全部工作流</option>
            <option value="development">开发流程</option>
            <option value="simple">简单流程</option>
          </select>
        </label>
      </div>
      <p className="view-description">拖动卡片或使用阶段菜单提交人工阶段变更；位置以刷新后的服务器快照为准。</p>

      <DndContext onDragEnd={dragEnd}>
        {(Object.keys(WORKFLOWS) as WorkflowId[])
          .filter((workflowId) => templateFilter === 'all' || templateFilter === workflowId)
          .map((workflowId) => {
            const workflow = getWorkflow(workflowId)
            return (
              <section className="board-workflow" aria-label={`${workflow.label}看板`} key={workflowId}>
                <h3>{workflow.label}</h3>
                <div className="board-stages">
                  {workflow.stages.map((stage) => (
                    <StageColumn
                      key={stage.id}
                      workflowId={workflowId}
                      stageId={stage.id}
                      label={stage.label}
                      nodes={boardRoots.filter((node) => node.task.templateId === workflowId
                        && node.task.stageId === stage.id)}
                      snapshot={snapshot}
                      submitting={submitting}
                      onStageChange={changeStage}
                      onEditTask={onEditTask}
                    />
                  ))}
                </div>
              </section>
            )
          })}
      </DndContext>
    </div>
  )
}
