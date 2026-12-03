import './insight-breakdowns.css'

type BreakdownItem = { key: string; label: string; count: number; href: string }

/** Each statistic is also a direct, keyboard-accessible queue filter. */
export default function InsightBreakdownList({ items, total, tone, label }: {
  items: BreakdownItem[]; total: number; tone: 'attention' | 'age' | 'stage'; label: string
}) {
  return <ul className={`insight-breakdown-list is-${tone}`} aria-label={label}>
    {items.map(item => {
      const percent = total > 0 ? Math.min(100, Math.max(0, item.count / total * 100)) : 0
      const share = `${Number(percent.toFixed(1))}%`
      return <li key={item.key}>
        <a className="insight-breakdown-row" href={item.href} data-count={item.count} data-share={share}
          aria-label={`${item.label}: ${item.count} of ${total} cases (${share} of current queue). View cases.`}>
          <span className="breakdown-row-label">{item.label}</span>
          <span className="breakdown-row-numbers"><span className="breakdown-row-share" aria-hidden="true">{share}</span><strong>{item.count}</strong></span>
          <span className="breakdown-row-action" aria-hidden="true"><svg viewBox="0 0 20 20" width="16" height="16" fill="none"><path d="M4 10h11m-4-4 4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
          <span className="breakdown-row-track" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>
        </a>
      </li>
    })}
  </ul>
}
