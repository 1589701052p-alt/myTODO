import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceSnapshot } from '../../shared/model'
import { getTaskMap, type TaskMapNode } from '../../shared/task-map'
import { GoalTreeNode } from '../components/GoalTreeNode'

export const GOAL_MAP_EXPANSION_STORAGE_KEY = 'my-todo.goal-map.expansion.v1'

export interface TaskMapViewProps {
  snapshot: WorkspaceSnapshot
  visibleTaskIds?: ReadonlySet<string>
  filterActive?: boolean
  selectedTaskId?: string
  currentGoalId?: string
  focusedTaskIds?: readonly string[]
  onEditTask?: (taskId: string) => void
}

interface TreeIndex {
  allIds: Set<string>
  ancestorsById: Map<string, string[]>
  rootById: Map<string, string>
}

function indexTree(roots: TaskMapNode[]): TreeIndex {
  const allIds = new Set<string>()
  const ancestorsById = new Map<string, string[]>()
  const rootById = new Map<string, string>()
  const visit = (node: TaskMapNode, ancestors: string[], rootId: string) => {
    const id = node.task.id
    allIds.add(id)
    ancestorsById.set(id, ancestors)
    rootById.set(id, rootId)
    for (const child of node.children) visit(child, [...ancestors, id], rootId)
  }
  for (const root of roots) visit(root, [], root.task.id)
  return { allIds, ancestorsById, rootById }
}

function findCycleTaskIds(snapshot: WorkspaceSnapshot): Set<string> {
  const tasksById = new Map(snapshot.tasks.map((task) => [task.id, task]))
  const cycleTaskIds = new Set<string>()
  for (const task of snapshot.tasks) {
    const path: string[] = []
    const positions = new Map<string, number>()
    let current = task
    while (current) {
      const repeatedAt = positions.get(current.id)
      if (repeatedAt !== undefined) {
        for (const id of path.slice(repeatedAt)) cycleTaskIds.add(id)
        break
      }
      positions.set(current.id, path.length)
      path.push(current.id)
      if (current.parentId === null) break
      const parent = tasksById.get(current.parentId)
      if (!parent) break
      current = parent
    }
  }
  return cycleTaskIds
}

interface ExpansionPreference {
  expandedTaskIds: string[] | null
  collapsedTaskIds: string[]
  navigationKey: string | null
  revealKey: string
  collapsedRevealTaskIds: string[]
}

function loadExpansionPreference(): ExpansionPreference {
  const fallback: ExpansionPreference = {
    expandedTaskIds: null,
    collapsedTaskIds: [],
    navigationKey: null,
    revealKey: '',
    collapsedRevealTaskIds: [],
  }
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(GOAL_MAP_EXPANSION_STORAGE_KEY)
    if (!raw) return fallback
    const value = JSON.parse(raw) as {
      version?: unknown
      expandedTaskIds?: unknown
      collapsedTaskIds?: unknown
      navigationKey?: unknown
      revealCollapse?: { key?: unknown; collapsedTaskIds?: unknown } | null
    }
    if (value.version !== 1 || !Array.isArray(value.expandedTaskIds)) return fallback
    const revealCollapse = value.revealCollapse
    return {
      expandedTaskIds: value.expandedTaskIds.filter((id): id is string => typeof id === 'string'),
      collapsedTaskIds: Array.isArray(value.collapsedTaskIds)
        ? value.collapsedTaskIds.filter((id): id is string => typeof id === 'string')
        : [],
      navigationKey: typeof value.navigationKey === 'string' ? value.navigationKey : null,
      revealKey: typeof revealCollapse?.key === 'string' ? revealCollapse.key : '',
      collapsedRevealTaskIds: Array.isArray(revealCollapse?.collapsedTaskIds)
        ? revealCollapse.collapsedTaskIds.filter((id): id is string => typeof id === 'string')
        : [],
    }
  } catch {
    return fallback
  }
}

function saveExpandedIds(
  expandedIds: ReadonlySet<string>,
  collapsedIds: ReadonlySet<string>,
  navigationKey: string,
  revealCollapse: { key: string; ids: ReadonlySet<string> },
) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(GOAL_MAP_EXPANSION_STORAGE_KEY, JSON.stringify({
      version: 1,
      expandedTaskIds: [...expandedIds].sort(),
      collapsedTaskIds: [...collapsedIds].sort(),
      navigationKey,
      revealCollapse: revealCollapse.key ? {
        key: revealCollapse.key,
        collapsedTaskIds: [...revealCollapse.ids].sort(),
      } : null,
    }))
  } catch {
    // Expansion remains usable for this mounted view when browser storage is unavailable.
  }
}

