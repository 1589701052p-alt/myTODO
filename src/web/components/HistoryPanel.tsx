import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeSet, EntityChange, Operation } from '../../shared/commands'
import { formatShortDate, formatShortDateTime } from '../../shared/date-display'
import { WORKFLOWS } from '../../shared/workflows'
import { getChangeSets } from '../api'
import { operationLabel, type Workbench } from '../useWorkbench'

export interface HistoryPanelProps {
  submitCommand: Workbench['submitCommand']
  submitting?: boolean
  workspaceRevision: number
}

type Entity = NonNullable<EntityChange['before']>

const fieldLabels: Record<string, string> = {
  parentId: '上级任务',
  originTaskId: '来源任务',
  order: '排序位置',
  title: '标题',
  description: '描述',
  outcome: '预期成果',
  nextAction: '下一步行动',
  templateId: '工作流',
  stageId: '阶段',
  lifecycle: '生命周期',
  criteria: '完成标准',
  checklist: '检查清单',
  priority: '优先级',
  plannedStart: '计划开始',
  plannedEnd: '计划结束',
  hardDue: '截止',
  softDue: '软提醒',
  estimateMinutes: '预计时长（分钟）',
  remainingMinutes: '剩余时长（分钟）',
  progressCurrent: '进度当前值',
  progressTotal: '进度总数',
  progressMode: '进度确认方式',
  allowAiStageAdvance: '允许 AI 推进阶段',
  waitingFor: '等待事项',
  blockedPeople: '阻塞人员',
  externalRefs: '外部关联',
  predecessorId: '前置任务',
  successorId: '后续任务',
  kind: '类型',
  source: '来源',
  taskId: '所属任务',
  summary: '进展摘要',
  observedStageId: '观察到的阶段',
  externalRef: '外部进展',
  observedAt: '观察时间',
  conflict: '存在冲突',
}

const valueLabels: Record<string, string> = {
  development: '开发流程',
  simple: '简单流程',
  inbox: '收集箱',
  active: '进行中',
  done: '已完成',
  archived: '已归档',
  discarded: '已废弃',
  low: '低',
  normal: '普通',
  high: '高',
  urgent: '紧急',
  'human-report': '人工报告',
  'ai-verify': 'AI 验证',
  hybrid: '人工与 AI 混合',
  'ai-note': 'AI 记录',
  'external-evidence': '外部进展',
  system: '系统自动',
  'ai-suggested': 'AI 建议',
  'finish-to-start': '完成后开始',
}

const stageLabels = new Map(
  Object.values(WORKFLOWS).flatMap((workflow) =>
    workflow.stages.map((stage) => [stage.id, stage.label] as const)),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function actorLabel(changeSet: ChangeSet): string {
  return `${changeSet.actor.type === 'ai' ? 'AI' : '人工'}（${changeSet.actor.id}）`
}

function formatTimestamp(value: string): string {
  return formatShortDateTime(value, true)
}

function buildTaskTitles(changeSets: ChangeSet[]): Map<string, string> {
  const titles = new Map<string, string>()
  for (const changeSet of changeSets) {
    for (const change of changeSet.changes) {
      if (change.entityType !== 'task') continue
      const task = (change.after ?? change.before) as Entity
      if (isRecord(task) && typeof task.title === 'string') {
        titles.set(change.entityId, task.title || '未命名任务')
      }
    }
  }
  return titles
}

function formatObject(value: Record<string, unknown>): string {
  if (typeof value.text === 'string') {
    const details = [
      value.required === true ? '必选' : null,
      value.satisfied === true ? '已完成' : value.satisfied === false ? '未完成' : null,
      value.done === true ? '已完成' : value.done === false ? '未完成' : null,
    ].filter((detail): detail is string => detail !== null)
    return `${value.text}${details.length > 0 ? `（${details.join('，')}）` : ''}`
  }
  if (typeof value.label === 'string') {
    return `${value.label}${typeof value.url === 'string' && value.url ? `（${value.url}）` : ''}`
  }
  if (typeof value.person === 'string') {
    const details = [
      typeof value.since === 'string' ? `自 ${formatShortDate(value.since)}` : null,
      typeof value.note === 'string' && value.note ? value.note : null,
    ].filter((detail): detail is string => detail !== null)
    return `${value.person}${details.length > 0 ? `（${details.join('；')}）` : ''}`
  }
  return '已更新'
}

function formatValue(
  field: string,
  value: unknown,
  taskTitles: ReadonlyMap<string, string>,
): string {
  if (value === null || value === undefined) return '无'
  if (typeof value === 'string') {
    if (!value) return '（空）'
    if (['parentId', 'originTaskId', 'predecessorId', 'successorId', 'taskId'].includes(field)) {
      return taskTitles.get(value) ?? '相关任务信息不可用'
    }
    if (field === 'stageId' || field === 'observedStageId') {
      return stageLabels.get(value) ?? value
    }
    if (field === 'plannedStart' || field === 'plannedEnd' || field === 'hardDue' || field === 'softDue') {
      return formatShortDate(value)
    }
    if (field === 'observedAt') return formatShortDateTime(value)
    return valueLabels[value] ?? value
  }
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return field === 'order' ? String(value + 1) : String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '无'
    return value.map((item) => formatValue(field, item, taskTitles)).join('；')
  }
  if (isRecord(value)) return formatObject(value)
  return String(value)
}

