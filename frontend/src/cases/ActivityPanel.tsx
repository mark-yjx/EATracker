import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import type { TeamInsights } from '../api/insights.ts'
import { formatDate } from '../ui/display.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import FilterSelect from '../ui/FilterSelect.tsx'
import Icon from '../ui/Icon.tsx'
import { calendarDays, calendarLabel, calendarMonthLabels, calendarWeeks, countScale, dateTickIndices, intensityLegend, intensityLevel, type ActivityMetric } from './activityChart.ts'
import './activity-panel.css'

const metrics = ['created', 'completed', 'transferred'] as const
const labels = { created: 'Cases created', completed: 'Tasks completed', transferred: 'Handovers recorded' }
const units = { created: 'Cases / day', completed: 'Tasks / day', transferred: 'Handovers / day' }
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export default function ActivityPanel({ data, detailed, personal }: { data: TeamInsights['activity']; detailed: boolean; personal: boolean }) {
  const [metric, setMetric] = useState<ActivityMetric>(() => data.totals.completed > 0 ? 'completed' : data.totals.created > 0 ? 'created' : data.totals.transferred > 0 ? 'transferred' : 'completed')
  const [detailsOpen, setDetailsOpen] = useState(detailed)
  const detailsId = useId()
  const [selected, setSelected] = useState<string | null>(null)
  const trendButtons = useRef(new Map<string, HTMLButtonElement>())
  const heatmapButtons = useRef(new Map<string, HTMLButtonElement>())
  const trendScroll = useRef<HTMLDivElement>(null)
  const heatmapScroll = useRef<HTMLDivElement>(null)
  const pointerPreview = useRef(false)
  const days = calendarDays(data)
  const available = days.flatMap(item => item.day ? [item.day] : [])
  const fallback = [...available].reverse().find(day => day[metric] > 0)?.date ?? available[available.length - 1]?.date ?? null
  const selectedDay = available.find(day => day.date === selected) ?? available.find(day => day.date === fallback)
  const selectedDate = selectedDay?.date ?? null
  // A refresh can move the date window at midnight. Preserve the date, never its old index.
  useEffect(() => { if (selected !== selectedDate) setSelected(selectedDate) }, [selected, selectedDate])
  function revealDate(date: string | null) {
    // Keep the chosen day visible without scrolling the entire report on refresh.
    for (const [scroll, button] of [
      [trendScroll.current, date ? trendButtons.current.get(date) : null],
      [heatmapScroll.current, date ? heatmapButtons.current.get(date) : null],
    ] as const) {
      if (!scroll || !button) continue
      const viewport = scroll.getBoundingClientRect(), cell = button.getBoundingClientRect()
      if (cell.left < viewport.left + 3) scroll.scrollLeft += cell.left - viewport.left - 3
      else if (cell.right > viewport.right - 3) scroll.scrollLeft += cell.right - viewport.right + 3
    }
  }
  useEffect(() => {
    if (pointerPreview.current) { pointerPreview.current = false; return }
    revealDate(selectedDate)
  }, [selectedDate, data.start])
  const peak = Math.max(0, ...available.map(day => day[metric]))
  const scale = countScale(peak)
  const weeks = calendarWeeks(days)
  const shortRange = days.length <= 7
  const complete = available.length === days.length && days.length > 0
  const missing = days.length - available.length
  const total = available.reduce((sum, day) => sum + day[metric], 0)
  const activeDays = available.filter(day => day[metric] > 0).length
  const exactLabel = (date: string, count: number) => `${formatDate(date)}: ${count} ${labels[metric].toLowerCase()}`
  const inspect = (date: string, preview = false) => {
    pointerPreview.current = preview
    setSelected(date)
    // A click can confirm an already-hovered day without changing selection state.
    if (!preview) revealDate(date)
  }
  function move(event: KeyboardEvent<HTMLButtonElement>, date: string, calendar: boolean) {
    const index = available.findIndex(day => day.date === date)
    let target: number
    if (event.key === 'Home') target = 0
    else if (event.key === 'End') target = available.length - 1
    else {
      const delta = event.key === 'ArrowRight' ? calendar && !shortRange ? 7 : 1
        : event.key === 'ArrowLeft' ? calendar && !shortRange ? -7 : -1
          : calendar && event.key === 'ArrowDown' ? 1 : calendar && event.key === 'ArrowUp' ? -1 : 0
      if (!delta) return
      // Traverse real calendar positions; a missing record is not a zero-count day.
      const slot = days.findIndex(day => day.date === date)
      let next = Math.max(0, Math.min(days.length - 1, slot + delta))
      while (next >= 0 && next < days.length && !days[next].day) next += Math.sign(delta)
      target = available.findIndex(day => day.date === days[next]?.date)
      if (target < 0) target = index
    }
    event.preventDefault()
    const nextDate = available[target]?.date
    if (!nextDate) return
    inspect(nextDate)
    const button = (calendar ? heatmapButtons : trendButtons).current.get(nextDate)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }
  function dayButton(date: string, count: number, calendar: boolean) {
    return {
      type: 'button' as const, 'data-date': date, 'data-count': count,
      'aria-label': exactLabel(date, count), 'aria-pressed': selectedDate === date,
      tabIndex: selectedDate === date ? 0 : -1,
      title: exactLabel(date, count),
      ref: (element: HTMLButtonElement | null) => {
        const refs = calendar ? heatmapButtons : trendButtons
        if (element) refs.current.set(date, element); else refs.current.delete(date)
      },
      onClick: () => inspect(date), onFocus: () => inspect(date),
      onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => { if (event.pointerType === 'mouse') inspect(date, true) },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => move(event, date, calendar),
    }
  }
  const monthLabels = calendarMonthLabels(weeks)

  return <section className={`management-section activity-panel activity-v7${total === 0 ? ' is-zero-state' : ''}`} aria-labelledby="activity-heading">
    <div className="activity-heading"><div className="metric-title"><h2 id="activity-heading">Processing activity</h2><HelpPopover title="How activity is recorded"><p>Completed means a recorded task, not a closed case or a payment. {personal ? 'Only events recorded by you are included.' : 'Events are attributed to the colleague who recorded them.'} Dates follow the Sydney business calendar.</p><p>Arrow keys: previous/next day; Home/End: first/last day. In the calendar, left/right moves by a week.</p></HelpPopover></div><span className="activity-range">{formatDate(data.start)} – {formatDate(data.end)}</span></div>
    <div className="activity-totals" role="group" aria-label="Activity measure" data-measure={metric}>{metrics.map(key => <button key={key} type="button" aria-pressed={metric === key} onClick={() => setMetric(key)}><span>{labels[key]}</span><strong key={data.totals[key]}>{data.totals[key]}</strong><span className="activity-measure-indicator" aria-hidden="true">{metric === key ? 'Showing trend' : 'View trend'}<Icon name={metric === key ? 'check' : 'arrow'} size={14} /></span></button>)}</div>
    {!available.length ? <div className="activity-unavailable"><h3>Activity data unavailable</h3><p>No daily records were returned for this period.</p></div> : <>
      <div className="activity-chart-heading"><h3>Daily trend</h3><span>{units[metric]}</span></div>
      <div className="activity-trend" role="group" aria-label={`${labels[metric]} daily trend`}>
        <div className="activity-y-axis" aria-hidden="true">{scale.ticks.map(tick => <span className="activity-y-tick" key={tick} style={{ bottom: `${tick / scale.ceiling * 100}%` }}>{tick}</span>)}</div>
        <div className="activity-trend-scroll" ref={trendScroll} data-dense={days.length > 45 ? 'true' : 'false'}>
          <div className="activity-trend-inner" style={{ '--trend-min-width': days.length > 45 ? `${days.length * 12}px` : days.length > 14 ? '360px' : '0px' } as CSSProperties}>
            <div className="activity-plot">
              <div className="activity-grid" aria-hidden="true">{scale.ticks.map(tick => <i key={tick} style={{ bottom: `${tick / scale.ceiling * 100}%` }} />)}</div>
              <div className="activity-columns">{days.map(({ date, day }) => day ? <button {...dayButton(date, day[metric], false)} className={`activity-trend-day${day[metric] === 0 ? ' is-zero' : ''}`} key={date}>
                {(days.length <= 30 && day[metric] > 0 || selectedDate === date) && <span className="activity-bar-value" aria-hidden="true" style={{ bottom: `calc(${day[metric] / scale.ceiling * 100}% + 5px)` }}>{day[metric]}</span>}
                <span className="activity-bar" aria-hidden="true" style={{ height: `${day[metric] / scale.ceiling * 100}%` }} />
              </button> : <span key={date} className="activity-trend-missing" role="img" title={`${formatDate(date)}: no data`} aria-label={`${formatDate(date)}: no data`} />)}</div>
            </div>
            <div className="activity-x-axis" aria-hidden="true">{dateTickIndices(days.length).map((index, tick, ticks) => <span className={`activity-x-tick${tick === 0 ? ' is-first' : tick === ticks.length - 1 ? ' is-last' : ''}`} key={days[index].date} style={{ left: `${(index + .5) / days.length * 100}%` }}>{calendarLabel(days[index].date, { day: 'numeric', month: 'short' })}</span>)}</div>
          </div>
        </div>
      </div>
      <div className="activity-trend-caption"><span>{activeDays} active {activeDays === 1 ? 'day' : 'days'}<span aria-hidden="true"> · </span>Peak {peak}</span><span className={`activity-scroll-hint${days.length > 45 ? ' is-dense' : days.length > 14 ? ' is-medium' : ''}`}>Scroll to explore <span aria-hidden="true">↔</span></span></div>
      <p className="chart-selection" role="status">{selectedDay ? `${formatDate(selectedDay.date)} · ${selectedDay[metric]} ${labels[metric].toLowerCase()}` : ''}</p>
      {total === 0 && <p className="activity-zero-message">{complete ? 'No activity in this period' : 'No activity in reported days'}</p>}
      {missing > 0 && <p className="activity-data-warning">{available.length} of {days.length} days reported · missing days are unfilled</p>}
      <button type="button" className="activity-explore-toggle" aria-expanded={detailsOpen} aria-controls={detailsId} onClick={() => setDetailsOpen(value => !value)}><Icon name="calendar" size={17} /><span>Calendar & daily details<small>{available.length} days reported</small></span><Icon name="chevron" size={17} /></button>
      <div className={`activity-explore${detailsOpen ? ' is-open' : ''}`} id={detailsId} aria-hidden={!detailsOpen} inert={!detailsOpen}><div className="activity-explore-inner">
      <div className="activity-calendar-detail">
        <div className={`activity-calendar${shortRange ? ' is-short' : ''}`}>
          <div className="activity-chart-heading"><h3>Activity calendar</h3><span>{days.length} days</span></div>
          <div className="activity-heatmap-scroll" ref={heatmapScroll}>
            <div className={`activity-heatmap${shortRange ? ' is-short' : ''}`} role="group" aria-label={`${labels[metric]} activity calendar`} style={{ '--calendar-weeks': weeks.length } as CSSProperties}>
              {!shortRange && <><div className="activity-months" aria-hidden="true">{monthLabels.map(month => <span key={month.index} style={{ gridColumn: month.index + 1 }}>{month.label}</span>)}</div><div className="activity-weekdays" aria-hidden="true">{weekdays.map((day, index) => <span key={day}>{index % 2 === 0 ? day : ''}</span>)}</div></>}
              <div className="activity-calendar-cells">{(shortRange ? days : weeks.flat()).map((item, index) => !item ? <span className="activity-calendar-padding" key={`padding-${index}`} aria-hidden="true" /> : item.day ? <div className="activity-calendar-cell" key={item.date}>{shortRange && <span className="activity-weekday-short" aria-hidden="true">{calendarLabel(item.date, { weekday: 'short' })}</span>}<button {...dayButton(item.date, item.day[metric], true)} className={`activity-heatmap-day intensity-${intensityLevel(item.day[metric], peak)}`}><span aria-hidden="true">{shortRange ? calendarLabel(item.date, { day: 'numeric' }) : ''}</span></button></div> : <span className="activity-calendar-missing" key={item.date} role="img" aria-label={`${formatDate(item.date)}: no data`} title={`${formatDate(item.date)}: no data`} />)}</div>
            </div>
          </div>
          <div className="activity-heatmap-legend" role="group" aria-label="Activity count legend">{intensityLegend(peak).map(bin => <span key={bin.level}><i className={`intensity-${bin.level}`} aria-hidden="true" />{bin.label}</span>)}{missing > 0 && <span><i className="activity-calendar-missing" aria-hidden="true" />No data</span>}</div>
          {weeks.length > 8 && <span className="activity-calendar-scroll-hint">Scroll calendar <span aria-hidden="true">↔</span></span>}
        </div>
        <div className="activity-day-detail" data-date={selectedDate}>
          <FilterSelect label="Inspect a day" caption="Selected day" className="activity-day-filter" value={selectedDate ?? ''} onChange={date => inspect(date)} options={available.map(day => ({ value: day.date, label: formatDate(day.date), description: calendarLabel(day.date, { weekday: 'long' }) }))} />
          <p className="activity-selected-weekday">{selectedDate ? calendarLabel(selectedDate, { weekday: 'long' }) : ''}</p>
          <dl className="activity-selected-counts">{metrics.map(key => <div key={key} className={key === metric ? 'is-selected' : undefined} data-metric={key}><dt>{labels[key]}</dt><dd>{selectedDay?.[key] ?? '—'}</dd></div>)}</dl>
        </div>
      </div>
      <details className="daily-data"><summary>View daily data</summary><div className="daily-data-scroll"><table><thead><tr><th scope="col">Date</th><th scope="col">Created</th><th scope="col">Tasks completed</th><th scope="col">Handovers</th></tr></thead><tbody>{available.map(day => <tr key={day.date}><th scope="row">{formatDate(day.date)}</th><td>{day.created}</td><td>{day.completed}</td><td>{day.transferred}</td></tr>)}</tbody></table></div></details>
      </div></div>
    </>}
    {detailed && <div className="activity-contributors"><h3>{personal ? 'Your recorded activity' : 'Activity by colleague'}</h3>{data.contributors.length ? <div className="activity-contributor-table"><table><thead><tr><th scope="col">Colleague</th><th scope="col">Cases created</th><th scope="col">Tasks completed</th><th scope="col">Handovers</th></tr></thead><tbody>{data.contributors.map(person => <tr key={person.user_id}><th scope="row"><span className="contributor-identity"><span className="contributor-avatar" aria-hidden="true">{person.display_name.slice(0, 2).toUpperCase()}</span><strong>{person.display_name}</strong></span></th><td data-label="Cases created">{person.created}</td><td data-label="Tasks completed">{person.completed}</td><td data-label="Handovers">{person.transferred}</td></tr>)}</tbody></table></div> : <p className="management-empty">No recorded activity in this period.</p>}</div>}
  </section>
}
