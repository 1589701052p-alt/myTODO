import { describe, expect, it } from 'vitest'
import { getTaskMap } from '../src/shared/task-map'
import type { Dependency, Task, WorkspaceSnapshot } from '../src/shared/model'
import { makeTask } from './factories'

function snapshot(tasks: Task[], dependencies: Dependency[] = []): WorkspaceSnapshot {
  return { revision: 0, tasks, dependencies, progressEntries: [] }
}

function dependency(
  id: string,
  predecessorId: string,
  successorId: string,
  source: Dependency['source'],
): Dependency {
  return {
    id, predecessorId, successorId, kind: 'finish-to-start', source, revision: 0,
  }
}

describe('task map projection', () => {
  it('nests children in deterministic sibling order without duplicating cross-dependencies', () => {
    const root = makeTask({ id: 'root', order: 1 })
    const laterChild = makeTask({ id: 'later-child', parentId: 'root', order: 4 })
    const firstChild = makeTask({ id: 'first-child', parentId: 'root', order: 2 })
    const tiedChild = makeTask({ id: 'tied-child', parentId: 'root', order: 2 })
    const grandchild = makeTask({ id: 'grandchild', parentId: 'first-child', order: 0 })
    const earlierRoot = makeTask({ id: 'earlier-root', order: 0 })
    const input = snapshot(
      [laterChild, root, tiedChild, grandchild, earlierRoot, firstChild],
      [
        dependency('cross-1', 'grandchild', 'later-child', 'human-report'),
        dependency('cross-2', 'earlier-root', 'later-child', 'ai-suggested'),
      ],
    )

    const map = getTaskMap(input)

    expect(map.map((node) => node.task.id)).toEqual(['earlier-root', 'root'])
    expect(map[1].children.map((node) => node.task.id)).toEqual([
      'first-child', 'tied-child', 'later-child',
    ])
    expect(map[1].children[0].children.map((node) => node.task.id)).toEqual(['grandchild'])
    const projectedIds = [
      ...map.map(function flatten(node): string[] {
        return [node.task.id, ...node.children.flatMap(flatten)]
      }),
    ].flat()
    expect(projectedIds.sort()).toEqual([
      'earlier-root', 'first-child', 'grandchild', 'later-child', 'root', 'tied-child',
    ])
  })

  it('separates confirmed predecessor IDs from non-blocking AI suggestions', () => {
    const predecessor = makeTask({ id: 'predecessor' })
    const suggestedPredecessor = makeTask({ id: 'suggested-predecessor' })
    const successor = makeTask({ id: 'successor' })
    const unrelated = makeTask({ id: 'unrelated' })
    const input = snapshot(
      [predecessor, suggestedPredecessor, successor, unrelated],
      [
        dependency('confirmed-edge', 'predecessor', 'successor', 'human-report'),
        dependency('suggested-edge', 'suggested-predecessor', 'successor', 'ai-suggested'),
        dependency('outgoing-edge', 'successor', 'unrelated', 'human-report'),
      ],
    )

    const map = getTaskMap(input)
    const node = map.find((candidate) => candidate.task.id === 'successor')

    expect(node?.confirmedDependencyIds).toEqual(['predecessor'])
    expect(node?.suggestedDependencyIds).toEqual(['suggested-predecessor'])
  })

  it('retains waiting and blocked-person summaries on the projected task', () => {
    const waitingFor = {
      person: 'Reviewer', since: '2026-01-01', nextFollowUp: '2026-02-01', note: 'MR review',
    }
    const input = snapshot([makeTask({
      id: 'waiting', waitingFor, blockedPeople: ['Release owner', 'QA owner'],
    })])

    const node = getTaskMap(input)[0]

    expect(node.task.waitingFor).toEqual(waitingFor)
    expect(node.task.blockedPeople).toEqual(['Release owner', 'QA owner'])
  })

  it('adds completeness badges and marks detached origin tasks', () => {
    const incomplete = makeTask({
      id: 'incomplete', outcome: '  ', nextAction: '', originTaskId: 'origin',
      criteria: [{ id: 'optional', text: 'Optional', required: false, satisfied: false }],
    })
    const complete = makeTask({
      id: 'complete', outcome: 'Accepted result', nextAction: 'Run verification',
      criteria: [{ id: 'required', text: 'Required', required: true, satisfied: false }],
    })
    const ordinaryRoot = makeTask({
      id: 'ordinary-root', outcome: 'Outcome', nextAction: 'Action',
      criteria: [{ id: 'required', text: 'Required', required: true, satisfied: true }],
    })

    const map = getTaskMap(snapshot([incomplete, complete, ordinaryRoot]))

    expect(map.find((node) => node.task.id === 'incomplete')?.badges).toEqual([
      'missing-outcome', 'missing-next-action', 'missing-required-criteria', 'detached-origin',
    ])
    expect(map.find((node) => node.task.id === 'complete')?.badges).toEqual([])
    expect(map.find((node) => node.task.id === 'ordinary-root')?.badges).toEqual([])
  })

  it('returns independent task and collection values without mutating the snapshot', () => {
    const child = makeTask({ id: 'child', parentId: 'root', order: 0 })
    const root = makeTask({ id: 'root', title: 'Original', order: 0 })
    const input = snapshot([root, child])
    const before = structuredClone(input)

    const map = getTaskMap(input)
    map[0].task.title = 'Changed in projection'
    map[0].task.blockedPeople.push('Someone')
    map[0].children.pop()

    expect(input).toEqual(before)
    expect(getTaskMap(input)[0].task.title).toBe('Original')
    expect(getTaskMap(input)[0].children).toHaveLength(1)
  })
})
