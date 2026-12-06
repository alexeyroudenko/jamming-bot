// Canvas interpretations of the Agent Physiognomy background gallery.
// Positions are in CSS pixels. Time and frame intervals are in seconds.
export interface Frame {
  width: number
  height: number
  time: number
  dt: number
  pointer: { x: number; y: number } | null
}

type Context = CanvasRenderingContext2D
type Params = Record<string, number>
type Draw = (ctx: Context, frame: Frame, params: Params) => boolean
const TAU = Math.PI * 2

function randomSeed(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

function surface(ctx: Context, f: Frame, color: string) {
  ctx.fillStyle = color
  ctx.fillRect(0, 0, f.width, f.height)
}

function dot(ctx: Context, x: number, y: number, radius: number) {
  ctx.beginPath()
  ctx.arc(x, y, radius, 0, TAU)
  ctx.fill()
}

function grid(ctx: Context, f: Frame, cell: number, stroke: string) {
  ctx.strokeStyle = stroke
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let x = .5; x < f.width; x += cell) {
    ctx.moveTo(x, 0)
    ctx.lineTo(x, f.height)
  }
  for (let y = .5; y < f.height; y += cell) {
    ctx.moveTo(0, y)
    ctx.lineTo(f.width, y)
  }
  ctx.stroke()
}

type HeatMap = Map<number, { col: number; row: number; heat: number }>
const cellKey = (x: number, y: number) => y * 65536 + x

function interactiveGrid(): Draw {
  const cells: HeatMap = new Map()
  let cellWidth = 0
  return (ctx, f, p) => {
    surface(ctx, f, '#050607')
    if (cellWidth !== p.cell) { cells.clear(); cellWidth = p.cell }
    const pointer = f.pointer
    const col = pointer ? Math.floor(pointer.x / p.cell) : -100
    const row = pointer ? Math.floor(pointer.y / p.cell) : -100
    const heatAt = (x: number, y: number) => {
      if (!pointer) return 0
      const d = Math.hypot(x - col, y - row)
      return d === 0 ? 1 : Math.max(0, .45 - .16 * d)
    }
    function square(x: number, y: number, alpha: number) {
      if (alpha < .005) return
      ctx.fillStyle = 'rgba(255,255,255,' + alpha + ')'
      ctx.fillRect(x * p.cell + 1, y * p.cell + 1, p.cell - 2, p.cell - 2)
    }
    if (pointer) {
      const range = Math.max(2, Math.ceil(p.glow / p.cell))
      for (let y = Math.max(0, row - range); y <= row + range; y++) {
        for (let x = Math.max(0, col - range); x <= col + range; x++) {
          if (p.glow) {
            const distance = Math.hypot((x + .5) * p.cell - pointer.x, (y + .5) * p.cell - pointer.y)
            square(x, y, Math.max(0, 1 - distance / p.glow) * .42 * p.alpha)
          }
          const heat = heatAt(x, y)
          const key = cellKey(x, y)
          if (heat && heat > (cells.get(key)?.heat ?? 0)) cells.set(key, { col: x, row: y, heat })
        }
      }
    }
    let cooling = false
    for (const [key, c] of cells) {
      const floor = heatAt(c.col, c.row)
      c.heat = Math.max(floor, c.heat * p.fade ** (60 * f.dt))
      if (c.heat < .01) cells.delete(key)
      else {
        square(c.col, c.row, p.alpha * .85 * c.heat)
        if (c.heat > floor + .005) cooling = true
      }
    }
    grid(ctx, f, p.cell, 'rgba(255,255,255,.07)')
    return cooling
  }
}

const gridPattern: Draw = (ctx, f) => {
  surface(ctx, f, '#fff')
  const cells = [[4, 3], [9, 6], [14, 4], [7, 10], [16, 9], [11, 13]]
  cells.forEach(([x, y], i) => {
    ctx.fillStyle = i === 0 ? '#e8eef8' : '#f4f5f7'
    ctx.fillRect(x * 40, y * 40, 40, 40)
  })
  grid(ctx, f, 40, '#e6e6e6')
  return false
}

