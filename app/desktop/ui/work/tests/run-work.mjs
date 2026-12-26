import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import { homePageHtml } from '../../../home-page.js'
import { workWindow } from '../../../work/manifest.js'
import { monitorView, formatDuration } from '../algorithms/monitor.js'
import { projectIdentity, sidebarSections, sidebarTime } from '../algorithms/sidebar.js'
import { buildWorkPage } from '../build.mjs'
import { createWorkspace } from '../workspace.js'
import { localImagePath } from '../../../work/algorithms/image-path.js'
import { viewedImages } from '../algorithms/viewed-images.js'
import { activityRows, liveStepLabel, workingTime } from '../algorithms/activity.js'
import { resolveTimelineMinimapCurrentIndex, isTimelineMinimapTurnVisible,
  resolveTimelineMinimapIndexFromPointer, resolveTimelineMinimapHitStrip } from '../algorithms/timeline-minimap.ts'
import { isWebTab, nextTerminalNumber, tabRange, moveTabs, groupSorting, afterClosing, scrollStep, wheelDistance } from '../algorithms/inspector-tabs.js'
import { inspectorFocusWidth, resolveWorkZone, stepInspectorSpring } from '../algorithms/inspector.js'
import { extractIssueHeadings, summarizeIssueNote } from '../algorithms/issue-digest.js'
import { foldTurns } from '../algorithms/turn-fold.js'

test('读取图片按组去重，失败不展示，运行中不加载，摘要仅兼容读取步骤', () => {
  const read = { kind: 'read', status: 'completed' }
  assert.equal(localImagePath('file:///work/a%20b.avif'), '/work/a b.avif')
  assert.equal(localImagePath('file://server/share/x.png'), undefined)
  assert.equal(localImagePath('file:///work/x%0a.png'), undefined)
  assert.equal(localImagePath('file:///work/a%2Fb.png'), undefined)
  assert.equal(localImagePath('https://assets.example.org/image.svg'), undefined)
  const first = { ...read, viewedImagePath: '/tmp/中文  1%23#?.PNG' }
  const images = viewedImages([
    { ...first, status: 'running' }, { ...read, summary: 'assets/logo.jpg' }, first,
    { ...first, status: 'running' }, { ...read, summary: '/work/assets/logo.jpg' },
    { ...read, summary: 'pending.webp', status: 'running' }, { ...read, summary: 'failed.png', status: 'failed' },
    { ...read, summary: 'https://example.com/a.png' }, { ...read, summary: 'data:image/png;base64,x.png' },
    { ...read, summary: 'foo\\nbar.png' }, { ...read, kind: 'command', summary: 'cat hidden.png' },
    { ...read, kind: 'tool', summary: '/tmp/never.png' }, { ...read, summary: 'note.md' },
  ], '/work')
  assert.deepEqual(images.map(i => [i.path, i.pending, i.viewed]), [
    [first.viewedImagePath, false, true], ['/work/assets/logo.jpg', false, false], ['/work/pending.webp', true, false],
  ])
  assert.equal(decodeURIComponent(new URL(images[0].href).pathname), first.viewedImagePath)
  assert.deepEqual(liveStepLabel(first), { action: '已读取', subject: first.viewedImagePath })
})

const project = { id: 'p', name: '项目', path: '/project' }
const thread = (id, provider = 'codex') => ({ id, projectId: 'p', provider, title: id, draft: '', messages: [] })
const fixture = (state = { projects: [project], threads: [thread('a'), thread('b', 'agy')] }, initialSelection) => {
  const sent = []
  const model = createWorkspace({ post: command => sent.push(command), prefix: 'page', changed() {}, initialSelection, maxDraftChars: DESKTOP.work.maxDraftChars })
  const reply = (command, fields) => model.receive({ requestId: command.requestId, ok: true, state: structuredClone(state), ...fields })
  model.action('snapshot')
  reply(sent.shift())
  return { model, sent, reply, state }
}

test('主页仅在工作台已加载时展示双入口，切换页面的消息不携带数据', () => {
  const catalog = { active: [], plugins: [{ ...workWindow, views: [], enabled: true, pendingRestart: true }] }
  const render = () => homePageHtml({ hostMode: { catalog } })
  assert.doesNotMatch(render(), /id="open-work"|openWork\.postMessage/)
  catalog.active.push(workWindow.id)
  const html = render()
  assert.match(html, /宠物陪伴/)
  assert.match(html, /工作台/)
  assert.match(html, /id="open-work" disabled/)
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const button = { disabled: true, addEventListener(type, fn) { this[type] = fn } }
  const document = { getElementById: () => button }
  vm.runInNewContext(script, { document, window: {} })
  assert.equal(button.disabled, true)
  const calls = []
  vm.runInNewContext(script, { document, window: { webkit: { messageHandlers: { openWork: { postMessage(body) { calls.push({ ...body }) } } } } } })
  assert.equal(button.disabled, false)
  button.click()
  assert.deepEqual(calls, [{}])
})

test('侧栏支持跨类型选区拖动，关闭后优先激活右邻，终端不参与网页自动化', () => {
  const a = { tree:true }, b = { path:'/file' }, c = { terminal:true }, d = { url:'' }, e = { url:'https://example.org' }
  const tabs = [a,b,c,d,e]
  assert.deepEqual(tabs.filter(isWebTab), [d,e])
  assert.equal(nextTerminalNumber([{terminal:true,number:3},{terminal:true,number:1}]), 2)
  const group = tabRange(tabs,c,b)
  assert.deepEqual(group,[b,c])
  assert.deepEqual(tabRange(tabs, c, {}), [])
  assert.deepEqual(moveTabs(tabs,group,d), [a,d,b,c,e])
  assert.deepEqual(moveTabs(tabs,group,a), [b,c,a,d,e])
  assert.equal(moveTabs(tabs,group,b),tabs)
  assert.deepEqual(afterClosing(tabs,c,group), {tabs:[a,d,e],active:d})
  assert.equal(afterClosing(tabs,e,[d,e]).active,c)
  assert.equal(afterClosing(tabs,a,[d,e]).active,a)
  const sort = groupSorting(0,2,() => null)
  const rects = [{ left:0, right:32 }, { left:36, right:76 }]
  assert.equal(sort({ activeIndex:0, index:2, overIndex:2, rects }).x, -80)
  assert.equal(wheelDistance({deltaX:0, deltaY:2, deltaMode:1}, 190),32)
  assert.equal(wheelDistance({deltaX:100, deltaY:1}, 190),0)
  assert.equal(scrollStep(320,-1),-240)
})

