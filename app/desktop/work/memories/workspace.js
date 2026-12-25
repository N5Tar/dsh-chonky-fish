import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import {
  inspectPrivateDirectory,
  inspectPrivateFile,
  inspectPrivateFileStat,
  readPrivateFile,
  verifyPrivatePaths,
} from '../../../shared/platform/private-fs.js'
import { isMemoryMarkdown, isRolloutFileName } from './algorithms/citations.js'
import { memoryFingerprint, memorySnapshotDiff, rolloutFiles } from './algorithms/workspace.js'
import { redactSecrets } from './algorithms/redact.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const entryStat = path => lstatSync(path, { throwIfNoEntry: false })
const fail = () => { throw new Error('工作台记忆目录不可用。') }
const stripControls = value => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n')

function ensureDirectories(desktopDir, { create = true } = {}) {
  if (typeof desktopDir !== 'string' || !desktopDir) fail()
  const desktop = entryStat(desktopDir)
  if (!desktop || !desktop.isDirectory() || desktop.isSymbolicLink()) fail()
  const work = join(desktopDir, DESKTOP.files.workDirectory)
  if (!create && !entryStat(work)) return null
  inspectPrivateDirectory(work, { create })
  const basePath = join(work, DESKTOP.files.workMemories)
  if (!create && !entryStat(basePath)) return null
  inspectPrivateDirectory(basePath, { create })
  return basePath
}

function atomicWrite(path, value) {
  inspectPrivateDirectory(dirname(path))
  const temporary = join(dirname(path), files.temporaryPrefix + randomUUID() + '-' + basename(path))
  let fd
  try {
    fd = openSync(temporary, 'wx', 0o600)
    writeFileSync(fd, value, 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    if (entryStat(path)) inspectPrivateFile(path)
    renameSync(temporary, path)
    inspectPrivateFile(path)
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(temporary) } catch { /* The temporary may already have been renamed. */ }
    throw error
  }
}

function removeFile(path) {
  if (!entryStat(path)) return
  inspectPrivateFile(path)
  unlinkSync(path)
}

function removeSafeMisc(path) {
  inspectPrivateFile(path)
  unlinkSync(path)
}

function normalizeEntries(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的记忆快照。')
  const entries = {}
  for (const [path, value] of Object.entries(input)) {
    if (!isMemoryMarkdown(path, files) || typeof value !== 'string') throw new Error('无效的记忆快照。')
    const clean = stripControls(value)
    entries[path] = clean.endsWith('\n') ? clean : clean + '\n'
  }
  return Object.fromEntries(Object.keys(entries).sort().map(path => [path, entries[path]]))
}

function cleanDocuments(memoryMd, memorySummaryMd) {
  if (typeof memoryMd !== 'string' || typeof memorySummaryMd !== 'string') throw new Error('无效的记忆整合结果。')
  const index = redactSecrets(stripControls(memoryMd)).trim()
  const summary = redactSecrets(stripControls(memorySummaryMd)).trim()
  if ((!index && summary) || (index && !summary) || Buffer.byteLength(index) > limits.maxMemoryMdBytes ||
      Buffer.byteLength(summary) > limits.maxSummaryMdBytes) throw new Error('记忆整合结果超出规格。')
  return { index: index ? index + '\n' : '', summary: summary ? summary + '\n' : '' }
}

function documentsFingerprint(index, summary) {
  const docs = {}
  if (index) docs[files.index] = index
  if (summary) docs[files.summary] = summary
  return memoryFingerprint(docs)
}

function fileLimit(path) {
  if (path === files.index) return limits.maxMemoryMdBytes + 1
  if (path === files.summary) return limits.maxSummaryMdBytes + 1
  if (path === files.raw) return limits.phase2TopN * (limits.maxRawMemoryBytes + 512)
  return limits.maxSummaryBytes + 4096
}

function extractThreadIds(entries) {
  const ids = []
  for (const [path, content] of Object.entries(entries)) {
    if (!path.startsWith(files.rollouts + '/')) continue
    const threadId = /^Thread: ([0-9a-f-]{36})\n/.exec(content)?.[1]?.toLowerCase()
    if (!threadId) return null
    ids.push(threadId)
  }
  return ids.sort()
}

