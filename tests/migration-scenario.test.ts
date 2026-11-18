import { describe, expect, it } from 'vitest'
import { CommandService, PermissionDenied } from '../src/server/command-service'
import { exportJson, exportMarkdown } from '../src/server/export'
import { SQLiteStore } from '../src/server/sqlite-store'
import { buildAgenda } from '../src/shared/agenda'
import type { Operation } from '../src/shared/commands'
import { buildGantt } from '../src/shared/gantt'
import { HUMAN_ACTOR, type Actor, type WorkspaceSnapshot } from '../src/shared/model'

const AI_ACTOR: Actor = { type: 'ai', id: 'migration-assistant', sessionId: 'migration-session' }
const COMMAND_NOW = '2026-11-18T10:00:00.000Z'

function createMigrationHarness() {
  const store = new SQLiteStore(':memory:')
  const idCounts = new Map<string, number>()
  const service = new CommandService(store, {
    createId: (kind) => {
      const count = (idCounts.get(kind) ?? 0) + 1
      idCounts.set(kind, count)
      return `${kind}-${count}`
    },
    now: () => COMMAND_NOW,
  })

  return {
    store,
    execute(operations: Operation[], actor: Actor = HUMAN_ACTOR) {
      return service.execute(actor, { expectedRevision: store.read().revision, operations })
    },
  }
}

function requireTask(snapshot: WorkspaceSnapshot, taskId: string) {
  const task = snapshot.tasks.find((candidate) => candidate.id === taskId)
  if (!task) throw new Error(`Missing scenario task: ${taskId}`)
  return task
}

