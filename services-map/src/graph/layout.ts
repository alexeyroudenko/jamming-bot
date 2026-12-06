import type { GraphGroup, GraphLinkDatum, GraphNodeDatum } from './types'

export type LayoutMode = 'fixed' | 'physics' | 'orbit'
export type Point = Readonly<{ x: number; y: number }>

interface Body {
  node: GraphNodeDatum
  x: number
  y: number
  vx: number
  vy: number
  ax: number
  ay: number
  goalX: number
  goalY: number
  neighbors: number
}

interface Spring {
  a: Body
  b: Body
  declared: boolean
  heat: number
}

const GROUPS: GraphGroup[] = ['edge', 'core', 'workers', 'services', 'infra', 'ops', 'external']
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const FRAME = 1000 / 60

/** Coordinates use the renderer's view box. The caller owns the animation clock. */
export class GraphLayout {
  readonly positions: ReadonlyMap<string, Point>
  private readonly bodies: Body[]
  private readonly indices: Map<string, number>
  private readonly springs = new Map<number, Spring>()
  private width: number
  private height: number
  private mode: LayoutMode
  private sleeping = false
  private attraction = 1
  private dragged: Body | null = null

  setAttraction(value: number) {
    if (this.attraction === value) return
    this.attraction = value
    this.sleeping = false
  }

  constructor(
    nodes: readonly GraphNodeDatum[], links: readonly GraphLinkDatum[],
    width: number, height: number, mode: LayoutMode,
  ) {
    this.bodies = nodes.map(node => ({
      node, x: 0, y: 0, vx: 0, vy: 0, ax: 0, ay: 0, goalX: 0, goalY: 0, neighbors: 0,
    }))
    this.indices = new Map(nodes.map((node, i) => [node.id, i]))
    this.positions = new Map(this.bodies.map(body => [body.node.id, body]))
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    this.mode = mode
    for (const { source, target } of links) {
      const spring = this.springFor(source, target)
      if (spring && !spring.declared) {
        spring.declared = true
        spring.a.neighbors++
        spring.b.neighbors++
      }
    }
    this.updateTargets()
    this.snapToTargets()
  }

  private springFor(source: string, target: string) {
    const i = this.indices.get(source)
    const j = this.indices.get(target)
    if (i === undefined || j === undefined || i === j) return
    const key = Math.min(i, j) * this.bodies.length + Math.max(i, j)
    let spring = this.springs.get(key)
    if (!spring) {
      spring = { a: this.bodies[i], b: this.bodies[j], declared: false, heat: 0 }
      this.springs.set(key, spring)
    }
    return spring
  }

  pulse(source: string, target: string) {
    if (this.mode !== 'physics') return
    const spring = this.springFor(source, target)
    if (!spring) return
    spring.heat = Math.min(3, spring.heat + 1)
    this.sleeping = false
  }

  moveNode(id: string, x: number, y: number) {
    const body = this.bodies[this.indices.get(id) ?? -1]
    if (!body) return
    this.dragged = body
    body.x = Math.min(this.width - this.padX, Math.max(this.padX, x))
    body.y = Math.min(this.height - this.padY, Math.max(this.padY, y))
    body.vx = body.vy = 0
    this.sleeping = false
  }

  releaseNode(id: string) {
    if (this.dragged?.node.id !== id) return
    this.dragged.goalX = this.dragged.x
    this.dragged.goalY = this.dragged.y
    this.dragged = null
    this.sleeping = false
  }

  setMode(mode: LayoutMode) {
    if (this.mode === mode) return
    this.mode = mode
    this.sleeping = false
    for (const [key, spring] of this.springs) {
      if (spring.declared) spring.heat = 0
      else this.springs.delete(key)
    }
    for (const b of this.bodies) b.vx = b.vy = 0
    this.updateTargets()
  }

