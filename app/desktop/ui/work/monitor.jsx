import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { t, useLocale } from '../i18n.js'
import { monitorView, formatDuration } from './algorithms/monitor.js'

const label = key => t('settings.monitor.' + key)
const duration = ms => formatDuration(ms, label('min'), label('sec'))

function Monitor({ workspace }) {
  useLocale()
  const [revision, refresh] = useState(0)
  const [data, setData] = useState(null)
  const [skills, select] = useState(false)
  const [search, filter] = useState('')
  const [[key, direction], sort] = useState(['count', -1])
  useEffect(() => {
    let active = true
    workspace.callMonitor().then(result => {
      if (active) setData(result)
    }, () => { if (active) setData(false) })
    return () => { active = false }
  }, [workspace, revision])
  const view = data && monitorView(data, skills, search, key, direction)
  const columns = skills ? ['count'] : ['count', 'total', 'average']
  return <div className="call-monitor">
    <div className="monitor-top">
      <div><h2>{label('title')}</h2><span>{label('scope')}</span></div>
      <button className="cf-btn" disabled={data === null} onClick={() => { setData(null); refresh(revision + 1) }}>{label('refresh')}</button>
    </div>
    {!view ? <p role="status">{label(data === null ? 'loading' : 'error')}</p> : <>
      <div className="monitor-totals">
        <div>{label('calls')}<strong>{view.calls}</strong></div>
        <div>{label('time')}<strong>{duration(view.time)}</strong></div>
        <div>{label('uses')}<strong>{view.uses}</strong></div>
      </div>
      <div className="monitor-top">
        <div className="monitor-tabs">{[false, true].map(value =>
          <button key={String(value)} aria-pressed={skills === value} onClick={() => {
            if (value === skills) return
            select(value); filter(''); sort(['count', -1])
          }}>{value ? 'Skills' : label('tools')}</button>)}</div>
        <input type="search" aria-label={label('search')} placeholder={label('search')}
          value={search} onChange={event => filter(event.target.value)} />
      </div>
      <table className={skills ? 'is-skills' : ''}>
        <thead><tr><th>{label(skills ? 'skill' : 'tool')}</th>
          {columns.map(field => <th key={field} aria-sort={key !== field ? 'none' : direction === 1 ? 'ascending' : 'descending'}>
            <button onClick={() => sort([field, field === key ? -direction : -1])}>
              {label(field)}{field === key && (direction === 1 ? ' ↑' : ' ↓')}
            </button>
          </th>)}
        </tr></thead>
        <tbody>{view.rows.map(row => <tr key={row.name}>
          <td>{row.name}<i style={{ width: row.width }} /></td><td>{row.count}</td>
          {!skills && <><td>{duration(row.total)}</td><td>{duration(row.average)}</td></>}
        </tr>)}</tbody>
      </table>
      {!view.rows.length && <p role="status">{label('empty')}</p>}
      <p>{label(skills ? 'skillNote' : 'toolNote')}</p>
    </>}
  </div>
}

export function mountMonitor(pane, workspace) {
  const root = createRoot(pane)
  return { show(visible) { root.render(visible ? <Monitor workspace={workspace} /> : null) } }
}
