import { useState } from 'react'
import type { Operation } from '../../../shared/commands'
import type { Task } from '../../../shared/model'
import type { WorkspaceAction } from '../../workspace/types'
import { lifecycleOperation, lifecyclePermissions } from './LifecycleActions'

export interface CardMenuProps {
  task: Task
  submitting: boolean
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  onOpenFullEditor: () => void
  onShowHistory: () => void
  onSelectAction: (action: WorkspaceAction) => void
  /** Clears the stored drag position and returns the card to its default inset. */
  onResetPosition: () => void
  onRequestDelete?: (taskId: string) => void
  /** The folded 最近动态 panel is toggled here, never auto-expanded by task status. */
  dynamicsOpen: boolean
  dynamicsPanelId: string
  onToggleDynamics: () => void
}

const lifecycleReasons: Record<'archive' | 'restore' | 'reopen' | 'discard', string> = {
  archive: '归档任务',
  restore: '恢复任务',
  reopen: '重开任务',
  discard: '废弃任务',
}

/**
 * The ⋯ menu: low-frequency entries and a state-gated lifecycle group.
 * Relations live in their own always-visible card section, not behind ⋯;
 * 最近动态 is a truthful toggle for the panel below that stack.
 */
export function CardMenu({
  task,
  submitting,
  submitCommand,
  onOpenFullEditor,
  onShowHistory,
  onSelectAction,
  onResetPosition,
  onRequestDelete,
  dynamicsOpen,
  dynamicsPanelId,
  onToggleDynamics,
}: CardMenuProps) {
  const [pending, setPending] = useState(false)
  const { canArchive, canDiscard, canRestore, canReopen, canComplete } = lifecyclePermissions(task)
  const disabled = pending || submitting

  const runLifecycle = async (kind: 'archive' | 'restore' | 'reopen' | 'discard') => {
    if (pending) return
    setPending(true)
    try {
      await submitCommand([lifecycleOperation(kind, task.id)], lifecycleReasons[kind])
    } finally {
      setPending(false)
    }
  }

  const requestDelete = () => {
    if (pending || !onRequestDelete) return
    if (!window.confirm('确定永久删除该任务吗？删除前可在修改历史中撤销。')) return
    onRequestDelete(task.id)
  }

  return (
    <div className="task-card-more-menu card-menu" role="group" aria-label="任务操作">
      <div className="card-menu-group" role="group" aria-label="更多">
        <button
          type="button"
          className="card-menu-item"
          aria-expanded={dynamicsOpen}
          aria-controls={dynamicsPanelId}
          onClick={onToggleDynamics}
        >最近动态</button>
        <button
          type="button"
          className="card-menu-item"
          onClick={onResetPosition}
        >重置位置</button>
        <button
          type="button"
          className="card-menu-item"
          data-inspector-action="details"
          onClick={onOpenFullEditor}
        >打开完整编辑器</button>
        <button
          type="button"
          className="card-menu-item"
          onClick={onShowHistory}
        >查看完整修改历史</button>
      </div>
      <div className="card-menu-group" role="group" aria-label="生命周期">
        <span className="card-menu-label" aria-hidden="true">生命周期</span>
        {canReopen && (
          <button type="button" className="card-menu-item" disabled={disabled}
            onClick={() => { void runLifecycle('reopen') }}>重开任务</button>
        )}
        {canComplete && (
          <button type="button" className="card-menu-item" data-inspector-action="complete"
            onClick={() => onSelectAction('complete')}>完成任务</button>
        )}
        {canArchive && (
          <button type="button" className="card-menu-item" disabled={disabled}
            onClick={() => { void runLifecycle('archive') }}>归档任务</button>
        )}
        {canRestore && (
          <button type="button" className="card-menu-item" disabled={disabled}
            onClick={() => { void runLifecycle('restore') }}>恢复任务</button>
        )}
        {canDiscard && (
          <button type="button" className="card-menu-item" disabled={disabled}
            onClick={() => { void runLifecycle('discard') }}>废弃任务</button>
        )}
        {onRequestDelete && (
          <button type="button" className="card-menu-item card-menu-danger" aria-label="卡片永久删除"
            onClick={requestDelete}>永久删除</button>
        )}
      </div>
    </div>
  )
}
