import { useEffect, useRef, useState } from 'react'
import { BACKGROUNDS, Background, DEFAULT_BACKGROUND } from './background/Background'
import NetworkGraph, { type CameraControls } from './graph/NetworkGraph'
import type { LayoutMode } from './graph/layout'
import { useGraphData } from './graph/useGraphData'
import { CheckControl, EventConsole, Knob } from './hud/DeskControls'
import { FloatingPanel, openFloatingPanel, resetFloatingPanels } from './hud/FloatingPanel'
import { useLiveStatus } from './live/useLiveStatus'
import ServiceDirectory from './ServiceDirectory'
import { GROUPS } from './ui'

const MODES = [
  { id: 'fixed', label: 'Structure', title: 'Структура — фиксированные колонки по группам' },
  { id: 'physics', label: 'Physics', title: 'Физика — обмен событиями сближает сервисы' },
  { id: 'orbit', label: 'Orbits', title: 'Орбиты вокруг основного приложения' },
] as const
const THEMES = { base: 'Графит', bw: 'Монохром', light: 'Светлая' }
type Theme = keyof typeof THEMES
type Parameters = Record<string, Record<string, number>>
const EMPTY_VALUES: Record<string, number> = {}

function read(key: string) {
  try { return localStorage.getItem('services-map-' + key) } catch { return null }
}
function save(key: string, value: string) {
  try { localStorage.setItem('services-map-' + key, value) } catch { /* private browsing */ }
}
function fromHash() {
  const id = window.location.hash.slice(1)
  return BACKGROUNDS.find(bg => bg.id === id)?.id ?? DEFAULT_BACKGROUND
}
function changeBackground(delta: number) {
  const index = BACKGROUNDS.findIndex(bg => bg.id === fromHash())
  const next = (index + delta + BACKGROUNDS.length) % BACKGROUNDS.length
  window.location.hash = BACKGROUNDS[next].id
}
function storedParameters(): Parameters {
  try {
    const saved = JSON.parse(read('bg-parameters') ?? '{}')
    const values: Parameters = {}
    for (const bg of BACKGROUNDS) {
      for (const p of bg.params) {
        const value = saved?.[bg.id]?.[p.key]
        if (typeof value === 'number' && value >= p.min && value <= p.max) {
          (values[bg.id] ??= {})[p.key] = value
        }
      }
    }
    return values
  } catch { return {} }
}

const KEYS = [
  ['← / →', 'Предыдущий или следующий фон'],
  ['1 / 2 / 3', 'Структура, физика, орбиты'],
  ['A', 'Анимация фона'], ['U', 'Плавающие окна (HUD)'],
  ['H', 'Параметры фона и нижняя панель'], ['T', 'Верхняя панель'],
  ['0', 'Вписать граф'], ['I / ?', 'Открыть или закрыть справку'], ['Esc', 'Закрыть справку или карточку узла'],
]

