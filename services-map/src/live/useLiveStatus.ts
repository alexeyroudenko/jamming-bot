import { useEffect, useState } from 'react'

const BOT = 'https://jamming-bot.arthew0.online'
const TAGS_HEALTH = import.meta.env.DEV ? '/health/tags' : 'https://tags.jamming-bot.arthew0.online/healthz'
const SEMANTIC_HEALTH = import.meta.env.DEV ? '/health/semantic' : 'https://semantic.jamming-bot.arthew0.online/health'
const POLL_MS = 20000
const HOT_MS = 4500
const EVENT_LIMIT = 96
const BATCH_MS = 50
const POLL_TIMEOUT_MS = 8000

export type HealthState = 'ok' | 'down' | 'unknown'

export type LiveEvent = {
  id: number
  at: number
  nodes: string[]
  label: string
}

export type LiveStatus = {
  socket: 'off' | 'on'
  transport: string | null
  stepNumber: string | null
  stepUrl: string | null
  queue: string | null
  workers: number | null
  health: Record<string, HealthState>
  hot: string[]
  events: LiveEvent[]
  line: string
}

const EMPTY: LiveStatus = {
  socket: 'off',
  transport: null,
  stepNumber: null,
  stepUrl: null,
  queue: null,
  workers: null,
  health: {},
  hot: [],
  events: [],
  line: 'ожидание…',
}

type IoSocket = {
  on: (event: string, fn: (data: unknown) => void) => void
  disconnect: () => void
}

type IoFactory = (url: string, opts?: Record<string, unknown>) => IoSocket

declare global {
  interface Window {
    io?: IoFactory
  }
}

let loadingIo: Promise<IoFactory> | undefined

function loadIo(): Promise<IoFactory> {
  if (window.io) return Promise.resolve(window.io)
  if (loadingIo) return loadingIo
  const load = new Promise<IoFactory>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://cdn.socket.io/4.7.5/socket.io.min.js'
    script.async = true
    script.onload = () => {
      if (window.io) resolve(window.io)
      else reject(new Error('socket.io missing'))
    }
    script.onerror = () => {
      script.remove()
      reject(new Error('socket.io load failed'))
    }
    document.head.appendChild(script)
  })
  loadingIo = load.catch((error) => {
    loadingIo = undefined
    throw error
  })
  return loadingIo
}

