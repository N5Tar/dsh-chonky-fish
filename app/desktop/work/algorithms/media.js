// Identify raster images before constructing a data URL or sending an ACP image.
export function imageType(bytes) {
  const header = bytes.subarray(0, 12).toString('hex')
  if (header.startsWith('89504e470d0a1a0a')) return 'image/png'
  if (header.startsWith('ffd8ff')) return 'image/jpeg'
  if (header.startsWith('52494646') && header.endsWith('57454250')) return 'image/webp'
  if (header.startsWith('47494638')) return 'image/gif'
}
