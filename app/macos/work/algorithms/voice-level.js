// Adapted from T3 Code VoiceLevelLine.tsx (MIT). See ../T3-LICENSE.txt.
const lift = level => Math.min(1, Math.max(0, level) * 2.5) ** .75

export function voiceBars(history, width, height, reduced) {
  const count = Math.max(1, Math.floor((width + 3) / 5))
  const current = lift(history.at(-1) || 0)
  return Array.from({ length: count }, (_, index) => {
    const level = reduced ? .4 : lift(history[history.length - count + index] || 0)
    const size = Math.max(2, level * height)
    return { x: index * 5, y: (height - size) / 2, size, opacity: reduced ? .3 + current * .6 : .4 + level * .6 }
  })
}
