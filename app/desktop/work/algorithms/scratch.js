// T3 Code ManagedProjectFolders.folderForThread (MIT, see app/desktop/ui/work/T3-LICENSE.txt).
import { DESKTOP } from '../../../../core/contracts/spec.js'

export function scratchNames(text, threadId, date) {
  const limits = DESKTOP.work.scratch
  const words = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/)
    .filter(Boolean).slice(0, limits.words).join('-').slice(0, limits.nameChars).replace(/-+$/, '')
  const id = threadId.toLowerCase().replace(/[^a-z0-9]/g, '')
  const name = suffix => [date.toISOString().slice(0, 10), words, suffix].filter(Boolean).join('-')
  return [name(id.slice(-limits.shortIdChars)), name(id)]
}
