import { useLayoutEffect, useRef } from 'react'
import type { LiveStatus } from '../live/useLiveStatus'

interface KnobProps {
  label: string
  description: string
  value: number
  min: number
  max: number
  step: number
  initial: number
  onChange: (value: number) => void
  disabled?: boolean
  percent?: boolean
}

export function Knob({ label, description, value, min, max, step, initial, onChange, disabled, percent }: KnobProps) {
  const drag = useRef<{ y: number; value: number } | null>(null)
  const update = (v: number) => onChange(Math.max(min, Math.min(max, +(min + Math.round((v - min) / step) * step).toFixed(3))))
  const t = (value - min) / (max - min)
  const display = percent ? Math.round(value * 100) + '%' : value.toFixed(2)
  return <label className={'knob' + (disabled ? ' disabled' : '')} title={description}>
    <span className="dial">
      <svg viewBox="0 0 42 42" aria-hidden="true">
        <g transform="rotate(135 21 21)" fill="none" strokeWidth="2.6">
          <circle className="dial-track" cx="21" cy="21" r="16.5" pathLength="100" strokeDasharray="75 100"/>
          <circle className="dial-value" cx="21" cy="21" r="16.5" pathLength="100" strokeDasharray={(75 * t) + ' 100'}/>
        </g>
        <path d="M21 5v8" stroke="currentColor" strokeWidth="1.5" transform={'rotate(' + (-135 + 270 * t) + ' 21 21)'}/>
      </svg>
      <input type="range" min={min} max={max} step={step} disabled={disabled} value={value}
        aria-label={description} aria-valuetext={display} onChange={e => update(e.currentTarget.valueAsNumber)}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return
          e.preventDefault()
          e.currentTarget.focus({ preventScroll: true })
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { y: e.clientY, value }
        }}
        onPointerMove={e => {
          if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) {
            update(drag.current.value + (drag.current.y - e.clientY) * (max - min) / 120)
          }
        }}
        onLostPointerCapture={() => { drag.current = null }}
        onDoubleClick={() => update(initial)}/>
    </span>
    <span className="dial-label pixel">{label}</span><output>{display}</output>
  </label>
}

const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function EventConsole({ live }: { live: LiveStatus }) {
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [live.events])
  return <div className="event-log" ref={log} role="log" aria-live="off" aria-label="События сервисов"
    onScroll={e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
    }}>
    {live.events.length === 0 && <p className="empty-log">{live.line}</p>}
    {live.events.map(event => <div className="event-row" key={event.id}>
      <time dateTime={new Date(event.at).toISOString()}>{clock.format(event.at)}</time>
      <div><b>{event.label}</b> <span>{event.nodes.join(' → ')}</span></div>
    </div>)}
  </div>
}

export function CheckControl({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="graph-check pixel">
    <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
    <span>{label}</span>
  </label>
}
