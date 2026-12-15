// Adapted from T3 Code's workEntriesViewedImages (MIT, see ../T3-LICENSE.txt).
import { localImagePath } from '../../../desktop/work/algorithms/image-path.js'
import { destination } from '../markdown/algorithms/destination.js'

export function imagePath(step) {
  return localImagePath(step.viewedImagePath || (step.kind === 'read' && step.summary))
}

export function viewedImages(steps, cwd) {
  const images = new Map()
  for (const step of steps) {
    if (step.status !== 'completed' && step.status !== 'running') continue
    const path = imagePath(step)
    if (!path) continue
    const target = destination(path.replaceAll('%', '%25').replaceAll('#', '%23').replaceAll('?', '%3F'), cwd)
    if (!target?.path) continue
    const existing = images.get(target.path)
    const pending = step.status === 'running'
    // A second, still-running read must not hide an earlier successful one.
    if (existing && (pending || (!existing.pending && existing.viewed))) continue
    const viewed = step.viewedImagePath === target.path && !target.path.startsWith(cwd + '/')
    images.set(target.path, { ...target, viewed, name: target.path.split('/').at(-1), pending })
  }
  return [...images.values()]
}
