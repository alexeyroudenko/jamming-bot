import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent, Ref } from 'react'
import type { LiveEvent } from '../live/useLiveStatus'
import { GROUPS } from '../ui'
import { GraphLayout, type LayoutMode, type Point } from './layout'
import type { GraphGroup, GraphLinkDatum, GraphNodeDatum } from './types'

export interface CameraControls {
  zoomTo: (scale: number) => void
  fit: () => void
}

interface Props {
  nodes: GraphNodeDatum[]
  links: GraphLinkDatum[]
  mode: LayoutMode
  events: LiveEvent[]
  selected: string | null
  onSelect: (id: string | null) => void
  cameraRef: Ref<CameraControls>
  onZoomChange: (scale: number) => void
  nodeScale: number
  linkOpacity: number
  attraction: number
  straightLinks: boolean
}

const EVENT_MS = 4500
const HOME = { k: 1, x: 0, y: 0 }
type Camera = typeof HOME
const keyOf = (a: string, b: string) => a < b ? a + '/' + b : b + '/' + a
const color = (group: GraphGroup) => 'var(--g-' + group + ')'

function zoom(camera: Camera, factor: number, x: number, y: number) {
  const k = Math.min(3, Math.max(0.55, camera.k * factor))
  const ratio = k / camera.k
  return { k, x: x + (camera.x - x) * ratio, y: y + (camera.y - y) * ratio }
}

