import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { canvasEffect, type Frame } from './effects'
import { BACKGROUNDS, DEFAULT_BACKGROUND, valuesFor } from './presets'
import './background.css'

export { BACKGROUNDS, DEFAULT_BACKGROUND } from './presets'
export type { BackgroundPreset, BackgroundParam } from './presets'

type Props = { id: string; animate: boolean; values?: Record<string, number> }
type EffectProps = { id: string; running: boolean; values: Record<string, number> }

function useMotionAllowed() {
  const [allowed, setAllowed] = useState(() => !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setAllowed(!document.hidden && !preference.matches)
    document.addEventListener('visibilitychange', sync)
    preference.addEventListener('change', sync)
    sync()
    return () => {
      document.removeEventListener('visibilitychange', sync)
      preference.removeEventListener('change', sync)
    }
  }, [])
  return allowed
}

function CanvasField({ id, running, values }: EffectProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const config = useRef({ running, values })
  const update = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const last = config.current
    config.current = { running, values }
    if (last.running !== running || Object.keys(values).some(key => last.values[key] !== values[key])) update.current()
  }, [running, values])

  useLayoutEffect(() => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return
    const paint = canvasEffect(id)
    const frame: Frame = { width: 1, height: 1, time: 0, dt: 0, pointer: null }
    const interactive = id === DEFAULT_BACKGROUND || id === 'boxes'
    let raf = 0, previous = 0
    function schedule() {
      if (!raf && !document.hidden) raf = requestAnimationFrame(render)
    }
    function render(now: number) {
      raf = 0
      if (document.hidden) { previous = 0; return }
      const { values: params, running: motion } = config.current
      // Static grids sleep even while animate is enabled. Keep the more costly
      // full-screen color fields within a 30 fps budget.
      const fps = interactive ? 60 : id === 'grain' ? params.fps : 30
      const elapsed = previous ? (now - previous) / 1000 : 0
      if (motion && previous && elapsed + .0005 < 1 / fps) { schedule(); return }
      const step = motion ? elapsed || 1 / 60 : 0
      frame.dt = Math.min(.09, step)
      frame.time += step
      const ongoing = paint(ctx!, frame, params)
      previous = ongoing && motion ? now : 0
      if (ongoing && motion) schedule()
    }
    function refresh() {
      previous = 0
      cancelAnimationFrame(raf)
      raf = 0
      schedule()
    }
    let sized = false
    function resize() {
      const rect = canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      frame.width = rect.width
      frame.height = rect.height
      const softField = id === 'watercolor'
      const scale = softField ? .65 : Math.min(devicePixelRatio || 1, 1.5)
      const width = Math.max(1, Math.round(rect.width * scale))
      const height = Math.max(1, Math.round(rect.height * scale))
      if (sized && canvas.width === width && canvas.height === height) return
      sized = true
      canvas.width = width
      canvas.height = height
      ctx!.setTransform(canvas.width / rect.width, 0, 0, canvas.height / rect.height, 0, 0)
      if (id === 'vortex') {
        ctx!.fillStyle = '#000'
        ctx!.fillRect(0, 0, frame.width, frame.height)
      }
      previous = 0
      cancelAnimationFrame(raf)
      render(performance.now())
    }
    function move(e: PointerEvent) {
      if (!config.current.running) return
      const rect = canvas.getBoundingClientRect()
      const x = e.clientX - rect.left, y = e.clientY - rect.top
      frame.pointer = x >= 0 && y >= 0 && x < frame.width && y < frame.height ? { x, y } : null
      schedule()
    }
    function leave(e: PointerEvent) {
      if (e.type === 'pointerout' && e.relatedTarget) return
      if (e.type === 'pointerup' && e.pointerType === 'mouse') return
      frame.pointer = null
      if (config.current.running) schedule()
    }
    update.current = refresh
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    if (interactive) {
      window.addEventListener('pointermove', move, { passive: true })
      window.addEventListener('pointerdown', move, { passive: true })
      window.addEventListener('pointerout', leave)
      window.addEventListener('pointerup', leave)
      window.addEventListener('pointercancel', leave)
    }
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      update.current = () => {}
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerdown', move)
      window.removeEventListener('pointerout', leave)
      window.removeEventListener('pointerup', leave)
      window.removeEventListener('pointercancel', leave)
    }
  }, [id])
  return <canvas className="map-fx-canvas" ref={canvasRef} />
}

