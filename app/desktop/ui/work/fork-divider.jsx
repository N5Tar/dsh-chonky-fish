// T3 Code's V2LifecycleRow and TimelineSystemDivider. See T3-LICENSE.txt.
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowRightLeft, GitFork } from 'lucide-react'
import { t, useLocale } from '../i18n.js'
import { element } from './elements.js'

function Endpoint({ value: { driver, name, label } }) {
  const src = document.getElementById('sidebar-' + driver)?.content.firstElementChild.src
  return <span className="handoff-model" data-driver={driver} data-link-tooltip={name === label ? name : name + ' · ' + label}>
    {src && <img width="14" height="14" src={src} alt={name === label ? '' : name} />}
    <span className="truncate">{label}</span>
  </span>
}

function Divider({ item, openThread }) {
  useLocale()
  if (item.role === 'fork') return <button type="button" aria-label={t('message.openOriginal')}
    data-link-tooltip={t('message.openOriginal')} onClick={() => openThread(item.source)}>
    <GitFork aria-hidden="true" />{t('message.forkDivider')}
  </button>
  return <span className="handoff-content">
    <span><ArrowRightLeft aria-hidden="true" />{t('message.contextHandoff')}</span>
    <span className="handoff-path">
      <Endpoint value={item.from} />
      <ArrowRight aria-hidden="true" />
      <Endpoint value={item.to} />
    </span>
  </span>
}

export function forkDivider(openThread) {
  const row = element('div', '', 'message timeline-divider')
  const root = createRoot(row)
  return {
    row,
    update(item) {
      flushSync(() => root.render(<Divider item={item} openThread={openThread} />))
    },
    dispose: () => root.unmount(),
  }
}
