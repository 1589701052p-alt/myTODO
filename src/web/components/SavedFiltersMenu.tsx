import { useState, type FormEvent } from 'react'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { getAppliedFilterLabel } from '../workspace/preferences'

export function SavedFiltersMenu() {
  const {
    state,
    preferences,
    applySavedFilter,
    saveCurrentFilter,
    renameSavedFilter,
    updateSavedFilter,
    deleteSavedFilter,
  } = useWorkspace()
  const [newName, setNewName] = useState('')
  const [actionError, setActionError] = useState('')
  const [actionNotice, setActionNotice] = useState('')
  const appliedLabel = getAppliedFilterLabel(state, preferences)

  const beginAction = () => {
    setActionError('')
    setActionNotice('')
  }

  const showError = (error: unknown) => {
    setActionError(error instanceof Error ? error.message : '筛选操作失败，请重试')
  }

  const saveCurrent = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    beginAction()
    try {
      const result = saveCurrentFilter(newName)
      if (result.persisted) {
        setActionNotice(`已保存筛选“${newName.trim()}”`)
        setNewName('')
      }
    } catch (error) {
      showError(error)
    }
  }

  const apply = (id: string, name: string) => {
    beginAction()
    try {
      applySavedFilter(id)
      setActionNotice(`已应用筛选“${name}”`)
    } catch (error) {
      showError(error)
    }
  }

  const rename = (event: FormEvent<HTMLFormElement>, id: string, previousName: string) => {
    event.preventDefault()
    beginAction()
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name') ?? '')
    try {
      if (renameSavedFilter(id, name)) setActionNotice(`已将筛选“${previousName}”重命名为“${name.trim()}”`)
    } catch (error) {
      showError(error)
    }
  }

  const update = (id: string, name: string) => {
    beginAction()
    try {
      if (updateSavedFilter(id)) setActionNotice(`已用当前条件更新筛选“${name}”`)
    } catch (error) {
      showError(error)
    }
  }

  const remove = (id: string, name: string) => {
    beginAction()
    try {
      if (deleteSavedFilter(id)) {
        setActionNotice(state.appliedFilterId === id
          ? `已删除筛选“${name}”，当前条件保留为未保存筛选`
          : `已删除筛选“${name}”`)
      }
    } catch (error) {
      showError(error)
    }
  }

  return (
    <details className="saved-filters-menu">
      <summary>筛选库：{appliedLabel}</summary>
      <div className="saved-filter-popover">
        <form className="save-current-filter" onSubmit={saveCurrent}>
          <label>
            <span>新筛选名称</span>
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              aria-label="新筛选名称"
              placeholder="例如：本周待检视 MR"
            />
          </label>
          <button type="submit" className="primary-button">保存当前筛选</button>
        </form>

        {actionError && <p className="field-error" role="alert">{actionError}</p>}
        {actionNotice && <p className="saved-filter-notice" role="status">{actionNotice}</p>}

        <ul className="saved-filter-list" aria-label="可用筛选">
          {preferences.savedFilters.map((savedFilter) => (
            <li key={savedFilter.id} className="saved-filter-entry">
              <div className="saved-filter-heading">
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => apply(savedFilter.id, savedFilter.name)}
                >
                  应用筛选：{savedFilter.name}
                </button>
                <span className="saved-filter-kind">{savedFilter.builtIn ? '内置' : '自定义'}</span>
              </div>
              {!savedFilter.builtIn && (
                <div className="saved-filter-custom-actions">
                  <form onSubmit={(event) => rename(event, savedFilter.id, savedFilter.name)}>
                    <label>
                      <span className="visually-hidden">筛选名称：{savedFilter.name}</span>
                      <input
                        key={`${savedFilter.id}:${savedFilter.name}`}
                        name="name"
                        defaultValue={savedFilter.name}
                        aria-label={`筛选名称：${savedFilter.name}`}
                      />
                    </label>
                    <button type="submit" className="secondary-button">
                      重命名筛选：{savedFilter.name}
                    </button>
                  </form>
                  <div className="saved-filter-row-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => update(savedFilter.id, savedFilter.name)}
                    >
                      更新已保存筛选：{savedFilter.name}
                    </button>
                    <button
                      type="button"
                      className="secondary-button danger-button"
                      onClick={() => remove(savedFilter.id, savedFilter.name)}
                    >
                      删除筛选：{savedFilter.name}
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}
