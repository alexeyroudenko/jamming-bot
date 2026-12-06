import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import './floating-panel.css'

const PANELS = ['catalog', 'log', 'controls', 'telemetry'] as const
type PanelId = typeof PANELS[number]
type PanelState = { left?: number; top?: number; width?: number; height?: number; collapsed: boolean }
type Props = {
  id: PanelId
  title: string
  badge?: ReactNode
  preview?: string
  revealKey?: string | number | null
  children: ReactNode
}

const MOBILE = '(max-width: 960px)'
const RESET = 'services-map:reset-panels'
const OPEN = 'services-map:open-panel'
const key = (id: PanelId, compact: boolean) => 'services-map:hud:' + (compact ? 'mobile:' : 'desktop:') + id
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))
let front = 5

function read(id: PanelId, compact: boolean): PanelState {
  const state: PanelState = { collapsed: compact }
  try {
    const saved = JSON.parse(localStorage.getItem(key(id, compact)) ?? '{}')
    if (typeof saved?.collapsed === 'boolean') state.collapsed = saved.collapsed
    for (const prop of ['left', 'top', 'width', 'height'] as const) {
      if (Number.isFinite(saved?.[prop]) && saved[prop] >= 0) state[prop] = saved[prop]
    }
  } catch { /* use the default corner */ }
  return state
}

export function resetFloatingPanels() {
  try {
    for (const id of PANELS) {
      localStorage.removeItem(key(id, false))
      localStorage.removeItem(key(id, true))
    }
  } catch { /* positions can still be reset for this visit */ }
  window.dispatchEvent(new Event(RESET))
}

export function openFloatingPanel(id: PanelId) {
  window.dispatchEvent(new CustomEvent(OPEN, { detail: id }))
}

