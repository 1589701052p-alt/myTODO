import { describe, expect, it } from 'vitest'
import type { Task } from '../src/shared/model'
import { formatTaskStage } from '../src/web/view-models/task-display'
import { makeTask } from './factories'

function withTemplate(templateId: unknown, stageId = 'work'): Task {
  return makeTask({ templateId: templateId as Task['templateId'], stageId })
}

describe('formatTaskStage runtime-safe workflow lookup', () => {
  it.each([
    'not-a-workflow',
    '',
    'SIMPLE',
    'development-v2',
  ])('does not throw for unknown templateId %j and falls back to 未知阶段', (templateId) => {
    expect(() => formatTaskStage(withTemplate(templateId))).not.toThrow()
    expect(formatTaskStage(withTemplate(templateId))).toBe('未知阶段')
    expect(formatTaskStage(withTemplate(templateId, 'not-a-stage'))).toBe('未知阶段')
  })

  it('does not throw when templateId is missing at runtime either', () => {
    for (const missing of [undefined, null]) {
      expect(() => formatTaskStage(withTemplate(missing))).not.toThrow()
      expect(formatTaskStage(withTemplate(missing))).toBe('未知阶段')
    }
  })

  it('keeps every legal workflow stage label byte-identical', () => {
    expect(formatTaskStage(makeTask({ templateId: 'simple', stageId: 'work' }))).toBe('进行中')
    expect(formatTaskStage(makeTask({ templateId: 'simple', stageId: 'acceptance' }))).toBe('待验收')
    const developmentLabels: Record<string, string> = {
      clarify: '明确目标与拆分',
      implement: '实现',
      build: '编译或基础验证',
      'self-review': '自查与 AI 代码复查',
      review: '他人检视',
      rework: '按意见修改',
      merge: '合入',
      verify: '合入后验证',
      acceptance: '待验收',
    }
    for (const [stageId, label] of Object.entries(developmentLabels)) {
      expect(formatTaskStage(makeTask({ templateId: 'development', stageId }))).toBe(label)
    }
    expect(formatTaskStage(makeTask({ templateId: 'simple', stageId: 'not-a-stage' }))).toBe('未知阶段')
    expect(formatTaskStage(makeTask({ templateId: 'development', stageId: 'not-a-stage' }))).toBe('未知阶段')
  })
})
