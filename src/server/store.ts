import type { ChangeSet } from '../shared/commands'
import type { WorkspaceSnapshot } from '../shared/model'

export interface CommitOptions {
  /** Coalescing: update this change set's row instead of inserting a new one. */
  replaceChangeSetId?: string
  /** Whole-stack replacements, written in the same transaction as the change set. */
  undoStack?: string[]
  redoStack?: string[]
}

export interface Store {
  read(): WorkspaceSnapshot
  listChangeSets(): ChangeSet[]
  getChangeSet(id: string): ChangeSet | undefined
  /** Stack contents, bottom first, top last. */
  getStack(kind: 'undo' | 'redo'): string[]
  commit(expectedRevision: number, changeSet: ChangeSet, options?: CommitOptions): void
}

export class RevisionConflict extends Error {
  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number,
  ) {
    super(`Expected workspace revision ${expectedRevision}, found ${actualRevision}`)
    this.name = 'RevisionConflict'
  }
}
