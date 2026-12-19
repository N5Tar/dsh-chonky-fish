import { DESKTOP } from '../../../core/contracts/spec.js'
import { canAppendNote, issueTitle, publicationError, validIssueSelection } from '../../../core/modules/issues/index.js'
import { matchesIssueSelection } from './algorithms/issue-selection.js'
import { now, reject } from './database.js'
import { issueVisuals } from './issue-visuals.js'
import { responseSource } from './response-source.js'

const fields = new Map([
  ['create', ['title']], ['rename', ['issueId', 'title']], ['delete', ['issueId']],
  ['read', ['issueId']], ['link', ['issueId']], ['unlink', ['issueId']],
  ['preview', ['issueId', 'messageId']], ['visuals', ['issueId', 'noteId']],
  ['publish', ['issueId', 'messageId']], ['remove', ['issueId', 'noteId']],
])
const positiveId = id => Number.isSafeInteger(id) && id > 0

function validate({ input, threadId }) {
  const { action } = input
  const keys = fields.get(action)
  const scoped = ['link', 'unlink', 'publish', 'preview'].includes(action)
  const selected = action === 'publish' && Object.hasOwn(input, 'selection')
  const paged = action === 'read' && Object.hasOwn(input, 'cursor')
  if (!keys || (action !== 'create' && scoped !== !!threadId) ||
      Object.keys(input).length !== 1 + keys.length + Number(selected || paged) ||
      !keys.every(key => Object.hasOwn(input, key)) ||
      (action !== 'create' && !positiveId(input.issueId)) ||
      (keys.includes('noteId') && !positiveId(input.noteId)) ||
      (keys.includes('messageId') && (typeof input.messageId !== 'string' || !input.messageId))) {
    reject('议题请求格式不正确。')
  }
  if (selected && !validIssueSelection(input.selection)) reject('选段已失效或过长，请重新选择。')
  if (keys.includes('title') && !issueTitle(input.title)) {
    reject('请输入有效的议题名称，最多 ' + DESKTOP.work.maxTitleChars + ' 个字符。')
  }
}

