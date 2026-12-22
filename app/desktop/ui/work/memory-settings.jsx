import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { currentLocale, t, useLocale } from '../i18n.js'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { MemoryModelSelector } from './text-generators.jsx'
import { mountPreviewContent } from './preview-content.jsx'

const memoryFiles = DESKTOP.files.workMemoryFiles

function validMemoryStatus(value) {
  return !!value && typeof value === 'object' &&
    typeof value.enabled === 'boolean' && typeof value.useMemories === 'boolean' &&
    typeof value.generateMemories === 'boolean' && typeof value.modelConfigured === 'boolean' &&
    Number.isFinite(value.stage1Count) && Number.isFinite(value.selectedCount) &&
    !!value.phase2 && typeof value.phase2 === 'object' &&
    !!value.files && typeof value.files === 'object' &&
    (value.phase1 === undefined || (value.phase1 && typeof value.phase1 === 'object'))
}

function dateLabel(value) {
  if (!value) return t('memories.never')
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(currentLocale())
}

function bytesLabel(value = 0) {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

function MemoryPreview({ file, close }) {
  const node = useRef(null)
  useEffect(() => {
    if (!node.current) return
    const viewer = mountPreviewContent(node.current, {
      path: `${DESKTOP.files.workMemories}/${file.path}`,
      line: file.line,
      read: async () => ({ kind: 'text', text: file.text }),
      open: () => {},
      reveal: '',
    })
    return () => viewer.dispose()
  }, [file])
  return <section className="memory-preview" aria-label={t('memories.preview')}>
    <header>
      <div><strong>{file.path}</strong>{file.line && <small>{t('memories.lines', { start: file.line, end: file.endLine || file.line })}</small>}</div>
      <button type="button" className="cf-btn is-ghost is-sm" onClick={close}>{t('memories.closePreview')}</button>
    </header>
    <div className="memory-preview-content" ref={node} />
  </section>
}

const MemorySettings = forwardRef(function MemorySettings({ workspace, configureModel }, ref) {
  useLocale()
  const [status, setStatus] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [preview, setPreview] = useState(null)
  const [modelRefreshKey, setModelRefreshKey] = useState(0)
  const live = useRef(true)
  const statusRevision = useRef(-1)
  const statusSnapshot = useRef(0)

  useEffect(() => () => { live.current = false }, [])

  function applyStatus(value, revision, fromSnapshot = false) {
    if (!live.current || !validMemoryStatus(value)) return false
    if (Number.isSafeInteger(revision)) {
      if (revision < statusRevision.current) return false
      statusRevision.current = revision
    }
    if (fromSnapshot) statusSnapshot.current++
    setStatus(value)
    if (!value.files?.hasMemoryMd) setPreview(null)
    return true
  }

  function syncStatus(value, revision) {
    return applyStatus(value, revision, true)
  }

  async function request(input) {
    const independentRead = ['status', 'readFile'].includes(input.action)
    if (!independentRead && busyRef.current) return null
    if (!independentRead) { busyRef.current = true; setBusy(true) }
    setError('')
    const startRevision = workspace.view()?.state?.revision
    const startSnapshot = statusSnapshot.current
    try {
      const result = await workspace.memories(input)
      const next = result?.status || result
      const currentRevision = workspace.view()?.state?.revision
      const revisionChanged = Number.isSafeInteger(startRevision) && Number.isSafeInteger(currentRevision) &&
        currentRevision !== startRevision
      // A pushed snapshot or a newer action reply has already synchronized the pane.
      // Do not let the slower command's status payload replace that newer state.
      if (!revisionChanged && statusSnapshot.current === startSnapshot) {
        applyStatus(next, currentRevision)
      }
      return result
    } catch (cause) {
      if (live.current) setError(cause.message || t('memories.requestFailed'))
      return null
    } finally {
      if (!independentRead) {
        busyRef.current = false
        if (live.current) setBusy(false)
      }
    }
  }

  async function refresh() {
    setModelRefreshKey(value => value + 1)
    return request({ action: 'status' })
  }

  async function setSetting(name, value) {
    await request({ action: 'setSettings', [name]: value })
  }

  async function runNow() {
    await request({ action: 'runNow' })
  }

  async function reset() {
    const result = await request({ action: 'reset' })
    if (result && !result.cancelled) setPreview(null)
  }

  async function openFile(path, line, endLine) {
    const result = await request({ action: 'readFile', path })
    const file = result?.file || result
    if (file && typeof file.path === 'string' && typeof file.text === 'string') {
      setPreview({ path: file.path, text: file.text, line, endLine })
      return true
    }
    return false
  }

  useEffect(() => {
    request({ action: 'status' })
  }, [])

  useImperativeHandle(ref, () => ({ refresh, openFile, syncStatus }))

  const phase2 = status?.phase2 || {}
  const phase1 = status?.phase1 || {}
  const files = status?.files || {}
  return <div className="prefs-group memory-settings">
    <h2>{t('memories.title')}</h2>
    <p className="memory-intro">{t('memories.description')}</p>
    <div className="memory-card">
      <div className="memory-plugin-state" role="status" data-enabled={String(!!status?.enabled)}>
        <span>{t('memories.plugin')}</span>
        <strong>{t(status?.enabled ? 'memories.enabled' : 'memories.pluginOff')}</strong>
      </div>
      <label className="memory-toggle">
        <span><strong>{t('memories.use')}</strong><small>{t('memories.useHelp')}</small></span>
        <input type="checkbox" role="switch" checked={!!status?.useMemories} disabled={busy || !status?.enabled}
          onChange={event => setSetting('useMemories', event.target.checked)} />
      </label>
      <label className="memory-toggle">
        <span><strong>{t('memories.generate')}</strong><small>{t('memories.generateHelp')}</small></span>
        <input type="checkbox" role="switch" checked={!!status?.generateMemories} disabled={busy || !status?.enabled}
          onChange={event => setSetting('generateMemories', event.target.checked)} />
      </label>
      <div className="memory-model">
        <div><strong>{t('memories.model')}</strong><small>{t(status?.modelConfigured ? 'memories.modelConfigured' : 'memories.modelMissing')}</small></div>
        <button type="button" className="cf-btn is-ghost is-sm" onClick={configureModel}>{t('memories.configureGenerator')}</button>
      </div>
      <MemoryModelSelector workspace={workspace} onModelChange={() => request({ action: 'status' })} refreshKey={modelRefreshKey} />
    </div>
    <div className="memory-card memory-status">
      <h3>{t('memories.status')}</h3>
      <dl>
        <div><dt>{t('memories.stage1Count')}</dt><dd>{status?.stage1Count ?? '—'}</dd></div>
        <div><dt>{t('memories.selectedCount')}</dt><dd>{status?.selectedCount ?? '—'}</dd></div>
        <div><dt>{t('memories.phase1FailureCount')}</dt><dd>{phase1.failedCount ?? 0}</dd></div>
        <div><dt>{t('memories.lastConsolidation')}</dt><dd>{dateLabel(phase2.lastSuccessAt)}</dd></div>
        <div><dt>{t('memories.storage')}</dt><dd>{bytesLabel(files.bytes)}</dd></div>
        <div><dt>{t('memories.phase2Status')}</dt><dd>{t(`memories.phase2.${phase2.status || 'idle'}`)}</dd></div>
      </dl>
      {phase1.failedCount > 0 && phase1.sampleError && <p className="memory-error" role="status">
        {t('memories.phase1FailureSample', { error: phase1.sampleError })}
      </p>}
      {phase2.lastError && <p className="memory-error" role="status">{phase2.lastError}</p>}
      {error && <p className="memory-error" role="alert">{error}</p>}
    </div>
    <div className="memory-actions">
      <button type="button" className="cf-btn is-ghost is-sm" disabled={busy || !files.hasMemoryMd}
        onClick={() => openFile(memoryFiles.index)}>{t('memories.viewIndex')}</button>
      <button type="button" className="cf-btn is-primary is-sm" disabled={busy || !status?.enabled || !status?.modelConfigured}
        onClick={runNow}>{busy ? t('memories.working') : t('memories.runNow')}</button>
      <button type="button" className="cf-btn is-danger is-sm" disabled={busy || !status?.enabled} onClick={reset}>{t('memories.reset')}</button>
      <button type="button" className="cf-btn is-ghost is-sm" disabled={busy} onClick={refresh}>{t('memories.refresh')}</button>
    </div>
    {preview && <MemoryPreview file={preview} close={() => setPreview(null)} />}
  </div>
})

export function mountMemorySettings(node, workspace, configureModel) {
  const root = createRoot(node)
  let shown = false
  let mounted = false
  const controller = { current: null }
  function show(value) {
    if (value && !mounted) {
      mounted = true
      shown = true
      flushSync(() => root.render(<MemorySettings ref={controller} workspace={workspace} configureModel={configureModel} />))
      return
    }
    shown = value
    if (value) controller.current?.refresh()
  }
  return {
    show,
    syncStatus(status, revision) {
      // Keep background updates passive: a closed settings pane stays unmounted.
      controller.current?.syncStatus(status, revision)
    },
    openFile(path, line, endLine) {
      if (!shown) show(true)
      return controller.current?.openFile(path, line, endLine)
    },
    dispose() { root.unmount() },
  }
}
