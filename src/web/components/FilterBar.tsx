import type { Task } from '../../shared/model'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { DEFAULT_FILTER_STATE, type DeadlineFilter, type FilterState } from '../workspace/types'
import { SavedFiltersMenu } from './SavedFiltersMenu'

export interface FilterBarProps {
  tasks: Task[]
}

export function FilterBar({ tasks }: FilterBarProps) {
  const { state, setSearch, setFilter, clearFilters } = useWorkspace()
  const taskIds = new Set(tasks.map((task) => task.id))
  const goals = tasks.filter((task) => task.parentId === null || !taskIds.has(task.parentId))
  const hasQuery = state.search.length > 0
    || state.appliedFilterId !== null
    || JSON.stringify(state.filter) !== JSON.stringify(DEFAULT_FILTER_STATE)

  return (
    <section className="filter-bar" aria-label="任务搜索与筛选">
      <div className="filter-primary-row">
        <label className="workspace-search">
          <span className="visually-hidden">搜索任务</span>
          <input
            type="search"
            value={state.search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="标题、MR、下一行动、等待对象或目标"
            aria-label="搜索任务"
          />
        </label>
        <SavedFiltersMenu />
        <button
          type="button"
          className="secondary-button clear-filter-button"
          disabled={!hasQuery}
          onClick={clearFilters}
        >
          清除搜索和筛选
        </button>
      </div>

      <details className="advanced-filters">
        <summary>更多筛选</summary>
        <div className="advanced-filter-grid">
          <label>
            <span>所属目标</span>
            <select
              value={state.filter.goalId ?? ''}
              onChange={(event) => setFilter({ goalId: event.target.value || null })}
            >
              <option value="">全部目标</option>
              {goals.map((goal) => (
                <option key={goal.id} value={goal.id}>{goal.title.trim() || '未命名任务'}</option>
              ))}
            </select>
          </label>
          <label>
            <span>截止时间</span>
            <select
              value={state.filter.deadline}
              onChange={(event) => setFilter({ deadline: event.target.value as DeadlineFilter })}
            >
              <option value="all">不限截止</option>
              <option value="overdue">已经逾期</option>
              <option value="today">今天截止</option>
              <option value="this-week">本周截止</option>
            </select>
          </label>
          <label>
            <span>按工作流</span>
            <select
              value={state.filter.templateId}
              onChange={(event) => setFilter({ templateId: event.target.value as FilterState['templateId'] })}
            >
              <option value="all">全部工作流</option>
              <option value="development">开发流程</option>
              <option value="simple">简单流程</option>
            </select>
          </label>
          <label>
            <span>进展超过（天）</span>
            <input
              type="number"
              min="1"
              step="1"
              value={state.filter.evidenceOlderThanDays ?? ''}
              onChange={(event) => setFilter({
                evidenceOlderThanDays: Number.isFinite(event.target.valueAsNumber)
                  ? event.target.valueAsNumber
                  : null,
              })}
              placeholder="不限"
            />
          </label>
          <div className="filter-checkboxes">
            <label>
              <input
                type="checkbox"
                checked={state.filter.missingNextAction}
                onChange={(event) => setFilter({ missingNextAction: event.target.checked })}
              />
              缺下一行动
            </label>
            <label>
              <input
                type="checkbox"
                checked={state.filter.hasMergeRequest}
                onChange={(event) => setFilter({ hasMergeRequest: event.target.checked })}
              />
              包含 MR
            </label>
            <label>
              <input
                type="checkbox"
                checked={state.filter.waitingOverdue}
                onChange={(event) => setFilter({ waitingOverdue: event.target.checked })}
              />
              等待超期
            </label>
            <label>
              <input
                type="checkbox"
                checked={!state.filter.includeCompleted}
                onChange={(event) => setFilter({ includeCompleted: !event.target.checked })}
              />
              隐藏已完成、已废弃和归档
            </label>
          </div>
        </div>
      </details>
    </section>
  )
}