function readBaseline(path) {
  if (!entryStat(path)) return null
  try {
    const raw = readPrivateFile(path, limits.maxDiffBytes + 64 * 1024)
    const value = JSON.parse(raw)
    if (!value || value.version !== 1 || !Number.isSafeInteger(value.generation) || value.generation < 0 ||
        typeof value.watermark !== 'string' || typeof value.hasDocuments !== 'boolean' ||
        typeof value.documentsFingerprint !== 'string' || !value.files ||
        typeof value.files !== 'object' || Array.isArray(value.files)) return null
    const entries = normalizeEntries(value.files)
    const watermark = memoryFingerprint(entries)
    if (value.watermark !== watermark) return null
    return { generation: value.generation, watermark, hasDocuments: value.hasDocuments,
      documentsFingerprint: value.documentsFingerprint, entries }
  } catch { return null }
}

function baselineMatches(baseline, generation, watermark) {
  return !!baseline && Number.isSafeInteger(generation) && generation >= 0 &&
    baseline.generation === generation && baseline.watermark === watermark
}

export function memoryWorkspace(desktopDir, options) {
  const basePath = ensureDirectories(desktopDir, options)
  if (!basePath) return null
  const baselinePath = join(basePath, files.baseline)
  const rolloutsPath = join(basePath, files.rollouts)
  let resetGeneration = 0, cachedKey = '', cachedBaseline = null

  const invalidateCache = () => { cachedKey = ''; cachedBaseline = null }
  const baselineKey = () => {
    const stat = entryStat(baselinePath)
    return stat ? [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':') : 'missing'
  }
  function currentBaseline(refresh = false) {
    const key = baselineKey()
    if (!refresh && key === cachedKey) return cachedBaseline
    cachedBaseline = readBaseline(baselinePath)
    cachedKey = key
    return cachedBaseline
  }
  const snapshotEntries = records => normalizeEntries(rolloutFiles(records, files, limits))
  const watermark = records => memoryFingerprint(snapshotEntries(records))

  function syncFile(path, content) {
    const stat = entryStat(path)
    if (stat) {
      inspectPrivateFile(path)
      if (stat.size === Buffer.byteLength(content) && readFileSync(path, 'utf8') === content) return
    }
    atomicWrite(path, content)
  }

  function writeLiveEntries(entries, documents) {
    inspectPrivateDirectory(basePath)
    const expectedRollouts = new Set(Object.keys(entries)
      .filter(path => path.startsWith(files.rollouts + '/'))
      .map(path => path.slice(files.rollouts.length + 1)))
    if (expectedRollouts.size) inspectPrivateDirectory(rolloutsPath, { create: true })
    for (const [path, content] of Object.entries(entries)) syncFile(join(basePath, ...path.split('/')), content)
    if (!Object.hasOwn(entries, files.raw)) removeFile(join(basePath, files.raw))
    if (documents.index) syncFile(join(basePath, files.index), documents.index)
    else removeFile(join(basePath, files.index))
    if (documents.summary) syncFile(join(basePath, files.summary), documents.summary)
    else removeFile(join(basePath, files.summary))
    if (entryStat(rolloutsPath)) {
      inspectPrivateDirectory(rolloutsPath)
      for (const name of readdirSync(rolloutsPath)) {
        const path = join(rolloutsPath, name)
        if (expectedRollouts.has(name)) continue
        if (isRolloutFileName(name)) removeFile(path)
        else removeSafeMisc(path)
      }
    }
  }

  function liveFilesMatch(baseline) {
    try {
      const paths = [basePath]
      const rolloutsStat = entryStat(rolloutsPath)
      if (rolloutsStat) paths.push(rolloutsPath)
      for (const path of Object.keys(baseline.entries)) {
        const target = join(basePath, ...path.split('/'))
        if (entryStat(target)) paths.push(target)
      }
      for (const name of [files.index, files.summary, files.raw]) {
        const target = join(basePath, name)
        if (entryStat(target)) paths.push(target)
      }
      const aclVerified = verifyPrivatePaths(paths)
      inspectPrivateDirectory(basePath, {}, aclVerified)
      const expectedRollouts = new Set(Object.keys(baseline.entries)
        .filter(path => path.startsWith(files.rollouts + '/'))
        .map(path => path.slice(files.rollouts.length + 1)))
      if (expectedRollouts.size) inspectPrivateDirectory(rolloutsPath, {}, aclVerified)
      for (const [path, content] of Object.entries(baseline.entries)) {
        const target = join(basePath, ...path.split('/'))
        if (!entryStat(target) || readPrivateFile(target, fileLimit(path), aclVerified) !== content) return false
      }
      if (!Object.hasOwn(baseline.entries, files.raw) && entryStat(join(basePath, files.raw))) return false
      if (rolloutsStat) {
        inspectPrivateDirectory(rolloutsPath, {}, aclVerified)
        const names = readdirSync(rolloutsPath)
        for (const name of names) {
          if (!expectedRollouts.has(name)) inspectPrivateFile(join(rolloutsPath, name))
        }
        if (names.some(name => isRolloutFileName(name) && !expectedRollouts.has(name))) return false
      } else if (expectedRollouts.size) return false
      const indexPath = join(basePath, files.index), summaryPath = join(basePath, files.summary)
      const hasIndex = Boolean(entryStat(indexPath)), hasSummary = Boolean(entryStat(summaryPath))
      if (hasIndex !== hasSummary || hasIndex !== baseline.hasDocuments) return false
      if (!hasIndex) return baseline.documentsFingerprint === documentsFingerprint('', '')
      const index = readPrivateFile(indexPath, fileLimit(files.index), aclVerified)
      const summary = readPrivateFile(summaryPath, fileLimit(files.summary), aclVerified)
      return index.endsWith('\n') && summary.endsWith('\n') &&
        baseline.documentsFingerprint === documentsFingerprint(index, summary)
    } catch { return false }
  }

  function readFile(path, expected) {
    if (!isMemoryMarkdown(path, files)) throw new Error('记忆文件路径无效。')
    inspectPrivateDirectory(basePath)
    const baseline = currentBaseline()
    if (!baseline || !baselineMatches(baseline, expected?.generation ?? baseline.generation, expected?.watermark ?? baseline.watermark)) {
      throw new Error('记忆文件尚未通过当前来源校验。')
    }
    if (path.startsWith(files.rollouts + '/')) {
      if (!entryStat(rolloutsPath)) return ''
      inspectPrivateDirectory(rolloutsPath)
    }
    const target = join(basePath, ...path.split('/'))
    return entryStat(target) ? readPrivateFile(target, fileLimit(path)) : ''
  }

  function isPublished(generation, expectedWatermark) {
    return baselineMatches(currentBaseline(), generation, expectedWatermark)
  }

  function publishedThreadIds(generation, approvedWatermark, records) {
    const baseline = currentBaseline()
    if (!baselineMatches(baseline, generation, approvedWatermark)) return null
    const published = extractThreadIds(baseline.entries)
    if (!published) return null
    const currentThreads = new Set(records.map(row => String(row.threadId).toLowerCase()))
    if (published.some(id => !currentThreads.has(id))) return null
    const publishedSet = new Set(published)
    const projected = records.filter(row => publishedSet.has(String(row.threadId).toLowerCase()))
    return watermark(projected) === approvedWatermark ? published : null
  }

  function status() {
    inspectPrivateDirectory(basePath)
    const baseline = currentBaseline()
    let bytes = 0
    if (baseline) {
      for (const name of [files.index, files.summary, files.raw]) {
        const target = join(basePath, name)
        if (entryStat(target)) bytes += inspectPrivateFileStat(target).size
      }
      if (entryStat(rolloutsPath)) {
        inspectPrivateDirectory(rolloutsPath)
        for (const name of readdirSync(rolloutsPath)) {
          const stat = inspectPrivateFileStat(join(rolloutsPath, name))
          if (isRolloutFileName(name)) bytes += stat.size
        }
      }
    }
    const hasDocs = !!baseline?.hasDocuments
    return Object.freeze({ basePath, hasMemoryMd: hasDocs, hasSummaryMd: hasDocs, bytes })
  }

  function prepare(records, { generation = 0 } = {}) {
    if (!Number.isSafeInteger(generation) || generation < 0) throw new Error('记忆来源代次无效。')
    const reset = resetGeneration
    const entries = snapshotEntries(records)
    if (Buffer.byteLength(JSON.stringify(entries)) > limits.maxDiffBytes) throw new Error('本批记忆快照超出上限。')
    const nextWatermark = memoryFingerprint(entries)
    const baseline = currentBaseline(true)
    const previousPublished = !!baseline && liveFilesMatch(baseline)
    const publishedIds = previousPublished ? extractThreadIds(baseline.entries) ?? [] : []
    const requiresFreshMemory = !previousPublished
    const diff = requiresFreshMemory ? memorySnapshotDiff({}, entries)
      : baseline.watermark !== nextWatermark ? memorySnapshotDiff(baseline.entries, entries) : ''
    if (Buffer.byteLength(diff) > limits.maxDiffBytes) throw new Error('记忆差异超出上限。')
    const fullDiff = () => {
      const fresh = memorySnapshotDiff({}, entries)
      if (Buffer.byteLength(fresh) > limits.maxDiffBytes) throw new Error('记忆差异超出上限。')
      return fresh
    }
    return Object.freeze({
      diff, watermark: nextWatermark, requiresFreshMemory, publishedThreadIds: publishedIds, fullDiff,
      publish({ memoryMd, memorySummaryMd }) {
        if (resetGeneration !== reset) throw new Error('记忆目录已重置，请重新生成差异后重试。')
        const documents = cleanDocuments(memoryMd, memorySummaryMd)
        writeLiveEntries(entries, documents)
        const value = { version: 1, generation, watermark: nextWatermark, hasDocuments: !!documents.index,
          documentsFingerprint: documentsFingerprint(documents.index, documents.summary), files: entries }
        atomicWrite(baselinePath, JSON.stringify(value) + '\n')
        invalidateCache()
        return nextWatermark
      },
      commit() {
        if (resetGeneration !== reset) throw new Error('记忆目录已重置，请重新生成差异后重试。')
        if (diff || requiresFreshMemory || !baselineMatches(currentBaseline(), generation, nextWatermark)) {
          throw new Error('记忆发布尚未通过当前来源校验。')
        }
        return nextWatermark
      },
    })
  }

  function pruneSources(records, { generation = 0 } = {}) {
    if (!Number.isSafeInteger(generation) || generation < 0) return null
    inspectPrivateDirectory(basePath)
    const baseline = currentBaseline(true)
    if (!baseline || baseline.generation !== generation || !liveFilesMatch(baseline)) return null
    const entries = snapshotEntries(records)
    const nextWatermark = memoryFingerprint(entries)
    if (baseline.watermark === nextWatermark) return nextWatermark
    const documents = baseline.hasDocuments
      ? {
          index: readPrivateFile(join(basePath, files.index), fileLimit(files.index)),
          summary: readPrivateFile(join(basePath, files.summary), fileLimit(files.summary)),
        }
      : { index: '', summary: '' }
    writeLiveEntries(entries, documents)
    const value = {
      version: 1, generation, watermark: nextWatermark, hasDocuments: !!documents.index,
      documentsFingerprint: documentsFingerprint(documents.index, documents.summary), files: entries,
    }
    atomicWrite(baselinePath, JSON.stringify(value) + '\n')
    invalidateCache()
    return nextWatermark
  }

  function reset() {
    resetGeneration++
    invalidateCache()
    inspectPrivateDirectory(basePath)
    rmSync(basePath, { recursive: true })
    inspectPrivateDirectory(basePath, { create: true })
    return status()
  }

  const handbookDirectory = join(basePath, limits.roleHandbooksDirectory)
  const validRoleId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(value)
  const validProjectId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value)
  const handbookPath = roleId => join(handbookDirectory, roleId, 'AGENTS.md')
  const projectPath = (roleId, projectId, kind = 'experience') => join(handbookDirectory, roleId, 'projects',
    createHash('sha256').update(projectId).digest('hex') + '-' + kind + '.md')
  let handbookRevision = 0

  function readHandbookFile(path) {
    if (!entryStat(path)) return ''
    inspectPrivateFile(path)
    const content = readPrivateFile(path, limits.maxRoleHandbookBytes)
    return content.endsWith('\n') ? content : content + '\n'
  }

  function writeHandbookFile(path, content, roleId, projectScoped = false) {
    if (Buffer.byteLength(content) > limits.maxRoleHandbookBytes) throw new Error('角色手册内容超出上限。')
    if (entryStat(path)) {
      inspectPrivateFile(path)
      if (readFileSync(path, 'utf8') === content) return false
    }
    inspectPrivateDirectory(handbookDirectory, { create: true })
    const roleDirectory = join(handbookDirectory, roleId)
    inspectPrivateDirectory(roleDirectory, { create: true })
    if (projectScoped) inspectPrivateDirectory(join(roleDirectory, 'projects'), { create: true })
    atomicWrite(path, content)
    handbookRevision++
    return true
  }

  function readRoleHandbook(roleId, projectId) {
    if (!validRoleId(roleId) || (projectId != null && !validProjectId(projectId))) throw new Error('角色或项目标识无效。')
    const common = readHandbookFile(handbookPath(roleId))
    if (projectId == null) return common
    const experience = readHistoricalEvidence(readHandbookFile(projectPath(roleId, projectId, 'experience')),
      new Set([...preferenceTopics(common), ...preferenceTopics(readHandbookFile(projectPath(roleId, projectId, 'preference')))]))
    const preference = readHandbookFile(projectPath(roleId, projectId, 'preference'))
    return [experience, common, preference].filter(Boolean).join('\n')
  }

  const uuidPattern = /^[0-9a-f-]{36}$/i
  const sourcePattern = /^[0-9a-f-]{36}:[0-9a-f-]{36}$/i
  function parseEvidenceLine(line) {
    const match = /^- \[([a-z0-9][a-z0-9-]{0,47})\] (.*?) \[sources=([0-9a-f-]{36}:[0-9a-f-]{36}(?:,[0-9a-f-]{36}:[0-9a-f-]{36})*)\]$/i.exec(line)
    if (!match) return null
    const sources = match[3].split(',')
    if (sources.some(source => !sourcePattern.test(source))) return null
    return { topic: match[1], evidence: match[2], sources }
  }

  function preferenceTopics(text) {
    const titleEnd = text.indexOf('\n')
    const topics = new Set()
    for (const line of text.slice(titleEnd + 1).split('\n')) {
      const match = /^- \[([a-z0-9][a-z0-9-]{0,47})\] /.exec(line)
      if (match) topics.add(match[1])
    }
    return topics
  }

  function readHistoricalEvidence(text, maskedTopics = new Set()) {
    const lines = text.split('\n').filter(line => {
      const record = parseEvidenceLine(line)
      return record && !maskedTopics.has(record.topic)
    })
    return lines.length ? '# 用户确认的历史证据\n\n' + lines.join('\n') + '\n' : ''
  }

  function rememberRolePreference(input) {
    const { roleId, projectId, preference, topic } = input ?? {}
    if (!validRoleId(roleId) || (projectId != null && !validProjectId(projectId)) ||
        typeof topic !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(topic) ||
        typeof preference !== 'string' || !preference.isWellFormed() || !preference.trim() ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(preference)) throw new Error('角色偏好内容无效。')
    const clean = redactSecrets(stripControls(preference)).replace(/\s+/g, ' ').trim()
    if (!clean || Buffer.byteLength(clean) > limits.maxRoleHandbookBytes) throw new Error('角色偏好内容无效。')
    const path = projectId == null ? handbookPath(roleId) : projectPath(roleId, projectId, 'preference')
    const title = projectId == null ? '# 角色工作手册\n\n## 通用偏好\n' : '# 项目工作手册\n\n## 明确偏好\n'
    const current = readHandbookFile(path)
    const values = new Map()
    if (current.startsWith(title)) for (const line of current.slice(title.length).split('\n').filter(Boolean)) {
      const match = /^- \[([a-z0-9][a-z0-9-]{0,47})\] (.*)$/.exec(line)
      if (match) values.set(match[1], match[2])
      else if (line.startsWith('- ')) values.set('general', line.slice(2))
    }
    values.set(topic, clean)
    const next = title + [...values].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => '- [' + key + '] ' + value).join('\n') + '\n'
    if (current === next) return false
    return writeHandbookFile(path, next, roleId, projectId != null)
  }

  function rememberRoleEvidence({ roleId, projectId, topic, evidence, sourceThreadId, sourceTurnId }) {
    if (!validRoleId(roleId) || !validProjectId(projectId) || typeof topic !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,47}$/.test(topic) || typeof evidence !== 'string' || !evidence.isWellFormed() ||
        typeof sourceThreadId !== 'string' || !uuidPattern.test(sourceThreadId) ||
        typeof sourceTurnId !== 'string' || !uuidPattern.test(sourceTurnId) ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(evidence)) throw new Error('角色历史证据无效。')
    const clean = redactSecrets(stripControls(evidence)).replace(/\s+/g, ' ').trim()
    if (!clean || Buffer.byteLength(clean) > 1200) throw new Error('角色历史证据无效。')
    const path = projectPath(roleId, projectId)
    const title = '# 用户确认的历史证据\n\n'
    const current = readHandbookFile(path)
    const lines = current.startsWith(title) ? current.slice(title.length).split('\n').filter(line => parseEvidenceLine(line)) : []
    const source = sourceThreadId.toLowerCase() + ':' + sourceTurnId.toLowerCase()
    const existing = lines.map(parseEvidenceLine).find(item => item.topic === topic && item.evidence === clean)
    if (existing?.sources.includes(source)) return false
    const nextLines = existing
      ? lines.map(line => {
          const item = parseEvidenceLine(line)
          return item.topic === topic && item.evidence === clean
            ? '- [' + topic + '] ' + clean + ' [sources=' + [...item.sources, source].sort().join(',') + ']'
            : line
        })
      : [...lines, '- [' + topic + '] ' + clean + ' [sources=' + source + ']']
    return writeHandbookFile(path, title + nextLines.join('\n') + '\n', roleId, true)
  }

  function pruneRoleEvidence(removedThreadIds, selectedSources = []) {
    const removed = new Set(removedThreadIds.map(id => String(id).toLowerCase()))
    const selected = new Set(selectedSources.map(row => String(row.threadId).toLowerCase() + ':' + String(row.sourceTurnId).toLowerCase()))
    if (!entryStat(handbookDirectory)) return false
    inspectPrivateDirectory(handbookDirectory)
    let changed = false
    for (const roleId of readdirSync(handbookDirectory)) {
      if (!validRoleId(roleId)) continue
      const roleDirectory = join(handbookDirectory, roleId), projects = join(roleDirectory, 'projects')
      if (!entryStat(projects)) continue
      inspectPrivateDirectory(roleDirectory)
      inspectPrivateDirectory(projects)
      for (const name of readdirSync(projects)) {
        if (!/^[0-9a-f]{64}-experience\.md$/.test(name)) continue
        const path = join(projects, name)
        const text = readHandbookFile(path)
        const title = '# 用户确认的历史证据\n\n'
        if (!text.startsWith(title)) continue
        const lines = text.slice(title.length).split('\n').filter(Boolean)
        const next = []
        let fileChanged = false
        for (const line of lines) {
          const item = parseEvidenceLine(line)
          if (!item) { fileChanged = true; continue }
          const sources = item.sources.filter(source => !removed.has(source.slice(0, 36).toLowerCase()) && selected.has(source))
          if (sources.length === item.sources.length) { next.push(line); continue }
          fileChanged = true
          if (sources.length) next.push('- [' + item.topic + '] ' + item.evidence + ' [sources=' + sources.join(',') + ']')
        }
        if (!fileChanged) continue
        writeHandbookFile(path, title + (next.length ? next.join('\n') + '\n' : ''), roleId, true)
        changed = true
      }
    }
    return changed
  }

  function removeRoleHandbook(roleId) {
    if (!validRoleId(roleId)) throw new Error('角色标识无效。')
    if (!entryStat(handbookDirectory)) return false
    inspectPrivateDirectory(handbookDirectory)
    const directory = join(handbookDirectory, roleId)
    if (!entryStat(directory)) return false
    inspectPrivateDirectory(directory)
    rmSync(directory, { recursive: true })
    handbookRevision++
    return true
  }

  function clearRoleHandbooks() {
    if (!entryStat(handbookDirectory)) return false
    inspectPrivateDirectory(handbookDirectory)
    rmSync(handbookDirectory, { recursive: true })
    handbookRevision++
    return true
  }

  return Object.freeze({
    basePath, baselineKey, status, readFile, isPublished, publishedThreadIds, watermark, prepare, pruneSources, reset,
    readRoleHandbook, rememberRolePreference, rememberRoleEvidence, pruneRoleEvidence, removeRoleHandbook, clearRoleHandbooks,
    get handbookRevision() { return handbookRevision },
  })
}
