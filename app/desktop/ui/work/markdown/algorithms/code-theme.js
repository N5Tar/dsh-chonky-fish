// T3 Code · lib/readableSyntaxTheme.ts (MIT, see ../../T3-LICENSE.txt).
// Darken the Pierre light palette without merging its paired syntax colors.
const stronger = new Set(['#1ca1c7', '#636363', '#1a85d4'])

function channelLuminance(channel) {
  const value = channel / 255
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function contrast(rgb) {
  const [r, g, b] = rgb.map(channelLuminance)
  return (0.69 + 0.05) / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)
}

function readable(color) {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color)
  if (!match) return color
  const minimum = stronger.has(color.toLowerCase()) ? 6 : 4.5
  let rgb = [0, 2, 4].map(start => parseInt(match[1].slice(start, start + 2), 16))
  while (contrast(rgb) < minimum) rgb = rgb.map(channel => Math.floor(channel * 0.96))
  return '#' + rgb.map(channel => channel.toString(16).padStart(2, '0')).join('') + (match[2] || '')
}

export function readableSyntaxTheme(theme) {
  const syntax = Object.fromEntries(Object.entries(theme.style.syntax).map(([scope, style]) => [
    scope, typeof style === 'string' ? readable(style) : style.color ? { ...style, color: readable(style.color) } : style,
  ]))
  return { ...theme, name: 't3-light', style: { ...theme.style, syntax } }
}