// Each cloud uses a two-stop falloff. Rendering soft, low-frequency fields on
// a smaller backing surface preserves their appearance on high-DPI displays.
function cloud(ctx: Context, x: number, y: number, r: number, rgb: string, alpha: number, middle = .33) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, r)
  gradient.addColorStop(0, 'rgba(' + rgb + ',' + Math.min(1, alpha) + ')')
  gradient.addColorStop(.47, 'rgba(' + rgb + ',' + Math.min(1, alpha * middle) + ')')
  gradient.addColorStop(1, 'rgba(' + rgb + ',0)')
  ctx.fillStyle = gradient
  ctx.fillRect(x - r, y - r, r * 2, r * 2)
}

const nebulaClouds = [
  [.22, .28, .42, '196,48,140'], [.55, .48, .48, '124,58,196'], [.78, .32, .40, '14,148,168'],
  [.70, .78, .34, '214,148,48'], [.18, .72, .36, '88,48,160'], [.42, .22, .28, '232,70,130'],
] as const

function nebula(): Draw {
  const rand = randomSeed(7)
  const stars = Array.from({ length: 140 }, () => ({
    x: rand(), y: rand(), size: .4 + 1.5 * rand(), phase: rand() * TAU, speed: .6 + 2.2 * rand(),
  }))
  return (ctx, f, p) => {
    const t = f.time * p.speed
    surface(ctx, f, '#070612')
    ctx.globalCompositeOperation = 'lighter'
    nebulaClouds.forEach(([x, y, r, rgb], i) => {
      cloud(ctx, (x + .065 * Math.sin(.12 * t + i)) * f.width, (y + .055 * Math.cos(.09 * t + i)) * f.height,
        Math.min(f.width, f.height) * r, rgb, p.glow)
    })
    ctx.globalCompositeOperation = 'source-over'
    ctx.fillStyle = '#f4f7ff'
    for (const star of stars) {
      ctx.globalAlpha = Math.min(1, (.675 + .325 * Math.sin(t * star.speed + star.phase)) * p.stars)
      dot(ctx, star.x * f.width, star.y * f.height, star.size)
    }
    ctx.globalAlpha = 1
    return true
  }
}

function line(ctx: Context, x: number, y: number, endX: number, endY: number, color: string, width: number) {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(endX, endY)
  ctx.stroke()
}

const rainbow = ['#ff2d2d', '#ff8a00', '#ffe14a', '#3dff57', '#2ee0ff', '#3d6bff', '#c084fc']
const prism: Draw = (ctx, f) => {
  surface(ctx, f, '#050407')
  grid(ctx, f, 56, 'rgba(255,255,255,.055)')
  const cx = f.width * .46, cy = f.height * .5
  const s = .09 * Math.min(f.width, f.height)
  const tilt = .16 * Math.sin(f.time * .45)
  const entryX = cx - .53 * s, entryY = cy - .037 * s
  const exitX = cx + .46 * s, exitY = cy - .17 * s
  line(ctx, 0, entryY - Math.tan(tilt * .35) * entryX, entryX, entryY, 'white', 2)
  ctx.beginPath()
  ctx.moveTo(cx, cy - s)
  ctx.lineTo(cx + .92 * s, cy + .66 * s)
  ctx.lineTo(cx - .92 * s, cy + .66 * s)
  ctx.closePath()
  ctx.fillStyle = 'rgba(255,255,255,.04)'
  ctx.fill()
  ctx.strokeStyle = '#ddd'
  ctx.lineWidth = 1.6
  ctx.stroke()
  rainbow.forEach((c, i) => {
    const angle = tilt - .20 + i * .52 / 6
    line(ctx, exitX, exitY, f.width, exitY + (f.width - exitX) * Math.tan(angle), c, 2)
  })
  cloud(ctx, exitX, exitY, 18, '255,255,255', .95)
  return true
}