function entityName(change: EntityChange, taskTitles: ReadonlyMap<string, string>): string {
  const entity = change.after ?? change.before
  if (change.entityType === 'task') {
    const title = isRecord(entity) && typeof entity.title === 'string' ? entity.title : ''
    return `任务${title ? `「${title}」` : ''}`
  }
  if (change.entityType === 'dependency') return '任务依赖'
  const taskId = isRecord(entity) && typeof entity.taskId === 'string' ? entity.taskId : null
  const taskTitle = taskId ? taskTitles.get(taskId) : undefined
  return `进展记录${taskTitle ? `（${taskTitle}）` : ''}`
}

function changedFields(before: Entity | null, after: Entity | null): string[] {
  const beforeRecord = (before ?? {}) as unknown as Record<string, unknown>
  const afterRecord = (after ?? {}) as unknown as Record<string, unknown>
  return Array.from(new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]))
    .filter((field) => !['id', 'revision', 'createdAt', 'updatedAt'].includes(field))
    .filter((field) => JSON.stringify(beforeRecord[field]) !== JSON.stringify(afterRecord[field]))
}

function EntityChangeSummary({
  change,
  taskTitles,
}: {
  change: EntityChange
  taskTitles: ReadonlyMap<string, string>
}) {
  const before = change.before as unknown as Record<string, unknown> | null
  const after = change.after as unknown as Record<string, unknown> | null
  const fields = changedFields(change.before, change.after)

  return (
    <section className="history-entity-change">
      <h4>{entityName(change, taskTitles)}</h4>
      {!before || !after ? (
        <p>{before ? '此变更删除了该记录。' : '此变更创建了该记录。'}</p>
      ) : null}
      <dl className="history-diff-list">
        {fields.map((field) => (
          <div className="history-diff-row" key={field}>
            <dt>{fieldLabels[field] ?? '其他信息'}</dt>
            <dd>
              <span>修改前：{formatValue(field, before?.[field], taskTitles)}</span>
              <span>修改后：{formatValue(field, after?.[field], taskTitles)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function HistoryPanel({ submitCommand, submitting = false, workspaceRevision }: HistoryPanelProps) {
  const [changeSets, setChangeSets] = useState<ChangeSet[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [undoingKey, setUndoingKey] = useState<string | null>(null)
  const [undoError, setUndoError] = useState<string | null>(null)
  const mountedRef = useRef(false)
  const loadSequenceRef = useRef(0)

  const loadHistory = useCallback(async () => {
    const sequence = ++loadSequenceRef.current
    setLoading(true)
    try {
      const next = await getChangeSets()
      if (!mountedRef.current || sequence !== loadSequenceRef.current) return
      setChangeSets(next)
      setError(null)
    } catch (loadError) {
      if (!mountedRef.current || sequence !== loadSequenceRef.current) return
      setError(loadError instanceof Error && loadError.message
        ? loadError.message
        : '无法加载修改历史，请稍后重试')
    } finally {
      if (mountedRef.current && sequence === loadSequenceRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void loadHistory()
    return () => {
      mountedRef.current = false
      loadSequenceRef.current += 1
    }
  }, [loadHistory, workspaceRevision])

  const undo = async (changeSetId: string, operationIndex?: number) => {
    const key = operationIndex === undefined ? changeSetId : `${changeSetId}:${operationIndex}`
    setUndoError(null)
    setUndoingKey(key)
    try {
      const operation: Operation = operationIndex === undefined
        ? { type: 'changeset.undo', changeSetId }
        : { type: 'changeset.undo', changeSetId, operationIndex }
      // A history undo is not a "save": suppress the generic command banner and
      // show the server's diagnosis in a local, contextual error instead.
      const succeeded = await submitCommand([operation], undefined, { throwOnError: true, suppressError: true })
      if (succeeded && mountedRef.current) setUndoError(null)
    } catch (undoError) {
      if (mountedRef.current) {
        setUndoError(`无法撤销：${undoError instanceof Error && undoError.message
          ? undoError.message
          : '请检查当前数据后重试'}`)
      }
    } finally {
      if (mountedRef.current) setUndoingKey(null)
    }
  }

  const orderedChangeSets = [...changeSets]
    .sort((left, right) => right.workspaceRevision - left.workspaceRevision)
  // Chain parity: a WHOLE undo KILLS the record it compensates (that is what a
  // redo does); a per-op undo reverts a subset and never kills its target. A
  // record is EFFECTIVE iff no effective record kills it. Killers are always
  // newer than their targets, so one DESCENDING pass resolves the whole chain.
  const killedIds = new Set<string>()
  const undoneIds = new Set<string>()
  const undoneOperations = new Set<string>()
  const partiallyUndoneIds = new Set<string>()
  for (const changeSet of orderedChangeSets) {
    if (typeof changeSet.undoOf !== 'string' || killedIds.has(changeSet.id)) continue
    if (changeSet.undoOperationIndex === undefined) {
      killedIds.add(changeSet.undoOf)
      undoneIds.add(changeSet.undoOf)
    } else {
      undoneOperations.add(`${changeSet.undoOf}:${changeSet.undoOperationIndex}`)
      partiallyUndoneIds.add(changeSet.undoOf)
    }
  }
  const perOperationUndoable = (changeSet: ChangeSet): boolean =>
    changeSet.changes.length > 0
    && changeSet.operations.length > 1
    && changeSet.changes.every((change) => Array.isArray(change.operationIndexes))
  const taskTitles = buildTaskTitles(changeSets)

  return (
    <section className="history-panel" aria-label="修改历史内容">
      <p className="visually-hidden">
        每次原子提交显示为一条变更记录；历史仅供查看和撤销，不可删除。
      </p>
      <p className="history-shortcut-hint">Ctrl+Z 撤销上一步 · Ctrl+Y 重做</p>
      {loading && <p role="status">正在加载修改历史…</p>}
      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void loadHistory()}>重试</button>
        </div>
      )}
      {undoError && (
        <div className="error-banner history-undo-error undo-toast" role="alert">
          <span>{undoError}</span>
          <button type="button" onClick={() => setUndoError(null)}>关闭</button>
        </div>
      )}
      {!loading && !error && changeSets.length === 0 && <p>暂无修改历史。</p>}
      <ol className="history-list" aria-label="变更记录">
        {orderedChangeSets.map((changeSet) => {
          const undone = undoneIds.has(changeSet.id)
          const undoing = undoingKey === changeSet.id
          const showPerOperation = !undone && perOperationUndoable(changeSet)
          // An effective per-op compensation makes the whole-undo preflight
          // impossible: never offer the dead 撤销此变更 button.
          const partiallyUndone = !undone && partiallyUndoneIds.has(changeSet.id)
          return (
            <li key={changeSet.id}>
              <article className="history-entry">
                <div className="history-entry-heading">
                  <div>
                    <h3>{actorLabel(changeSet)}</h3>
                    <p>原因：{changeSet.reason || '未填写'}</p>
                  </div>
                  <div className="history-entry-state">
                    <time dateTime={changeSet.createdAt}>{formatTimestamp(changeSet.createdAt)}</time>
                    {undone && <span className="history-undone-badge">已撤销</span>}
                  </div>
                </div>
                {changeSet.operations.length > 1 && (
                  <p className="history-batch-note">原子批次，共 {changeSet.operations.length} 项操作</p>
                )}
                {showPerOperation && (
                  <ol className="history-operations" aria-label="逐条操作">
                    {changeSet.operations.map((operation, index) => {
                      const label = operationLabel(operation)
                      const key = `${changeSet.id}:${index}`
                      const alreadyUndone = undoneOperations.has(key)
                      const undoingOperation = undoingKey === key
                      return (
                        <li className="history-operation-row" key={key}>
                          <span className="history-operation-label">{label}</span>
                          {alreadyUndone ? (
                            <span className="history-operation-undone">已撤销此操作</span>
                          ) : (
                            <button
                              type="button"
                              className="secondary-button history-operation-undo-button"
                              aria-label={`撤销此操作：${label}`}
                              disabled={submitting || undoingKey !== null}
                              onClick={() => void undo(changeSet.id, index)}
                            >
                              {undoingOperation ? '正在撤销…' : '撤销此操作'}
                            </button>
                          )}
                        </li>
                      )
                    })}
                  </ol>
                )}
                <div className="history-changes">
                  {changeSet.changes.map((change, index) => (
                    <EntityChangeSummary
                      key={`${change.entityType}-${change.entityId}-${index}`}
                      change={change}
                      taskTitles={taskTitles}
                    />
                  ))}
                </div>
                {partiallyUndone && (
                  <p className="history-partial-undo-note">已逐条撤销其中部分操作，整条撤销不可用</p>
                )}
                {!undone && !partiallyUndone && (
                  <button
                    type="button"
                    className="secondary-button history-undo-button"
                    disabled={submitting || undoingKey !== null}
                    onClick={() => void undo(changeSet.id)}
                  >
                    {undoing ? '正在撤销…' : '撤销此变更'}
                  </button>
                )}
              </article>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
