// T3 Code's viewedImagePreviewPath and WORKSPACE_IMAGE_PREVIEW_EXTENSIONS.
// Paths from CLI tools are literal filenames, including %, # and ?.
export function localImagePath(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\\]/.test(value)) return
  let path = value.trim()
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path)
      if (url.host || url.search || url.hash || /%2f/i.test(url.pathname)) return
      path = decodeURIComponent(url.pathname)
    } catch { return }
  }
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)|[\x00-\x1f\\]/i.test(path) ||
      !/\.(?:avif|bmp|gif|ico|heic|heif|jfif|jpe?g|png|svg|tiff?|webp)$/i.test(path)) return
  return path
}
