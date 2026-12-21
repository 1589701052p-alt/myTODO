import type { WorkflowId } from './model'

export interface WorkflowStage {
  id: string
  label: string
  allowsRework?: boolean
  requiresOwnerCompletion?: boolean
}

export interface Workflow {
  id: WorkflowId
  label: string
  stages: WorkflowStage[]
}

export const WORKFLOWS: Record<WorkflowId, Workflow> = {
  development: {
    id: 'development',
    label: '开发流程',
    stages: [
      { id: 'clarify', label: '明确目标与拆分' },
      { id: 'implement', label: '实现' },
      { id: 'build', label: '编译或基础验证' },
      { id: 'self-review', label: '自查与 AI 代码复查' },
      { id: 'review', label: '他人检视', allowsRework: true },
      { id: 'rework', label: '按意见修改' },
      { id: 'merge', label: '合入' },
      { id: 'verify', label: '合入后验证' },
      { id: 'acceptance', label: '待验收', requiresOwnerCompletion: true },
    ],
  },
  simple: {
    id: 'simple',
    label: '简单流程',
    stages: [
      { id: 'work', label: '进行中' },
      { id: 'acceptance', label: '待验收', requiresOwnerCompletion: true },
    ],
  },
}

export function getWorkflow(id: WorkflowId): Workflow {
  return WORKFLOWS[id]
}

export function getStageRank(workflowId: WorkflowId, stageId: string): number {
  return getWorkflow(workflowId).stages.findIndex((stage) => stage.id === stageId)
}
