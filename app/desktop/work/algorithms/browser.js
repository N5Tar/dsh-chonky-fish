// Same size and orientation semantics as T3 Code's resolvePreviewViewport.
export function browserViewport({ mode, preset, orientation, width, height }, limits) {
  if (mode === 'fill') return { mode }
  if (mode === 'preset') {
    if (!Object.hasOwn(limits.presets, preset)) throw Error('Unknown viewport preset')
    const [w, h] = limits.presets[preset]
    const swap = orientation === 'landscape' && h > w || orientation === 'portrait' && w > h
    return { mode, preset, width: swap ? h : w, height: swap ? w : h }
  }
  if (mode !== 'freeform' || ![width,height].every(n => Number.isInteger(n) &&
    n >= limits.minDimension && n <= limits.maxDimension) || width * height > limits.maxArea) {
    throw Error('Invalid viewport dimensions')
  }
  return { mode, width, height }
}
