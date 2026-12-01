import { DndContext, type DragEndEvent } from '@dnd-kit/core'
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { getAvailability } from '../../shared/availability'
import type { Operation } from '../../shared/commands'
import { isClosedLifecycle, type Task, type WorkflowId, type WorkspaceSnapshot } from '../../shared/model'
import { getTaskMap } from '../../shared/task-map'
import { WORKFLOWS, getStageRank, getWorkflow } from '../../shared/workflows'
import { BoardColumn } from '../components/BoardColumn'
import type { CreateRelatedTask, StageChange } from '../components/BoardCard'
import { ParentRollup } from '../components/ParentRollup'
import { DependencyGraph } from '../components/board/DependencyGraph'
import { loadDependencyGraphScene, saveDependencyGraphScene } from '../components/board/dependency-graph-storage'
import { buildDependencyGraph } from '../view-models/dependency-graph'
import { formatTaskTitle } from '../view-models/task-display'
import { confirmBlockedException } from '../confirm-blocked-action'
import {
  DEFAULT_BOARD_LOCAL_FILTERS,
  getBoardEligibleTaskIds,
  type BoardLocalFilters,
} from './board-filters'

export interface BoardViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting?: boolean
  selectedTaskId?: string
  onEditTask?: (taskId: string) => void
  onCreateRelated?: CreateRelatedTask
  onSelectTask?: (taskId: string) => void
  onClearFilters?: () => void
  filters?: BoardLocalFilters
  onFiltersChange?: (filters: BoardLocalFilters) => void
  revealRequest?: { taskId: string; nonce: number }
  onRevealComplete?: () => void
  defaultHideEmpty?: boolean
  hideEmpty?: boolean
  onHideEmptyChange?: (hideEmpty: boolean) => void
}

