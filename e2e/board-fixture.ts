import type { Task, WorkspaceSnapshot } from '../src/shared/model'
import { populatedExecutionSnapshot } from './execution-fixture'

const tasks: Task[] = populatedExecutionSnapshot.tasks.map((task) => {
  if (task.id === 'layout-goal') {
    return { ...task, stageId: 'implement', title: '工作台父目标（实现阶段）' }
  }
  if (task.id === 'layout-task-1') {
    return {
      ...task,
      stageId: 'acceptance',
      title: '验收子任务：所有者确认真实接口结果',
      nextAction: '由所有者核对证据并完成验收',
    }
  }
  if (task.id === 'layout-task-2') {
    return {
      ...task,
      stageId: 'implement',
      title: '超长接口任务标题用于确认卡片有界且完整标题仍可阅读：批量鉴权、重试、审计、回滚与验收 MR !12345',
    }
  }
  if (task.id === 'layout-task-3') {
    return {
      ...task,
      stageId: 'review',
      waitingFor: { person: '王检视', since: '2026-11-18', nextFollowUp: '2026-11-20', note: '等待第二轮检视' },
    }
  }
  return task
})

export const populatedBoardSnapshot: WorkspaceSnapshot = {
  ...populatedExecutionSnapshot,
  tasks,
  dependencies: [{
    id: 'board-blocker',
    predecessorId: 'layout-task-2',
    successorId: 'layout-task-1',
    kind: 'finish-to-start',
    source: 'human-report',
    revision: 0,
  }],
}
