import { useLayoutEffect, useRef, useState } from 'react'
import type { GraphGroup, GraphLinkDatum, GraphNodeDatum } from './graph/types'
import { edgesForNode } from './graph/useGraphData'
import type { LiveStatus } from './live/useLiveStatus'
import { GROUPS, Icon } from './ui'
import './directory.css'

type Props = {
  nodes: GraphNodeDatum[]
  links: GraphLinkDatum[]
  live: LiveStatus
  selected: string | null
  onSelect: (id: string | null) => void
  hideOps: boolean
  onHideOps: (value: boolean) => void
}

const groupOrder = Object.keys(GROUPS) as GraphGroup[]
const healthText = { ok: 'Доступен', down: 'Недоступен', unknown: 'Нет данных' }

function GroupDot({ group }: { group: GraphGroup }) {
  return <i className="sd-dot" style={{ backgroundColor: `var(--g-${group})` }} aria-hidden="true" />
}

export default function ServiceDirectory({ nodes, links, live, selected, onSelect, hideOps, onHideOps }: Props) {
  const [query, setQuery] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listOffset = useRef(0)
  const lastNode = useRef<string | null>(null)
  const node = nodes.find(item => item.id === selected)
  const id = node?.id
  const needle = query.trim().toLowerCase()
  const matches = nodes.filter(item =>
    [item.id, item.label, item.group, GROUPS[item.group], String(item.port ?? '')]
      .some(value => value.toLowerCase().includes(needle)),
  )

  useLayoutEffect(() => {
    if (id) {
      if (scroll.current) scroll.current.scrollTop = 0
      heading.current?.focus({ preventScroll: true })
    } else if (lastNode.current && scroll.current) {
      scroll.current.scrollTop = listOffset.current
      const previous = scroll.current.querySelector<HTMLButtonElement>(`[data-service="${CSS.escape(lastNode.current)}"]`)
      const returnFocus = previous ?? search.current
      returnFocus?.focus({ preventScroll: true })
    }
    lastNode.current = id ?? null
  }, [id])

  const edges = node ? edgesForNode(node.id, links) : null
  const health = node ? live.health[node.id] : undefined

  return (
    <aside className="service-directory" aria-label="Каталог сервисов">
      {node && edges ? (
        <>
          <div className="sd-head sd-detail-head">
            <button type="button" className="sd-back" onClick={() => onSelect(null)}>
              <Icon name="back" size={14} /> В каталог
            </button>
            <div className="sd-group-label"><GroupDot group={node.group} />{GROUPS[node.group]}</div>
            <h2 className="sd-service-heading" ref={heading} tabIndex={-1}>{node.label}</h2>
            <dl className="sd-meta">
              <div><dt>Тип</dt><dd>{node.kind === 'virtual' ? 'Виртуальный узел' : 'Сервис'}</dd></div>
              {node.port != null && <div><dt>Порт</dt><dd>{node.port}</dd></div>}
              {health && <div><dt>Состояние</dt><dd>{healthText[health]}</dd></div>}
            </dl>
          </div>
          <div className="sd-scroll" ref={scroll} key="links">
            {(['incoming', 'outgoing'] as const).map(direction => (
              <section key={direction} className="sd-section">
                <h3 className="sd-group-heading">
                  {direction === 'incoming' ? 'Входящие связи' : 'Исходящие связи'}
                  <span>{edges[direction].length}</span>
                </h3>
                {edges[direction].length === 0 && <p className="sd-empty-links">Связей нет</p>}
                <ul className="sd-list">
                  {edges[direction].map((edge, index) => {
                    const peerId = direction === 'incoming' ? edge.source : edge.target
                    const peer = nodes.find(item => item.id === peerId)
                    return (
                      <li key={`${peerId}-${index}`}>
                        <button className="sd-link" type="button" onClick={() => onSelect(peerId)}>
                          <span className="sd-entry">
                            {peer && <GroupDot group={peer.group} />}
                            <span className="sd-name">{peer?.label ?? peerId}</span><Icon name="chevron" size={12} />
                          </span>
                          <span className="sd-origin">{edge.origin}{edge.label && ` · ${edge.label}`}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        </>
      ) : (
        <>
          <div className="sd-head">
            <div className="sd-search">
              <Icon name="search" size={15} />
              <input ref={search} type="search" placeholder="Найти узел…" aria-label="Найти узел" value={query} onChange={event => {
                setQuery(event.target.value)
                if (scroll.current) scroll.current.scrollTop = 0
              }} />
              {query && <><span className="sd-count" aria-label={'Найдено узлов ' + matches.length}>{matches.length}</span><button type="button" aria-label="Очистить поиск" onClick={() => { setQuery(''); search.current?.focus() }}><Icon name="close" size={14} /></button></>}
            </div>
          </div>
          <div className="sd-scroll" key="catalog" ref={scroll} onScroll={event => { listOffset.current = event.currentTarget.scrollTop }}>
            {!matches.length && <p className="sd-empty">Узлы не найдены</p>}
            {groupOrder.map(group => {
              const items = matches.filter(item => item.group === group)
              if (!items.length) return null
              return (
                <section key={group} className="sd-section">
                  <h3 className="sd-group-heading">{GROUPS[group]}<span>{items.length}</span></h3>
                  <ul className="sd-list">
                    {items.map(item => (
                      <li key={item.id}>
                        <button type="button" className="sd-entry" data-service={item.id} onClick={() => onSelect(item.id)} title={live.health[item.id] ? healthText[live.health[item.id]] : undefined}>
                          <GroupDot group={group} /><span className="sd-name">{item.label}</span>
                          {item.port == null ? <Icon name="chevron" size={12} /> : <span className="sd-port">:{item.port}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          </div>
        </>
      )}
      <label className="sd-monitor">
        <Icon name="layers" size={15} /><span>Узлы мониторинга</span>
        <input type="checkbox" checked={!hideOps} onChange={event => onHideOps(!event.target.checked)} />
        <i aria-hidden="true" />
      </label>
    </aside>
  )
}