export default function App() {
  const [mode, setMode] = useState<LayoutMode>(() => MODES.find(m => m.id === read('layout'))?.id ?? 'physics')
  const [background, setBackground] = useState(fromHash)
  const [settings, setSettings] = useState(storedParameters)
  const [animate, setAnimate] = useState(() => read('bg-animate') !== 'off')
  const [hud, setHud] = useState(() => read('hud') !== 'off')
  const [chrome, setChrome] = useState(true)
  const [header, setHeader] = useState(true)
  const [info, setInfo] = useState(false)
  const [theme, setTheme] = useState<Theme>(() => {
    const t = document.documentElement.dataset.theme
    return t === 'bw' || t === 'light' ? t : 'base'
  })
  const camera = useRef<CameraControls>(null)
  const closeInfo = useRef<HTMLButtonElement>(null)
  const [zoom, setZoom] = useState(1)
  const [nodeScale, setNodeScale] = useState(1)
  const [linkOpacity, setLinkOpacity] = useState(0.5)
  const [straightLinks, setStraightLinks] = useState(false)
  const [attraction, setAttraction] = useState(1)
  const [hideOps, setHideOps] = useState(true)
  const [selected, setSelected] = useState<string | null>(null)
  const { nodes, links, groupOrder, generatedAt, deploymentFile } = useGraphData(hideOps)
  const live = useLiveStatus()
  const index = BACKGROUNDS.findIndex(bg => bg.id === background)
  const preset = BACKGROUNDS[index]
  const values = settings[preset.id] ?? EMPTY_VALUES
  const activeGroups = new Set(nodes.map(n => n.group))
  const previous = BACKGROUNDS[(index + BACKGROUNDS.length - 1) % BACKGROUNDS.length]
  const next = BACKGROUNDS[(index + 1) % BACKGROUNDS.length]

  useEffect(() => {
    const changed = () => setBackground(fromHash())
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  useEffect(() => { save('layout', mode) }, [mode])
  useEffect(() => { save('bg-animate', animate ? 'on' : 'off') }, [animate])
  useEffect(() => { save('hud', hud ? 'on' : 'off') }, [hud])
  useEffect(() => { save('bg-parameters', JSON.stringify(settings)) }, [settings])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    save('theme', theme)
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
      getComputedStyle(document.documentElement).getPropertyValue('--chrome-bg').trim())
  }, [theme])
  useEffect(() => {
    if (!info) return
    const opener = document.activeElement
    closeInfo.current?.focus({ preventScroll: true })
    return () => { if (opener instanceof HTMLElement) opener.focus({ preventScroll: true }) }
  }, [info])
  useEffect(() => {
    function shortcuts(e: KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return
      if (e.key === 'Escape') {
        if (info) setInfo(false)
        else setSelected(null)
        return
      }
      if (e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable="true"], [role="slider"]')) return
      if (e.repeat) return
      if (e.code === 'KeyI' || e.key === '?') { e.preventDefault(); setInfo(open => !open); return }
      if (info) return
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        changeBackground(e.key === 'ArrowLeft' ? -1 : 1)
      } else if (e.code === 'KeyH') setChrome(shown => !shown)
      else if (e.code === 'KeyT') setHeader(shown => !shown)
      else if (e.code === 'KeyA') setAnimate(on => !on)
      else if (e.code === 'KeyU') setHud(on => !on)
      else if (e.key === '0') camera.current?.fit()
      else if (['1', '2', '3'].includes(e.key)) setMode(MODES[Number(e.key) - 1].id)
    }
    document.addEventListener('keydown', shortcuts)
    return () => document.removeEventListener('keydown', shortcuts)
  }, [info])

  function selectNode(id: string | null) {
    setSelected(id)
    if (id) {
      setHud(true)
      openFloatingPanel('catalog')
    }
  }
  function parameters() {
    return preset.params.map(p => {
      const value = values[p.key] ?? p.default
      return <label className="bg-param" key={p.key}>
        <span>{p.label}<output>{value.toFixed(p.step < 0.01 ? 3 : p.step < 1 ? 2 : 0)}</output></span>
        <input type="range" min={p.min} max={p.max} step={p.step} value={value} aria-label={preset.name + ' · ' + p.label}
          onChange={e => {
            const n = e.currentTarget.valueAsNumber
            setSettings(stored => ({ ...stored, [preset.id]: { ...stored[preset.id], [p.key]: n } }))
          }}/>
      </label>
    })
  }
  return <div className={['desk', !chrome && 'chrome-hidden', !header && 'header-hidden', !hud && 'hud-hidden', info && 'info-open'].filter(Boolean).join(' ')}
    data-background={background}>
    <div className="backdrop-stage" aria-hidden="true"><Background id={background} animate={animate} values={values}/></div>
    <main className="graph-viewport" aria-label="Интерактивная карта сервисов">
      <NetworkGraph nodes={nodes} links={links} mode={mode} events={live.events} selected={selected} onSelect={selectNode}
        cameraRef={camera} onZoomChange={setZoom} nodeScale={nodeScale} linkOpacity={linkOpacity} attraction={attraction}
        straightLinks={straightLinks}/>
    </main>
    <header className="desk-header">
      <div className="brand">
        <svg className="brand-mark" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><circle cx="12" cy="12" r="3.1" fill="var(--chrome-bg)"/></svg>
        <span className="brand-word">jamming-bot</span><span className="brand-slash">/</span>
        <h1 title={preset.name + ' × service map'}>{preset.name} × service map</h1>
      </div>
      <div className="header-modes">
        <div className="mode-chips" role="group" aria-label="Режим раскладки">
          {MODES.map((m, i) => <button key={m.id} className="pixel" aria-pressed={mode === m.id}
            title={m.title + ' (' + (i + 1) + ')'} onClick={() => setMode(m.id)}>{m.label}</button>)}
        </div>
        <span className={'socket-state pixel ' + (live.socket === 'on' ? 'online' : '')} title={live.socket === 'on' ? 'Поток событий подключён' : 'Опрос состояния сервисов'}>
          {live.socket === 'on' ? 'Live' : 'Poll'}
        </span>
      </div>
      <div className="bg-params" aria-label="Параметры фона">{parameters()}</div>
      <label className="head-toggle animate-toggle" title="Анимация фона (A)"><input type="checkbox" checked={animate} onChange={e => setAnimate(e.target.checked)}/>Animate</label>
      <label className="head-toggle" title="Плавающие окна (U)"><input type="checkbox" checked={hud} onChange={e => setHud(e.target.checked)}/>HUD</label>
      <button className="info-button pixel" aria-expanded={info} aria-controls="desk-info" title="Справка и настройки (I)" onClick={() => setInfo(open => !open)}>Info</button>
      <span className="bg-count">{index + 1} of {BACKGROUNDS.length}</span>
    </header>
    {!header && <button className="restore-header pixel" title="Показать верхнюю панель (T)" onClick={() => setHeader(true)}>Menu</button>}

    <div className="hud-windows" hidden={!hud}>
      <FloatingPanel id="telemetry" title="Telemetry" badge={live.socket === 'on' ? 'live' : 'poll'}>
        <div className="telemetry-main"><span className="pixel">Step</span><strong title={live.stepUrl ?? undefined}>{live.stepNumber ?? '—'}</strong></div>
        <dl className="telemetry-values">
          <div><dt>Queue</dt><dd>{live.queue ?? '—'}</dd></div><div><dt>RQ</dt><dd>{live.workers ?? '—'}</dd></div>
          <div><dt>Transport</dt><dd>{live.transport ?? '—'}</dd></div>
        </dl>
      </FloatingPanel>
      <FloatingPanel id="catalog" title="Service index" badge={nodes.length} revealKey={selected}>
        <ServiceDirectory nodes={nodes} links={links} live={live} selected={selected} onSelect={selectNode}
          hideOps={hideOps} onHideOps={v => {
            if (v && nodes.find(n => n.id === selected)?.group === 'ops') setSelected(null)
            setHideOps(v)
          }}/>
      </FloatingPanel>
      <FloatingPanel id="controls" title="Graph · controls">
        <div className="knobs">
          <Knob label="Zoom" description="Масштаб графа" min={0.55} max={3} step={0.05} initial={1} value={zoom} percent onChange={n => camera.current?.zoomTo(n)}/>
          <Knob label="Nodes" description="Размер узлов" min={0.6} max={1.8} step={0.05} initial={1} value={nodeScale} onChange={setNodeScale}/>
          <Knob label="Links" description="Яркость связей" min={0.1} max={1} step={0.05} initial={1} value={linkOpacity} onChange={setLinkOpacity}/>
          <Knob label="Pull" description="Сила притяжения при обмене" min={0} max={2.5} step={0.05} initial={1} value={attraction} disabled={mode !== 'physics'} onChange={setAttraction}/>
        </div>
        <CheckControl label="Прямые линии" checked={straightLinks} onChange={setStraightLinks}/>
        <div className="graph-legend">{groupOrder.filter(g => activeGroups.has(g)).map(g => <span key={g} title={GROUPS[g]}>
          <i style={{ background: 'var(--g-' + g + ')' }}/>{g}</span>)}</div>
        <div className="graph-readout"><span>{nodes.length} nodes · {links.length} links</span>
          <button className="pixel" onClick={() => camera.current?.fit()} title="Вписать граф (0)">Fit view</button></div>
      </FloatingPanel>
      <FloatingPanel id="log" title="Event log" badge={live.events.length} preview={live.events.at(-1)?.label}>
        <EventConsole live={live}/>
      </FloatingPanel>
    </div>

    <footer className="desk-footer" aria-label="Смена фона">
      <button onClick={() => changeBackground(-1)} title="Предыдущий фон (←)"><small>Previous</small><strong>{previous.name}</strong></button>
      <button onClick={() => changeBackground(1)} title="Следующий фон (→)"><small>Next</small><strong>{next.name}</strong></button>
    </footer>
    {info && <aside id="desk-info" role="dialog" aria-labelledby="info-title" className="desk-info">
      <header><h2 id="info-title">Карта сервисов</h2><button className="plain-button pixel" ref={closeInfo} onClick={() => setInfo(false)}>Close · Esc</button></header>
      <div className="info-body">
        <p>Линии графа показывают зависимости из <code>{deploymentFile}</code> и <code>topology.json</code>. Импульсы приходят из потока событий бота. В режиме Physics участники обмена притягиваются.</p>
        <p>Нажмите на узел, чтобы увидеть его связи. Карту можно перемещать мышью или пальцем и масштабировать колесом. Окна перемещаются за заголовок, двойное нажатие сворачивает окно.</p>
        <h3>Горячие клавиши</h3>
        <dl className="key-list">{KEYS.map(([key, action]) => <div key={key}><dt><kbd>{key}</kbd></dt><dd>{action}</dd></div>)}</dl>
        <h3>Оформление</h3>
        <div className="info-actions">
          <label>Тема <select value={theme} onChange={e => setTheme(e.target.value as Theme)}>{Object.entries(THEMES).map(([v, title]) => <option key={v} value={v}>{title}</option>)}</select></label>
          <button className="plain-button" onClick={() => { resetFloatingPanels(); setHud(true) }}>Вернуть окна на места</button>
        </div>
        <div className="info-background">
          <label className="head-toggle"><input type="checkbox" checked={animate} onChange={e => setAnimate(e.target.checked)}/>Animate</label>
          {parameters()}
        </div>
        <p className="info-source">Снимок топологии от {new Date(generatedAt).toLocaleString('ru-RU')} · <a href="https://coroot.jamming-bot.arthew0.online/" target="_blank" rel="noreferrer">Coroot ↗</a></p>
      </div>
    </aside>}
  </div>
}