function vortex(): Draw {
  const rand = randomSeed(11)
  const spawn = () => ({ x: rand(), y: rand(), phase: rand() * Math.PI, life: 3 + 4 * rand(), hue: 185 + 145 * rand() })
  const particles = Array.from({ length: 520 }, spawn)
  return (ctx, f, p) => {
    const dt = f.dt * p.speed
    const fade = 1 - (1 - p.trail) ** (60 * f.dt)
    surface(ctx, f, 'rgba(0,0,0,' + fade + ')')
    ctx.globalCompositeOperation = 'lighter'
    for (let i = 0; i < particles.length; i++) {
      const v = particles[i]
      const flow = 2.2 * Math.sin(v.y * 5 + v.x * 2 + f.time * .14) + 2.6 * Math.cos(v.x * 5 - f.time * .11)
      v.x += (80 * Math.cos(flow) - (v.y - .5) * f.height * .066) * dt / f.width
      v.y += (80 * Math.sin(flow) + (v.x - .5) * f.width * .066) * dt / f.height
      v.phase += Math.PI * dt / v.life
      if (v.phase > Math.PI || v.x < -.03 || v.x > 1.03 || v.y < -.03 || v.y > 1.03) {
        particles[i] = { ...spawn(), phase: 0 }
        continue
      }
      const strength = Math.sin(v.phase)
      ctx.fillStyle = 'hsla(' + v.hue + ',95%,68%,' + .18 * strength + ')'
      dot(ctx, v.x * f.width, v.y * f.height, p.size)
      ctx.fillStyle = 'hsla(' + v.hue + ',100%,86%,' + .85 * strength + ')'
      dot(ctx, v.x * f.width, v.y * f.height, .23 * p.size)
    }
    ctx.globalCompositeOperation = 'source-over'
    return true
  }
}

const washes = [
  [.22, .28, .28, '232,140,186'], [.34, .46, .32, '176,156,240'], [.58, .30, .30, '110,206,130'],
  [.70, .48, .26, '120,186,214'], [.48, .66, .28, '236,214,96'], [.28, .70, .24, '244,206,120'],
  [.74, .68, .22, '126,176,214'], [.52, .42, .20, '186,230,160'],
] as const

const watercolor: Draw = (ctx, f) => {
  surface(ctx, f, '#f7f7f8')
  ctx.globalCompositeOperation = 'multiply'
  washes.forEach(([x, y, r, rgb], i) => {
    const phase = i + .18 * f.time
    const radius = r * Math.min(f.width, f.height)
    ctx.save()
    ctx.translate(f.width * (x + .04 * Math.sin(phase)), f.height * (y + .035 * Math.cos(phase)))
    ctx.rotate(.3 * Math.cos(phase))
    ctx.scale(1.13, .89)
    cloud(ctx, 0, 0, radius, rgb, .95, .63)
    ctx.restore()
  })
  ctx.globalCompositeOperation = 'source-over'
  return true
}

function grain(): Draw {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 192
  const tileContext = tile.getContext('2d')!
  const image = tileContext.createImageData(tile.width, tile.height)
  let refreshed = -Infinity, offsetX = 0, offsetY = 0
  let pattern: CanvasPattern | null = null
  return (ctx, f, p) => {
    if (f.time - refreshed >= 1 / p.fps) {
      for (let i = 0; i < image.data.length; i += 4) {
        const n = Math.random()
        const gray = n < .72 ? n * 48 : 80 + Math.random() * 175
        image.data[i] = image.data[i + 1] = image.data[i + 2] = gray
        image.data[i + 3] = 255
      }
      tileContext.putImageData(image, 0, 0)
      pattern = ctx.createPattern(tile, 'repeat')
      refreshed = f.time
      offsetX = Math.random() - .5
      offsetY = Math.random() - .5
    }
    surface(ctx, f, '#070708')
    if (pattern) {
      ctx.save()
      ctx.translate(offsetX * p.jitter, offsetY * p.jitter)
      ctx.fillStyle = pattern
      ctx.globalAlpha = p.opacity
      ctx.fillRect(-25, -25, f.width + 50, f.height + 50)
      ctx.restore()
    }
    return true
  }
}