export function TaskMapView({
  snapshot,
  visibleTaskIds,
  filterActive = false,
  selectedTaskId,
  currentGoalId,
  focusedTaskIds = [],
  onEditTask,
}: TaskMapViewProps) {
  const roots = useMemo(() => getTaskMap(snapshot), [snapshot])
  const tree = useMemo(() => indexTree(roots), [roots])
  const cycleTaskIds = useMemo(() => findCycleTaskIds(snapshot), [snapshot])
  const selectedRootId = selectedTaskId ? tree.rootById.get(selectedTaskId) : undefined
  const filteredGoalRootId = currentGoalId ? tree.rootById.get(currentGoalId) : undefined
  const focusedRootId = focusedTaskIds
    .map((taskId) => tree.rootById.get(taskId))
    .find((rootId): rootId is string => rootId !== undefined)
  const activeGoalId = selectedRootId ?? filteredGoalRootId ?? focusedRootId ?? roots[0]?.task.id
  const selectedAncestors = selectedTaskId ? tree.ancestorsById.get(selectedTaskId) ?? [] : []
  const navigationIds = useMemo(() => new Set([
    ...(activeGoalId ? [activeGoalId] : []),
    ...selectedAncestors,
  ]), [activeGoalId, selectedAncestors.join('\u0000')])
  const navigationKey = JSON.stringify([selectedTaskId ?? null, [...navigationIds]])

  const [initialPreference] = useState(loadExpansionPreference)
  const [initialExpansion] = useState(() => {
    const stored = initialPreference.expandedTaskIds
    const expanded = new Set(stored?.filter((id) => tree.allIds.has(id)) ?? [])
    const collapsed = new Set(initialPreference.collapsedTaskIds.filter((id) => tree.allIds.has(id)))
    const shouldReveal = stored === null || (
      initialPreference.navigationKey !== null && initialPreference.navigationKey !== navigationKey
    )
    if (shouldReveal) {
      for (const id of navigationIds) {
        expanded.add(id)
        collapsed.delete(id)
      }
    }
    for (const id of collapsed) expanded.delete(id)
    return { expanded, collapsed }
  })
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(initialExpansion.expanded)
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(initialExpansion.collapsed)
  const [navigationRevealKey, setNavigationRevealKey] = useState(navigationKey)
  const [revealCollapse, setRevealCollapse] = useState<{
    key: string
    ids: ReadonlySet<string>
  }>(() => ({
    key: initialPreference.revealKey,
    ids: new Set(initialPreference.collapsedRevealTaskIds),
  }))
  const previousNavigationKey = useRef(navigationKey)

  useEffect(() => {
    if (previousNavigationKey.current === navigationKey) return
    previousNavigationKey.current = navigationKey
    setExpandedIds((current) => {
      const next = new Set(current)
      for (const id of navigationIds) next.add(id)
      return next.size === current.size ? current : next
    })
    setCollapsedIds((current) => {
      const next = new Set(current)
      for (const id of navigationIds) next.delete(id)
      return next.size === current.size ? current : next
    })
    setNavigationRevealKey(navigationKey)
  }, [navigationKey])

  useEffect(() => saveExpandedIds(expandedIds, collapsedIds, navigationRevealKey, revealCollapse), [
    expandedIds,
    collapsedIds,
    navigationRevealKey,
    revealCollapse,
  ])

  const revealedIds = useMemo(() => {
    const revealed = new Set<string>()
    if (!filterActive || !visibleTaskIds) return revealed
    for (const taskId of visibleTaskIds) {
      for (const ancestorId of tree.ancestorsById.get(taskId) ?? []) revealed.add(ancestorId)
    }
    return revealed
  }, [filterActive, visibleTaskIds, tree])
  const revealKey = filterActive
    ? `${selectedTaskId ?? ''}|${[...(visibleTaskIds ?? [])].sort().join('\u0000')}`
    : ''
  const collapsedRevealIds = revealCollapse.key === revealKey
    ? revealCollapse.ids
    : new Set<string>()
  const effectiveExpandedIds = useMemo(() => {
    const effective = new Set([...expandedIds, ...revealedIds])
    for (const id of collapsedRevealIds) effective.delete(id)
    return effective
  }, [expandedIds, revealedIds, collapsedRevealIds])

  const visibleNodeIds = useMemo(() => {
    const visible = new Set<string>()
    const visit = (node: TaskMapNode): boolean => {
      let descendantVisible = false
      for (const child of node.children) {
        if (visit(child)) descendantVisible = true
      }
      const selfVisible = !visibleTaskIds
        || visibleTaskIds.has(node.task.id)
        || selectedTaskId === node.task.id
      const included = selfVisible || descendantVisible
      if (included) visible.add(node.task.id)
      return included
    }
    for (const root of roots) visit(root)
    return visible
  }, [roots, selectedTaskId, visibleTaskIds])

  const onToggle = useCallback((taskId: string) => {
    if (revealedIds.has(taskId)) {
      setRevealCollapse((current) => {
        const currentIds = current.key === revealKey ? current.ids : new Set<string>()
        const next = new Set(currentIds)
        if (next.has(taskId)) next.delete(taskId)
        else next.add(taskId)
        return { key: revealKey, ids: next }
      })
      return
    }
    const shouldExpand = !expandedIds.has(taskId)
    setExpandedIds((current) => {
      const next = new Set(current)
      if (shouldExpand) next.add(taskId)
      else next.delete(taskId)
      return next
    })
    setCollapsedIds((current) => {
      const next = new Set(current)
      if (shouldExpand) next.delete(taskId)
      else next.add(taskId)
      return next
    })
  }, [expandedIds, revealedIds, revealKey])

  const renderedRoots = roots.filter((node) => visibleNodeIds.has(node.task.id))
  const now = new Date()

  return (
    <section className="view-panel task-map-view" aria-label="任务地图内容">
      <p className="view-description">
        默认展开当前目标；未选择或聚焦时展开第一个目标。选择任务会展开其祖先路径，搜索仅临时揭示匹配路径；依赖跳转不会重复创建任务节点。
      </p>
      {roots.length === 0 ? <p>暂无任务，请先新建任务。</p> : renderedRoots.length === 0 ? (
        <p>当前筛选没有可显示的任务。</p>
      ) : (
        <ul className="task-map-tree" aria-label="目标层级">
          {renderedRoots.map((node) => (
            <GoalTreeNode
              key={node.task.id}
              node={node}
              snapshot={snapshot}
              now={now}
              expandedIds={effectiveExpandedIds}
              visibleNodeIds={visibleNodeIds}
              eligibleTaskIds={visibleTaskIds}
              cycleTaskIds={cycleTaskIds}
              selectedTaskId={selectedTaskId}
              onToggle={onToggle}
              onOpenTask={onEditTask}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
