import { describe, expect, it } from 'vitest'
import { WORKFLOWS, getStageRank, getWorkflow } from '../src/shared/workflows'

describe('workflow templates', () => {
  it('keeps development and simple stages in their contractual order', () => {
    expect(WORKFLOWS.development.stages.map((stage) => stage.id)).toEqual([
      'clarify',
      'implement',
      'build',
      'self-review',
      'review',
      'rework',
      'merge',
      'verify',
      'acceptance',
    ])
    expect(WORKFLOWS.simple.stages.map((stage) => stage.id)).toEqual([
      'work',
      'acceptance',
    ])
  })

  it('exposes workflow lookup and zero-based stage ranks', () => {
    expect(getWorkflow('simple')).toBe(WORKFLOWS.simple)
    expect(getStageRank('development', 'clarify')).toBe(0)
    expect(getStageRank('development', 'self-review')).toBe(3)
    expect(getStageRank('development', 'acceptance')).toBe(8)
    expect(getStageRank('simple', 'acceptance')).toBe(1)
  })

  it('allows review rework and reserves owner completion for acceptance', () => {
    const review = WORKFLOWS.development.stages.find((stage) => stage.id === 'review')
    expect(review?.allowsRework).toBe(true)

    const ownerCompletionStages = Object.values(WORKFLOWS).flatMap((workflow) =>
      workflow.stages
        .filter((stage) => stage.requiresOwnerCompletion)
        .map((stage) => `${workflow.id}:${stage.id}`),
    )
    expect(ownerCompletionStages).toEqual(['development:acceptance', 'simple:acceptance'])
  })
})