async function getJson(url: string, signal: AbortSignal): Promise<unknown | null> {
  try {
    const res = await fetch(url, { credentials: 'omit', cache: 'no-store', signal })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

async function ping(url: string, signal: AbortSignal): Promise<HealthState> {
  try {
    const res = await fetch(url, { credentials: 'omit', cache: 'no-store', signal })
    if (res.status >= 500) return 'down'
    if (!res.ok) return 'unknown'
    const row = asRecord(await res.json())
    return row?.status === 'ok' || row?.status === 'healthy' ? 'ok' : 'unknown'
  } catch {
    return 'unknown'
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function pickStep(data: unknown): { number: string | null; url: string | null } {
  const row = asRecord(data)
  if (!row) return { number: null, url: null }
  const number = row.number ?? row.step
  const url = row.url
  return {
    number: number == null || number === '' ? null : String(number),
    url: typeof url === 'string' ? url : null,
  }
}

export function useLiveStatus(): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>(EMPTY)

  useEffect(() => {
    let alive = true
    let hotTimer = 0
    let batchTimer = 0
    let pollTimer = 0
    let deadline = 0
    let eventId = 0
    let hasLiveStep = false
    let controller: AbortController | undefined
    let pending: LiveEvent[] = []
    let socket: IoSocket | null = null

    const patch = (partial: Partial<LiveStatus>) => {
      if (!alive) return
      setStatus((prev) => ({ ...prev, ...partial }))
    }

    const flush = () => {
      window.clearTimeout(batchTimer)
      batchTimer = 0
      if (!alive || !pending.length) return
      const batch = pending
      pending = []
      const latest = batch[batch.length - 1]
      window.clearTimeout(hotTimer)
      setStatus((prev) => ({
        ...prev,
        hot: latest.nodes,
        line: latest.label,
        events: prev.events.concat(batch).slice(-EVENT_LIMIT),
      }))
      hotTimer = window.setTimeout(() => {
        if (!alive) return
        setStatus((prev) => ({ ...prev, hot: [] }))
      }, HOT_MS)
    }

    const pulse = (nodes: string[], label: string) => {
      if (!alive) return
      if (pending.length === EVENT_LIMIT) pending.shift()
      pending.push({ id: ++eventId, at: Date.now(), nodes, label })
      if (!batchTimer) batchTimer = window.setTimeout(flush, BATCH_MS)
    }

    const poll = async () => {
      const request = new AbortController()
      controller = request
      deadline = window.setTimeout(() => request.abort(), POLL_TIMEOUT_MS)
      const signal = request.signal
      const [step, workers, app, tags, semantic] = await Promise.all([
        getJson(`${BOT}/api/step/latest/`, signal),
        getJson(`${BOT}/api/rq/workers/`, signal),
        ping(`${BOT}/status`, signal),
        ping(TAGS_HEALTH, signal),
        ping(SEMANTIC_HEALTH, signal),
      ])
      window.clearTimeout(deadline)
      if (!alive) return
      const stepBits = pickStep(step)
      const workersRow = asRecord(workers)
      const count = workersRow && typeof workersRow.count === 'number' ? workersRow.count : null
      setStatus((prev) => ({
        ...prev,
        stepNumber: hasLiveStep ? prev.stepNumber : stepBits.number ?? prev.stepNumber,
        stepUrl: hasLiveStep ? prev.stepUrl : stepBits.url ?? prev.stepUrl,
        workers: count,
        health: {
          'app-service': app,
          'tags-service': tags,
          'semantic-service': semantic,
        },
      }))
      pollTimer = window.setTimeout(() => void poll(), POLL_MS)
    }

    void poll()

    void loadIo()
      .then((io) => {
        if (!alive) return
        socket = io(BOT)
        socket.on('connect', () => patch({ socket: 'on' }))
        socket.on('connect_error', () => patch({ socket: 'off', line: 'ожидание соединения…' }))
        socket.on('disconnect', () => {
          hasLiveStep = false
          flush()
          patch({ socket: 'off', line: 'соединение прервано' })
        })
        socket.on('bot_transport_state', (data) => {
          const state = asRecord(data)?.state
          if (typeof state === 'string') patch({ transport: state })
        })
        socket.on('step', (data) => {
          const bits = pickStep(data)
          hasLiveStep = bits.number != null
          patch({
            stepNumber: bits.number,
            stepUrl: bits.url,
          })
          const short = bits.url ? bits.url.replace(/^https?:\/\//, '').slice(0, 48) : 'step'
          pulse(['bot-service', 'app-service'], `step ${bits.number ?? ''} ${short}`.trim())
        })
        socket.on('steps_forwards', (value) => {
          const queue = value == null ? '?' : String(value)
          patch({ queue })
          pulse(['bot-service', 'app-service'], `queue ${queue}`)
        })
        socket.on('event', (data) => {
          const row = asRecord(data)
          const name = row && typeof row.event === 'string' ? row.event : 'event'
          if (name === 'queue_empty' || name.startsWith('sleep')) {
            pulse(['bot-service', 'app-service'], name)
          }
        })
        socket.on('sublink', () => pulse(['bot-service'], 'sublink'))
        // These RQ result events correspond to jobs in app-service/flask/jobs.py.
        // Results can also report a local validation error before contacting a service.
        const jobResult = (name: string, target: string) => {
          socket?.on(name, (data) => {
            const nodes = asRecord(data)?.error ? ['worker-service'] : ['worker-service', target]
            pulse(nodes, name)
          })
        }
        jobResult('semantic_collect', 'semantic-service')
        jobResult('mood_collect', 'mood-service')
        jobResult('location', 'ip-service')
        jobResult('image_analyzed', 'image-analyze-service')
        socket.on('analyzed', (data) => {
          const length = asRecord(data)?.text_length
          const nodes = typeof length === 'number' && length > 128
            ? ['worker-service', 'semantic-service']
            : ['worker-service']
          pulse(nodes, 'analyzed')
        })
        socket.on('screenshot', () =>
          pulse(['worker-screenshots', 'html-renderer-service'], 'screenshot'),
        )
        socket.on('inject_begin', () => pulse(['app-service', 'redis'], 'inject'))
      })
      .catch(() => {
        patch({ socket: 'off', line: 'socket недоступен, только опрос' })
      })

    return () => {
      alive = false
      controller?.abort()
      window.clearTimeout(deadline)
      window.clearTimeout(batchTimer)
      window.clearTimeout(pollTimer)
      window.clearTimeout(hotTimer)
      socket?.disconnect()
    }
  }, [])

  return status
}
