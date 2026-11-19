import { DndContext, type DragEndEvent } from '@dnd-kit/core'
import { useMemo, useState } from 'react'
import type { Operation } from '../../shared/commands'
import type { Task, WorkflowId, WorkspaceSnapshot } from '../../shared/model'
import { getTaskMap } from '../../shared/task-map'
import { WORKFLOWS, getWorkflow } from '../../shared/workflows'
import { BoardColumn } from '../components/BoardColumn'
import type { StageChange } from '../components/BoardCard'
import { ParentRollup } from '../components/ParentRollup'
import { formatTaskTitle } from '../view-models/task-display'

export interface BoardViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  selectedTaskId?: string
  onEditTask?: (taskId: string) => void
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
  visibleTaskIds,
  submitCommand,
  submitting = false,
  selectedTaskId,
  onEditTask,
}: BoardViewProps) {
  const [rootFilter, setRootFilter] = useState('all')
  const [templateFilter, setTemplateFilter] = useState<'all' | WorkflowId>('all')
  const [hideEmpty, setHideEmpty] = useState(false)
  const now = useMemo(() => new Date(), [snapshot])
  const allRoots = getTaskMap(snapshot).map((node) => node.task)
  const selectedRoot = allRoots.some((task) => task.id === rootFilter) ? rootFilter : 'all'
  const containerIds = useMemo(() => new Set(
    snapshot.tasks.flatMap((task) => task.parentId ? [task.parentId] : []),
  ), [snapshot.tasks])
  const rootIds = selectedRoot === 'all'
    ? new Set(snapshot.tasks.map((task) => task.id))
    : subtreeTaskIds(snapshot, selectedRoot)
  const eligible = (task: Task) => rootIds.has(task.id)
    && (templateFilter === 'all' || task.templateId === templateFilter)
    && (!visibleTaskIds || visibleTaskIds.has(task.id))
  const visibleLeaves = snapshot.tasks.filter((task) => !containerIds.has(task.id) && eligible(task))
  const visibleParents = snapshot.tasks.filter((task) => containerIds.has(task.id) && eligible(task))

  const changeStage: StageChange = (taskId, templateId, stageId) => {
    if (submitting) return
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
    const stage = getWorkflow(templateId).stages.find((candidate) => candidate.id === stageId)
    if (!task || containerIds.has(taskId) || task.templateId !== templateId || !stage || task.stageId === stageId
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
              <option key={task.id} value={task.id}>{formatTaskTitle(task)}</option>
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
        <label className="board-empty-toggle">
          <input type="checkbox" checked={hideEmpty} onChange={(event) => setHideEmpty(event.target.checked)} />
          隐藏空阶段
        </label>
      </div>
      <p className="view-description">每张叶子任务/MR 只按自己的阶段出现；目标汇总不参与列计数。拖动卡片或使用阶段菜单提交人工阶段变更。</p>

      {visibleParents.length > 0 && (
        <section className="board-parent-rollups" aria-label="目标汇总">
          <div className="board-section-heading">
            <h3>目标汇总</h3>
            <p>仅汇总真实子项，不推断父任务阶段。</p>
          </div>
          <div className="parent-rollup-grid">
            {visibleParents.map((task) => (
              <ParentRollup key={task.id} task={task} snapshot={snapshot} now={now} onEditTask={onEditTask} />
            ))}
          </div>
        </section>
      )}

      <DndContext onDragEnd={dragEnd}>
        {(Object.keys(WORKFLOWS) as WorkflowId[])
          .filter((workflowId) => templateFilter === 'all' || templateFilter === workflowId)
          .map((workflowId) => {
            const workflow = getWorkflow(workflowId)
            return (
              <section className="board-workflow" aria-label={`${workflow.label}看板`} key={workflowId}>
                <h3>{workflow.label}</h3>
                <div className="board-stages" tabIndex={0} aria-label={`${workflow.label}阶段横向滚动区`} data-workspace-scroller={`board-stages:${workflowId}`}>
                  {workflow.stages.map((stage) => {
                    const tasks = visibleLeaves.filter((task) => task.templateId === workflowId && task.stageId === stage.id)
                    if (hideEmpty && tasks.length === 0) return null
                    return (
                      <BoardColumn
                        key={stage.id}
                        workflowId={workflowId}
                        stageId={stage.id}
                        label={stage.label}
                        tasks={tasks}
                        snapshot={snapshot}
                        submitting={submitting}
                        selectedTaskId={selectedTaskId}
                        now={now}
                        onStageChange={changeStage}
                        onEditTask={onEditTask}
                      />
                    )
                  })}
                </div>
              </section>
            )
          })}
      </DndContext>
    </div>
  )
}
