import type { ReactNode } from 'react'

export type WorkspaceStatusKind = 'loading'
  | 'empty'
  | 'no-results'
  | 'load-error'
  | 'stale'
  | 'offline'
  | 'saving'
  | 'save-error'
  | 'preference-save-error'

const statusCopy: Record<WorkspaceStatusKind, { title: string; description: string }> = {
  loading: {
    title: '正在加载工作台',
    description: '正在首次加载任务数据，请稍候…',
  },
  empty: {
    title: '工作区为空',
    description: '还没有任务，请使用“新建任务”开始安排当前工作。',
  },
  'no-results': {
    title: '没有匹配的任务',
    description: '当前工作区有任务，但没有符合搜索或筛选条件的结果。请调整条件。',
  },
  'load-error': {
    title: '工作台加载失败',
    description: '尚未加载到任务数据，请检查连接后重试。',
  },
  stale: {
    title: '刷新失败，显示旧数据',
    description: '当前仍显示上次成功加载的数据，未清空或覆盖旧内容。请稍后重试同步。',
  },
  offline: {
    title: '当前离线',
    description: '可以继续查看已加载的数据；恢复网络后再同步修改。',
  },
  saving: {
    title: '正在保存修改',
    description: '请稍候，保存完成前请勿重复提交。',
  },
  'save-error': {
    title: '保存失败',
    description: '修改尚未保存，当前内容和旧数据仍会保留。请解决错误后重试。',
  },
  'preference-save-error': {
    title: '偏好保存失败',
    description: '筛选或聚焦修改仅在本次页面有效，浏览器重启后可能丢失。',
  },
}

export interface StatusMessageProps {
  kind: WorkspaceStatusKind
  detail?: string
  children?: ReactNode
  onRetry?: () => void
  onClearFilters?: () => void
}

export function StatusMessage({ kind, detail, children, onRetry, onClearFilters }: StatusMessageProps) {
  const copy = statusCopy[kind]
  const isError = kind === 'load-error' || kind === 'stale'
    || kind === 'save-error' || kind === 'preference-save-error'
  return (
    <section
      className={`status-message status-${kind}`}
      role={isError ? 'alert' : 'status'}
      aria-label={copy.title}
    >
      <div>
        <strong>{copy.title}</strong>
        <p>{copy.description}</p>
        {detail && <p className="status-detail">{detail}</p>}
      </div>
      {(onRetry || onClearFilters || children) && (
        <div className="status-actions">
          {onRetry && <button type="button" className="secondary-button" onClick={onRetry}>重试</button>}
          {onClearFilters && (
            <button type="button" className="secondary-button" onClick={onClearFilters}>
              清除搜索和筛选
            </button>
          )}
          {children}
        </div>
      )}
    </section>
  )
}