  resize(width: number, height: number) {
    width = Math.max(1, width)
    height = Math.max(1, height)
    if (width === this.width && height === this.height) return
    for (const b of this.bodies) {
      b.x *= width / this.width
      b.y *= height / this.height
      b.vx = b.vy = 0
    }
    this.width = width
    this.height = height
    this.updateTargets()
    this.sleeping = false
  }

  private get padX() { return Math.min(78, this.width * 0.13) }
  private get padY() { return Math.min(50, this.height * 0.105) }

  private updateTargets() {
    const cx = this.width / 2
    const cy = this.height / 2
    const rx = cx - this.padX
    const ry = cy - this.padY
    const orbit = (body: Body, radius: number, angle: number) => {
      body.goalX = cx + rx * radius * Math.cos(angle)
      body.goalY = cy + ry * radius * Math.sin(angle)
    }
    if (this.mode === 'fixed') {
      // The original Parallel view stacks the service/virtual subgroups in
      // each role, wrapping after eight rows and centering the whole role.
      let column = 0
      let maxColumn = 0
      let maxRow = 0
      for (const group of GROUPS) {
        const members = this.bodies.filter(b => b.node.group === group)
        if (!members.length) continue
        let row = 0
        let groupColumns = 1
        const subgroups = new Set(members.map(b => b.node.subGroup ?? b.node.kind))
        for (const subgroup of subgroups) {
          const batch = members.filter(b => (b.node.subGroup ?? b.node.kind) === subgroup)
          batch.forEach((b, i) => {
            b.goalX = column + Math.floor(i / 8)
            b.goalY = row + i % 8
          })
          row += Math.min(8, batch.length) + 0.65
          groupColumns = Math.max(groupColumns, Math.ceil(batch.length / 8))
        }
        const lastRow = row - 1.65
        for (const b of members) b.goalY -= lastRow / 2
        maxRow = Math.max(maxRow, lastRow)
        maxColumn = column + groupColumns - 1
        column = maxColumn + 1.9
      }
      for (const b of this.bodies) {
        b.goalX = maxColumn ? this.padX + b.goalX * 2 * rx / maxColumn : cx
        b.goalY = cy + b.goalY * 2 * ry / Math.max(1, maxRow)
      }
      return
    }

    // Prime the force simulation with the busiest hubs in the middle and
    // peripheral nodes spread evenly, even when the stream is disconnected.
    const ranked = [...this.bodies].sort((a, b) => b.neighbors - a.neighbors)
    if (this.mode === 'physics') {
      ranked.forEach((b, i) => {
        const radius = Math.sqrt(i / Math.max(1, ranked.length - 1))
        orbit(b, radius, i * GOLDEN_ANGLE + 0.45)
      })
      return
    }

    const core = ranked.find(b => b.node.group === 'core') ?? ranked[0]
    if (!core) return
    orbit(core, 0, 0)
    const inner = this.bodies.filter(b =>
      b !== core && (b.node.group === 'workers' || b.node.group === 'edge' || b.node.group === 'core'))
    const outer = this.bodies.filter(b => b !== core && !inner.includes(b))
    for (const [ring, radius, offset] of [[inner, 0.48, 0], [outer, 1, 0.5]] as const) {
      ring.sort((a, b) => GROUPS.indexOf(a.node.group) - GROUPS.indexOf(b.node.group))
      ring.forEach((b, i) => orbit(b, radius, (i + offset) * 2 * Math.PI / ring.length - Math.PI / 2))
    }
  }

  private snapToTargets() {
    for (const b of this.bodies) {
      b.x = b.goalX
      b.y = b.goalY
      b.vx = b.vy = 0
    }
  }

  /** Resolve the current mode immediately (first paint or reduced motion). */
  settle() {
    if (this.mode === 'physics') {
      for (let i = 0; i < 480; i++) {
        if (!this.advancePhysics(1 / 60)) break
      }
    } else {
      this.snapToTargets()
    }
    this.sleeping = !Array.from(this.springs.values()).some(spring => spring.heat > 0)
  }

