import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { currentLocale, t, useLocale } from '../i18n.js'

function formatBytes(bytes = 0) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${Number(value.toFixed(digits))} ${units[unit]}`
}

function timeLabel(timestamp) {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(currentLocale())
}

const StorageSettings = forwardRef(function StorageSettings({ workspace, openSection, canOpen }, ref) {
  useLocale()
  const [report, setReport] = useState(null)
  const [scanning, setScanning] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [expanded, setExpanded] = useState({})
  const live = useRef(true)
  const scanningRef = useRef(false)
  const cleaningRef = useRef(false)

  useEffect(() => () => { live.current = false }, [])

  async function scan(force = false) {
    if (cleaningRef.current) return
    if (scanningRef.current && !force) return
    scanningRef.current = true
    setScanning(true)
    setError('')
    if (force) setNotice('')
    try {
      const result = await workspace.storage({ action: 'scan', force })
      if (!live.current) return
      if (result?.report) setReport(result.report)
    } catch (cause) {
      if (live.current) setError(cause?.message || t('settings.storage.scanFailed'))
    } finally {
      scanningRef.current = false
      if (live.current) setScanning(false)
    }
  }

  async function cancel() {
    if (!scanningRef.current) return
    try {
      const result = await workspace.storage({ action: 'cancel' })
      if (live.current && result?.report) setReport(result.report)
    } catch { /* ignore cancel failure */ }
  }

  async function clearCache() {
    if (cleaningRef.current || scanningRef.current) return
    cleaningRef.current = true
    setCleaning(true)
    setError('')
    setNotice('')
    try {
      const result = await workspace.storage({ action: 'clearCache' })
      if (!live.current) return
      if (result?.report) setReport(result.report)
      setNotice(result?.removedCount > 0
        ? t('settings.storage.cleaned', { size: formatBytes(result.freedBytes), count: result.removedCount })
        : t('settings.storage.nothingToClean'))
    } catch (cause) {
      if (live.current) setError(cause?.message || t('settings.storage.cleanFailed'))
    } finally {
      cleaningRef.current = false
      if (live.current) setCleaning(false)
    }
  }

  useImperativeHandle(ref, () => ({
    show(visible) {
      if (visible) scan(false)
      else cancel()
    },
  }))

  const reclaimable = report?.reclaimableBytes || 0
  const categories = report?.categories || []
  const segments = report?.segments || []

  return <div className="prefs-group storage-settings">
    <div className="storage-head">
      <div>
        <h2>{t('settings.storage.title')}</h2>
        <p className="storage-intro">{t('settings.storage.description')}</p>
      </div>
      <div className="storage-head-actions">
        <button
          type="button"
          className="cf-btn is-ghost is-sm"
          disabled={cleaning}
          onClick={() => (scanning ? cancel() : scan(true))}
        >
          {t(scanning ? 'settings.storage.stop' : 'settings.storage.recalculate')}
        </button>
        <button
          type="button"
          className="cf-btn is-primary is-sm"
          disabled={scanning || cleaning || !report || reclaimable <= 0}
          onClick={clearCache}
        >
          {cleaning
            ? t('settings.storage.cleaning')
            : reclaimable > 0
              ? t('settings.storage.cleanCacheWithSize', { size: formatBytes(reclaimable) })
              : t('settings.storage.cleanCache')}
        </button>
      </div>
    </div>

    {error && <div className="storage-feedback is-error" role="alert">{error}</div>}
    {notice && <div className="storage-feedback is-ok" role="status">{notice}</div>}

    <div className="storage-summary-card">
      <div className="storage-summary-row">
        <div>
          <strong className="storage-total-value">{report ? formatBytes(report.totalBytes) : '—'}</strong>
          <small className="storage-total-meta">
            {scanning && !report
              ? t('settings.storage.scanning')
              : report
                ? `${scanning ? `${t('settings.storage.scanning')} · ` : ''}${t('settings.storage.updatedAt', { time: timeLabel(report.scannedAt) })}${report.partial ? ` · ${t('settings.storage.partial')}` : ''}`
                : t('settings.storage.loading')}
          </small>
        </div>
        {report && <small className="storage-total-files">{t('settings.storage.filesCount', { count: report.totalFiles })}</small>}
      </div>
      <div className="storage-bar" role="img" aria-label={t('settings.storage.title')}>
        {segments.map(seg => (
          <div
            key={seg.id}
            className="storage-bar-seg"
            style={{ width: `${Math.max(seg.percent, 1)}%`, backgroundColor: seg.color }}
            title={`${t(`settings.storage.cat.${seg.id}.title`)} · ${formatBytes(seg.bytes)} (${seg.percent}%)`}
          />
        ))}
      </div>
    </div>

    <div className="storage-list" aria-busy={String(scanning)}>
      {categories.map(item => {
        const hasChildren = Array.isArray(item.topItems) && item.topItems.length > 0
        const open = Boolean(expanded[item.id])
        const manageLabel = item.manageSection ? t(`settings.storage.manage.${item.manageSection}`) : ''
        return <div key={item.id} className="storage-item">
          <div className="storage-item-head">
            <span className="storage-dot" style={{ backgroundColor: item.color }} aria-hidden="true" />
            <div className="storage-item-copy">
              <div className="storage-item-title">
                <strong>{t(`settings.storage.cat.${item.id}.title`)}</strong>
                {item.sharedWithDsh && <span className="cf-pill">{t('settings.storage.sharedWithDsh')}</span>}
                {item.partial && <span className="cf-pill is-warn">{t('settings.storage.partial')}</span>}
              </div>
              <small>{t(`settings.storage.cat.${item.id}.desc`)}</small>
            </div>
            <div className="storage-item-right">
              {item.manageSection && openSection && (!canOpen || canOpen(item.manageSection)) && <button
                type="button"
                className="cf-btn is-ghost is-sm"
                onClick={() => openSection(item.manageSection)}
              >
                {manageLabel}
              </button>}
              {hasChildren && <button
                type="button"
                className="cf-btn is-ghost is-sm"
                aria-expanded={String(open)}
                onClick={() => setExpanded(prev => ({ ...prev, [item.id]: !prev[item.id] }))}
              >
                {t(open ? 'settings.storage.hideDetails' : 'settings.storage.details')}
              </button>}
              <div className="storage-item-size">
                <strong>{formatBytes(item.bytes)}</strong>
                <small>
                  {t('settings.storage.filesCount', { count: item.files })}
                  {item.percent > 0 ? ` · ${item.percent}%` : ''}
                </small>
              </div>
            </div>
          </div>
          {hasChildren && open && <div className="storage-children">
            {item.topItems.map(child => (
              <div key={child.name} className="storage-child">
                <span className="storage-child-name" title={child.name}>{child.name}</span>
                <span className="storage-child-size">{formatBytes(child.bytes)}</span>
              </div>
            ))}
          </div>}
        </div>
      })}
    </div>
  </div>
})

export function mountStorageSettings(container, workspace, openSection, canOpen) {
  const root = createRoot(container)
  const ref = React.createRef()
  flushSync(() => root.render(<StorageSettings ref={ref} workspace={workspace} openSection={openSection} canOpen={canOpen} />))
  return {
    show: visible => ref.current?.show(visible),
    dispose: () => root.unmount(),
  }
}
