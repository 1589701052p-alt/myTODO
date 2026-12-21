import type { ChangeSet, CommandEnvelope, CommandResult, UndoState } from '../shared/commands'
import type { WorkspaceSnapshot } from '../shared/model'

export interface CommandResponse {
  result: CommandResult
  snapshot: WorkspaceSnapshot
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ApiError'
  }
}

export const UNDO_CONFLICT_MESSAGE = '该变更之后同一任务又被修改，请先检查冲突'

export class RevisionConflictError extends ApiError {
  constructor(
    readonly expectedRevision: number,
    readonly actualRevision: number,
    message = 'Workspace revision conflict',
  ) {
    super(message, 409)
    this.name = 'RevisionConflictError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(path, init)
  } catch {
    throw new ApiError('无法连接本地服务，请稍后重试', 0)
  }

  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = isRecord(body) && typeof body.error === 'string'
      ? body.error
      : `请求失败（HTTP ${response.status}）`
    if (
      response.status === 409
      && isRecord(body)
      && typeof body.expectedRevision === 'number'
      && typeof body.actualRevision === 'number'
    ) {
      throw new RevisionConflictError(body.expectedRevision, body.actualRevision, message)
    }
    throw new ApiError(message, response.status)
  }

  return body as T
}

export function getSnapshot(): Promise<WorkspaceSnapshot> {
  return request<WorkspaceSnapshot>('/api/snapshot')
}

export function getChangeSets(): Promise<ChangeSet[]> {
  return request<ChangeSet[]>('/api/changesets')
}

export function getUndoState(): Promise<UndoState> {
  return request<UndoState>('/api/undo-state')
}

export function executeCommand(envelope: CommandEnvelope, init: RequestInit = {}): Promise<CommandResponse> {
  return request<CommandResponse>('/api/commands', {
    ...init,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(envelope),
  })
}
