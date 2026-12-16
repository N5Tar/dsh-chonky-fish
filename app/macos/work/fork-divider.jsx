// T3 Code's V2LifecycleRow and TimelineSystemDivider. See T3-LICENSE.txt.
import React from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ArrowRight, ArrowRightLeft, GitFork } from 'lucide-react'
import { element } from './elements.js'

function Endpoint({ value: { driver, name, label } }) {
  const src = document.getElementById('sidebar-' + driver)?.content.firstElementChild.src
  return <span className="handoff-model" data-driver={driver} data-link-tooltip={name === label ? name : name + ' · ' + label}>
    {src && <img width="14" height="14" src={src} alt={name === label ? '' : name} />}
    <span className="truncate">{label}</span>
  </span>
}

function Divider({ item, openThread }) {
  if (item.role === 'fork') return <button type="button" aria-label="打开原对话"
    data-link-tooltip="打开原对话" onClick={() => openThread(item.source)}>
    <GitFork aria-hidden="true" />从对话分叉
  </button>
  return <span className="handoff-content">
    <span><ArrowRightLeft aria-hidden="true" />上下文交接</span>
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