function useReducedMotion() {
  const [reduce, setReduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduce(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  return reduce
}

interface Route {
  source: string
  target: string
  count: number
  key: string
}

interface Flow {
  event: LiveEvent
  startedAt: number
  total: number
  recent: number[]
}

function topology(links: GraphLinkDatum[]) {
  const routes = new Map<string, Route>()
  const degree = new Map<string, number>()
  for (const { source, target } of links) {
    const key = keyOf(source, target)
    const existing = routes.get(key)
    if (existing) { existing.count++; continue }
    routes.set(key, { source, target, key, count: 1 })
    for (const id of [source, target]) degree.set(id, (degree.get(id) ?? 0) + 1)
  }
  return { routes, degree }
}

function curve(a: Point, b: Point, bend: number) {
  const x = (a.x + b.x) / 2 - (b.y - a.y) * bend
  const y = (a.y + b.y) / 2 + (b.x - a.x) * bend
  return 'M' + a.x + ',' + a.y + 'Q' + x + ',' + y + ' ' + b.x + ',' + b.y
}

interface PlottedNode extends GraphNodeDatum { x: number; y: number; r: number }
interface Box { x: number; y: number; w: number; h: number }
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

// Try four sides of each node before hiding a crowded label. Hover, keyboard
// focus and selection always reveal the full name.
function placeLabels(nodes: PlottedNode[], width: number, height: number, focus: string | null) {
  const labels = new Map<string, Point>()
  const boxes = nodes.map(n => ({ x: n.x - n.r - 3, y: n.y - n.r - 3, w: 2 * n.r + 6, h: 2 * n.r + 6 }))
  const ranked = [...nodes].sort((a, b) => Number(b.id === focus) - Number(a.id === focus) || b.r - a.r)
  for (const n of ranked) {
    if (n.x < 0 || n.y < 0 || n.x > width || n.y > height) continue
    const w = n.label.length * 6.5 + 6, h = 16, gap = n.r + 6
    const candidates = [
      { x: n.x - w / 2, y: n.y + gap },
      { x: n.x - w / 2, y: n.y - gap - h },
      { x: n.x + gap, y: n.y - h / 2 },
      { x: n.x - gap - w, y: n.y - h / 2 },
    ].map(p => ({ ...p, w, h }))
    const inside = candidates.filter(p => p.x >= 2 && p.x + w <= width - 2 && p.y >= 1 && p.y + h < height)
    const chosen = inside.find(p => boxes.every(b => !overlaps(p, b)))
      ?? (n.id === focus ? inside[0] ?? candidates[0] : null)
    if (!chosen) continue
    boxes.push(chosen)
    labels.set(n.id, { x: chosen.x + w / 2, y: chosen.y + 11 })
  }
  return labels
}

export default function NetworkGraph({ nodes, links, mode, events, selected, onSelect,
  cameraRef, onZoomChange, nodeScale, linkOpacity, attraction, straightLinks }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const homeArea = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 960, h: 530, homeW: 960, homeH: 530, left: 0, top: 0 })
  const [camera, setCamera] = useState(HOME)
  const [hover, setHover] = useState<string | null>(null)
  const [hoveredLink, setHoveredLink] = useState<{ key: string; x: number; y: number } | null>(null)
  const [now, setNow] = useState(Date.now)
  const reduce = useReducedMotion()
  const { w, h, homeW, homeH, left, top } = size
  const graph = useMemo(() => topology(links), [links])
  const layout = useMemo(() => new GraphLayout(nodes, links, 960, 530, 'physics'), [nodes, links])
  const activity = useRef({ lastId: 0, nodes: new Map<string, number>(), flows: new Map<string, Flow>(), totals: new Map<string, number>() })
  const hiddenFrom = useRef<{ at: number; lastId: number } | null>(null)
  const prepared = useRef<{ layout: GraphLayout; mode: LayoutMode; reduce: boolean }>()
  const wake = useRef<() => void>(() => {})
  const drag = useRef<{ id: number; x: number; y: number; camera: Camera; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const nodeDrag = useRef<{ id: number; node: string; x: number; y: number; startX: number; startY: number; moved: boolean } | null>(null)

  useImperativeHandle(cameraRef, () => ({
    zoomTo: scale => setCamera(c => zoom(c, scale / c.k, left + homeW / 2, top + homeH / 2)),
    fit: () => setCamera(HOME),
  }), [left, top, homeW, homeH])
  useEffect(() => onZoomChange(camera.k), [camera.k, onZoomChange])
  useEffect(() => {
    layout.setAttraction(attraction)
    wake.current()
  }, [layout, attraction])

  useLayoutEffect(() => {
    const element = host.current!
    const home = homeArea.current!
    const resize = () => {
      const { clientWidth: w, clientHeight: h } = element
      const { offsetWidth: homeW, offsetHeight: homeH, offsetLeft: left, offsetTop: top } = home
      if (!w || !h || !homeW || !homeH) return
      setSize(s => s.w === w && s.h === h && s.homeW === homeW && s.homeH === homeH && s.left === left && s.top === top
        ? s : { w, h, homeW, homeH, left, top })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(element)
    observer.observe(home)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const previousLayout = prepared.current
    prepared.current = { layout, mode, reduce }
    layout.resize(homeW, homeH)
    layout.setMode(mode)
    if (previousLayout?.layout !== layout || reduce) layout.settle()
    const { nodes: recentNodes, flows } = activity.current
    const enteringPhysics = previousLayout?.layout !== layout || previousLayout.mode !== mode || previousLayout.reduce
    if (!document.hidden && !hiddenFrom.current && !reduce && mode === 'physics' && enteringPhysics) {
      for (const { event } of flows.values()) {
        if (Date.now() - event.at < EVENT_MS) layout.pulse(event.nodes[0], event.nodes[1])
      }
    }

    let raf = 0, expiry = 0
    let previous: number | undefined
    const frame = (time: number) => {
      raf = 0
      if (document.hidden) return
      const current = Date.now()
      let nextExpiry = Infinity
      for (const [id, at] of recentNodes) {
        if (at + EVENT_MS <= current) recentNodes.delete(id)
        else nextExpiry = Math.min(nextExpiry, at + EVENT_MS)
      }
      for (const [key, { event }] of flows) {
        if (event.at + EVENT_MS <= current) flows.delete(key)
        else nextExpiry = Math.min(nextExpiry, event.at + EVENT_MS)
      }
      const moving = !reduce && layout.tick(time - (previous ?? time - 16))
      previous = time
      setNow(current)
      if (!reduce && (moving || flows.size)) {
        raf = requestAnimationFrame(frame)
      } else {
        previous = undefined
        if (Number.isFinite(nextExpiry)) expiry = window.setTimeout(resume, nextExpiry - current + 1)
      }
    }
    function resume() {
      window.clearTimeout(expiry)
      if (document.hidden) {
        hiddenFrom.current ??= { at: Date.now(), lastId: activity.current.lastId }
        cancelAnimationFrame(raf)
        raf = 0
        previous = undefined
      } else if (!raf) {
        const hidden = hiddenFrom.current
        if (hidden) {
          hiddenFrom.current = null
          const current = Date.now()
          if (!reduce && mode === 'physics') {
            layout.tick(current - hidden.at)
            for (const { event } of flows.values()) {
              if (event.id > hidden.lastId && current - event.at < EVENT_MS) {
                layout.pulse(event.nodes[0], event.nodes[1])
              }
            }
          }
        }
        raf = requestAnimationFrame(frame)
      }
    }
    wake.current = resume
    resume()
    document.addEventListener('visibilitychange', resume)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(expiry)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [layout, mode, homeW, homeH, reduce])

  useLayoutEffect(() => {
    const recent = activity.current
    const current = Date.now()
    for (const event of events) {
      if (event.id <= recent.lastId) continue
      recent.lastId = event.id
      if (current - event.at >= EVENT_MS) continue
      for (const id of event.nodes) recent.nodes.set(id, event.at)
      if (event.nodes.length === 2) {
        const [source, target] = event.nodes
        const key = keyOf(source, target)
        const prior = recent.flows.get(key)
        const ongoing = prior && event.at - prior.event.at < EVENT_MS && source === prior.event.nodes[0]
        const total = (recent.totals.get(key) ?? 0) + 1
        recent.totals.set(key, total)
        recent.flows.set(key, {
          event,
          startedAt: ongoing ? prior.startedAt : event.at,
          total,
          recent: [...(prior?.recent ?? []), event.at].filter(at => current - at < EVENT_MS),
        })
        if (!document.hidden && !hiddenFrom.current && !reduce) layout.pulse(source, target)
      }
    }
    wake.current()
  }, [events, layout, reduce])

  useEffect(() => { setCamera(HOME) }, [homeW, homeH, mode])
  useEffect(() => {
    const element = svg.current!
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const x = event.clientX - rect.left, y = event.clientY - rect.top
      setCamera(c => zoom(c, Math.exp(-Math.max(-120, Math.min(120, event.deltaY)) * 0.0025), x, y))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [])

  function pointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || !e.isPrimary) return
    dragged.current = false
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, camera, moved: false }
  }
  function pointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    const start = drag.current
    if (!start || e.pointerId !== start.id) return
    const dx = e.clientX - start.x, dy = e.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < 4) return
    if (!start.moved) {
      e.currentTarget.setPointerCapture(e.pointerId)
      setHover(null)
    }
    start.moved = dragged.current = true
    setCamera({ k: start.camera.k, x: start.camera.x + dx, y: start.camera.y + dy })
  }

  function nodePointerDown(e: ReactPointerEvent<SVGGElement>, id: string) {
    if (e.button !== 0 || !e.isPrimary || mode !== 'physics') return
    e.stopPropagation()
    dragged.current = false
    e.currentTarget.setPointerCapture(e.pointerId)
    nodeDrag.current = { id: e.pointerId, node: id, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false }
  }
  function nodePointerMove(e: ReactPointerEvent<SVGGElement>) {
    const drag = nodeDrag.current
    if (!drag || drag.id !== e.pointerId) return
    if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 3) return
    drag.moved = dragged.current = true
    const svgPoint = svg.current!.createSVGPoint()
    svgPoint.x = e.clientX
    svgPoint.y = e.clientY
    const local = svgPoint.matrixTransform(svg.current!.getScreenCTM()!.inverse())
    layout.moveNode(drag.node, (local.x - left - camera.x) / camera.k, (local.y - top - camera.y) / camera.k)
    setHover(drag.node)
  }
  function inspectLink(e: ReactPointerEvent<SVGPathElement>, key: string) {
    const point = svg.current!.createSVGPoint()
    point.x = e.clientX
    point.y = e.clientY
    const local = point.matrixTransform(svg.current!.getScreenCTM()!.inverse())
    setHoveredLink({ key, x: local.x, y: local.y })
  }
  function nodePointerUp(e: ReactPointerEvent<SVGGElement>) {
    const drag = nodeDrag.current
    if (!drag || drag.id !== e.pointerId) return
    layout.releaseNode(drag.node)
    nodeDrag.current = null
    wake.current()
  }

  const plotted = nodes.map(n => {
    const p = layout.positions.get(n.id)!
    const r = (3.6 + Math.sqrt(graph.degree.get(n.id) ?? 0) * 1.65) * nodeScale
    return { ...n, r, x: (left + p.x) * camera.k + camera.x, y: (top + p.y) * camera.k + camera.y }
  })
  const byId = new Map(plotted.map(n => [n.id, n]))
  const focus = hover ?? selected
  const labels = placeLabels(plotted, w, h, focus)
  const { nodes: hotNodes, flows: active } = activity.current
  const routes = [...graph.routes.values()]
  for (const [key, { event }] of active) {
    if (!graph.routes.has(key)) routes.push({ key, source: event.nodes[0], target: event.nodes[1], count: 0 })
  }
  const neighbors = new Set([focus])
  if (focus) for (const edge of routes) {
    if (edge.source === focus) neighbors.add(edge.target)
    if (edge.target === focus) neighbors.add(edge.source)
  }

  return <div className="network-stage" ref={host}>
    <div className="network-home" ref={homeArea} aria-hidden="true"/>
    <svg ref={svg} className="network" width="100%" height="100%" viewBox={'0 0 ' + w + ' ' + h}
      role="group" aria-label="Интерактивная карта сервисов" onPointerDown={pointerDown} onPointerMove={pointerMove}
      onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}
      onPointerLeave={() => { if (!drag.current?.moved) drag.current = null; setHover(null) }}
      onClick={() => { if (!dragged.current) onSelect(null) }}>
      <defs>
        {[...Object.keys(GROUPS), 'signal'].map(group => {
          const tint = group === 'signal' ? 'var(--signal)' : 'var(--g-' + group + ')'
          return <radialGradient key={group} id={'aura-' + group}>
            <stop offset="0" stopColor={tint} stopOpacity=".66"/>
            <stop offset=".35" stopColor={tint} stopOpacity=".22"/>
            <stop offset="1" stopColor={tint} stopOpacity="0"/>
          </radialGradient>
        })}
      </defs>
      <g fill="none" pointerEvents="none">
        {routes.map(edge => {
          const a = byId.get(edge.source), b = byId.get(edge.target)
          if (!a || !b) return null
          const flow = active.get(edge.key)
          const event = flow?.event
          const related = focus === a.id || focus === b.id
          const warm = a.group === 'workers' || b.group === 'external'
          const bend = straightLinks ? 0 : mode === 'fixed' ? 0.08 : (warm ? 0.17 : -0.15)
          const d = straightLinks ? 'M' + a.x + ',' + a.y + 'L' + b.x + ',' + b.y : curve(a, b, bend)
          const age = event ? Math.max(0, now - event.at) / EVENT_MS : 1
          const phase = flow ? Math.max(0, now - flow.startedAt) * 0.058 % 100 : 0
          const lineOpacity = linkOpacity * (event ? 1 - age * 0.45 : focus ? (related ? 1 : 0.14) : 0.78)
          return <g key={edge.key} className="graph-link" stroke={event ? 'var(--signal)' : warm ? 'var(--wire-warm)' : 'var(--wire)'}
            opacity={lineOpacity}>
            <path d={d} strokeWidth={event || related ? 1.6 : 1} pointerEvents="none" />
            {edge.count > 1 && !straightLinks && <path d={curve(a, b, bend + 0.035)} opacity=".4" strokeWidth=".7" pointerEvents="none" />}
            {event && !reduce && <path d={d} pathLength="100" strokeDasharray="3 97" strokeDashoffset={event.nodes[0] === edge.source ? -phase : phase + 3} strokeWidth="3" strokeLinecap="round" pointerEvents="none" />}
            <path d={d} fill="none" stroke="transparent" strokeWidth="12" pointerEvents="stroke"
              onPointerEnter={e => inspectLink(e, edge.key)}
              onPointerMove={e => inspectLink(e, edge.key)}
              onPointerLeave={() => setHoveredLink(null)}/>
          </g>
        })}
      </g>
      {plotted.map(n => {
        const label = labels.get(n.id)
        const hot = hotNodes.has(n.id), picked = focus === n.id
        const c = hot ? 'var(--signal)' : color(n.group)
        return <g key={n.id} data-node={n.id} className="map-node" tabIndex={0} role="button" aria-label={n.label}
          aria-pressed={selected === n.id} opacity={focus && !neighbors.has(n.id) && !hot ? 0.32 : 1}
          style={{ color: c }} onPointerDown={e => nodePointerDown(e, n.id)} onPointerMove={nodePointerMove}
          onPointerUp={nodePointerUp} onPointerCancel={nodePointerUp}
          onPointerEnter={e => { if (e.pointerType !== 'touch' && !drag.current?.moved) setHover(n.id) }}
          onPointerLeave={() => setHover(null)} onFocus={() => setHover(n.id)} onBlur={() => setHover(null)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(n.id) } }}
          onClick={e => { e.stopPropagation(); if (!dragged.current) onSelect(n.id) }}>
          <title>{n.label}</title>
          <g transform={'translate(' + n.x + ' ' + n.y + ')'}>
            <circle r={Math.max(16, n.r * 4)} fill={'url(#aura-' + (hot ? 'signal' : n.group) + ')'} pointerEvents="none" />
            {(n.r >= 8 || picked || hot) && <circle r={n.r + 5.5} fill="none" stroke="currentColor" opacity={picked || hot ? 0.85 : 0.4} strokeWidth=".85" strokeDasharray={picked ? '3 3' : undefined} />}
            <circle r={n.r} fill="var(--node-bg)" stroke="currentColor" strokeWidth="1.15" />
            <circle r={n.r * 0.78} fill="currentColor" opacity=".23" />
            {n.r >= 8 && <ellipse rx={n.r * 0.48} ry={n.r * 0.93} transform="rotate(-38)" fill="none" stroke="currentColor" strokeWidth=".7" opacity=".6" />}
            <circle r={n.r * 0.41} fill="currentColor" />
            <circle r={Math.max(1.2, n.r * 0.16)} fill="var(--core-light)" />
            <circle r={Math.max(14, n.r + 5)} fill="transparent" />
          </g>
          {label && <text x={label.x} y={label.y} textAnchor="middle" className={picked || hot ? 'lit' : ''}>{n.label}</text>}
        </g>
      })}
      {hoveredLink && (() => {
        const flow = active.get(hoveredLink.key)
        const route = graph.routes.get(hoveredLink.key)
        return <g className="link-inspect" transform={'translate(' + hoveredLink.x + ' ' + hoveredLink.y + ')'} pointerEvents="none">
          <rect x="-108" y="-28" width="216" height="48" rx="4"/>
          <text y="-9" textAnchor="middle">{(route?.source ?? flow?.event.nodes[0]) + ' → ' + (route?.target ?? flow?.event.nodes[1])}</text>
          <text y="7" textAnchor="middle">{'Всего: ' + (activity.current.totals.get(hoveredLink.key) ?? 0) + ' · Сейчас: ' + (flow?.recent.length ?? 0)}</text>
        </g>
      })()}
    </svg>
  </div>
}
