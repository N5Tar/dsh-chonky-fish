import React, { useLayoutEffect, useRef } from 'react'

// React owns the value and options. Install the desktop menu before paint and
// restore the form control before React detaches it or switches settings panes.
export function Dropdown(props) {
  const control = useRef(null)
  const menu = useRef(null)
  useLayoutEffect(() => {
    menu.current = window.ChonkyFishUI.enhanceSelect(control.current)
    return () => menu.current.destroy()
  }, [])
  useLayoutEffect(() => { menu.current.sync() })
  return <select ref={control} {...props} />
}
