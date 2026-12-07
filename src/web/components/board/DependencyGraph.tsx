import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import { formatAvailabilityStatus } from '../../view-models/task-display'
import {
  traceDependencyGraph,
  type DependencyGraphEdge,
  type DependencyGraphModel,
  type DependencyGraphNode,
  type DependencyGraphRect,
} from '../../view-models/dependency-graph'
import { loadDependencyGraphScene, saveDependencyGraphScene } from './dependency-graph-storage'

export type DependencyGraphTraceMode = 'direct' | 'all'

export interface DependencyGraphProps {
  model: DependencyGraphModel
  /** Null is an explicit controlled clear; undefined allows local fallback. */
  selectedTaskId?: string | null
  onSelectTask?: (taskId: string) => void
  /** Re-clicking the selected node toggles selection off; null clears the shared highlight. */
  onDeselectTask?: () => void
  /** Plain selection/edit paths (node click, blocker jump, task bar) stay cold. */
  onEditTask?: (taskId: string) => void
  /** Explicit "details" request: Enter on a node or 打开所选任务详情. */
  onOpenDetails?: (taskId: string) => void
  revealRequest?: { taskId: string; nonce: number }
  onRevealComplete?: () => void
  onClearFilters?: () => void
  traceMode?: DependencyGraphTraceMode
  onTraceModeChange?: (traceMode: DependencyGraphTraceMode) => void
}

interface ViewportSize { width: number; height: number }
interface Point { x: number; y: number }

const minimumScale = 0.02
const maximumScale = 2.5
const availabilityLabels = { ready: '可推进', waiting: '等待', blocked: '阻塞', inactive: '已结束' } as const

function clampScale(value: number): number {
  return Math.min(maximumScale, Math.max(minimumScale, value))
}

function shortTitle(title: string): string {
  return title.length > 24 ? `${title.slice(0, 23)}…` : title
}

const corridorGap = 24

function rectRight(rect: DependencyGraphRect): number {
  return rect.x + rect.width
}

function rectBottom(rect: DependencyGraphRect): number {
  return rect.y + rect.height
}

function rectCenterX(rect: DependencyGraphRect): number {
  return rect.x + rect.width / 2
}

function rectCenterY(rect: DependencyGraphRect): number {
  return rect.y + rect.height / 2
}

/**
 * Pure projection from the edge's anchor rects to facing boundary midpoints.
 * A back-stretched group box can make the facing boundaries CROSS (e.g. the
 * target's left edge sits left of the source's right edge). Center comparison
 * alone would then send the curve back through the source and leave the
 * arrowhead pointing away from the target. Try the other axis first; when both
 * axes cross, keep both control points outside BOTH rects and enter the target
 * from its outer boundary so the tangent points into the target.
 */
function edgePath(edge: DependencyGraphEdge): string {
  const from = edge.fromRect
  const to = edge.toRect
  const fromX = rectCenterX(from)
  const toX = rectCenterX(to)
  const fromY = rectCenterY(from)
  const toY = rectCenterY(to)
  const forwardX = toX > fromX
  const forwardY = toY > fromY

  const startX = forwardX ? rectRight(from) : from.x
  const endX = forwardX ? to.x : rectRight(to)
  const horizontalCrossing = forwardX ? startX > endX : startX < endX
  if (Math.abs(fromX - toX) > 1 && !horizontalCrossing) {
    const middleX = (startX + endX) / 2
    return `M ${startX} ${fromY} C ${middleX} ${fromY}, ${middleX} ${toY}, ${endX} ${toY}`
  }

  const startY = forwardY ? rectBottom(from) : from.y
  const endY = forwardY ? to.y : rectBottom(to)
  const verticalCrossing = forwardY ? startY > endY : startY < endY
  if (!verticalCrossing) {
    const middleY = (startY + endY) / 2
    return `M ${fromX} ${startY} C ${fromX} ${middleY}, ${toX} ${middleY}, ${toX} ${endY}`
  }

  // Every control coordinate below stays on the far side of the source's outer
  // boundary, so the cubic cannot re-enter the source interior. The end sits on
  // the target's outer boundary with a tangent aimed into the target box.
  if (forwardX && rectRight(to) >= rectRight(from)) {
    const corridorX = Math.max(rectRight(from), rectRight(to)) + corridorGap
    return `M ${rectRight(from)} ${fromY} C ${corridorX} ${fromY}, ${corridorX} ${toY}, ${rectRight(to)} ${toY}`
  }
  if (!forwardX && to.x <= from.x) {
    const corridorX = Math.min(from.x, to.x) - corridorGap
    return `M ${from.x} ${fromY} C ${corridorX} ${fromY}, ${corridorX} ${toY}, ${to.x} ${toY}`
  }
  if (forwardY && rectBottom(to) >= rectBottom(from)) {
    const corridorY = Math.max(rectBottom(from), rectBottom(to)) + corridorGap
    return `M ${fromX} ${rectBottom(from)} C ${fromX} ${corridorY}, ${toX} ${corridorY}, ${toX} ${rectBottom(to)}`
  }
  if (!forwardY && to.y <= from.y) {
    const corridorY = Math.min(from.y, to.y) - corridorGap
    return `M ${fromX} ${from.y} C ${fromX} ${corridorY}, ${toX} ${corridorY}, ${toX} ${to.y}`
  }
  // Degenerate full containment: still keep the controls outside both rects.
  const corridorX = Math.max(rectRight(from), rectRight(to)) + corridorGap
  return `M ${rectRight(from)} ${fromY} C ${corridorX} ${fromY}, ${corridorX} ${toY}, ${rectRight(to)} ${toY}`
}