export function FloatingPanel({ id, title, badge, preview, revealKey, children }: Props) {
  const contentId = useId()
  const panel = useRef<HTMLElement>(null)
  const compact = useRef(window.matchMedia(MOBILE).matches)
  const [state, setState] = useState(() => read(id, compact.current))
  const current = useRef(state)
  const gesture = useRef<{
    id: number; x: number; y: number; left: number; top: number; width: number; height: number; resize: boolean
  } | null>(null)
  const moved = useRef(false)

  function apply(next: PanelState, save = false) {
    current.current = next
    setState(next)
    if (save) {
      try { localStorage.setItem(key(id, compact.current), JSON.stringify(next)) } catch { /* session only */ }
    }
  }

  function raise() {
    if (panel.current) panel.current.style.zIndex = String(++front)
  }
  function open() {
    if (current.current.collapsed) apply({ ...current.current, collapsed: false })
    raise()
  }
  function toggle() {
    apply({ ...current.current, collapsed: !current.current.collapsed }, true)
  }

  function bounds() {
    const el = panel.current
    const area = el?.offsetParent
    if (!el || !area || !el.offsetWidth) return null
    return { width: area.clientWidth, height: area.clientHeight, w: el.offsetWidth, h: el.offsetHeight }
  }

  function move(x: number, y: number, save: boolean) {
    const rect = bounds()
    if (!rect) return
    apply({ ...current.current,
      left: Math.round(clamp(x, 8, rect.width - rect.w - 8)),
      top: Math.round(clamp(y, 8, rect.height - rect.h - 8)),
    }, save)
  }

  function pointerDown(e: PointerEvent<HTMLElement>, resize: boolean) {
    const el = panel.current
    if (!el || !e.isPrimary || e.button !== 0) return
    moved.current = false
    gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.offsetLeft, top: el.offsetTop,
      width: el.offsetWidth, height: el.offsetHeight, resize }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function pointerMove(e: PointerEvent<HTMLElement>) {
    const start = gesture.current
    if (!start || e.pointerId !== start.id) return
    const dx = e.clientX - start.x, dy = e.clientY - start.y
    if (!moved.current && Math.hypot(dx, dy) < 3) return
    moved.current = true
    if (!start.resize) { move(start.left + dx, start.top + dy, false); return }
    const rect = bounds()
    if (!rect) return
    apply({ ...current.current, left: start.left, top: start.top,
      width: Math.round(clamp(start.width + dx, 180, rect.width - start.left - 8)),
      height: Math.round(clamp(start.height + dy, 72, rect.height - start.top - 8)),
    })
  }
  function pointerEnd(e: PointerEvent<HTMLElement>) {
    if (gesture.current?.id !== e.pointerId) return
    gesture.current = null
    if (moved.current) apply(current.current, true)
  }

  function keyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const el = panel.current
    if (!el) return
    const step = e.shiftKey ? 24 : 4
    switch (e.key) {
      case 'ArrowLeft': move(el.offsetLeft - step, el.offsetTop, true); break
      case 'ArrowRight': move(el.offsetLeft + step, el.offsetTop, true); break
      case 'ArrowUp': move(el.offsetLeft, el.offsetTop - step, true); break
      case 'ArrowDown': move(el.offsetLeft, el.offsetTop + step, true); break
      case 'Enter': case ' ': toggle(); break
      case 'Home': apply({ collapsed: current.current.collapsed }, true); break
      default: return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  useLayoutEffect(() => {
    const el = panel.current!
    const query = window.matchMedia(MOBILE)
    const changeScreen = () => {
      compact.current = query.matches
      gesture.current = null
      apply(read(id, query.matches))
    }
    const reset = () => { gesture.current = null; apply({ collapsed: compact.current }) }
    const onOpen = (e: Event) => { if ((e as CustomEvent<PanelId>).detail === id) open() }
    const keepOnScreen = () => {
      const { left, top } = current.current
      const rect = bounds()
      if (!rect || left === undefined || top === undefined) return
      const x = clamp(left, 8, rect.width - rect.w - 8), y = clamp(top, 8, rect.height - rect.h - 8)
      if (x !== left || y !== top) move(x, y, false)
    }
    const observer = new ResizeObserver(keepOnScreen)
    observer.observe(el)
    if (el.parentElement) observer.observe(el.parentElement)
    query.addEventListener('change', changeScreen)
    window.addEventListener(RESET, reset)
    window.addEventListener(OPEN, onOpen)
    return () => {
      observer.disconnect()
      query.removeEventListener('change', changeScreen)
      window.removeEventListener(RESET, reset)
      window.removeEventListener(OPEN, onOpen)
    }
  }, [id])

  useLayoutEffect(() => { if (revealKey != null) open() }, [revealKey])

  return <section ref={panel} data-panel={id} className={'hud-window' + (state.collapsed ? ' is-collapsed' : '')}
    aria-label={title} onPointerDownCapture={raise} onFocusCapture={raise}
    style={{ left: state.left, top: state.top, right: state.left == null ? undefined : 'auto',
      bottom: state.top == null ? undefined : 'auto', width: state.width, height: state.collapsed ? undefined : state.height }}>
    <div className="hud-titlebar">
      <div className="hud-handle" tabIndex={0} role="group" aria-label={'Переместить окно ' + title}
        title="Перетащите заголовок. Двойной щелчок сворачивает окно. Стрелки перемещают, Home возвращает на место."
        onKeyDown={keyDown} onPointerDown={e => pointerDown(e, false)} onPointerMove={pointerMove}
        onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd}
        onClick={() => { if (compact.current && !moved.current) toggle() }}
        onDoubleClick={() => { if (!compact.current && !moved.current) toggle() }}>
        <span>{title}</span>{badge != null && <span className="hud-badge">{badge}</span>}
      </div>
      <button className="hud-fold" type="button" onClick={toggle} aria-expanded={!state.collapsed}
        aria-controls={contentId} aria-label={(state.collapsed ? 'Развернуть ' : 'Свернуть ') + title}>
        <span aria-hidden="true">{state.collapsed ? '+' : '−'}</span>
      </button>
    </div>
    {state.collapsed && preview && <div className="hud-preview" title={preview}>{preview}</div>}
    <div id={contentId} className="hud-content" hidden={state.collapsed}>{children}</div>
    {id === 'log' && !state.collapsed && <span className="hud-resize" aria-hidden="true"
      title="Изменить размер журнала" onPointerDown={e => pointerDown(e, true)} onPointerMove={pointerMove}
      onPointerUp={pointerEnd} onPointerCancel={pointerEnd} onLostPointerCapture={pointerEnd} />}
  </section>
}

export default FloatingPanel
