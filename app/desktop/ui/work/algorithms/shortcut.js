// Pure platform shortcut & label formatting for shared desktop UI.
// Keeps macOS and Windows bundles byte-identical while rendering native keycaps at runtime.
export function isWindowsPlatform(nav = typeof navigator !== 'undefined' ? navigator : null) {
  return !!nav && /Win/i.test(nav.platform || nav.userAgent || '')
}

export function shortcutLabel(macLabel, windows = isWindowsPlatform()) {
  if (!windows || typeof macLabel !== 'string') return macLabel
  return macLabel
    .replaceAll('⌘点击', 'Ctrl+点击')
    .replaceAll('⌘Enter', 'Alt+Enter')
    .replace(/[⌥⇧⌘]+/g, symbols =>
      (symbols.includes('⌘') ? 'Ctrl+' : '') + (symbols.includes('⇧') ? 'Shift+' : '') + (symbols.includes('⌥') ? 'Alt+' : ''))
}

export function fileManagerLabel(windows = isWindowsPlatform()) {
  return windows ? '在资源管理器中显示' : '在访达中显示'
}
