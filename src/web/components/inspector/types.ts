import type { GuidedRelationCreation } from '../create/create-operations'

export type CreateRelatedTask = (kind: GuidedRelationCreation, sourceTaskId: string) => void
