// T3 Code htmlRenderFrameHeight and HtmlRenderDialog zoom (MIT, see ../../T3-LICENSE.txt).
const { minHeight, maxHeight, zoomMin, zoomMax, zoomStep } = __VISUAL_LAYOUT__

// Legacy dashboards sometimes size the body to 100vh. Growing the iframe
// to fit that body plus the viewer gutter would trigger an endless resize.
export function visualHeight(measured, viewportSized) {
  if (viewportSized) return __VISUAL_PREVIEW__.viewportHeight
  return Math.max(minHeight, Math.min(maxHeight, Math.ceil(measured)))
}

export function usesViewportHeight(html) {
  return /(?:min-)?(?:height|block-size)\s*:\s*100(?:[dls]?vh|vb)\b/i.test(html)
}

export function visualZoom(scale) {
  return {
    smaller: Math.max(zoomMin, scale - zoomStep),
    larger: Math.min(zoomMax, scale + zoomStep),
    percent: Math.round(scale * 100) + '%',
  }
}