export function DependencyGraph({
  model,
  selectedTaskId,
  onSelectTask,
  onDeselectTask,
  onEditTask,
  onOpenDetails,
  revealRequest,
  onRevealComplete,
  onClearFilters,
  traceMode: controlledTraceMode,
  onTraceModeChange,
}: DependencyGraphProps) {
  const markerId = `dependency-arrow-${useId().replace(/:/g, '')}`
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const [initialScene] = useState(() => loadDependencyGraphScene())
  const [scale, setScale] = useState(initialScene?.scale ?? 1)
  const [pan, setPan] = useState<Point>(initialScene?.pan ?? { x: 0, y: 0 })
  const [localSelected, setLocalSelected] = useState<string | null>(null)
  const [internalTraceMode, setInternalTraceMode] = useState<DependencyGraphTraceMode>('all')
  const traceMode = controlledTraceMode ?? internalTraceMode
  const [viewportSize, setViewportSize] = useState<ViewportSize>({ width: 900, height: 560 })
  const [revealedTaskId, setRevealedTaskId] = useState<string | null>(null)
  const lastRevealNonce = useRef<number | null>(null)
  const panning = useRef<{ pointerId: number; start: Point; origin: Point } | null>(null)
  const effectiveSelected = selectedTaskId === null ? null : selectedTaskId ?? localSelected
  const nodeById = useMemo(() => new Map(model.nodes.map((node) => [node.taskId, node])), [model.nodes])

  const fitTo = useCallback((size: ViewportSize) => {
    const availableWidth = Math.max(100, size.width - 32)
    const availableHeight = Math.max(100, size.height - 32)
    const nextScale = clampScale(Math.min(availableWidth / model.width, availableHeight / model.height, 1))
    setScale(nextScale)
    setPan({
      x: (size.width - model.width * nextScale) / 2,
      y: (size.height - model.height * nextScale) / 2,
    })
  }, [model.height, model.width])
  const fit = useCallback(() => fitTo(viewportSize), [fitTo, viewportSize])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const measure = () => {
      const bounds = viewport.getBoundingClientRect()
      if (bounds.width > 0 && bounds.height > 0) setViewportSize({ width: bounds.width, height: bounds.height })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  const didInitialFit = useRef(Boolean(initialScene?.transformSaved))
  useLayoutEffect(() => {
    if (didInitialFit.current) return
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return
    didInitialFit.current = true
    fitTo({ width: bounds.width, height: bounds.height })
  }, [fitTo])

  const reveal = useCallback((taskId: string) => {
    const selected = nodeById.get(taskId)
    const bounds = viewportRef.current?.getBoundingClientRect()
    if (!selected || !bounds || bounds.width <= 0 || bounds.height <= 0) return false
    const neighborhood = new Set([taskId])
    for (const edge of model.edges) {
      if (edge.fromTaskId === taskId) neighborhood.add(edge.toTaskId)
      if (edge.toTaskId === taskId) neighborhood.add(edge.fromTaskId)
    }
    for (const group of model.groups) {
      if (group.taskIds.includes(taskId)) for (const id of group.taskIds) neighborhood.add(id)
    }
    const nodes = [...neighborhood].map((id) => nodeById.get(id)).filter((node): node is DependencyGraphNode => Boolean(node))
    const minX = Math.min(...nodes.map((node) => node.x))
    const minY = Math.min(...nodes.map((node) => node.y))
    const maxX = Math.max(...nodes.map((node) => node.x + node.width))
    const maxY = Math.max(...nodes.map((node) => node.y + node.height))
    const padding = 32
    const nextScale = clampScale(Math.min(
      1,
      Math.max(100, bounds.width - padding * 2) / Math.max(1, maxX - minX + padding * 2),
      Math.max(100, bounds.height - padding * 2) / Math.max(1, maxY - minY + padding * 2),
    ))
    setScale(nextScale)
    setPan({
      x: bounds.width / 2 - ((minX + maxX) / 2) * nextScale,
      y: bounds.height / 2 - ((minY + maxY) / 2) * nextScale,
    })
    setRevealedTaskId(taskId)
    return true
  }, [model.edges, model.groups, nodeById])

  useLayoutEffect(() => {
    if (!revealRequest || lastRevealNonce.current === revealRequest.nonce) return
    if (!reveal(revealRequest.taskId)) return
    lastRevealNonce.current = revealRequest.nonce
    didInitialFit.current = true
    onRevealComplete?.()
  }, [onRevealComplete, reveal, revealRequest])

  useEffect(() => {
    saveDependencyGraphScene({ scale, pan })
  }, [pan, scale])

  const select = useCallback((taskId: string, allowDeselect = true) => {
    setRevealedTaskId(null)
    if (allowDeselect && taskId === effectiveSelected) {
      if (selectedTaskId === undefined) setLocalSelected(null)
      onDeselectTask?.()
      return
    }
    if (selectedTaskId === undefined) setLocalSelected(taskId)
    onSelectTask?.(taskId)
  }, [effectiveSelected, onDeselectTask, onSelectTask, selectedTaskId])

  /** Only an explicit 详情 request opens the full editor; plain clicks stay cold. */
  const openDetails = (taskId: string) => {
    if (onOpenDetails) onOpenDetails(taskId)
    else onEditTask?.(taskId)
  }

  const zoom = (factor: number) => setScale((current) => clampScale(current * factor))
  const reset = () => {
    setScale(1)
    setPan({ x: 0, y: 0 })
  }

  const handleCanvasKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      zoom(1.2)
    } else if (event.key === '-') {
      event.preventDefault()
      zoom(1 / 1.2)
    } else if (event.key === '0') {
      event.preventDefault()
      fit()
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault()
      const delta = event.shiftKey ? 120 : 48
      setPan((current) => ({
        x: current.x + (event.key === 'ArrowLeft' ? delta : event.key === 'ArrowRight' ? -delta : 0),
        y: current.y + (event.key === 'ArrowUp' ? delta : event.key === 'ArrowDown' ? -delta : 0),
      }))
    }
  }

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const wheel = (event: globalThis.WheelEvent) => {
      event.preventDefault()
      setScale((current) => clampScale(current * Math.exp(-event.deltaY * 0.001)))
    }
    viewport.addEventListener('wheel', wheel, { passive: false })
    return () => viewport.removeEventListener('wheel', wheel)
  }, [])

  const beginPan = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !(event.target instanceof Element) || !event.target.closest('.dependency-pan-surface')) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    panning.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, origin: pan }
  }
  const movePan = (event: PointerEvent<HTMLDivElement>) => {
    const active = panning.current
    if (!active || active.pointerId !== event.pointerId) return
    setPan({
      x: active.origin.x + event.clientX - active.start.x,
      y: active.origin.y + event.clientY - active.start.y,
    })
  }
  const endPan = (event: PointerEvent<HTMLDivElement>) => {
    if (panning.current?.pointerId !== event.pointerId) return
    panning.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const allTrace = useMemo(() => effectiveSelected
    ? traceDependencyGraph(model, effectiveSelected)
    : { upstream: new Set<string>(), downstream: new Set<string>(), related: new Set<string>() },
  [effectiveSelected, model])
  const trace = useMemo(() => {
    if (traceMode === 'all' || !effectiveSelected) return allTrace
    const upstream = new Set<string>()
    const downstream = new Set<string>()
    for (const edge of model.edges) {
      if (edge.kind !== 'finish-to-start' || edge.source !== 'human-report') continue
      if (edge.toTaskId === effectiveSelected) upstream.add(edge.fromTaskId)
      if (edge.fromTaskId === effectiveSelected) downstream.add(edge.toTaskId)
    }
    return { upstream, downstream, related: allTrace.related }
  }, [allTrace, effectiveSelected, model.edges, traceMode])
  const revealedHighlight = new Set<string>()
  if (revealedTaskId) {
    revealedHighlight.add(revealedTaskId)
    for (const edge of model.edges) {
      if (edge.fromTaskId === revealedTaskId) revealedHighlight.add(edge.toTaskId)
      if (edge.toTaskId === revealedTaskId) revealedHighlight.add(edge.fromTaskId)
    }
    for (const group of model.groups) {
      if (group.taskIds.includes(revealedTaskId)) for (const id of group.taskIds) revealedHighlight.add(id)
    }
  }
  const highlighted = new Set<string>([
    ...(effectiveSelected ? [effectiveSelected] : []), ...trace.upstream, ...trace.downstream, ...trace.related,
    ...revealedHighlight,
  ])
  const isDimmed = (taskId: string) => Boolean(effectiveSelected) && !highlighted.has(taskId)
  const directRelations = effectiveSelected ? model.edges.filter((edge) =>
    edge.fromTaskId === effectiveSelected || edge.toTaskId === effectiveSelected) : []
  const selectedNode = effectiveSelected ? nodeById.get(effectiveSelected) : undefined

  const minimapPosition = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return
    const worldX = (event.clientX - bounds.left) / bounds.width * model.width
    const worldY = (event.clientY - bounds.top) / bounds.height * model.height
    setPan({
      x: viewportSize.width / 2 - worldX * scale,
      y: viewportSize.height / 2 - worldY * scale,
    })
  }

  return (
    <section className="dependency-graph" aria-label="任务依赖总览">
      <div className="dependency-graph-toolbar" role="group" aria-label="依赖图工具">
        <div className="dependency-graph-zoom">
          <button type="button" className="secondary-button" onClick={() => zoom(1 / 1.2)} disabled={scale <= minimumScale}>缩小</button>
          <output aria-live="polite" aria-label="当前缩放">{Math.round(scale * 100)}%</output>
          <button type="button" className="secondary-button" onClick={() => zoom(1.2)} disabled={scale >= maximumScale}>放大</button>
          <button type="button" className="secondary-button" onClick={fit}>适应画布</button>
          <button type="button" className="secondary-button" onClick={reset}>重置视图</button>
        </div>
        <label>追溯范围
          <select aria-label="追溯范围" value={traceMode} onChange={(event) => {
            const next = event.target.value as DependencyGraphTraceMode
            if (controlledTraceMode === undefined) setInternalTraceMode(next)
            onTraceModeChange?.(next)
          }}>
            <option value="direct">直接关系</option>
            <option value="all">全部上下游</option>
          </select>
        </label>
        <label>选择追溯任务
          <select aria-label="选择追溯任务" value={effectiveSelected ?? ''} onChange={(event) => event.target.value && select(event.target.value)}>
            <option value="">未选择</option>
            {model.nodes.map((node) => <option key={node.taskId} value={node.taskId}>{node.title}</option>)}
          </select>
        </label>
      </div>
      <p className="dependency-graph-help">点击节点追溯关系，Enter 打开详情编辑器。画布支持方向键平移、滚轮/触控板或 +/- 缩放、0 适应；关联使用虚线且不表示阻塞，点线表示 AI 建议依赖（不阻塞）。</p>
      {model.hiddenRelationTaskCount > 0 && (
        <div className="dependency-graph-hidden" role="status">
          <span>{model.hiddenRelationTaskCount} 个关联端点被当前筛选隐藏</span>
          {onClearFilters && <button type="button" className="secondary-button" onClick={onClearFilters}>清除筛选以显示隐藏端点</button>}
        </div>
      )}
      {model.nodes.length === 0 ? (
        <p className="dependency-graph-empty">当前筛选下没有可显示的任务。</p>
      ) : (
        <div
          ref={viewportRef}
          className="dependency-graph-viewport"
          role="region"
          aria-label="依赖图画布"
          tabIndex={0}
          onKeyDown={handleCanvasKeyboard}
          onPointerDown={beginPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          onPointerCancel={endPan}
        >
          <svg
            className="dependency-graph-canvas"
            width={viewportSize.width}
            height={viewportSize.height}
            viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
            data-scale={scale}
            data-pan-x={pan.x}
            data-pan-y={pan.y}
            data-revealed-task={revealedTaskId ?? undefined}
            aria-label="任务依赖图"
          >
            <defs>
              <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" className="dependency-arrow-head" />
              </marker>
            </defs>
            <rect className="dependency-pan-surface" x="0" y="0" width={viewportSize.width} height={viewportSize.height} />
            <g transform={`translate(${pan.x} ${pan.y}) scale(${scale})`}>
              {model.groups.map((group) => (
                <g
                  key={group.taskId}
                  className="dependency-graph-group"
                  data-group-id={group.taskId}
                  data-group-kind={group.kind}
                  data-group-depth={group.depth}
                  data-group-task-ids={group.taskIds.join(',')}
                >
                  <rect x={group.x} y={group.y} width={group.width} height={group.height} rx={(group.kind === 'root' ? 12 : 10) / scale} />
                  <text
                    x={group.x + (group.kind === 'root' ? 12 : 10) / scale}
                    y={group.y + (group.kind === 'root' ? 22 : 14) / scale}
                    fontSize={12 / scale}
                  >{group.title}</text>
                </g>
              ))}
              {model.edges.map((edge) => {
                const path = edgePath(edge)
                const suggested = edge.source === 'ai-suggested'
                const traced = !(suggested && edge.kind === 'finish-to-start')
                  && highlighted.has(edge.fromTaskId) && highlighted.has(edge.toTaskId)
                const completed = nodeById.get(edge.fromTaskId)?.completed === true
                return (
                  <path
                    key={edge.id}
                    data-edge-id={edge.id}
                    className={`dependency-graph-edge ${edge.kind}${suggested ? ' ai-suggested' : ''}${completed ? ' is-completed' : ''}${effectiveSelected && traced ? ' is-traced' : ''}${effectiveSelected && !traced ? ' is-dimmed' : ''}`}
                    d={path}
                    markerEnd={edge.kind === 'finish-to-start' ? `url(#${markerId})` : undefined}
                    stroke-dasharray={edge.kind === 'related' ? '6 4' : suggested ? '2 4' : undefined}
                  />
                )
              })}
              {model.nodes.map((node) => (
                <g
                  key={node.taskId}
                  className={`dependency-graph-node ${node.availability}${effectiveSelected === node.taskId ? ' is-selected' : ''}${trace.upstream.has(node.taskId) ? ' is-upstream' : ''}${trace.downstream.has(node.taskId) ? ' is-downstream' : ''}${trace.related.has(node.taskId) ? ' is-related' : ''}${isDimmed(node.taskId) ? ' is-dimmed' : ''}`}
                  transform={`translate(${node.x} ${node.y})`}
                  data-graph-node={node.taskId}
                  role="button"
                  tabIndex={0}
                  aria-label={`图节点：${shortTitle(node.title)} ${node.stageLabel} · ${availabilityLabels[node.availability]} 点击追溯 · Enter 打开详情编辑器`}
                  aria-pressed={effectiveSelected === node.taskId}
                  onClick={() => select(node.taskId)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      event.stopPropagation()
                      select(node.taskId, false)
                      openDetails(node.taskId)
                    } else if (event.key === ' ') {
                      event.preventDefault()
                      event.stopPropagation()
                      select(node.taskId)
                    }
                  }}
                >
                  <title>{node.title}；{node.stageLabel}；{formatAvailabilityStatus(node.availability)}</title>
                  <rect width={node.width} height={node.height} rx={8} />
                  <text aria-hidden="true" className="dependency-node-title" x="12" y="25">{shortTitle(node.title)}</text>
                  <text aria-hidden="true" className="dependency-node-meta" x="12" y="49">{node.stageLabel} · {availabilityLabels[node.availability]}</text>
                  <text aria-hidden="true" className="dependency-node-action" x="12" y="66">点击追溯 · Enter 打开详情编辑器</text>
                </g>
              ))}
            </g>
          </svg>
          <button
            type="button"
            className="dependency-minimap"
            aria-label="小地图：点击定位，回车适应画布"
            onPointerDown={minimapPosition}
            onClick={(event) => { if (event.detail === 0) fit() }}
          >
            <svg viewBox={`0 0 ${model.width} ${model.height}`} aria-hidden="true">
              <rect className="dependency-minimap-background" x="0" y="0" width={model.width} height={model.height} />
              {model.edges.map((edge) => {
                const source = nodeById.get(edge.fromTaskId)
                const target = nodeById.get(edge.toTaskId)
                if (!source || !target) return null
                return <line key={edge.id} className={edge.kind === 'related' ? 'is-related' : undefined} x1={source.x + source.width / 2} y1={source.y + source.height / 2} x2={target.x + target.width / 2} y2={target.y + target.height / 2} />
              })}
              {model.nodes.map((node) => <rect key={node.taskId} className={effectiveSelected === node.taskId ? 'is-selected' : undefined} x={node.x} y={node.y} width={node.width} height={node.height} />)}
              <rect className="dependency-minimap-viewport" x={-pan.x / scale} y={-pan.y / scale} width={viewportSize.width / scale} height={viewportSize.height / scale} />
            </svg>
          </button>
        </div>
      )}
      <section className="dependency-graph-list" aria-label="依赖关系列表">
        <div className="dependency-graph-list-heading">
          <h3>关系列表</h3>
          {effectiveSelected && <p aria-live="polite">上游 {trace.upstream.size} · 下游 {trace.downstream.size} · 关联 {trace.related.size}</p>}
        </div>
        {!effectiveSelected ? <p>选择任务后，可用此列表完成同样的上下游追溯。</p> : (
          <>
            <p>当前任务：{nodeById.get(effectiveSelected)?.title ?? effectiveSelected}</p>
            {selectedNode && selectedNode.blockers.length > 0 && (
              <section className="dependency-graph-blockers" aria-label="阻塞原因">
                <h4>阻塞原因</h4>
                <ul>
                  {selectedNode.blockers.map((blocker) => (
                    <li key={blocker.dependencyId}>
                      <button
                        type="button"
                        className="dependency-list-link"
                        aria-label={`打开阻塞前置：${blocker.predecessorTitle}`}
                        onClick={() => onEditTask ? onEditTask(blocker.predecessorTaskId) : select(blocker.predecessorTaskId)}
                      >{blocker.predecessorTitle}</button>
                      {blocker.inheritedFromTitle && <small>继承自上级任务：{blocker.inheritedFromTitle}</small>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <ul>
              {directRelations.map((edge) => {
                const upstream = edge.kind === 'finish-to-start' && edge.toTaskId === effectiveSelected
                const downstream = edge.kind === 'finish-to-start' && edge.fromTaskId === effectiveSelected
                const relatedId = upstream ? edge.fromTaskId : downstream ? edge.toTaskId
                  : edge.fromTaskId === effectiveSelected ? edge.toTaskId : edge.fromTaskId
                const relatedNode = nodeById.get(relatedId)
                if (!relatedNode) return null
                const suggested = edge.source === 'ai-suggested'
                const label = edge.kind === 'related'
                  ? suggested ? `AI 建议关联任务：${relatedNode.title}（不阻塞）` : `关联任务：${relatedNode.title}`
                  : suggested
                    ? upstream ? `AI 建议前置任务：${relatedNode.title}（不阻塞）` : `AI 建议后续任务：${relatedNode.title}（不阻塞）`
                    : upstream ? `该任务依赖于：${relatedNode.title}` : `${relatedNode.title} 依赖于该任务`
                return <li key={edge.id}><button type="button" className="dependency-list-link" onClick={() => select(relatedId)}>{label}</button></li>
              })}
            </ul>
            {traceMode === 'all' && (
              <div className="dependency-graph-transitive-lists">
                {([
                  ['upstream', '全部上游任务', trace.upstream],
                  ['downstream', '全部下游任务', trace.downstream],
                ] as const).map(([kind, heading, taskIds]) => (
                  <section key={kind} aria-label={heading}>
                    <h4>{heading}</h4>
                    {taskIds.size === 0 ? <p>暂无</p> : (
                      <ul>
                        {[...taskIds].sort().map((taskId) => {
                          const node = nodeById.get(taskId)
                          if (!node) return null
                          return (
                            <li key={taskId}>
                              <button type="button" className="dependency-list-link" aria-label={`${heading}：${node.title}`} onClick={() => select(taskId)}>
                                {node.title}
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </section>
                ))}
              </div>
            )}
            {(onOpenDetails || onEditTask) && effectiveSelected && nodeById.has(effectiveSelected) && (
              <button
                type="button"
                className="secondary-button"
                title="打开所选任务的详情编辑器"
                onClick={() => openDetails(effectiveSelected)}
              >打开所选任务详情</button>
            )}
          </>
        )}
      </section>
    </section>
  )
}
