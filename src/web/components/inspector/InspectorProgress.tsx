import { useEffect, useRef, useState } from 'react'
import type { Operation } from '../../../shared/commands'
import type { Task } from '../../../shared/model'
import type { ProgressSummary } from '../../../shared/progress-summary'
import { formatEvidenceAge, formatLatestEvidence } from '../../view-models/task-display'
import { confirmBlockedException } from '../../confirm-blocked-action'
import {
  buildChecklistToggleOperation,
  buildCompletionOperation,
  buildCriterionToggleOperation,
} from './inspector-operations'

export interface InspectorProgressProps {
  task: Task
  summary: ProgressSummary
  submitCommand: (operations: Operation[], reason?: string) => Promise<boolean>
  submitting: boolean
  blocked?: boolean
  onDirtyChange: (dirty: boolean) => void
}

export function InspectorProgress({
  task,
  summary,
  submitCommand,
  submitting,
  blocked = false,
  onDirtyChange,
}: InspectorProgressProps) {
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const [overrideReason, setOverrideReason] = useState('')
  const [completionError, setCompletionError] = useState('')
  const [notice, setNotice] = useState('')
  const needsOverride = task.criteria.some((criterion) => criterion.required && !criterion.satisfied)
  const latestEvidence = summary.latestEvidence
  const disabled = submitting || pending

  useEffect(() => {
    onDirtyChange(overrideReason.length > 0)
  }, [overrideReason, onDirtyChange])

  const run = async (operations: Operation[], reason: string): Promise<boolean> => {
    if (pendingRef.current || submitting) return false
    pendingRef.current = true
    setPending(true)
    setNotice('')
    try {
      return await submitCommand(operations, reason)
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }

  const toggleChecklist = async (itemId: string) => {
    if (await run([buildChecklistToggleOperation(task, itemId)], '更新执行清单')) setNotice('执行清单已更新')
  }

  const toggleCriterion = async (criterionId: string, satisfied: boolean) => {
    if (await run([buildCriterionToggleOperation(task.id, criterionId, satisfied)], '更新完成条件')) {
      setNotice('完成条件已更新')
    }
  }

  const complete = async () => {
    if (needsOverride && !overrideReason.trim()) {
      setCompletionError('必需完成条件尚未全部满足，请填写完成覆盖原因。')
      return
    }
    setCompletionError('')
    if (!confirmBlockedException('完成', blocked)) return
    if (await run([buildCompletionOperation(task.id, needsOverride, overrideReason)], '确认任务完成')) {
      setOverrideReason('')
      setNotice('任务已由所有者确认完成')
    }
  }

  return (
    <section className="inspector-section inspector-progress" aria-labelledby="inspector-progress-heading">
      <h3 id="inspector-progress-heading">真实进展、执行与验收</h3>
      <div className="inspector-latest-evidence">
        <h4>最近外部证据</h4>
        {latestEvidence ? (
          <>
            <p>{formatLatestEvidence(latestEvidence, new Date())}</p>
            <p>证据说明：{latestEvidence.summary}</p>
            <p>来源：{latestEvidence.externalRef?.label || '未注明来源'}</p>
            <p>观察时间：{latestEvidence.observedAt}（{formatEvidenceAge(latestEvidence.observedAt, new Date())}）</p>
            {latestEvidence.conflict && <p className="inspector-conflict">证据存在冲突，需人工核对</p>}
          </>
        ) : <p>暂无外部证据</p>}
      </div>
      <fieldset className="inspector-toggle-list">
        <legend>执行清单</legend>
        {task.checklist.length === 0 ? <p>暂无执行清单</p> : task.checklist.map((item) => (
          <label key={item.id}>
            <input
              type="checkbox"
              checked={item.done}
              disabled={disabled}
              aria-label={`清单项：${item.text}`}
              onChange={() => { void toggleChecklist(item.id) }}
            />
            <span>{item.text}（{item.done ? '已完成' : '未完成'}）</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="inspector-toggle-list">
        <legend>完成条件</legend>
        {task.criteria.length === 0 ? <p>暂无完成条件</p> : task.criteria.map((criterion) => (
          <label key={criterion.id}>
            <input
              type="checkbox"
              checked={criterion.satisfied}
              disabled={disabled}
              aria-label={`${criterion.required ? '必需完成条件' : '完成条件'}：${criterion.text}`}
              onChange={() => { void toggleCriterion(criterion.id, !criterion.satisfied) }}
            />
            <span>{criterion.text}（{criterion.required ? '必需' : '可选'}，{criterion.satisfied ? '已满足' : '未满足'}）</span>
          </label>
        ))}
      </fieldset>
      <p className="inspector-permission-note">
        完成只能由本地所有者确认；AI 自动推进中间阶段：{task.allowAiStageAdvance ? '已允许' : '未允许'}。
      </p>
      {task.stageId === 'acceptance' && task.lifecycle !== 'done' && task.lifecycle !== 'discarded' && (
        <section className="completion-panel" aria-label="所有者验收">
          <h4>所有者验收</h4>
          {needsOverride && (
            <label>
              完成覆盖原因
              <textarea disabled={pending} value={overrideReason} onChange={(event) => {
                setOverrideReason(event.target.value)
                setCompletionError('')
                setNotice('')
              }} />
            </label>
          )}
          {completionError && <p className="field-error" role="alert">{completionError}</p>}
          <button type="button" className="primary-button" disabled={disabled} onClick={() => { void complete() }}>
            {pending ? '正在提交…' : '确认完成'}
          </button>
        </section>
      )}
      {notice && <p className="inspector-notice" role="status">{notice}</p>}
    </section>
  )
}
