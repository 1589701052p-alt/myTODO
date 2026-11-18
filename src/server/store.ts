import type { ChangeSet } from '../shared/commands'
import type { WorkspaceSnapshot } from '../shared/model'

export interface Store {
  read(): WorkspaceSnapshot
  listChangeSets(): ChangeSet[]
  getChangeSet(id: string): ChangeSet | undefined
  commit(expectedRevision: number, changeSet: ChangeSet): void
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