const bubbles = [
  { c: '180,180,50', w: 62, h: 70, x: -8, y: 8, dx: -24, dy: 10 },
  { c: '140,100,255', w: 60, h: 68, x: 20, y: 10, dx: 46, dy: 12 },
  { c: '18,113,255', w: 58, h: 58, x: 6, y: -2, dx: -28, dy: -26 },
  { c: '221,74,255', w: 54, h: 54, x: 22, y: 4, dx: 40, dy: -24 },
  { c: '200,50,50', w: 50, h: 50, x: 24, y: 34, dx: 40, dy: 32 },
  { c: '0,220,255', w: 52, h: 48, x: 10, y: 36, dx: -28, dy: 28 },
]

function OrbField({ id, running, values }: EffectProps) {
  const isBubble = id === 'bubble'
  const host = useRef<HTMLDivElement>(null)
  const follow = useRef<HTMLDivElement>(null)
  const start = isBubble ? { x: .42, y: .38 } : { x: .62, y: .28 }
  const position = useRef(start)
  const target = useRef(start)
  const filterId = useId().replace(/:/g, '')

  useLayoutEffect(() => {
    const parent = host.current!, orb = follow.current!
    let raf = 0, previous = 0
    const place = () => {
      const p = position.current
      orb.style.transform = 'translate3d(' + (p.x * parent.clientWidth) + 'px,' + (p.y * parent.clientHeight) + 'px,0) translate(-50%,-50%)'
    }
    function frame(t: number) {
      raf = 0
      const dt = previous ? Math.min(.08, (t - previous) / 1000) : 1 / 60
      previous = t
      const blend = 1 - (1 - values.follow) ** (dt * 60)
      const p = position.current, dest = target.current
      p.x += (dest.x - p.x) * blend
      p.y += (dest.y - p.y) * blend
      place()
      if (Math.hypot(dest.x - p.x, dest.y - p.y) > .0005) raf = requestAnimationFrame(frame)
      else previous = 0
    }
    const move = (e: PointerEvent) => {
      const rect = parent.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      target.current = { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }
      if (!raf) raf = requestAnimationFrame(frame)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(parent)
    if (running) window.addEventListener('pointermove', move, { passive: true })
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      window.removeEventListener('pointermove', move)
    }
  }, [running, values.follow])

  return <div ref={host} className={'map-orbs ' + (isBubble ? 'map-bubbles' : 'map-gradient')} data-running={running}>
    {isBubble && <svg width="0" height="0"><defs><filter id={filterId}>
      <feGaussianBlur in="SourceGraphic" stdDeviation="10" result="blur" />
      <feColorMatrix in="blur" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -8" result="goo" />
      <feBlend in="SourceGraphic" in2="goo" />
    </filter></defs></svg>}
    <div className="map-orb-layer" style={isBubble ? { filter: 'url(#' + filterId + ') blur(40px)' } : { '--orb-blur': values.blur + 'px' } as CSSProperties}>
      {isBubble ? bubbles.map((b, i) => <i key={i} style={{
        '--bubble-rgb': b.c, width: b.w * values.size + '%', height: b.h * values.size + '%',
        left: b.x + b.dx * values.spread + '%', top: b.y + b.dy * values.spread + '%',
      } as CSSProperties} />) : ['violet', 'blue', 'indigo', 'red', 'cyan'].map(t => <i key={t} className={'map-orb-' + t} />)}
      <div className="map-orb-follower" ref={follow} style={isBubble ? {
        width: 42 * values.size + '%', height: 42 * values.size + '%',
      } : { width: values.orb + 'vmin', height: values.orb + 'vmin' }} />
    </div>
  </div>
}

export const Background = memo(function Background({ id, animate, values }: Props) {
  const preset = BACKGROUNDS.find(item => item.id === id) ?? BACKGROUNDS.find(item => item.id === DEFAULT_BACKGROUND)!
  const settings = useMemo(() => valuesFor(preset, values), [preset, values])
  const motion = useMotionAllowed()
  const props = { id: preset.id, values: settings, running: animate && motion }
  return <div className="map-background" data-background={preset.id} aria-hidden="true">
    {preset.id === 'bubble' || preset.id === 'gradient-animation'
      ? <OrbField key={preset.id} {...props} /> : preset.id !== 'black' && <CanvasField {...props} />}
  </div>
})