const boxColors = ['#7dd3fc', '#f9a8d4', '#86efac', '#fde047', '#fda4af', '#c4b5fd', '#93c5fd', '#fcd34d', '#a7f3d0']
function boxes(): Draw {
  const lit = new Map<number, { x: number; y: number; color: string; intensity: number }>()
  return (ctx, f) => {
    surface(ctx, f, '#0f172b')
    // The skewed grid can be hit-tested with the inverse of its drawing transform.
    const originX = .42 * f.width, originY = .38 * f.height
    const matrix = new DOMMatrix().translate(originX, originY).skewX(-48).skewY(14).scale(.78)
    const inverse = matrix.inverse()
    const cellW = 68, cellH = 38
    let active: number | null = null
    if (f.pointer) {
      const point = inverse.transformPoint(f.pointer)
      const x = Math.floor(point.x / cellW), y = Math.floor(point.y / cellH)
      active = cellKey(x, y)
      if (!lit.has(active)) lit.set(active, { x, y, intensity: 1, color: boxColors[Math.floor(Math.random() * boxColors.length)] })
    }
    const corners = [[0, 0], [f.width, 0], [0, f.height], [f.width, f.height]]
      .map(([x, y]) => inverse.transformPoint({ x, y }))
    const left = Math.floor(Math.min(...corners.map(p => p.x)) / cellW), right = Math.ceil(Math.max(...corners.map(p => p.x)) / cellW)
    const top = Math.floor(Math.min(...corners.map(p => p.y)) / cellH), bottom = Math.ceil(Math.max(...corners.map(p => p.y)) / cellH)
    ctx.save()
    ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f)
    let cooling = false
    for (const [key, cell] of lit) {
      cell.intensity = key === active ? 1 : Math.max(0, cell.intensity - f.dt / 1.2)
      if (!cell.intensity) { lit.delete(key); continue }
      cooling ||= key !== active
      ctx.globalAlpha = cell.intensity
      ctx.fillStyle = cell.color
      ctx.fillRect(cell.x * cellW, cell.y * cellH, cellW, cellH)
    }
    ctx.globalAlpha = 1
    ctx.strokeStyle = '#243044'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let col = left; col <= right; col++) {
      ctx.moveTo(col * cellW, top * cellH)
      ctx.lineTo(col * cellW, bottom * cellH)
    }
    for (let row = top; row <= bottom; row++) {
      ctx.moveTo(left * cellW, row * cellH)
      ctx.lineTo(right * cellW, row * cellH)
    }
    ctx.stroke()
    ctx.strokeStyle = '#40516a'
    ctx.beginPath()
    for (let col = left; col <= right; col++) for (let row = top; row <= bottom; row++) {
      if ((col + row) % 2) continue
      const x = col * cellW, y = row * cellH
      ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y)
      ctx.moveTo(x, y - 5); ctx.lineTo(x, y + 5)
    }
    ctx.stroke()
    ctx.restore()
    ctx.save()
    ctx.translate(f.width / 2, f.height / 2)
    ctx.scale(f.width / 2, f.height / 2)
    const fade = ctx.createRadialGradient(0, 0, .4, 0, 0, 1.16)
    fade.addColorStop(0, 'rgba(15,23,43,0)')
    fade.addColorStop(1, '#0f172b')
    ctx.fillStyle = fade
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
    return cooling
  }
}

export function canvasEffect(id: string): Draw {
  switch (id) {
    case 'nebula': return nebula()
    case 'prism': return prism
    case 'vortex': return vortex()
    case 'watercolor': return watercolor
    case 'grid-pattern': return gridPattern
    case 'grain': return grain()
    case 'boxes': return boxes()
    default: return interactiveGrid()
  }
}