export function BoardView({
  snapshot,
  visibleTaskIds,
  submitCommand,
  submitting = false,
  selectedTaskId,
  onEditTask,
  onCreateRelated,
  onSelectTask,
  onClearFilters,
  filters,
  onFiltersChange,
  revealRequest,
  onRevealComplete,
  defaultHideEmpty = false,
  hideEmpty: controlledHideEmpty,
  onHideEmptyChange,
}: BoardViewProps) {
  const [internalFilters, setInternalFilters] = useState<BoardLocalFilters>(DEFAULT_BOARD_LOCAL_FILTERS)
  const activeFilters = filters ?? internalFilters
  const rootFilter = activeFilters.rootId
  const templateFilter = activeFilters.templateId
  const updateFilters = (patch: Partial<BoardLocalFilters>) => {
    if (filters) onFiltersChange?.({ ...filters, ...patch })
    else setInternalFilters((current) => ({ ...current, ...patch }))
  }
  const [internalHideEmpty, setInternalHideEmpty] = useState(defaultHideEmpty)
  const hideEmpty = controlledHideEmpty ?? internalHideEmpty
  const setHideEmpty = (value: boolean) => {
    onHideEmptyChange?.(value)
    setInternalHideEmpty(value)
  }
  const [overflowWorkflows, setOverflowWorkflows] = useState<ReadonlySet<string>>(new Set())
  const [mode, setMode] = useState<'stages' | 'dependencies'>(() => loadDependencyGraphScene()?.mode ?? 'stages')
  const now = useMemo(() => new Date(), [snapshot])
  const allRoots = getTaskMap(snapshot).map((node) => node.task)
  const selectedRoot = allRoots.some((task) => task.id === rootFilter) ? rootFilter : 'all'
  const containerIds = useMemo(() => new Set(
    snapshot.tasks.flatMap((task) => task.parentId ? [task.parentId] : []),
  ), [snapshot.tasks])
  const boardEligibleIds = useMemo(
    () => getBoardEligibleTaskIds(snapshot, { rootId: rootFilter, templateId: templateFilter }),
    [snapshot, rootFilter, templateFilter],
  )
  const eligible = (task: Task) => boardEligibleIds.has(task.id)
    && (!visibleTaskIds || visibleTaskIds.has(task.id))
  const visibleLeaves = snapshot.tasks.filter((task) => !containerIds.has(task.id) && eligible(task))
  const visibleParents = snapshot.tasks.filter((task) => containerIds.has(task.id) && eligible(task))
  const graphModel = useMemo(() => {
    const graphTaskIds = new Set(snapshot.tasks.filter((task) => eligible(task)).map((task) => task.id))
    return buildDependencyGraph(snapshot, graphTaskIds)
  }, [snapshot, rootFilter, templateFilter, visibleTaskIds])

  useEffect(() => saveDependencyGraphScene({ mode }), [mode])

  useLayoutEffect(() => {
    const next = new Set<string>()
    document.querySelectorAll<HTMLElement>('.board-stages').forEach((el) => {
      const workflowId = el.getAttribute('data-workspace-scroller')?.split(':')[1]
      if (workflowId && el.scrollWidth > el.clientWidth) next.add(workflowId)
    })
    setOverflowWorkflows(next)
  }, [snapshot, mode, hideEmpty, templateFilter])

  const changeStage: StageChange = (taskId, templateId, stageId) => {
    if (submitting) return
    const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
    const stage = getWorkflow(templateId).stages.find((candidate) => candidate.id === stageId)
    if (!task || containerIds.has(taskId) || task.templateId !== templateId || !stage || task.stageId === stageId
      || isClosedLifecycle(task.lifecycle)) return
    if (getStageRank(templateId, stageId) > getStageRank(templateId, task.stageId)
      && !confirmBlockedException('推进', getAvailability(snapshot, taskId).status === 'blocked')) return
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
      <div className="board-mode-tabs" role="tablist" aria-label="看板模式">
        <button type="button" role="tab" aria-selected={mode === 'stages'} className={mode === 'stages' ? 'active' : ''} onClick={() => setMode('stages')}>阶段看板</button>
        <button type="button" role="tab" aria-selected={mode === 'dependencies'} className={mode === 'dependencies' ? 'active' : ''} onClick={() => setMode('dependencies')}>依赖总览</button>
      </div>
      <div className="board-filters" aria-label="看板筛选">
        <label>
          按目标筛选
          <select aria-label="按目标筛选" value={selectedRoot} onChange={(event) => updateFilters({ rootId: event.target.value })}>
            <option value="all">全部目标</option>
            {allRoots.map((task) => (
              <option key={task.id} value={task.id}>{formatTaskTitle(task)}</option>
            ))}
          </select>
        </label>
        <label>
          按工作流筛选
          <select
            aria-label="按工作流筛选"
            value={templateFilter}
            onChange={(event) => updateFilters({ templateId: event.target.value as 'all' | WorkflowId })}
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
      <p className="visually-hidden">{mode === 'stages'
        ? '每张可执行任务只按自己的阶段出现；父任务仅汇总真实子项。拖动卡片或使用阶段菜单提交人工阶段变更。'
        : '实线箭头表示完成先后，虚线表示不阻塞的关联；父子分组来自真实层级。'}</p>

      {mode === 'dependencies' ? (
        <DependencyGraph
          model={graphModel}
          selectedTaskId={selectedTaskId}
          onSelectTask={onSelectTask}
          onEditTask={onEditTask}
          revealRequest={revealRequest}
          onRevealComplete={onRevealComplete}
          onClearFilters={() => {
            updateFilters(DEFAULT_BOARD_LOCAL_FILTERS)
            onClearFilters?.()
          }}
        />
      ) : (
        <>
      {visibleParents.length > 0 && (
        <section className="board-parent-rollups" aria-label="目标汇总">
          <div className="board-section-heading">
            <h3>目标汇总</h3>
            <p className="visually-hidden">仅汇总真实子项，不推断父任务阶段。</p>
          </div>
          <div className="parent-rollup-grid">
            {visibleParents.map((task) => (
              <ParentRollup
                key={task.id}
                task={task}
                snapshot={snapshot}
                now={now}
                submitCommand={submitCommand}
                submitting={submitting}
                onEditTask={onEditTask}
                onCreateRelated={onCreateRelated}
              />
            ))}
          </div>
        </section>
      )}

      <DndContext onDragEnd={dragEnd}>
        {(Object.keys(WORKFLOWS) as WorkflowId[])
          .filter((workflowId) => templateFilter === 'all' || templateFilter === workflowId)
          .map((workflowId) => {
            const workflow = getWorkflow(workflowId)
            const stageTasks = workflow.stages.map((stage) => ({
              stage,
              tasks: visibleLeaves.filter((task) => task.templateId === workflowId && task.stageId === stage.id),
            }))
            const visibleStages = stageTasks.filter(({ tasks }) => !hideEmpty || tasks.length > 0)
            return (
              <section className="board-workflow" aria-label={`${workflow.label}看板`} key={workflowId}>
                <h3>{workflow.label}</h3>
                <div className="board-stages" role="group" tabIndex={visibleStages.length > 0 ? 0 : -1} aria-label={`${workflow.label}阶段横向滚动区`} data-workspace-scroller={`board-stages:${workflowId}`}>
                  {visibleStages.map(({ stage, tasks }) => (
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
                      onCreateRelated={onCreateRelated}
                    />
                  ))}
                </div>
                {overflowWorkflows.has(workflowId) && (
                  <div className="board-stage-nav" role="navigation" aria-label={`${workflow.label}阶段定位`}>
                    {visibleStages.map(({ stage }) => (
                      <button
                        key={stage.id}
                        type="button"
                        onClick={() => document
                          .querySelector(`[data-workspace-scroller="board-stages:${workflowId}"] [aria-label="${workflow.label}：${stage.label}"]`)
                          ?.scrollIntoView({ inline: 'start', block: 'nearest' })}
                      >{stage.label}</button>
                    ))}
                  </div>
                )}
              </section>
            )
          })}
      </DndContext>
        </>
      )}
    </div>
  )
}
