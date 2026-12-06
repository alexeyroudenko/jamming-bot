import type { GraphGroup } from './graph/types'

export const GROUPS: Record<GraphGroup, string> = {
  core: 'Ядро',
  edge: 'Вход',
  workers: 'Воркеры',
  services: 'Сервисы',
  infra: 'Инфраструктура',
  external: 'Внешние',
  ops: 'Мониторинг',
}

const paths = {
  physics: <><circle cx="7" cy="8" r="2" /><circle cx="17" cy="6" r="1.7" /><circle cx="14" cy="17" r="2.4" /><path d="m9 8 6-1.6m1.4 1.6-2 6.5m-6-4.8 4 5.2" /></>,
  fixed: <><rect x="3" y="5" width="4" height="4" rx=".7" /><rect x="3" y="15" width="4" height="4" rx=".7" /><rect x="16" y="10" width="4" height="4" rx=".7" /><path d="M7 7h3v10H7m3-5h6" /></>,
  orbit: <><ellipse cx="12" cy="12" rx="10" ry="5" transform="rotate(-32 12 12)" /><circle cx="12" cy="12" r="1.6" /><path d="M9 3c3.4-.8 7.6 6.8 7.6 12.9" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.1" /><path d="m15 15 4.5 4.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  fit: <path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  external: <path d="M6 18 18 6M7 6h11v11" />,
  theme: <><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" /></>,
  chevron: <path d="m9 5 7 7-7 7" />,
  down: <path d="m6 9 6 6 6-6" />,
  back: <path d="m10 5-7 7 7 7M4 12h17" />,
  check: <path d="m5 12 4 4L19 6" />,
  pulse: <path d="M2 12h5l3-7 4 14 3-7h5" />,
  layers: <><path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5" /></>,
  nodes: <><circle cx="5" cy="15" r="2" /><circle cx="12" cy="5" r="2" /><circle cx="19" cy="16" r="2" /><path d="m6 13 5-6m2 0 5 7M7 15l10 1" /></>,
}

export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>
}

export function BrandMark() {
  return <svg aria-hidden="true" width="29" height="29" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round">
    <path d="m3.3 18.5 4.5-9m-.4 16.2L17.6 5.3m-5.3 19.5L22.5 4.4m-5.6 20.5L24.3 10m-3 15 7-14" />
  </svg>
}
