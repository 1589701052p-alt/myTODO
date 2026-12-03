import type { SavedFilter } from './types'
import { DEFAULT_FILTER_STATE } from './types'

export const BUILT_IN_FILTERS: readonly SavedFilter[] = [
  {
    id: 'unmerged-mrs',
    name: '未合入 MR',
    search: '',
    filter: { ...DEFAULT_FILTER_STATE, hasMergeRequest: true },
    builtIn: true,
  },
  {
    id: 'due-this-week',
    name: '本周截止',
    search: '',
    filter: { ...DEFAULT_FILTER_STATE, deadline: 'this-week' },
    builtIn: true,
  },
  {
    id: 'waiting-overdue',
    name: '等待超期',
    search: '',
    filter: { ...DEFAULT_FILTER_STATE, waitingOverdue: true },
    builtIn: true,
  },
  {
    id: 'stale-evidence-3-days',
    name: '进展超过 3 天',
    search: '',
    filter: { ...DEFAULT_FILTER_STATE, evidenceOlderThanDays: 3 },
    builtIn: true,
  },
  {
    id: 'missing-next-action',
    name: '缺下一行动',
    search: '',
    filter: { ...DEFAULT_FILTER_STATE, missingNextAction: true },
    builtIn: true,
  },
]
