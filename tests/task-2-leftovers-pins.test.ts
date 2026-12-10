// Task 2 honesty pins: ⋯ slimming dead assets, evidence naming, e2e detector
// quality, and the wording of the Task 1 report. These are source/artifact pins
// for cleanups that have no runtime surface of their own.

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.(ts|tsx|css)$/.test(entry.name) ? [path] : []
  })
}

describe('⋯ slimming leaves no dead assets behind', () => {
  it('removes the retired overview/more-menu components, their CSS blocks and their only test', () => {
    expect(existsSync('src/web/components/inspector/InspectorOverview.tsx')).toBe(false)
    expect(existsSync('src/web/components/inspector/InspectorMoreMenu.tsx')).toBe(false)
    expect(existsSync('tests/inspector-overview.test.tsx')).toBe(false)

    // No source renders or imports either retired component.
    const inspector = read('src/web/components/inspector/TaskInspector.tsx')
    expect(inspector).not.toContain('InspectorOverview')
    expect(inspector).not.toContain('InspectorMoreMenu')

    const css = read('src/web/styles.css')
    for (const dead of [
      '.inspector-more-menu', '.inspector-more-toggle', '.inspector-more-menu-body',
      '.inspector-status-line', '.inspector-next-action', '.inspector-availability-reasons',
      '.inspector-facts', '.inspector-child-summary', '.inspector-waiting-fact', '.inspector-record-time',
    ]) expect(css, dead).not.toContain(dead)

    // Shared rules with live consumers are NOT swept away with the dead selectors.
    for (const live of [
      '.inspector-conflict', '.inspector-muted', '.inspector-field-help',
      '.inspector-relation-link', '.inspector-form-grid', '.inspector-progress-line',
    ]) expect(css, live).toContain(live)
  })

  it('drops the caller-less readOnly branch from the live relations section', () => {
    const relations = read('src/web/components/inspector/InspectorRelations.tsx')
    expect(relations).not.toContain('readOnly')
    // The two write surfaces still exist (cleanup, not weakening).
    expect(relations).toContain('onRemoveRelation && (')
    expect(relations).toContain('onCreateRelated && (')
  })
})

describe('evidence names and de-duplicated e2e assertions', () => {
  it('names the child-progress screenshot after what the assertion actually proves', () => {
    const flow = read('e2e/workbench-flow.spec.ts')
    expect(flow).not.toContain('02-real-inspector-child-summary')
    // The capture directly follows the real-SQLite summarizeTaskProgress read.
    expect(flow).toMatch(/summarizeTaskProgress\(await snapshot\(request\), parent\.id\)[\s\S]{0,260}capture\(page, testInfo, '02-real-parent-child-progress-1440x900\.png'\)/)
  })

  it('reads the waiting reason once, explicitly in the ⋯ expanded state', () => {
    const acceptance = read('e2e/acceptance-unblock-stage-reason.spec.ts')
    const waitingRead = 'await expect(waitingSection).toContainText(`前置任务 ${firstTitle} 尚未完成（当前：执行）`)'
    expect(acceptance.split(waitingRead)).toHaveLength(2) // exactly one occurrence
    expect(acceptance).toContain('⋯ 展开态')
    expect(acceptance.indexOf(waitingRead)).toBeGreaterThan(acceptance.indexOf('⋯ 展开态'))
    expect(acceptance.indexOf('await openCardMenu(page)')).toBeLessThan(acceptance.indexOf(waitingRead))
  })
})

describe('undo review leftover pins', () => {
  it('waits for a real page event-loop window before asserting no late POST', () => {
    const spec = read('e2e/inline-undo.spec.ts')
    expect(spec).not.toContain('expect.poll(() => extraCommands)')
    expect(spec).toContain('await settleCommandWindow(page)')
    const windows = spec.split('await settleCommandWindow(page)').length - 1
    const assertions = spec.split('expect(extraCommands).toBe(0)').length - 1
    expect(windows).toBeGreaterThanOrEqual(assertions)
    expect(assertions).toBeGreaterThan(0)
  })

  it('pins the generic pre-existing conflict message, not a server-specific diagnosis', () => {
    // Durable over TRACKED files only: no SDD workspace/report reading.
    const api = read('src/web/api.ts')
    const workbench = read('src/web/useWorkbench.ts')
    expect(api).toMatch(/export const UNDO_CONFLICT_MESSAGE = '该变更之后同一任务又被修改，请先检查冲突'/)
    expect(workbench).toContain('UNDO_CONFLICT_MESSAGE')
    // The undo-failure notice composes 无法撤销： + that same generic message
    // (submitCommand throws it; undoLast's messageFor reads the Error back).
    expect(workbench).toMatch(/setUndoStatus\(\{ kind: 'error', message: `无法撤销：\$\{messageFor\(undoError,/)
    // No source claims a server-specific "真实原因".
    for (const source of sourceFiles('src')) expect(read(source), source).not.toContain('真实原因')
  })
})