// All writes run inside the workspace transaction. The snapshots contain the
// issue index only. Reading content and resolving a send each check the grant.
export function workIssues(db, enabled) {
  function check() {
    if (!enabled()) reject('议题插件未启用，请启用插件或移除议题引用。')
  }
  const summaries = db.prepare(`SELECT id,title,
    (SELECT count(*) FROM issueNote WHERE issueId=issue.id) AS count FROM issue ORDER BY id DESC`)
  const header = db.prepare('SELECT id,title FROM issue WHERE id=?')
  const members = db.prepare('SELECT threadId FROM issueThread WHERE issueId=? ORDER BY rowid')
  const links = db.prepare('SELECT threadId,issueId FROM issueThread ORDER BY rowid')
  const notes = db.prepare(`SELECT id,threadId,messageId,kind,createdAt,visuals IS NOT NULL AS hasVisuals
    FROM issueNote WHERE issueId=? AND id>=? ORDER BY id`)
  const excerpt = db.prepare('SELECT substr(text,?,?) AS text FROM issueNote WHERE issueId=? AND id=?')
  const count = db.prepare('SELECT count(*) AS n FROM issueNote WHERE issueId=?')

  function index() {
    if (!enabled()) return undefined
    const rows = summaries.all()
    const threads = new Map()
    for (const row of rows) {
      row.threadIds = []
      threads.set(row.id, row.threadIds)
    }
    for (const { threadId, issueId } of links.iterate()) {
      threads.get(issueId).push(threadId)
    }
    return rows
  }

  function get(id) {
    const issue = header.get(id)
    if (!issue) reject('议题不存在或已删除，请重新选择。')
    return issue
  }

  function checkReference(id) {
    check()
    get(id)
    if (!count.get(id).n) reject('议题没有共享内容，请移除引用或先发布内容。')
  }

  // SQLite substr counts Unicode code points. A cursor identifies a stable
  // note and offset, never a byte boundary or a position in a mutable list.
  function page(id, cursor, tool = false) {
    let start = 0, offset = 0
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || !/^[1-9]\d{0,15}:\d{1,16}$/.test(cursor)) reject('议题分页位置无效。')
      ;[start, offset] = cursor.split(':').map(Number)
      if (!positiveId(start) || !Number.isSafeInteger(offset)) reject('议题分页位置无效。')
    }
    const rows = notes.all(id, start)
    if (start && rows[0]?.id !== start) reject('共享内容已变化，请重新读取。')
    const result = { notes: [] }
    let remaining = tool ? DESKTOP.work.issues.toolPageChars : DESKTOP.work.maxMessageChars
    for (const note of rows) {
      if (!remaining) {
        result.next = note.id + ':0'
        break
      }
      const { text } = excerpt.get(offset + 1, remaining + 1, id, note.id)
      if (offset && !text) reject('议题分页位置无效。')
      const chars = Array.from(text)
      if (chars.length > remaining) {
        chars.pop()
        result.next = note.id + ':' + (offset + remaining)
      }
      const body = result.next ? chars.join('') : text
      result.notes.push(tool ? { id: note.id, text: body } : { ...note, hasVisuals: !!note.hasVisuals, text: body })
      if (result.next) break
      remaining -= chars.length
      offset = 0
    }
    return result
  }

  function readIssue(id, cursor) {
    check()
    return { ...get(id), ...page(id, cursor, true) }
  }

  function checkAnswer(threadId, { issueId, messageId }) {
    const linkedId = db.prepare('SELECT issueId FROM issueThread WHERE threadId=?').get(threadId)?.issueId
    const completed = db.prepare(`SELECT 1 FROM visibleMessage m JOIN turn t ON t.id=m.turnId
      WHERE m.viewId=? AND m.id=? AND m.role='assistant' AND m.status!='continuation'
        AND t.status='completed'`).get(threadId, messageId)
    const error = publicationError({ linkedId, issueId, completed })
    if (error) reject(error)
  }

  function publish(threadId, { issueId, messageId, selection }) {
    const source = responseSource(db, threadId, messageId).text
    if (!source.trim()) reject('回答内容为空。')
    if (selection && !matchesIssueSelection(source, selection)) reject('选段与原回答不符，请重新选择。')
    const text = selection?.text ?? source
    const kind = selection ? 'selection' : 'answer'
    // A repeated click/receipt retry must not publish the same excerpt twice.
    if (db.prepare(`SELECT 1 FROM issueNote WHERE issueId=? AND threadId=? AND messageId=?
      AND kind=? AND text=?`).get(issueId, threadId, messageId, kind, text)) return
    if (!canAppendNote(count.get(issueId).n)) reject('共享条目数量已达上限，请移除部分条目。')
    const visuals = selection ? null : issueVisuals(db, messageId)
    db.prepare('INSERT INTO issueNote(issueId,threadId,messageId,kind,text,createdAt,visuals) VALUES(?,?,?,?,?,?,?)')
      .run(issueId, threadId, messageId, kind, text, now(), visuals && JSON.stringify(visuals))
  }

  function handle(request) {
    check()
    validate(request)
    const { threadId, input } = request
    const { action } = input
    let id = input.issueId
    if (threadId && !db.prepare('SELECT 1 FROM thread WHERE id=?').get(threadId)) reject('会话不存在，请重新选择。')
    if (action === 'create') {
      if (db.prepare('SELECT count(*) AS n FROM issue').get().n >= DESKTOP.work.issues.maxIssues) reject('议题数量已达上限。')
      id = db.prepare('INSERT INTO issue(title,createdAt) VALUES(?,?)').run(issueTitle(input.title), now()).lastInsertRowid
    } else get(id)
    if (action === 'delete') {
      db.prepare('DELETE FROM issue WHERE id=?').run(id)
      return {}
    }
    if (action === 'rename') db.prepare('UPDATE issue SET title=? WHERE id=?').run(issueTitle(input.title), id)
    if (action === 'link' || (action === 'create' && threadId)) {
      db.prepare(`INSERT INTO issueThread(threadId,issueId) VALUES(?,?)
        ON CONFLICT(threadId) DO UPDATE SET issueId=excluded.issueId`).run(threadId, id)
    }
    if (action === 'unlink' && !db.prepare('DELETE FROM issueThread WHERE threadId=? AND issueId=?').run(threadId, id).changes) {
      reject('议题关联已变化，请刷新。')
    }
    if (action === 'preview' || action === 'publish') {
      checkAnswer(threadId, input)
      if (action === 'preview') return { data: { visuals: issueVisuals(db, input.messageId) } }
      publish(threadId, input)
    }
    // A single answer fits the timeline budget. Fetch its pages separately
    // so a collection of dashboards cannot overflow the native bridge.
    if (action === 'visuals') {
      const note = db.prepare('SELECT visuals FROM issueNote WHERE issueId=? AND id=?').get(id, input.noteId)
      if (!note) reject('共享内容已移除。')
      return { data: { visuals: JSON.parse(note.visuals) } }
    }
    if (action === 'remove' && !db.prepare('DELETE FROM issueNote WHERE issueId=? AND id=?').run(id, input.noteId).changes) {
      reject('共享内容已移除。')
    }
    const data = { ...get(id), threadIds: members.all(id).map(row => row.threadId) }
    if (action === 'read') Object.assign(data, page(id, input.cursor))
    data.count = count.get(id).n
    return { data }
  }

  return { checkReference, readIssue, index, handle }
}
