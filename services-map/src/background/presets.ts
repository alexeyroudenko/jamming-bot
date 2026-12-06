export interface BackgroundParam {
  key: string
  label: string
  min: number
  max: number
  step: number
  default: number
}

export interface BackgroundPreset {
  id: string
  name: string
  params: readonly BackgroundParam[]
}

const slider = (key: string, min: number, max: number, step: number, initial: number): BackgroundParam =>
  ({ key, label: key[0].toUpperCase() + key.slice(1), min, max, step, default: initial })

export const DEFAULT_BACKGROUND = 'interactive-grid-pattern'
export const BACKGROUNDS: readonly BackgroundPreset[] = [
  { id: 'black', name: 'Black', params: [] },
  { id: 'nebula', name: 'Nebula', params: [
    slider('speed', .25, 3, .05, 1), slider('glow', .2, 1.2, .05, .55), slider('stars', .2, 1.5, .05, 1),
  ] },
  { id: 'prism', name: 'Prism', params: [] },
  { id: 'vortex', name: 'Vortex', params: [
    slider('speed', .3, 2.5, .05, 1), slider('trail', .05, .4, .01, .18), slider('size', 2, 12, .5, 5.5),
  ] },
  { id: 'watercolor', name: 'Watercolor', params: [] },
  { id: DEFAULT_BACKGROUND, name: 'Interactive Grid', params: [
    slider('cell', 24, 96, 1, 52), slider('glow', 0, 420, 10, 220),
    slider('alpha', 0, 1, .01, 1), slider('fade', .85, .99, .005, .94),
  ] },
  { id: 'grid-pattern', name: 'Grid Pattern', params: [] },
  { id: 'grain', name: 'Grain', params: [
    slider('opacity', .2, 1, .02, .92), slider('fps', 4, 48, 1, 24), slider('jitter', 0, 48, 1, 24),
  ] },
  { id: 'gradient-animation', name: 'Gradient Animation', params: [
    slider('follow', .02, .3, .01, .08), slider('orb', 18, 70, 1, 34), slider('blur', 24, 120, 2, 72),
  ] },
  { id: 'bubble', name: 'Bubble', params: [
    slider('size', .8, 2.5, .05, 1.75), slider('spread', 0, 1, .01, .35), slider('follow', .02, .25, .01, .06),
  ] },
  { id: 'boxes', name: 'Boxes', params: [] },
]

export function valuesFor(preset: BackgroundPreset, values?: Record<string, number>) {
  const result: Record<string, number> = {}
  for (const p of preset.params) {
    const value = values?.[p.key]
    result[p.key] = value !== undefined && Number.isFinite(value)
      ? Math.min(p.max, Math.max(p.min, value)) : p.default
  }
  return result
}