  /** Advance the simulation by elapsed milliseconds. True requests a repaint. */
  tick(deltaMs: number): boolean {
    if (!(deltaMs > 0) || !Number.isFinite(deltaMs)) return false
    let cooling = false
    const decay = Math.exp(-deltaMs / 3500)
    for (const [key, spring] of this.springs) {
      if (!spring.heat) continue
      spring.heat *= decay
      if (spring.heat < 0.002) {
        spring.heat = 0
        if (!spring.declared) this.springs.delete(key)
      } else {
        cooling = true
      }
    }
    if (this.sleeping && !cooling) return false

    // When returning to a background tab, age events by wall time but bound
    // integration work and velocity, so hidden time never creates a jump.
    const elapsed = Math.min(80, deltaMs)
    if (this.mode === 'physics') {
      const steps = Math.ceil(elapsed / FRAME)
      let moving = false
      for (let i = 0; i < steps; i++) moving = this.advancePhysics(elapsed / (1000 * steps))
      this.sleeping = !moving && !cooling
    } else {
      const blend = 1 - Math.exp(-elapsed / 145)
      let remaining = 0
      for (const b of this.bodies) {
        b.x += (b.goalX - b.x) * blend
        b.y += (b.goalY - b.y) * blend
        remaining = Math.max(remaining, Math.abs(b.goalX - b.x), Math.abs(b.goalY - b.y))
      }
      if (remaining < 0.15) {
        this.snapToTargets()
        this.sleeping = true
      }
    }
    return true
  }

  private advancePhysics(dt: number) {
    const bodies = this.bodies
    const padX = this.padX
    const padY = this.padY
    const width = this.width - 2 * padX
    const height = this.height - 2 * padY
    const spacing = Math.sqrt(width * height / Math.max(1, bodies.length))
    const restLength = spacing * 1.65
    const separation = spacing * 0.83

    for (const b of bodies) {
      b.ax = (b.goalX - b.x) * 4
      b.ay = (b.goalY - b.y) * 4
    }
    for (const { a, b, declared, heat } of this.springs.values()) {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const d = Math.max(0.01, Math.hypot(dx, dy))
      const base = declared ? 0.9 / Math.sqrt(Math.max(a.neighbors, b.neighbors, 1)) : 0
      const pull = (base * (d - restLength) + 18 * heat * this.attraction * (d - spacing * 0.36)) / d
      a.ax += dx * pull
      a.ay += dy * pull
      b.ax -= dx * pull
      b.ay -= dy * pull
    }
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i]
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j]
        const dx = b.x - a.x
        const dy = b.y - a.y
        const squared = dx * dx + dy * dy
        if (squared >= separation * separation) continue
        const distance = Math.sqrt(squared)
        const push = (separation - distance) * 18
        const fx = distance > 0.01 ? dx / distance * push : push
        const fy = distance > 0.01 ? dy / distance * push : 0
        a.ax -= fx
        a.ay -= fy
        b.ax += fx
        b.ay += fy
      }
    }
    const drag = Math.exp(-5 * dt)
    let maxVelocity = 0
    for (const b of bodies) {
      if (b === this.dragged) {
        b.vx = b.vy = 0
        maxVelocity = Math.max(maxVelocity, 1)
        continue
      }
      b.vx = (b.vx + b.ax * dt) * drag
      b.vy = (b.vy + b.ay * dt) * drag
      b.x = Math.min(this.width - padX, Math.max(padX, b.x + b.vx * dt))
      b.y = Math.min(this.height - padY, Math.max(padY, b.y + b.vy * dt))
      if (b.x === padX || b.x === this.width - padX) b.vx = 0
      if (b.y === padY || b.y === this.height - padY) b.vy = 0
      maxVelocity = Math.max(maxVelocity, Math.abs(b.vx), Math.abs(b.vy))
    }
    return maxVelocity > 0.4
  }
}