describe('DMF to KMS/SDF parallel-work migration acceptance', () => {
  it('composes commands, real persistence, projections, exports, and owner-safe AI undo', () => {
    const { store, execute } = createMigrationHarness()

    execute([
      {
        type: 'task.create',
        input: {
          id: 'migration-root', title: 'DMF → KMS/SDF 并行工作迁移',
          outcome: 'KMS/SDF 与 DMF 并行运行且入口可回退',
          plannedStart: '2026-11-02', plannedEnd: '2026-12-18',
        },
      },
      {
        type: 'task.create',
        input: {
          id: 'process-start', parentId: 'migration-root', title: '进程启动方式迁移',
          templateId: 'development', plannedStart: '2026-11-02', plannedEnd: '2026-12-04',
        },
      },
      {
        type: 'task.create',
        input: {
          id: 'vm-debug', parentId: 'migration-root', title: 'VM 调试并行验证',
          templateId: 'development', nextAction: '准备 KMS/SDF 双入口调试配置',
        },
      },
      {
        type: 'task.create',
        input: {
          id: 'mr-kms-start', parentId: 'process-start', title: 'MR：KMS 启动入口',
          templateId: 'development', plannedStart: '2026-11-02', plannedEnd: '2026-11-06',
        },
      },
      {
        type: 'task.create',
        input: {
          id: 'mr-sdf-launch', parentId: 'process-start', title: 'MR：SDF 启动入口',
          templateId: 'development', nextAction: '核对 SDF 启动入口映射',
          plannedStart: '2026-11-09', plannedEnd: '2026-11-13',
        },
      },
      {
        type: 'task.create',
        input: {
          id: 'mr-sdf-adapter', parentId: 'process-start', title: 'MR：SDF 接口适配',
          templateId: 'development', nextAction: '核对 SDF 接口映射',
          plannedStart: '2026-11-09', plannedEnd: '2026-11-13',
        },
      },
    ])

    const interfaceItems = Array.from({ length: 120 }, (_, index): Operation => {
      const number = String(index + 1).padStart(3, '0')
      return {
        type: 'checklist.upsert',
        taskId: 'mr-kms-start',
        item: {
          id: `interface-${number}`,
          text: `DMF 接口 ${number} → KMS/SDF 映射核对`,
          done: index < 87,
        },
      }
    })
    execute(interfaceItems)

    const withChecklist = requireTask(store.read(), 'mr-kms-start')
    expect(withChecklist.checklist).toHaveLength(120)
    expect(withChecklist.checklist.filter((item) => item.done)).toHaveLength(87)
    expect(withChecklist.checklist[0]).toEqual({
      id: 'interface-001', text: 'DMF 接口 001 → KMS/SDF 映射核对', done: true,
    })
    expect(withChecklist.checklist[119]).toEqual({
      id: 'interface-120', text: 'DMF 接口 120 → KMS/SDF 映射核对', done: false,
    })

    execute([
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'implement',
        source: 'human-report', summary: '开始迁移 KMS 启动入口',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'build',
        source: 'human-report', summary: '编码完成，开始编译',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'self-review',
        source: 'human-report', summary: '开发及编译完成',
      },
    ])

    expect(requireTask(store.read(), 'mr-kms-start')).toMatchObject({
      stageId: 'self-review', lifecycle: 'active',
    })
    expect(store.read().progressEntries).toContainEqual(expect.objectContaining({
      taskId: 'mr-kms-start', kind: 'human-report', summary: '开发及编译完成',
      observedStageId: 'self-review', conflict: false,
    }))

    execute([
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'review',
        source: 'human-report', summary: '自审完成，提交评审',
      },
      {
        type: 'task.update', taskId: 'mr-kms-start', patch: {
          waitingFor: {
            person: 'KMS 评审人', since: '2026-11-05', nextFollowUp: '2026-11-06',
            note: '等待启动入口评审',
          },
        },
      },
      {
        type: 'dependency.add', predecessorId: 'mr-kms-start', successorId: 'mr-sdf-launch',
        source: 'human-report',
      },
    ])
    execute([
      {
        type: 'task.stage.change', taskId: 'vm-debug', stageId: 'implement',
        source: 'human-report', summary: '配置双入口 VM 调试环境',
      },
      {
        type: 'task.stage.change', taskId: 'vm-debug', stageId: 'build',
        source: 'human-report', summary: '调试配置可启动',
      },
      {
        type: 'task.stage.change', taskId: 'vm-debug', stageId: 'self-review',
        source: 'human-report', summary: '完成断点与日志自查',
      },
      {
        type: 'task.stage.change', taskId: 'vm-debug', stageId: 'review',
        source: 'human-report', summary: '提交 VM 调试评审',
      },
      {
        type: 'task.update', taskId: 'vm-debug', patch: {
          waitingFor: {
            person: 'VM 评审人', since: '2026-11-18', nextFollowUp: '2026-11-19',
            note: '等待并行调试方案评审',
          },
        },
      },
    ])

    const aiBatch = execute([
      {
        type: 'dependency.add', predecessorId: 'mr-sdf-launch', successorId: 'mr-sdf-adapter',
        source: 'ai-suggested',
      },
      {
        type: 'progress.add', taskId: 'mr-sdf-adapter',
        entry: { kind: 'ai-note', summary: '建议先核对 SDF 接口映射' },
      },
      {
        type: 'task.update', taskId: 'mr-sdf-adapter',
        patch: { description: 'AI 草拟：复用 DMF 接口清单' },
      },
    ], AI_ACTOR)

    const agenda = buildAgenda(store.read())
    expect(agenda.ready.map((item) => item.task.id)).toEqual(['mr-sdf-adapter'])
    expect(agenda.waiting.map((item) => item.task.id)).toEqual(['mr-kms-start', 'vm-debug'])
    expect(agenda.blocked.map((item) => item.task.id)).toEqual(['mr-sdf-launch'])
    expect(agenda.ready.map((item) => item.task.id)).not.toEqual(
      expect.arrayContaining(['migration-root', 'process-start']),
    )

    const gantt = buildGantt(store.read())
    expect(gantt.rows.map((row) => row.task.id)).toHaveLength(5)
    expect(gantt.rows.map((row) => row.task.id)).toEqual(expect.arrayContaining([
      'migration-root', 'process-start', 'mr-kms-start', 'mr-sdf-launch', 'mr-sdf-adapter',
    ]))
    expect(gantt.unscheduled).toEqual([{
      task: expect.objectContaining({ id: 'vm-debug', plannedStart: null, plannedEnd: null }),
      reasons: ['缺少计划开始日期', '缺少计划结束日期'],
    }])
    expect(gantt.conflicts.filter((conflict) => conflict.kind === 'dependency-order')).toEqual([])

    const json = exportJson(store.read())
    const document = JSON.parse(json)
    const markdown = exportMarkdown(store.read())
    const stableTaskIds = [
      'migration-root', 'process-start', 'vm-debug',
      'mr-kms-start', 'mr-sdf-launch', 'mr-sdf-adapter',
    ]
    expect(document.schemaVersion).toBe(1)
    expect(document.tasks.map((task: { id: string }) => task.id)).toEqual(stableTaskIds)
    expect(document.dependencies.map((dependency: { id: string }) => dependency.id)).toEqual([
      'dependency-1', 'dependency-2',
    ])
    expect(document.tasks.find((task: { id: string }) => task.id === 'mr-kms-start').checklist[119])
      .toMatchObject({ id: 'interface-120' })
    for (const taskId of stableTaskIds) expect(markdown).toContain(`(\`${taskId}\`)`)
    expect(markdown).toContain('- [ ] DMF 接口 120 → KMS/SDF 映射核对')

    execute([
      {
        type: 'task.update', taskId: 'mr-kms-start', patch: { waitingFor: null },
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'rework',
        source: 'human-report', summary: '评审要求补充异常启动路径',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'build',
        source: 'human-report', summary: '返修开发完成，重新编译',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'self-review',
        source: 'human-report', summary: '返修编译及自审完成',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'review',
        source: 'human-report', summary: '再次提交评审',
      },
      {
        type: 'criterion.upsert', taskId: 'mr-kms-start',
        criterion: {
          id: 'criterion-owner-acceptance', text: 'KMS 启动结果由负责人验收', required: true,
        },
      },
      {
        type: 'criterion.mark', taskId: 'mr-kms-start', criterionId: 'criterion-owner-acceptance',
        satisfied: true, source: 'human-report',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'merge',
        source: 'human-report', summary: '评审通过并合入',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'verify',
        source: 'human-report', summary: '合入后启动验证通过',
      },
      {
        type: 'task.stage.change', taskId: 'mr-kms-start', stageId: 'acceptance',
        source: 'human-report', summary: '提交负责人验收',
      },
    ])

    expect(requireTask(store.read(), 'mr-kms-start')).toMatchObject({
      stageId: 'acceptance', lifecycle: 'active',
    })
    expect(store.read().progressEntries.map((entry) => entry.summary)).toEqual(
      expect.arrayContaining(['评审要求补充异常启动路径', '返修编译及自审完成', '再次提交评审']),
    )
    expect(() => execute([{ type: 'task.complete', taskId: 'mr-kms-start' }], AI_ACTOR))
      .toThrow(PermissionDenied)
    execute([{ type: 'task.complete', taskId: 'mr-kms-start' }])

    const completedSnapshot = store.read()
    expect(requireTask(completedSnapshot, 'mr-kms-start').lifecycle).toBe('done')
    expect(requireTask(completedSnapshot, 'migration-root')).toMatchObject({
      lifecycle: 'active', stageId: 'work',
    })
    expect(requireTask(completedSnapshot, 'process-start').lifecycle).toBe('active')
    const readyAfterMerge = buildAgenda(completedSnapshot)
    expect(readyAfterMerge.ready.map((item) => item.task.id)).toEqual([
      'mr-sdf-launch', 'mr-sdf-adapter',
    ])
    expect(readyAfterMerge.waiting.map((item) => item.task.id)).toEqual(['vm-debug'])
    expect(readyAfterMerge.blocked).toEqual([])

    execute([
      {
        type: 'task.update', taskId: 'vm-debug',
        patch: { title: 'VM 调试并行验证（补充 WinDbg）' },
      },
    ])
    const laterEdit = requireTask(store.read(), 'vm-debug')
    execute([{ type: 'changeset.undo', changeSetId: aiBatch.changeSetId }])

    const afterUndo = store.read()
    expect(requireTask(afterUndo, 'mr-sdf-adapter').description).toBe('')
    expect(requireTask(afterUndo, 'vm-debug')).toMatchObject({
      title: 'VM 调试并行验证（补充 WinDbg）', revision: laterEdit.revision,
    })
    expect(afterUndo.dependencies.map((dependency) => dependency.id)).toEqual(['dependency-1'])
    expect(afterUndo.progressEntries.some((entry) => entry.summary === '建议先核对 SDF 接口映射'))
      .toBe(false)
    expect(store.getChangeSet(aiBatch.changeSetId)?.actor).toEqual(AI_ACTOR)
    expect(store.listChangeSets().at(-1)).toMatchObject({
      actor: HUMAN_ACTOR, undoOf: aiBatch.changeSetId,
    })
  })
})
