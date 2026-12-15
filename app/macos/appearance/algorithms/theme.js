// Only data crosses the import boundary. No CSS, selectors, URLs or paths from a theme.
export const original = {
  id: 'default', name: '小鱼塘', appearance: 'light',
  light: { canvas: '#f5f8fc', ink: '#14263f', muted: '#4c6480', accent: '#0a66d6', sidebar: '#f0f5fc', surface: '#ffffff' },
  dark: { canvas: '#111922', ink: '#eaf3fe', muted: '#a7bbd2', accent: '#83bcff', sidebar: '#162130', surface: '#1f2a38' },
}
export const defaults = {
  mode: 'system', light: original.id, dark: original.id, wallpaper: 'theme',
  fit: 'cover', x: 50, y: 50, opacity: 100, blur: 0, mask: 55, tint: '',
  sidebar: 22, toolbar: 36, composer: 92, card: 82, glass: 12,
}
const color = s => typeof s === 'string' && /^#[\da-f]{6}$/i.test(s)
const key = s => typeof s === 'string' && /^[a-z0-9_-]{1,96}$/.test(s)
const local = s => typeof s === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(s)
const choose = (value, options, fallback) => options.includes(value) ? value : fallback

function palette(raw, mode) {
  const base = original[mode]
  const colors = raw[mode] ?? (mode === (raw.appearance || 'light') ? raw.colors ?? raw : raw.variants?.[mode])
  const source = { ...colors, ink: colors?.ink ?? colors?.text ?? colors?.foreground, muted: colors?.muted ?? colors?.mutedForeground }
  return Object.fromEntries(Object.entries(base).map(([k, fallback]) => [k, color(source[k]) ? source[k] : fallback]))
}

export function material(raw, spec) {
  const value = { fit: choose(raw.fit, ['cover', 'contain', 'auto'], defaults.fit), tint: color(raw.tint) ? raw.tint : '' }
  for (const [k, fallback] of Object.entries(defaults)) {
    if (typeof fallback !== 'number') continue
    const max = k === 'blur' || k === 'glass' ? spec.maxBlur : 100
    value[k] = Number.isFinite(raw[k]) ? Math.max(0, Math.min(max, Math.round(raw[k]))) : fallback
  }
  return value
}

export function parseTheme(raw, id, asset, spec) {
  const name = raw?.name ?? raw?.label
  if (!key(id) || typeof name !== 'string' || !name.trim()) return null
  if (![raw.light, raw.dark, raw.colors, raw].some(p => color(p?.canvas) || color(p?.accent))) return null
  return {
    id, name: name.trim().slice(0, spec.nameLength), appearance: raw.appearance === 'dark' ? 'dark' : 'light',
    light: palette(raw, 'light'), dark: palette(raw, 'dark'),
    ...(key(asset) ? { asset } : {}),
    ...(raw.material && typeof raw.material === 'object' ? { material: material(raw.material, spec) } : {}),
  }
}

export function readSnapshot({ state, published }, catalog, spec) {
  const builtin = [original, ...catalog.map(t => ({ ...t, asset: t.id }))]
  for (const [asset, item] of Object.entries(published ?? {})) {
    if (asset !== 'published-' + item?.id || !key(asset)) continue
    const entry = parseTheme(item, asset, asset, spec)
    if (entry) builtin.push({ ...entry, published: true, revision: key(item.revision) ? item.revision : '' })
  }
  const raw = state?.version === spec.schema ? state : {}
  const ids = new Set(builtin.map(t => t.id))
  const custom = []
  for (const t of Array.isArray(raw.custom) ? raw.custom : []) {
    if (!local(t?.id) || ids.has(t.id)) continue
    const theme = parseTheme(t, t.id, t.asset, spec)
    if (!theme) continue
    custom.push(theme)
    ids.add(theme.id)
    if (custom.length >= spec.maxThemes) break
  }
  return { builtin, state: {
    version: spec.schema, mode: choose(raw.mode, ['system', 'light', 'dark'], defaults.mode),
    light: ids.has(raw.light) ? raw.light : original.id, dark: ids.has(raw.dark) ? raw.dark : original.id,
    wallpaper: local(raw.wallpaper) || raw.wallpaper === 'none' ? raw.wallpaper : 'theme',
    ...material(raw, spec), custom,
  } }
}

export function resolveTheme(state, builtin, systemDark) {
  const mode = state.mode === 'system' ? (systemDark ? 'dark' : 'light') : state.mode
  const theme = [...builtin, ...state.custom].find(t => t.id === state[mode]) ?? original
  const asset = state.wallpaper === 'theme' ? theme.asset : state.wallpaper === 'none' ? undefined : state.wallpaper
  return { mode, theme, asset, colors: theme[mode] }
}

export function selectTheme(state, theme, mode) {
  const selection = mode ? { [mode]: theme.id } : { light: theme.id, dark: theme.id }
  return { ...state, ...theme.material, ...selection }
}

export function portableTheme(state, resolved, spec) {
  const { theme, mode, asset } = resolved
  return {
    version: spec.schema, name: theme.name, appearance: mode, light: theme.light, dark: theme.dark,
    material: material(state, spec), ...(asset ? { asset } : {}),
  }
}

function contrast(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map(s => parseInt(s, 16) / 255)
    .map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? '#101010' : '#ffffff'
}

export function variables(state, { colors, mode, asset }, image) {
  const { canvas, ink, muted, accent, sidebar, surface } = colors
  const dark = mode === 'dark'
  const mix = (c, p, other = 'transparent') => `color-mix(in srgb, ${c} ${p}%, ${other})`
  return {
    'cf-bg-canvas': canvas, 'cf-ink': ink, 'cf-ink-secondary': muted, 'cf-ink-tertiary': mix(muted, 82, canvas),
    'cf-accent': accent, 'cf-accent-hover': mix(accent, 85, ink), 'cf-accent-soft': mix(accent, dark ? 20 : 11),
    'cf-pond': accent, 'fish-on-accent': contrast(accent),
    'cf-bg-sidebar': mix(sidebar, state.sidebar), 'cf-bg-toolbar': mix(canvas, state.toolbar),
    'fish-composer': mix(surface, state.composer), 'cf-surface': mix(surface, state.card),
    'cf-surface-solid': surface, 'cf-surface-elevated': mix(surface, 97), 'cf-surface-subtle': mix(ink, dark ? 8 : 5),
    'cf-ring': mix(ink, dark ? 12 : 9), 'cf-ring-strong': mix(ink, 18), 'cf-ring-hover': mix(accent, 30),
    'cf-focus-ring': mix(accent, 32), 'cf-specular': 'inset 0 1px 0 ' + mix('#ffffff', dark ? 8 : 50),
    'cf-danger': dark ? '#ff969b' : '#ba2135', 'cf-warn': dark ? '#ffd184' : '#895609',
    'cf-success': dark ? '#71d5a6' : '#186e47', 'fish-glass': state.glass + 'px',
    'fish-image': asset ? 'url("' + image + '")' : 'none', 'fish-fit': state.fit,
    'fish-position': state.x + '% ' + state.y + '%', 'fish-opacity': state.opacity / 100,
    'fish-blur': state.blur + 'px', 'fish-mask': mix(state.tint || canvas, asset ? state.mask : 0),
  }
}
