import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { scratchNames } from './algorithms/scratch.js'
import { bindProject, checkDestinationPath } from './project.js'
import { reject } from './database.js'
import { requireWindowsPrivateDirectory } from '../../shared/platform/windows-work-security.js'

// Keep user-created files next to worktrees, outside the private desktop store.
export function scratchFolders(directory, policy) {
  const root = join(dirname(realpathSync.native(directory)), DESKTOP.files.workScratch)
  function checkRoot() {
    checkDestinationPath(root, policy)
    for (let folder = root; ; folder = dirname(folder)) {
      if (lstatSync(join(folder, DESKTOP.files.gitMetadata), { throwIfNoEntry: false })) {
        reject('无项目会话的存放位置位于 Git 仓库内。')
      }
      if (folder === dirname(folder)) break
    }
  }

  function open() {
    checkRoot()
    if (process.platform === 'win32') requireWindowsPrivateDirectory(root, { create: true })
    else {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      const stat = lstatSync(root)
      if (!stat.isDirectory() || stat.uid !== process.getuid()) reject('无项目会话目录不可用。')
    }
    return bindProject(root, policy)
  }

  function claim(text, threadId) {
    checkRoot()
    if (process.platform === 'win32') requireWindowsPrivateDirectory(root)
    const [short, full] = scratchNames(text, threadId, new Date())
    for (const name of [short, full, full + '-' + randomUUID().slice(0, DESKTOP.work.scratch.shortIdChars)]) {
      const path = join(root, name)
      try {
        mkdirSync(path, { mode: 0o700 })
      } catch (error) {
        if (error.code === 'EEXIST') continue
        throw error
      }
      const binding = bindProject(path, policy)
      if (binding.path !== path) reject('无项目会话目录已变化。')
      return binding
    }
    reject('无法创建独立会话目录。')
  }
  return { root, open, claim, checkRoot }
}
