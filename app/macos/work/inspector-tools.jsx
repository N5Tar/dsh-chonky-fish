import React from 'react'
import { createPortal } from 'react-dom'

export const nameOf = path => path.split('/').filter(Boolean).at(-1) || path
export const message = error => error?.message || String(error)
export function Tool({ label, icon: Icon, ...props }) {
  return <button type="button" className="tool-icon" aria-label={label} title={label} {...props}><Icon /></button>
}

// Keep each tool next to its view's state, but render it in the shared title bar.
export function InspectorTools({ children, className = '' }) {
  return createPortal(<div className={'inspector-tools ' + className}>{children}</div>, document.getElementById('inspectorActions'))
}