test('工作页使用本机资源和严格 CSP，审阅与发送仅经专有桥接', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'chonky-work-ui-')))
  try {
    const path = join(dir, 'work.html')
    buildWorkPage(path)
    const html = readFileSync(path, 'utf8')
    const notices = readFileSync(join(dir, DESKTOP.files.workNotices), 'utf8')
    for (const name of ['T3 Tools Inc.', '@pierre/words@', '@pierre/highlights@', '@pierre/trees@', 'lucide-react@', '@dnd-kit/core@', 'react-dom@', 'pele@', 'katex@']) {
      assert.ok(notices.includes(name), 'missing license for ' + name)
    }
    const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
    for (const key of ['default-src', 'connect-src', 'base-uri', 'form-action', 'object-src']) assert.ok(policy.includes(key + " 'none'"))
    assert.equal(policy.split('; ').find(rule => rule.startsWith('frame-src ')), 'frame-src ' + DESKTOP.work.visualScheme + ':')
    for (const tag of ['script', 'style']) {
      const block = html.slice(html.indexOf('<' + tag + '>') + tag.length + 2, html.lastIndexOf('</' + tag + '>'))
      const hash = createHash('sha256').update(block).digest('base64')
      const wasm = tag === 'script' ? "'wasm-unsafe-eval' " : ''
      assert.ok(policy.includes(tag + "-src " + wasm + "'sha256-" + hash + "';"))
      if (tag === 'script') new vm.Script(block)
    }
    assert.ok(html.includes(`maxlength="${DESKTOP.work.maxDraftChars}"`))
    assert.match(html, /使用本机 CLI 登录状态/)
    assert.doesNotMatch(html, /暂时不能发送或执行|执行器尚未通过|隔离登录|写入需确认|npm run|navigator\.clipboard\??\.read/)
    for (const id of ['send', 'cancel', 'notice', 'approvals', 'review', 'refreshModels', 'agyPermission']) assert.ok(html.includes('id="' + id + '"'), id)
    for (const layout of ['inline', 'split', 'full']) assert.ok(html.includes('data-layout="' + layout + '"'))
    assert.match(html, /window\.flushWorkDrafts/)
    assert.match(html, /本机 CLI · 默认全权限/)
    assert.match(policy, /; script-src 'wasm-unsafe-eval' 'sha256-[\w+/=]+';/)
    assert.ok(policy.includes("img-src data: " + DESKTOP.work.imageScheme + ": " + DESKTOP.appearance.scheme + ":;"))
    assert.doesNotMatch(html, /unsafe-inline|'unsafe-eval'|<script src=|<link |localStorage|desktopPlugins|__CHONKYFISH_STATE__/)
    // React DOM and Pele contain their own DOM/network helpers. Check our sources
    // separately and enforce isolation of the whole bundle through the CSP above.
    const root = new URL('../', import.meta.url)
    for (const source of readdirSync(root, { recursive: true })) {
      if (!/\.(?:js|jsx|ts)$/.test(source) || source.startsWith('tests/')) continue
      assert.doesNotMatch(readFileSync(new URL(source, root), 'utf8'),
        /innerHTML|dangerouslySetInnerHTML|insertAdjacentHTML|\bfetch\(|clipboard\??\.read/, source)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const providers = { codex: { available: true }, agy: { available: true } }
const secondProject = { id: 'q', name: '新项目', path: '/another' }
function savedDraft(command) {
  return { ...thread(command.threadId, command.provider), projectId: command.projectId, model: command.model || '',
    effort: command.effort || '', isDraft: true, status: 'idle', draft: command.draft }
}

test('项目缩写稳定，运行时长与最近活动时间分开显示', () => {
  for (const [name, label] of [['chonkyFish', 'CH'], ['corint-cognition', 'CC'], ['OpenMetadata', 'OA'], ['A2UI', 'A2'], ['大肥鱼', '大']]) {
    assert.equal(projectIdentity(name).text, label)
  }
  assert.deepEqual(projectIdentity(' Ａ２ｕｉ '), projectIdentity('a2ui'))
  const time = '2026-12-14T00:00:00Z'
  const elapsed = (seconds, running) => sidebarTime(time, running, Date.parse(time) + seconds * 1000)
  assert.equal(elapsed(59, true), '59 秒')
  assert.equal(elapsed(59, false), '刚刚')
  assert.equal(elapsed(60, true), '1 分钟')
  assert.equal(elapsed(3660, true), '1 小时 1 分')
  assert.equal(elapsed(86400, false), '1 天')
  assert.equal(sidebarTime(null, true, Date.parse(time)), '')
})

test('跨项目会话列表按待处理、运行中、最近会话、已收尾排序，支持项目范围和组合搜索', () => {
  const early = '2026-12-14T01:00:00Z', late = '2026-12-14T02:00:00Z'
  const draft = { ...thread('d'), isDraft: true }
  const view = { drafts: [draft], state: { projects: [project, secondProject], deviceName: 'My Mac', threads: [
    draft, { ...thread('done'), status: 'completed', title: '整理 CLI 报告', branch: 'fix/sidebar' },
    { ...thread('ask'), projectId: 'q', status: 'waiting' },
    { ...thread('unread'), status: 'completed', unread: 1 },
    { ...thread('fail'), status: 'failed' },
    { ...thread('r1'), status: 'running', startedAt: early, updatedAt: late },
    { ...thread('r2'), status: 'starting', startedAt: late, updatedAt: early },
    { ...thread('s1'), status: 'completed', settledAt: early, updatedAt: late },
    { ...thread('s2'), status: 'completed', settledAt: late, updatedAt: early },
  ] } }
  const ids = list => list.map(row => row.item.id)
  const all = sidebarSections(view, new Set(), '')
  assert.deepEqual(Object.keys(all), ['drafts', 'attention', 'running', 'active', 'settled'])
  assert.deepEqual(ids(all.drafts), ['d'])
  assert.deepEqual(ids(all.attention), ['ask', 'unread', 'fail'])
  assert.deepEqual(ids(all.running), ['r2', 'r1'])
  assert.deepEqual(ids(all.active), ['done'])
  assert.deepEqual(ids(all.settled), ['s2', 's1'])
  const search = scope => sidebarSections(view, new Set(scope), '"ＣＬＩ 报告" SIDEBAR mac').active
  assert.deepEqual(ids(search(['p'])), ['done'])
  assert.deepEqual(ids(search(['q'])), [])
})

test('收尾和恢复以点击的会话为准，保留当前选择及输入，拒绝草稿和执行中的会话', () => {
  const b = { ...thread('b'), projectId: 'q', status: 'completed' }
  const blocked = ['running', 'waiting'].map(status => ({ ...thread(status), status }))
  const { model, sent, reply, state } = fixture({ supportsSettlement: true, projects: [project, secondProject],
    threads: [thread('a'), b, { ...thread('d'), isDraft: true }, ...blocked] })
  for (const threadId of ['missing', 'd', ...blocked.map(row => row.id)]) model.action('setSettled', { threadId, settled: true })
  model.action('setSettled', { threadId: 'b', settled: 'true' })
  assert.deepEqual(sent, [])
  model.editDraft('继续写当前问题')
  model.action('setSettled', { threadId: 'b', settled: true })
  const save = sent.shift()
  assert.equal(save.type, 'saveDraft')
  state.threads[0].draft = save.draft
  reply(save)
  const settle = sent.shift()
  assert.deepEqual(settle, { type: 'setSettled', threadId: 'b', settled: true, requestId: 'page-3' })
  b.settledAt = '2026-12-14T01:00:00Z'
  reply(settle)
  assert.equal(model.view().thread.id, 'a')
  assert.equal(model.view().draft, '继续写当前问题')
  assert.equal(sidebarSections(model.view(), new Set(), '').settled[0].item.id, 'b')
  model.action('setSettled', { threadId: 'b', settled: false })
  const restore = sent.shift()
  assert.equal(restore.settled, false)
  b.settledAt = null
  reply(restore)
  assert.deepEqual(sidebarSections(model.view(), new Set(), '').settled, [])
  assert.deepEqual(sent, [])
})

test('保存后续草稿失败时取消同会话的收尾，保留输入和失败提示', () => {
  const { model, sent, reply } = fixture({ supportsSettlement: true, projects: [project],
    threads: [{ ...thread('a'), status: 'completed' }] })
  model.editDraft('保留尚未保存的问题')
  model.action('setSettled', { threadId: 'a', settled: true })
  const save = sent.shift()
  assert.equal(save.type, 'saveDraft')
  reply(save, { ok: false, error: '保存失败' })
  assert.deepEqual(sent, [])
  assert.equal(model.view().draft, '保留尚未保存的问题')
  assert.equal(model.view().saveError, '保存失败')
  assert.match(model.view().error, /已取消操作/)
})

test('首次快照恢复上次浏览的草稿，切换后重连不回退，也不重发命令', () => {
  const draft = { ...thread('d'), projectId: 'q', isDraft: true, draft: '稍后再写' }
  const state = { projects: [project, secondProject], threads: [thread('a'), draft], providers }
  const { model, sent, reply } = fixture(state, { projectId: 'q', threadId: 'd' })
  assert.equal(model.view().thread.id, 'd')
  assert.equal(model.view().draft, draft.draft)
  assert.equal(model.view().drafts[0].title, draft.draft)
  model.select('p', 'a')
  model.receive({ type: 'disconnected' })
  model.action('snapshot')
  const snapshot = sent.shift()
  assert.equal(snapshot.type, 'snapshot')
  reply(snapshot)
  assert.equal(model.view().thread.id, 'a')
  assert.deepEqual(sent, [])
})

test('可恢复空白输入页，缓存指向已删除或其他项目的会话时回退到可用记录', () => {
  const state = { projects: [project, secondProject], threads: [thread('a'), { ...thread('b'), projectId: 'q' }], providers }
  const { model, sent } = fixture(state, { projectId: 'q', threadId: null })
  assert.equal(model.view().project.id, 'q')
  assert.equal(model.view().thread.isDraft, true)
  assert.equal(model.view().persisted, false)
  assert.deepEqual(sent, [])
  for (const threadId of ['missing', 'a']) {
    assert.equal(fixture(state, { projectId: 'q', threadId }).model.view().thread.id, 'b')
  }
  assert.equal(fixture(state, { projectId: 'missing', threadId: 'b' }).model.view().thread.id, 'a')
})

test('AGY 权限选择和输入一起保存，保存完成后再发送', () => {
  const item = { ...thread('a', 'agy'), status: 'idle', agyPermission: 'full' }
  const { model, sent, reply } = fixture({ projects: [project], threads: [item], providers })
  model.action('setAgyPermission', 'ask')
  model.editDraft('hello')
  assert.equal(model.view().thread.agyPermission, 'ask')
  model.action('startTurn')
  const save = sent.shift()
  assert.equal(save.agyPermission, 'ask')
  assert.equal(sent.length, 0)
  Object.assign(item, { draft: save.draft, agyPermission: 'ask' })
  reply(save)
  assert.equal(sent.shift().type, 'startTurn')
})

test('添加项目即进入空白输入，可切换执行器，反复新建不写入空会话', () => {
  const { model, sent, state, reply } = fixture({ projects: [], threads: [], providers })
  model.action('openProject', '/project')
  model.action('chooseProject')
  const choose = sent.shift()
  assert.deepEqual(choose, { type: 'chooseProject', requestId: 'page-2' })
  state.projects.push(project)
  reply(choose, { projectId: project.id })
  const id = model.view().thread.id
  assert.equal(model.view().thread.isDraft, true)
  assert.equal(model.view().persisted, false)
  model.action('setModel', { provider: 'arbitrary', model: '' })
  model.action('execute')
  assert.equal(model.view().thread.provider, 'codex')
  model.action('setModel', { provider: 'agy', model: '' })
  model.action('newSession')
  assert.equal(model.view().thread.id, id)
  assert.equal(model.view().thread.provider, 'agy')
  assert.equal(sent.length, 0)
  model.editDraft('整理报告\n范围待定')
  model.action('newSession', project.id)
  const save = sent.shift()
  assert.deepEqual(save, { type: 'saveSessionDraft', requestId: 'page-3', threadId: id,
    projectId: project.id, provider: 'agy', draft: '整理报告\n范围待定' })
  const next = model.view().thread.id
  assert.notEqual(next, id)
  assert.equal(model.view().thread.provider, 'agy')
  assert.deepEqual(model.view().drafts, [{ id, projectId: 'p', title: '整理报告' }])
  state.threads.unshift(savedDraft(save))
  reply(save)
  assert.equal(model.view().thread.id, next)
  model.select('p', id)
  assert.equal(model.view().draft, save.draft)
  model.editDraft('补充细节')
  assert.equal(model.view().drafts[0].title, '整理报告')
  model.action('newSession')
  assert.equal(model.view().thread.id, next)
  assert.equal(model.view().drafts[0].title, '补充细节')
  const update = sent.shift()
  state.threads[0].draft = update.draft
  reply(update)
  const restored = fixture(state).model.view()
  assert.equal(restored.thread.id, id)
  assert.equal(restored.draft, update.draft)
  assert.equal(restored.thread.provider, 'agy')
})

test('从标题切换项目移动当前草稿，从侧栏重选已有项目恢复最近正式会话', () => {
  const { model, sent, state, reply } = fixture({ projects: [project, secondProject], threads: [thread('a')], providers })
  model.action('newSession')
  model.action('setModel', { provider: 'agy', model: '' })
  const original = model.view().thread.id
  model.action('moveSessionDraft', 'q')
  assert.equal(model.view().thread.id, original)
  assert.equal(model.view().project.id, 'q')
  assert.equal(model.view().thread.provider, 'agy')
  assert.equal(sent.length, 0)
  model.editDraft('换个项目')
  model.action('moveSessionDraft', 'p')
  const save = sent.shift()
  assert.equal(save.projectId, 'q')
  state.threads.unshift(savedDraft(save))
  reply(save)
  const move = sent.shift()
  assert.deepEqual(move, { type: 'moveSessionDraft', requestId: 'page-3', threadId: save.threadId,
    projectId: 'q', targetProjectId: 'p' })
  state.threads[0].projectId = 'p'
  reply(move)
  assert.equal(model.view().thread.id, save.threadId)
  assert.equal(model.view().project.id, 'p')
  assert.equal(model.view().draft, '换个项目')
  model.action('chooseProject')
  reply(sent.shift(), { projectId: 'p' })
  assert.equal(model.view().thread.id, 'a')
  assert.equal(model.view().drafts[0].projectId, 'p')
  model.action('setModel', { provider: 'agy', model: '' })
  assert.equal(model.view().thread.provider, 'agy')
  assert.equal(sent.length, 0)
  model.save()
  const change = sent.shift()
  assert.equal(change.threadId, 'a')
  assert.equal(change.provider, 'agy')
  assert.equal(change.model, '')
  assert.equal(change.type, 'saveDraft')
})

test('可用的本机执行器无需额外准备，切换到未启用的执行器时只允许保存草稿', () => {
  const { model, sent, state, reply } = fixture({ projects: [project], threads: [],
    providers: { agy: { available: true }, codex: { available: false } } })
  assert.equal(model.view().thread.provider, 'agy')
  model.editDraft('写周报')
  assert.equal(model.view().canSend, true)
  model.action('setModel', { provider: 'codex', model: '' })
  assert.equal(model.view().canSend, false)
  model.action('startTurn')
  assert.equal(sent.length, 0)
  model.action('setModel', { provider: 'agy', model: '' })
  assert.equal(model.view().canSend, true)
  model.action('startTurn')
  const save = sent.shift()
  assert.equal(save.type, 'saveSessionDraft')
  assert.equal(save.provider, 'agy')
  assert.equal(save.draft, '写周报')
  state.threads.push(savedDraft(save))
  reply(save)
  assert.deepEqual(sent.map(item => item.type), ['startTurn'])
  assert.equal(sent[0].threadId, save.threadId)
})

test('模型和 CLI 一起保存，切换分组不能串用同名 ID，迟到回执不能覆盖刚选的模型', () => {
  const { model, sent, state, reply } = fixture({ projects: [project], threads: [], providers: {
    codex: { available: true, modelsStatus: 'ready', models: [{ id: 'pro' }] },
    agy: { available: true, modelsStatus: 'ready', models: [{ id: 'pro' }, { id: 'fast' }] },
  } })
  model.action('setModel', { provider: 'codex', model: 'fast' })
  assert.equal(model.view().thread.model, 'fast')
  model.action('setModel', { provider: 'codex', model: 'pro' })
  assert.equal(sent.length, 0)
  model.editDraft('处理文档')
  model.save()
  const first = sent.shift()
  assert.equal(first.model, 'pro')
  model.action('setModel', { provider: 'agy', model: 'pro' })
  model.editDraft('处理文档，补充摘要')
  model.action('startTurn')
  state.threads = [savedDraft(first)]
  reply(first)
  const second = sent.shift()
  assert.equal(second.provider, 'agy')
  assert.equal(second.model, 'pro')
  assert.equal(second.draft, '处理文档，补充摘要')
  state.threads = [{ ...savedDraft(second), model: 'fast' }]
  reply(second)
  assert.equal(sent.length, 0)
  assert.equal(model.view().thread.model, 'pro')
  assert(model.view().saveError)
  model.save()
  const retry = sent.shift()
  state.threads = [savedDraft(retry)]
  reply(retry)
  const reopened = fixture(state)
  assert.equal(reopened.model.view().thread.provider, 'agy')
  assert.equal(reopened.model.view().thread.model, 'pro')
  assert.equal(reopened.model.view().draft, second.draft)
})

test('快速调整强度时保留最新选择，旧回执不能覆盖或提前发送，重开后恢复原档位', () => {
  const entry = { id: 'pro', efforts: ['low', 'medium', 'high'] }
  const { model, sent, state, reply } = fixture({ projects: [project], threads: [], providers: {
    codex: { available: true, modelsStatus: 'ready', models: [entry, { ...entry, id: 'other' }] },
  } })
  const pick = (effort, id = 'pro') => model.action('setModel', { provider: 'codex', model: id, effort })
  pick('low')
  model.editDraft('起草')
  model.save()
  const first = sent.shift()
  assert.equal(first.effort, 'low')
  pick('medium')
  pick('unsupported')
  assert.equal(model.view().thread.effort, 'unsupported')
  pick('high')
  model.action('startTurn')
  state.threads = [savedDraft(first)]
  reply(first)
  const second = sent.shift()
  assert.equal(second.effort, 'high')
  assert.equal(model.view().thread.effort, 'high')
  assert.equal(sent.length, 0)
  reply(second)
  assert.equal(sent.length, 0)
  assert(model.view().saveError)
  model.save()
  const retry = sent.shift()
  Object.assign(state.threads[0], { effort: retry.effort })
  reply(retry)
  assert.equal(fixture(state).model.view().thread.effort, 'high')
  pick('high', 'other')
  model.save()
  const change = sent.shift()
  assert.equal(change.model, 'other')
  assert.equal(change.effort, 'high')
  Object.assign(state.threads[0], { model: change.model, effort: change.effort })
  reply(change)
  model.action('newSession')
  assert.equal(model.view().thread.effort, 'high')
  assert.equal(model.view().thread.model, 'other')
})

test('缓存里缺少所选档位时依然可发送，手动切换才改变强度', () => {
  const row = { ...thread('a'), status: 'completed', model: 'pro', effort: 'high', draft: '继续' }
  const { model, sent, state, reply } = fixture({ projects: [project], threads: [row], providers: {
    codex: { available: true, modelsStatus: 'ready', models: [{ id: 'pro', efforts: ['medium'] }] },
  } })
  assert.equal(model.view().canSend, true)
  assert.equal(model.view().thread.effort, 'high')
  model.action('setModel', { provider: 'codex', model: 'pro', effort: 'medium' })
  model.action('startTurn')
  const save = sent.shift()
  assert.equal(save.effort, 'medium')
  assert.equal(save.draft, '继续')
  state.threads[0].effort = save.effort
  reply(save)
  assert.equal(sent.shift().type, 'startTurn')
})

test('可重选现有会话的模型，刷新发现模型下线时保留文字并禁止静默替换', () => {
  const row = { ...thread('a'), status: 'completed', model: 'old' }
  const { model, sent, state, reply } = fixture({ projects: [project], threads: [row], providers: {
    codex: { available: true, modelsStatus: 'idle' }, agy: { available: true, models: [{ id: 'fast' }] },
  } })
  model.editDraft('继续写')
  model.action('refreshModels')
  model.action('refreshModels')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].type, 'refreshModels')
  assert.equal(model.view().busy, false)
  state.providers.codex = { available: true, modelsStatus: 'ready', models: [{ id: 'new' }] }
  reply(sent.shift())
  assert.equal(model.view().canSend, true)
  assert.equal(model.view().thread.model, 'old')
  model.action('setModel', { provider: 'agy', model: 'fast' })
  assert.equal(model.view().thread.provider, 'agy')
  assert.equal(sent.length, 0)
  model.action('setModel', { provider: 'codex', model: 'new' })
  assert.equal(model.view().draft, '继续写')
  model.action('startTurn')
  const save = sent.shift()
  assert.equal(save.type, 'saveDraft')
  assert.equal(save.model, 'new')
  Object.assign(row, { draft: save.draft, model: save.model })
  reply(save)
  assert.equal(sent.shift().type, 'startTurn')
})

test('首发取消保留原稿，重试沿用 ID，受理期间写下的后续草稿独立保存', () => {
  const { model, sent, state, reply } = fixture({ projects: [project], threads: [], providers })
  model.editDraft('第一条')
  model.action('startTurn')
  model.action('startTurn')
  const save = sent.shift()
  assert.equal(save.type, 'saveSessionDraft')
  assert.equal(sent.length, 0)
  state.threads.push(savedDraft(save))
  reply(save)
  const cancelled = sent.shift()
  assert.equal(cancelled.type, 'startTurn')
  reply(cancelled, { ok: false, cancelled: true })
  assert.equal(model.view().draft, '第一条')
  assert.equal(model.view().thread.isDraft, true)
  model.action('startTurn')
  const retry = sent.shift()
  assert.equal(retry.threadId, save.threadId)
  assert.notEqual(retry.inputId, cancelled.inputId)
  model.editDraft('下一条')
  model.save()
  Object.assign(state.threads[0], { isDraft: false, draft: '', status: 'running', turnId: 'accepted' })
  reply(retry)
  assert.equal(model.view().thread.isDraft, false)
  assert.deepEqual(model.view().drafts, [])
  const next = sent.shift()
  assert.deepEqual(next, { requestId: 'page-5', type: 'saveDraft', threadId: save.threadId, draft: '下一条' })
  state.threads[0].draft = next.draft
  reply(next)
  assert.equal(model.view().draft, '下一条')
  model.action('setModel', { provider: 'agy', model: '' })
  model.action('moveSessionDraft', 'q')
  assert.equal(model.view().thread.provider, 'agy')
  assert.equal(sent.length, 0)
  model.save()
  const change = sent.shift()
  assert.equal(change.provider, 'agy')
  Object.assign(state.threads[0], { provider: 'agy', model: '' })
  reply(change)
})

test('切换线程、连续修改、延迟或重复回执时保留本地新草稿与当前选中项', async () => {
  const { model, sent, state, reply } = fixture()
  model.editDraft('第一版')
  model.save()
  const first = sent.shift()
  model.editDraft('第二版')
  model.select('p', 'b')
  model.editDraft('另一条')
  model.select('p', 'a')
  assert.equal(model.view().draft, '第二版')
  const closing = model.flush()
  const other = sent.shift()
  assert.equal(other.threadId, 'b')
  state.threads[1].draft = other.draft
  reply(other, { threadId: 'b' })
  state.threads[0].draft = '第一版'
  reply(first, { threadId: 'a' })
  assert.equal(model.view().draft, '第二版')
  const second = sent.shift()
  assert.equal(second.threadId, 'a')
  assert.equal(second.draft, '第二版')
  model.editDraft('第三版')
  reply(first, { state: { projects: [], threads: [] } })
  state.threads[0].draft = '第二版'
  reply(second)
  assert.equal(model.view().thread.id, 'a')
  assert.equal(model.view().draft, '第三版')
  const last = sent.shift()
  assert.deepEqual(last, { requestId: 'page-5', type: 'saveDraft', threadId: 'a', draft: '第三版' })
  state.threads[0].draft = last.draft
  reply(last)
  assert.equal(await closing, true)
  assert.equal(model.view().dirty, false)
  model.select('p', 'b')
  assert.equal(model.view().draft, '另一条')
})

test('保存未获确认时仍保留草稿，退出前可重试，失效目录只允许现有线程', async () => {
  const { model, sent, state, reply } = fixture({ projects: [{ ...project, unavailable: true }], threads: [thread('a')] })
  model.action('newSession')
  assert.equal(model.view().thread.id, 'a')
  assert.equal(sent.length, 0)
  model.editDraft('保留我')
  const failed = model.flush()
  reply(sent.shift(), { ok: false, error: '写入失败' })
  assert.equal(await failed, false)
  assert.equal(model.view().saveError, '写入失败')
  const unconfirmed = model.flush()
  reply(sent.shift())
  assert.equal(await unconfirmed, false)
  assert.equal(model.view().draft, '保留我')
  const saved = model.flush()
  state.threads[0].draft = '保留我'
  reply(sent.shift())
  assert.equal(await saved, true)
  assert.equal(model.view().saveError, '')
})

test('新增回执不抢走当前选择，取消删除不移除线程', () => {
  const { model, sent, state, reply } = fixture()
  model.action('chooseProject')
  model.select('p', 'b')
  state.projects.push(secondProject)
  reply(sent.shift(), { projectId: secondProject.id })
  assert.equal(model.view().thread.id, 'b')
  model.action('deleteThread')
  const remove = sent.shift()
  assert.equal(remove.threadId, 'b')
  reply(remove, { ok: false, cancelled: true, error: '已取消选择' })
  assert.equal(model.view().thread.id, 'b')
  assert.equal(model.view().error, '')
  model.select('p')
  model.action('removeProject')
  assert.deepEqual(sent.shift(), { type: 'removeProject', requestId: 'page-4', projectId: 'p' })
})

function execution() {
  const current = { ...thread('a'), status: 'idle' }
  const other = { ...thread('b', 'agy'), status: 'idle' }
  const context = fixture({
    projects: [project], threads: [current, other], revision: 1,
    providers: { codex: { available: true }, agy: { available: false, reason: '执行器未启用' } },
    noticeEnabled: true, noticeLevel: 'off',
  })
  const push = fields => {
    Object.assign(current, fields)
    context.state.revision++
    context.model.receive({ type: 'update', state: structuredClone(context.state) })
  }
  return { ...context, current, other, push }
}

test('同目录发送独立受理，旧回执不能覆盖新状态，新会话继承未加载到的模型', () => {
  const { model, state, sent, reply } = execution()
  state.providers.agy.available = true
  Object.assign(state.threads[0], { draft: '一', model: 'saved' })
  Object.assign(state.threads[1], { draft: '二' })
  model.receive({ type: 'update', state: structuredClone(state) })
  model.action('startTurn')
  const a = sent.shift()
  model.action('newSession')
  assert.equal(model.view().thread.model, 'saved')
  model.select('p', 'b')
  assert(model.view().canSend)
  model.action('startTurn')
  const b = sent.shift()
  assert.equal(a.threadId, 'a')
  assert.equal(b.threadId, 'b')
  const earlier = structuredClone(state)
  earlier.revision = 2
  state.revision = 3
  for (const row of state.threads) Object.assign(row, { status: 'running', draft: '', turnId: row.id + '-turn' })
  reply(b)
  reply(a, { state: earlier })
  assert.equal(model.view().thread.id, 'b')
  assert.equal(model.view().thread.status, 'running')
  assert.equal(model.view().draft, '')
})

test('发送使用固定的已存草稿与唯一输入标识，推送不能清空下一条草稿或重复启动', async () => {
  const { model, current, reply, sent, push } = execution()
  model.editDraft('第一版')
  model.save()
  const first = sent.shift()
  model.editDraft('最终稿')
  model.action('startTurn')
  model.action('startTurn')
  model.editDraft('下一条')
  model.select('p', 'b')
  current.draft = first.draft
  reply(first)
  const final = sent.shift()
  assert.equal(final.draft, '最终稿')
  current.draft = final.draft
  reply(final)
  const start = sent.shift()
  assert.match(start.inputId, /^[a-f0-9]{8}-[a-f0-9-]{27}$/)
  assert.deepEqual(start, { requestId: 'page-4', type: 'startTurn', inputId: start.inputId, threadId: 'a', draft: '最终稿' })
  assert.equal(model.view().thread.id, 'b')
  const closing = model.flush()
  push({ draft: '', turnId: 'turn-1', status: 'running' })
  model.select('p', 'a')
  assert.equal(model.view().draft, '下一条')
  model.action('startTurn')
  assert.equal(sent.length, 0)
  reply(start)
  const next = sent.shift()
  assert.equal(next.draft, '下一条')
  current.draft = next.draft
  reply(next)
  assert.equal(await closing, true)
  assert.equal(model.view().draft, '下一条')
  assert.equal(model.view().canSend, false)
  assert.equal(sent.length, 0)
})

test('未确认的保存阻止执行，用户取消发送及启动失败时保留原稿', () => {
  const { model, current, reply, sent } = execution()
  model.editDraft('保存失败')
  model.action('startTurn')
  reply(sent.shift(), { ok: false, error: '已满' })
  assert.equal(sent.length, 0)
  assert.equal(model.view().saveError, '已满')
  model.action('startTurn')
  const save = sent.shift()
  current.draft = save.draft
  reply(save)
  const start = sent.shift()
  reply(start, { ok: false, cancelled: true })
  assert.equal(model.view().error, '')
  model.action('startTurn')
  const retry = sent.shift()
  assert.notEqual(retry.inputId, start.inputId)
  reply(retry, { ok: false, error: '登录已过期' })
  assert.equal(model.view().draft, '保存失败')
  assert.equal(model.view().error, '登录已过期')
})

test('工作快照只按版本前进，响应与过期审批不能覆盖新一轮或再次回答', () => {
  const { current, state, sent, model, push, reply } = execution()
  const approval = { id: 'r', title: '继续吗', options: [{ id: 'allow', label: '仅本次' }] }
  const identity = { threadId: 'a', turnId: 'turn-1', approvalId: 'r', optionId: 'allow' }
  push({ status: 'waiting', turnId: 'turn-1', approvals: [approval] })
  model.action('answer', { ...identity, threadId: 'b' })
  model.action('answer', { ...identity, optionId: 'other' })
  model.action('answer', { ...identity, approvalId: 'old' })
  assert.equal(sent.length, 0)
  model.action('answer', identity)
  model.action('answer', identity)
  const answer = sent.shift()
  assert.deepEqual(answer, { ...identity, requestId: 'page-2', type: 'answer' })
  const response = structuredClone(state)
  push({ status: 'running', turnId: 'turn-2', approvals: [], messages: [{ id: 'a', role: 'assistant', text: '新回复' }] })
  model.receive({ type: 'update', state: response })
  reply(answer, { state: response })
  assert.deepEqual(model.view().thread, current)
  model.action('answer', identity)
  model.action('cancel', identity)
  model.action('deleteThread')
  assert.equal(sent.length, 0)
  model.action('cancel', { threadId: 'a', turnId: 'turn-2' })
  const cancel = sent.shift()
  assert.deepEqual(cancel, { type: 'cancel', threadId: 'a', turnId: 'turn-2', requestId: 'page-3' })
  push({ status: 'cancelling' })
  reply(cancel)
  model.action('cancel', { threadId: 'a', turnId: 'turn-2' })
  assert.equal(sent.length, 0)
  assert.equal(model.view().running, true)
})

test('结果未知时可直接重试，未就绪的线程可存草稿，提醒选择只发送级别', () => {
  const { model, sent, state, push, reply } = execution()
  push({ draft: '继续', status: 'unknown', turnId: 'turn-1' })
  assert.equal(model.view().canRemove, true)
  assert.equal(model.view().canSend, true)
  model.action('startTurn')
  const retry = sent.shift()
  assert.equal(retry.type, 'startTurn')
  assert.equal(retry.threadId, 'a')
  push({ status: 'running', turnId: 'turn-2', draft: '' })
  reply(retry)
  model.select('p', 'b')
  model.editDraft('保留')
  model.action('startTurn')
  assert.equal(sent.length, 0)
  model.save()
  state.threads[1].draft = '保留'
  reply(sent.shift())
  assert.equal(model.view().canSend, false)
  model.action('setNotice', 'raw')
  model.action('setNotice', 'attention')
  const notice = sent.shift()
  assert.deepEqual(notice, { type: 'setNotice', level: 'attention', requestId: 'page-4' })
  state.noticeEnabled = false
  reply(notice)
  model.action('setNotice', 'all')
  assert.equal(sent.length, 0)
})

test('连接中断立即撤销旧审批、保存和执行队列，手动刷新不会重放工作', async () => {
  const { model, sent, state, push, reply } = execution()
  model.editDraft('断线前')
  model.action('startTurn')
  const old = sent.shift()
  const flushed = model.flush()
  model.receive({ type: 'disconnected' })
  assert.equal(await flushed, false)
  reply(old)
  push({ status: 'running', turnId: 'lost' })
  assert.equal(model.view().disconnected, true)
  assert.equal(model.view().canSend, false)
  model.action('startTurn')
  model.action('snapshot')
  const snapshot = sent.shift()
  assert.equal(snapshot.type, 'snapshot')
  state.threads[0].status = 'unknown'
  reply(snapshot)
  assert.equal(model.view().thread.status, 'unknown')
  assert.equal(model.view().draft, '断线前')
  assert.equal(sent.length, 0)
})

test('收起已完成的轮次，保留结果、异步通知、失败和仍在工作的子智能体', () => {
  const reply = (id, text, phase) => ({ id, role: 'assistant', turnId: 'a', text, phase })
  const rows = [reply('p', '处理中'.repeat(100), 'commentary'),
    { id: 'err', turnId: 'a', role: 'activity', steps: [{ kind: 'command', status: 'failed' }] },
    { id: 'miss-read', turnId: 'a', role: 'activity', steps: [{ kind: 'read', status: 'failed' }] },
    { id: 'miss-search', turnId: 'a', role: 'activity', steps: [{ kind: 'search', status: 'failed' }] },
    { id: 'miss-list', turnId: 'a', role: 'activity', steps: [{ kind: 'list', status: 'failed' }] },
    { id: 'agent', turnId: 'a', role: 'agents', agents: [{ status: 'running' }] },
    { id: 'done', turnId: 'a', role: 'agents', agents: [{ status: 'completed' }] },
    reply('page', '<html><body>成果</body></html>'),
    reply('report', '一份完整报告'.repeat(40)), reply('last', '完成'), reply('async', '提醒', 'async'),
    { id: 'new', turnId: 'b', role: 'activity', steps: [{ kind: 'read', status: 'failed' }] }]
  const turns = { a: { startedAt: null, completedAt: '2026-12-15T01:00:00Z' } }
  const result = foldTurns(rows, turns, new Map())
  assert.equal(result[0].text, '工作过程')
  assert.deepEqual(result.slice(1).map(row => row.id), ['err', 'agent', 'page', 'report', 'last', 'async', 'new'])
  assert.deepEqual(foldTurns(rows, turns, new Map([[result[0].id, true]])).slice(1), rows)
  assert.deepEqual(foldTurns([rows[9]], turns, new Map()), [rows[9]])
})

test('多次插话保留各自的工作段，分秒按 T3 的进位规则显示', () => {
  const rows = ['user', 'diff', 'user', 'diff', 'user', 'diff', 'assistant'].map((role, id) =>
    ({ id: String(id), turnId: 't', role, text: '正文' }))
  rows[2].steeredAt = '2026-12-15T01:00:10.000Z'
  rows[4].steeredAt = '2026-12-15T01:01:09.500Z'
  const turns = { t: { startedAt: '2026-12-15T01:00:00.000Z', completedAt: '2026-12-15T01:01:10.750Z' } }
  const folded = foldTurns(rows, turns, new Map())
  assert.deepEqual(folded.filter(row => row.role === 'turn-fold').map(row => row.text),
    ['工作了 1 分 11 秒', '继续工作了 1 分 0 秒', '继续工作了 1.3 秒'])
  const opened = foldTurns(rows, turns, new Map([[folded[3].id, true]]))
  assert.deepEqual(opened.filter(row => row.role !== 'turn-fold').map(row => row.id), ['0', '2', '3', '4', '6'])
})

test('加载前页绑定原线程和首条消息，增量快照不覆盖已读历史', () => {
  const { model, sent, push } = execution()
  const message = id => ({ id, role: 'assistant', text: id })
  push({ historyTruncated: true, messages: [message('b'), message('c')] })
  model.action('history')
  const load = sent.shift()
  assert.deepEqual(load, { type: 'history', before: 'b', requestId: 'page-2', threadId: 'a' })
  model.select('p', 'b')
  const old = { startedAt: null, completedAt: '2026-12-15T01:00:00Z' }
  model.receive({ ok: true, requestId: load.requestId, messages: [message('a'), message('b')], historyTruncated: false,
    completedTurns: { old } })
  assert.deepEqual(model.view().thread.messages, [])
  model.select('p', 'a')
  assert.deepEqual(model.view().thread.messages.map(m => m.id), ['a', 'b', 'c'])
  push({ messages: [message('c'), message('d')], completedTurns: { latest: old } })
  assert.deepEqual(model.view().thread.completedTurns, { old, latest: old })
  assert.deepEqual(model.view().thread.messages.map(m => m.id), ['a', 'b', 'c', 'd'])
  model.action('history')
  assert.equal(sent.length, 0)
})

test('旧会话复用本机执行器，确认前清空草稿的推送不视为发送回执', () => {
  const { model, sent, push, reply } = execution()
  push({ draft: '写周报' })
  assert.equal(model.view().canSend, true)
  model.action('startTurn')
  const command = sent.shift()
  assert.equal(command.type, 'startTurn')
  push({ draft: '', status: 'starting' })
  assert.equal(model.view().draft, '写周报')
  reply(command)
  assert.equal(model.view().draft, '')
})

test('快照未携带任何历史时允许从 latest 分页，重复推送保留已加载页面', () => {
  const { model, sent, push } = execution()
  push({ messages: [], historyTruncated: true })
  model.action('history')
  const load = sent.shift()
  assert.equal(load.before, 'latest')
  const latest = { id: 'last', role: 'assistant', text: '最近的消息' }
  model.receive({ ok: true, requestId: load.requestId, messages: [latest], historyTruncated: true })
  push({ messages: [], historyTruncated: true })
  assert.deepEqual(model.view().thread.messages, [latest])
  model.action('history')
  assert.equal(sent.shift().before, latest.id)
})

test('仅展开已结束的长步骤时加载内容，不阻塞输入和切换，掉线释放请求', async () => {
  const message = { id: 'log', role: 'step', status: 'completed', text: null }
  const a = { ...thread('a'), messages: [message, { id: 'small', role: 'step', text: 'short' }] }
  const { model, sent, reply } = fixture({ projects: [project], threads: [a, thread('b')] }, { projectId: 'p', threadId: 'a' })
  assert.equal(await model.readStep('small'), null)
  assert.equal(await model.readStep('other'), null)
  assert.equal(sent.length, 0)
  const read = model.readStep('log')
  assert.equal(model.view().busy, false)
  const command = sent.shift()
  assert.equal(command.type, 'stepOutput')
  assert.equal(command.threadId, 'a')
  assert.equal(command.messageId, 'log')
  model.select('p', 'b')
  reply(command, { text: 'thread a' })
  assert.equal(await read, 'thread a')
  assert.equal(model.view().thread.id, 'b')
  assert.equal(model.view().thread.messages.length, 0)
  model.select('p', 'a')
  const pending = model.readStep('log')
  model.receive({ type: 'disconnected' })
  assert.equal(await pending, null)
})

test('实时计时向下取整，插话后保留整轮起点，只有本轮最后一组步骤显示当前操作', () => {
  const startedAt = '2026-12-15T11:00:00.000Z'
  const at = elapsed => workingTime(startedAt, Date.parse(startedAt) + elapsed).text
  assert.equal(at(-1000), '已工作 0 秒')
  assert.equal(at(59999), '已工作 59 秒')
  assert.equal(at(60000), '已工作 1 分 0 秒')
  assert.equal(at(3666555), '已工作 1 小时 1 分 6 秒')
  const thread = { turnId: 't', status: 'running', startedAt }
  const step = { role: 'step', kind: 'command', summary: '/bin/zsh -lc "pwd"', turnId: 't', status: 'running' }
  const messages = [
    { role: 'user', turnId: 't' }, { ...step, id: 'a', status: 'completed' },
    { role: 'user', turnId: 't', steeredAt: '2026-12-15T11:00:12.000Z' },
    { role: 'assistant', turnId: 't', text: '准备检查目录。', phase: 'commentary' },
    { ...step, id: 'b' }, { ...step, id: 'c', kind: 'read', status: 'completed', summary: 'file.txt' },
  ]
  const rows = activityRows(messages, thread)
  assert.deepEqual(rows.map(row => row.role), ['user', 'activity', 'user', 'working', 'assistant', 'activity'])
  assert.equal(rows[3].startedAt, startedAt)
  assert.equal(rows[1].live, undefined)
  assert.deepEqual(liveStepLabel(rows.at(-1).live), { action: '正在运行', subject: 'pwd' })
  messages[4].status = 'completed'
  assert.deepEqual(liveStepLabel(activityRows(messages, thread).at(-1).live), { action: '正在读取', subject: 'file.txt' })
  assert.equal(activityRows(messages, { ...thread, status: 'completed' }).some(row => row.role === 'working' || row.live), false)

  // 运行中的子智能体即使之后有进度播报或已完成工具步骤，底部仍展示等待状态。
  const withAssistant = [
    { role: 'user', turnId: 't' },
    { role: 'agent', id: 'ag1', turnId: 't', title: 'Frontend Coder', status: 'running' },
    { role: 'assistant', id: 'as1', turnId: 't', text: '现已派发修复，完成后审查。' },
  ]
  const waitingAfterReply = activityRows(withAssistant, thread)
  assert.deepEqual(waitingAfterReply.at(-1), { role: 'thinking', id: 'thinking/t', text: '正在等待 1 个子智能体' })
  const withCompletedStep = [
    { role: 'user', turnId: 't' },
    { role: 'agent', id: 'ag1', turnId: 't', title: 'Frontend Coder', status: 'running' },
    { role: 'agent', id: 'ag2', turnId: 't', title: 'Backend Coder', status: 'running' },
    { role: 'step', id: 'st1', kind: 'tool', summary: 'Run update_steps', turnId: 't', status: 'completed' },
  ]
  const waitingAfterStep = activityRows(withCompletedStep, thread)
  assert.deepEqual(waitingAfterStep.at(-1), { role: 'thinking', id: 'thinking/t', text: '正在等待 2 个子智能体' })
  withAssistant[1].status = 'completed'
  assert.equal(activityRows(withAssistant, thread).some(row => row.role === 'thinking'), false)
})

test('索引按可见轮次高亮，长回答沿用提问位置，窄边栏不会挡住正文', () => {
  const rowIndices = [0, 5, 9, 15]
  const current = (visibleStart, visibleEnd) => resolveTimelineMinimapCurrentIndex({ rowIndices, visibleStart, visibleEnd })
  assert.equal(current(6, 8), 1)
  assert.equal(current(6, 12), 2)
  assert.deepEqual(rowIndices.map((row, i) => isTimelineMinimapTurnVisible(row, rowIndices[i + 1], 6, 12)),
    [false, true, true, false])
  assert.deepEqual(resolveTimelineMinimapHitStrip(23), { left: 0, width: 8 })
  assert.deepEqual(resolveTimelineMinimapHitStrip(70), { left: 32, width: 38 })
  const index = pointerY => resolveTimelineMinimapIndexFromPointer({ pointerY, railTop: 120, railHeight: 56, itemCount: 8 })
  assert.deepEqual([115, 126, 161, 180].map(index), [0, 1, 5, 7])
})

test('索引跨页跳转只拼接一次，切换会话会丢弃延迟返回的旧页面', async () => {
  const { model, sent, push } = execution()
  const entry = id => ({ role: 'user', id, text: id })
  push({ historyTruncated: true, messages: [entry('c')] })
  const load = () => model.history.loadThrough('a', new AbortController().signal)
  const receive = (id, more) => model.receive({ ok: true, requestId: sent.shift().requestId,
    messages: [entry(id)], historyTruncated: more })
  const aborted = load()
  model.select('p', 'b')
  receive('b', true)
  assert.equal(await aborted, false)
  model.select('p', 'a')
  const jump = load()
  receive('b', true)
  await Promise.resolve()
  assert.equal(sent[0].before, 'b')
  assert.deepEqual(model.view().thread.messages.map(m => m.id), ['c'])
  receive('a', false)
  assert.equal(await jump, true)
  assert.deepEqual(model.view().thread.messages.map(m => m.id), ['a', 'b', 'c'])
})

test('议题摘要卡片提取可读标题与要点，章节速览跳过代码块内的伪标题', () => {
  const excerpt = summarizeIssueNote({ kind: 'selection', text: '  只保留关键结论  \n第二行  ' }, 300)
  assert.deepEqual(excerpt, { isExcerpt: true, headline: '', summary: '只保留关键结论  \n第二行' })

  const report = [
    '三模型总计 636 轮评测已完成。',
    '---',
    '### 一、**核心实测对比** (`636` 轮)',
    '| 指标 | `gpt-6`<br/>对照 → 实验 |',
    '| --- | ---: |',
    '| **正确率** | 90.9% → 97.5% |',
    '```bash',
    '# 代码注释不应被识别为章节标题',
    '```',
    '## 二、[失败与翻盘](src/eval.js)',
  ].join('\n')
  const digest = summarizeIssueNote({ kind: 'answer', text: report }, 300)
  assert.equal(digest.isExcerpt, false)
  assert.equal(digest.headline, '一、核心实测对比 (636 轮)')
  assert.match(digest.summary, /三模型总计 636 轮评测已完成/)
  assert.match(digest.summary, /正确率 90\.9% → 97\.5%/)

  const headings = extractIssueHeadings(report, 8)
  assert.deepEqual(headings, [
    { index: 0, level: 3, title: '一、核心实测对比 (636 轮)' },
    { index: 1, level: 2, title: '二、失败与翻盘' },
  ])
})

test('子智能体仅合并紧邻派发，后续经过步骤或回复后新启动或复用独立展示在新位置', () => {
  const messages = [
    { role: 'user', id: 'u1', turnId: 't1', text: '分阶段执行' },
    { role: 'agent', id: 'a1', turnId: 't1', provider: 'agy', title: 'Ops Config Coder', status: 'completed' },
    { role: 'agent', id: 'a2', turnId: 't1', provider: 'agy', title: 'WebUI Coder', status: 'completed' },
    { role: 'assistant', id: 'as1', turnId: 't1', provider: 'agy', text: '已并行启动第一阶段开发' },
    { role: 'step', id: 's1', turnId: 't1', provider: 'agy', kind: 'reasoning', title: '分析', status: 'completed' },
    { role: 'step', id: 's2', turnId: 't1', provider: 'agy', kind: 'tool', title: '调用工具', status: 'completed' },
    { role: 'assistant', id: 'as2', turnId: 't1', provider: 'agy', text: '现已启动后端重构。' },
    { role: 'agent', id: 'a3', turnId: 't1', provider: 'agy', title: 'Gateway Coder', status: 'running' },
  ]
  const rows = activityRows(messages, { turnId: 't1', status: 'running', startedAt: new Date().toISOString() })
  const agentGroups = rows.filter(row => row.role === 'agents')
  assert.equal(agentGroups.length, 2)
  assert.deepEqual(agentGroups[0].agents.map(a => a.id), ['a1', 'a2'])
  assert.deepEqual(agentGroups[1].agents.map(a => a.id), ['a3'])
  assert.equal(rows.indexOf(agentGroups[0]) < rows.findIndex(r => r.id === 'as1'), true)
  assert.equal(rows.indexOf(agentGroups[1]) > rows.findIndex(r => r.id === 'as2'), true)
  assert.deepEqual(rows.at(-1), { role: 'thinking', id: 'thinking/t1', text: '正在等待 1 个子智能体' })
})

test('右侧边栏焦点自适应宽度算法计算精确，弹簧临界阻尼平滑收敛无过冲且支持中途折返', () => {
  assert.equal(inspectorFocusWidth('thread', 1000), 300)
  assert.equal(inspectorFocusWidth('inspector', 1000), 650)
  assert.equal(inspectorFocusWidth(null, 1000), 470)

  // Critically damped spring progresses monotonically without overshoot.
  let state = { value: 300, velocity: 0, target: 650, done: false }
  const samples = []
  for (let i = 0; i < 60 && !state.done; i++) {
    state = { ...state, ...stepInspectorSpring({ ...state, dt: 1 / 60 }) }
    samples.push(state.value)
    assert.ok(state.value <= 650, 'should not overshoot target')
  }
  assert.equal(state.done, true)
  assert.equal(state.value, 650)
  assert.ok(samples.length > 8 && samples.length < 55, 'expected smooth multi-frame transition')
  assert.ok(samples[0] > 300 && samples[0] < 360, 'should not snap instantaneously')

  // Mid-flight interruption inherits velocity and smoothly reverses.
  const mid = stepInspectorSpring({ value: 420, velocity: 1200, target: 300, dt: 1 / 60 })
  assert.equal(mid.done, false)
  assert.ok(mid.velocity < 1200)

  const node = (within = new Set(), match = '') => ({
    contains: target => target === node || within.has(target),
    closest: sel => (match && sel.split(',').some(part => part.trim() === match)) ? {} : null,
  })
  const grip = node(), panel = node(), threadArea = node(), inspectButtons = node()
  const linkInThread = node(new Set(), 'a[href]')
  const draftInThread = node()
  const modalNode = node(new Set(), 'dialog')
  const threadCtx = {
    panel: { contains: t => t === panel },
    threadArea: { contains: t => t === threadArea || t === linkInThread || t === draftInThread },
    issuePage: { contains: () => false },
    grip: { contains: t => t === grip },
    inspectButtons: { contains: t => t === inspectButtons },
  }
  assert.equal(resolveWorkZone(draftInThread, threadCtx), 'thread')
  assert.equal(resolveWorkZone(linkInThread, threadCtx), 'inspector')
  assert.equal(resolveWorkZone(panel, threadCtx), 'inspector')
  assert.equal(resolveWorkZone(inspectButtons, threadCtx), 'inspector')
  assert.equal(resolveWorkZone(grip, threadCtx), null)
  assert.equal(resolveWorkZone(modalNode, threadCtx), null)
})

test('跨平台快捷键与文件管理器文案在 macOS 和 Windows 上均正确格式化', async () => {
  const { shortcutLabel, fileManagerLabel, isWindowsPlatform } = await import('../algorithms/shortcut.js')
  assert.equal(isWindowsPlatform({ platform: 'Win32' }), true)
  assert.equal(isWindowsPlatform({ platform: 'MacIntel' }), false)
  assert.equal(shortcutLabel('⌘⇧G', false), '⌘⇧G')
  assert.equal(shortcutLabel('⌘⇧G', true), 'Ctrl+Shift+G')
  assert.equal(shortcutLabel('⌘O', true), 'Ctrl+O')
  assert.equal(shortcutLabel('⌘点击', true), 'Ctrl+点击')
  assert.equal(shortcutLabel('⌘Enter', true), 'Alt+Enter')
  assert.equal(shortcutLabel('⇧Enter', true), 'Shift+Enter')
  assert.equal(fileManagerLabel(false), '在访达中显示')
  assert.equal(fileManagerLabel(true), '在资源管理器中显示')
})

test('监控搜索保留总数，未计时排在末尾，技能没有耗时列', () => {
  const data = { tools: [
    { name: 'Read', count: 3, timed: 0, total: null, average: null },
    { name: 'web', count: 1, timed: 1, total: 0, average: 0 },
  ], skills: [{ name: 'pdf', count: 2 }] }
  const view = monitorView(data, false, '', 'total', 1)
  assert.equal(view.rows[0].name, 'web')
  assert.equal(view.time, 0)
  const filtered = monitorView(data, false, 'READ', 'count', -1)
  assert.equal(filtered.rows.length, 1)
  assert.equal(filtered.calls, 4)
  assert.deepEqual(monitorView(data, true, '', 'count', -1).rows, [{ name: 'pdf', count: 2, width: '100%' }])
  assert.equal(formatDuration(null), '—')
  assert.equal(formatDuration(0), '0 ms')
  assert.equal(formatDuration(62000, '分', '秒'), '1 分 2 秒')
})
