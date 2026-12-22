import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync } from 'node:fs'
import process from 'node:process'
import {
  requireWindowsPrivateDirectory,
  requireWindowsPrivateFile,
  requireWindowsPrivatePaths,
  sameWindowsPrivateIdentity,
  sameWindowsPrivateSnapshot,
} from './windows-work-security.js'

const win = process.platform === 'win32'

function fail(message = '工作台记忆目录不可用。') { throw new Error(message) }

function entryStat(path) {
  return lstatSync(path, { throwIfNoEntry: false })
}

function checkPosixOwner(stat) {
  if (!win && (stat.uid !== process.getuid() || stat.mode & 0o077)) fail()
}

function verifyApproved(path, aclVerified) {
  const expected = aclVerified?.get(path)
  if (!win || !expected) return null
  const stat = entryStat(path)
  const match = expected.directory ? sameWindowsPrivateIdentity(expected, stat) : sameWindowsPrivateSnapshot(expected, stat)
  if (!stat || !match) fail()
  return stat
}

export function verifyPrivatePaths(paths) {
  return win ? requireWindowsPrivatePaths([...new Set(paths)]) : undefined
}

export function inspectPrivateDirectory(path, { create = false } = {}, aclVerified) {
  if (win) {
    const approved = verifyApproved(path, aclVerified)
    if (approved) {
      if (!approved.isDirectory() || approved.isSymbolicLink()) fail()
      return
    }
    requireWindowsPrivateDirectory(path, { create })
    return
  }
  let stat = entryStat(path)
  if (!stat && create) {
    mkdirSync(path, { mode: 0o700 })
    stat = lstatSync(path)
  }
  if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) fail()
  checkPosixOwner(stat)
}

export function inspectPrivateFile(path, aclVerified) {
  let stat
  if (win) {
    if (aclVerified?.has(path)) stat = verifyApproved(path, aclVerified)
    else {
      const approved = requireWindowsPrivateFile(path)
      stat = entryStat(path)
      if (!stat || !sameWindowsPrivateSnapshot(approved, stat)) fail()
    }
  }
  stat ??= entryStat(path)
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail()
  checkPosixOwner(stat)
  return stat
}

export function inspectPrivateFileStat(path) {
  const stat = entryStat(path)
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail()
  checkPosixOwner(stat)
  return stat
}

export function readPrivateFile(path, maxBytes, aclVerified) {
  const before = inspectPrivateFile(path, aclVerified)
  if (before.size > maxBytes) throw new Error('记忆文件超出预览上限。')
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  const fd = openSync(path, flags)
  try {
    const actual = fstatSync(fd)
    if (!sameWindowsPrivateSnapshot(before, actual) || !actual.isFile() || actual.nlink !== 1 || actual.size > maxBytes) fail()
    const content = Buffer.alloc(maxBytes + 1)
    let used = 0
    while (used < content.length) {
      const bytesRead = readSync(fd, content, used, content.length - used, null)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used > maxBytes || used !== actual.size) throw new Error('记忆文件超出预览上限。')
    return content.subarray(0, used).toString('utf8')
  } finally { closeSync(fd) }
}
