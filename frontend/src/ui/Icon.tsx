import type { ReactNode } from 'react'
import './icon.css'

export type IconName =
  | 'stop' | 'grid' | 'upload' | 'compare' | 'rules' | 'chart' | 'help' | 'search'
  | 'bell' | 'plus' | 'chevron' | 'close' | 'person' | 'calendar' | 'file'
  | 'clock' | 'check' | 'warning' | 'more' | 'arrow' | 'settings' | 'lock'
  | 'comment' | 'history' | 'calculator' | 'refresh' | 'filter' | 'flow'
  | 'waffle' | 'menu' | 'sort' | 'save' | 'info' | 'shield' | 'copy'
  | 'bold' | 'italic' | 'code' | 'link' | 'list' | 'list-ordered' | 'quote' | 'paperclip' | 'smile' | 'tasklist' | 'signout'

const paths: Record<IconName, ReactNode> = {
  stop: <><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6m0-6-6 6" /></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  upload: <><path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M4 15v5h16v-5" /></>,
  compare: <><path d="M4 7h14m0 0-4-4m4 4-4 4M20 17H6m0 0 4-4m-4 4 4 4" /></>,
  rules: <><path d="M5 4h14M5 12h14M5 20h14" /><circle cx="9" cy="4" r="2" /><circle cx="15" cy="12" r="2" /><circle cx="8" cy="20" r="2" /></>,
  chart: <><path d="M4 20V10m6 10V4m6 16v-7m5 7H2" /></>,
  help: <><circle cx="12" cy="12" r="9" /><path d="M9.8 9a2.3 2.3 0 1 1 3.5 2c-1 .6-1.3 1.1-1.3 2M12 17h.01" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></>,
  bell: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 22h4" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  chevron: <><path d="m9 6 6 6-6 6" /></>,
  close: <><path d="M6 6l12 12M18 6 6 18" /></>,
  person: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18" /></>,
  file: <><path d="M6 2h8l5 5v15H6z" /><path d="M14 2v6h5M9 13h6m-6 4h6" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v6l4 2" /></>,
  check: <><path d="m5 12 4 4L19 6" /></>,
  warning: <><path d="M12 3 2 21h20L12 3Z" /><path d="M12 9v5m0 3h.01" /></>,
  more: <><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></>,
  arrow: <><path d="M5 12h14m-5-5 5 5-5 5" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.5 1A8 8 0 0 0 14.7 6L14.4 3h-4.8l-.3 3a8 8 0 0 0-1.7 1.1l-2.5-1-2 3.4 2 1.5a7 7 0 0 0 0 2l-2 1.5 2 3.4 2.5-1A8 8 0 0 0 9.3 18l.3 3h4.8l.3-3a8 8 0 0 0 1.7-1.1l2.5 1 2-3.4-2-1.5c.1-.3.1-.7.1-1Z" /></>,
  lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  comment: <><path d="M4 4h16v13H9l-5 4z" /></>,
  history: <><path d="M4 5v6h6M5 11a8 8 0 1 0 2-5M12 7v6l4 2" /></>,
  calculator: <><rect x="5" y="2" width="14" height="20" rx="2" /><path d="M8 6h8v4H8zm0 8h1m3 0h1m3 0h1M8 18h1m3 0h1m3 0h1" /></>,
  refresh: <><path d="M3 12a9 9 0 0 1 15.36-6.36L21 8M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-15.36 6.36L3 16M8 16H3v5" /></>,
  filter: <><path d="M3 5h18l-7 8v6l-4 2v-8z" /></>,
  flow: <><rect x="2" y="4" width="7" height="6" rx="1" /><rect x="15" y="4" width="7" height="6" rx="1" /><rect x="8.5" y="15" width="7" height="6" rx="1" /><path d="M9 7h6M18.5 10v2.5H12V15" /></>,
  waffle: <>{[5, 12, 19].flatMap(y => [5, 12, 19].map(x => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" fill="currentColor" stroke="none" />))}</>,
  menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
  sort: <><path d="M12 5v14m0 0-5-5m5 5 5-5" /></>,
  save: <><path d="M5 3h11l3 3v15H5z" /><path d="M8 3v5h7V3M8 21v-7h8v7" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6m0-9.5h.01" /></>,
  shield: <><path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z" /><path d="m9 12 2 2 4-4" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" /></>,
  bold: <><path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" /></>,
  italic: <><path d="M10 5h8M6 19h8M14 5l-4 14" /></>,
  code: <><path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></>,
  list: <><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r=".8" fill="currentColor" /><circle cx="4.5" cy="12" r=".8" fill="currentColor" /><circle cx="4.5" cy="18" r=".8" fill="currentColor" /></>,
  'list-ordered': <><path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1v5M3.5 14.5a1.5 1.5 0 1 1 2.6 1L3.5 19h3" /></>,
  quote: <><path d="M5 6h14M9 11h10M9 16h10M5 11v5" /></>,
  paperclip: <><path d="m20 11-8.2 8.2a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7l-8.2 8.2a1.7 1.7 0 0 1-2.3-2.3L14.5 7" /></>,
  smile: <><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0" /><path d="M9 9.5h.01M15 9.5h.01" /></>,
  signout: <><path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4" /><path d="M15 8l4 4-4 4M19 12H9" /></>,
  tasklist: <><rect x="3" y="4" width="6" height="6" rx="1" /><path d="m4.5 7 1 1 2-2M13 7h8M3 17h6M13 17h8" /></>,
}

export default function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className={`icon${name === 'refresh' ? ' icon-refresh' : ''}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

