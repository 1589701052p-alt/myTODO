import type { WorkspaceAction } from '../workspace/types'

const actionLabels: Record<WorkspaceAction, { short: string; verb: string }> = {
  progress: { short: '进展', verb: '记录进展' },
  evidence: { short: '证据', verb: '添加证据' },
  waiting: { short: '等待', verb: '设置等待' },
  details: { short: '详情', verb: '查看详情' },
  stage: { short: '阶段', verb: '推进阶段' },
  complete: { short: '完成', verb: '确认完成' },
}

export interface QuickActionButtonProps {
  action: WorkspaceAction
  title: string
  clarification?: boolean
  onAction: (action: WorkspaceAction) => void
}

export function QuickActionButton({ action, title, clarification = false, onAction }: QuickActionButtonProps) {
  const labels = actionLabels[action]
  const isClarification = clarification && action === 'details'
  return (
    <button
      type="button"
      className="quick-action-button"
      aria-label={`${isClarification ? '补充下一行动' : labels.verb}：${title}`}
      onClick={() => onAction(action)}
    >
      {isClarification ? '补充下一行动' : labels.short}
    </button>
  )
}
