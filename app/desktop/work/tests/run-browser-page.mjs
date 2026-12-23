import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { DESKTOP } from '../../../../core/contracts/spec.js'

const source = readFileSync(new URL('../algorithms/browser-page.js', import.meta.url), 'utf8')
const limits = DESKTOP.work.browserControl
const location = new URL('https://example.org/')
const link = (innerText, path, attrs = {}) => {
  const { href, protocol, username, password, pathname } = new URL(path, location)
  return { localName: 'a', innerText, href, protocol, username, password, pathname, attrs }
}
const button = (innerText, attrs = {}) => ({ localName: 'button', innerText, attrs })
const search = (value = '', attrs = {}) => ({ localName: 'input', type: 'search', name: 'q', value, attrs })
const block = (localName, ...children) => ({ localName, children })
const stamp = (datetime, innerText, localName = 'time') => ({ localName, innerText, attrs: { datetime } })

function page(elements, innerText = 'page') {
  let seed = 0
  const all = []
  const document = {
    body: { innerText }, readyState: 'complete',
    querySelectorAll: selector => all.filter(el => el.matches(selector)),
    querySelector: selector => all.find(el => el.matches(selector)) || null,
    documentElement: {},
    defaultView: {
      innerWidth: 1280, innerHeight: 800,
      getComputedStyle: el => ({ visibility: el.visibility || 'visible', overflowY: el.style?.overflowY || 'visible', overflowX: el.style?.overflowX || 'visible' }),
      Event: class { constructor(type, init) { Object.assign(this, { type, ...init }) } },
      MouseEvent: class { constructor(type, init) { Object.assign(this, { type, ...init }) } },
      PointerEvent: class { constructor(type, init) { Object.assign(this, { type, ...init }) } },
    },
  }
  function install(el, parentElement) {
    all.push(el)
    const attrs = el.attrs || {}
    const selectors = ['*', el.localName]
    for (const [key, value] of Object.entries(attrs)) selectors.push('[' + key + ']', '[' + key + '=' + value + ']')
    if (el.localName === 'a') selectors.push('a[href]')
    if (el.localName === 'input') selectors.push('input[type=' + el.type + ']')
    const children = el.children || []
    if (el.citation) children.push({ ...el.citation, localName: 'cite' })
    if (el.heading) children.push({ ...el.heading, localName: 'h2' })
    Object.assign(el, {
      nodeType: 1, children, parentElement, ownerDocument: document, isConnected: true, getClientRects: () => [1],
      getBoundingClientRect: () => ({ left: 10, right: 110, top: 10, bottom: 30, x: 10, y: 10, width: 100, height: 20 }),
      scrollIntoView() {}, dispatchEvent() { return true },
      matches: selector => selector.split(',').some(s => selectors.includes(s)),
      closest: selector => el.matches(selector) || selector.split(',').includes(el.ancestor) ? el : parentElement?.closest(selector),
      getAttribute: name => attrs[name] ?? null, hasAttribute: name => Object.hasOwn(attrs, name),
      querySelectorAll: selector => children.flatMap(child =>
        [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]),
      querySelector: selector => el.querySelectorAll(selector)[0],
    })
    for (const child of children) install(child, el)
    el.innerText ??= children.map(child => child.innerText).join(' ')
  }
  for (const el of elements) install(el)
  const world = {
    document, location, URL, TextEncoder, performance, setTimeout,
    crypto: { getRandomValues: () => [++seed] },
    window: { scrollBy() {}, webkit: { messageHandlers: { agentPointer: { postMessage: async () => {} } } } },
  }
  const execute = vm.runInNewContext(source, world)
  return {
    snapshot: async (localControls = true, extra = {}) => structuredClone(await execute({ operation: 'snapshot', localControls, ...extra }, limits, 1)),
    wait: (ref, generation = 1) => execute({ operation: 'wait_for', locator: 'aria-ref=' + ref }, limits, generation),
    act: (command, generation = 1) => execute({ operation: 'act', ...command }, limits, generation),
    node: ref => world.fishReferences.refs.get(ref),
  }
}

test('single unified snapshot shares accessibilityTree refs with links, buttons, tabs, ARIA controls and inputs', async () => {
  const navLink = link('Home', '/home')
  const tabBtn = button('Releases', { role: 'tab' })
  const field = search('metal', { 'aria-label': 'Filter issues' })
  const combo = { localName: 'div', innerText: 'Select status', attrs: { role: 'combobox' } }
  const treeItem = { localName: 'div', innerText: 'Domain A', attrs: { role: 'treeitem' } }
  const nonEditableWrapper = { localName: 'div', innerText: '', attrs: { role: 'textbox', 'aria-label': 'Wrapper' } }
  const richBox = { localName: 'div', innerText: '', isContentEditable: true, attrs: { contenteditable: 'true', role: 'textbox', 'aria-label': 'Summary' } }
  const card = block('article', link('Metal guide', '/metal'), stamp('2026-12-21', 'Dec 21'))
  const doc = page([block('nav', navLink), tabBtn, field, combo, treeItem, nonEditableWrapper, richBox, card])

  const ordinary = await doc.snapshot(false)
  assert.equal(ordinary.nodes, undefined)
  assert.match(ordinary.accessibilityTree, /tab "Releases"/)
  assert.match(ordinary.accessibilityTree, /searchbox "Filter issues" value="metal"/)

  const local = await doc.snapshot(true)
  assert.match(local.accessibilityTree, /tab "Releases"/)
  assert.equal(local.nodes.length, 7)
  assert.equal(local.nodes[1].role, 'tab')
  assert.equal(local.nodes[1].name, 'Releases')
  assert.equal(doc.node(local.nodes[1].ref), tabBtn)
  assert.equal(local.nodes[2].editable, true)
  assert.equal(local.nodes[2].value, 'metal')
  assert.equal(local.nodes[3].role, 'combobox')
  assert.equal(local.nodes[3].clickable, true)
  assert.equal(local.nodes[4].role, 'treeitem')
  assert.equal(local.nodes[4].clickable, true)
  assert.equal(local.nodes[5].name, 'Summary')
  assert.equal(local.nodes[5].editable, true)
  assert.ok(!local.nodes.some(n => n.name === 'Wrapper'))
  assert.equal((await doc.wait(local.nodes[1].ref)).pending, false)
  await assert.rejects(doc.wait(local.nodes[1].ref, 2), /Stale reference/)
})

test('sensitive values are masked while hidden, disabled, download and credentialed links stay excluded, and http/form controls are exposed', async () => {
  const doc = page([
    { ...search('secret'), type: 'password' },
    { ...search('secret'), type: 'file' },
    { ...search('secret'), autocomplete: 'one-time-code' },
    { ...search('plain-query'), type: 'text', name: 'username' },
    { ...search('secret'), readOnly: true },
    { ...search('secret'), disabled: true },
    link('secret', '/download', { download: '' }),
    link('secret', 'https://x:y@example.org/'),
    link('Local Link', 'http://localhost:15173/app'),
    { ...link('secret', '/hidden'), visibility: 'hidden' },
    { ...link('secret', '/hidden'), ancestor: '[aria-hidden=true]' },
    { ...link('secret', '/disabled'), ancestor: '[aria-disabled=true]' },
    link('Public', '/public'),
    { localName: 'input', type: 'checkbox', checked: true, attrs: { 'aria-label': 'Agree' } },
    { localName: 'select', options: [{ label: 'Alpha', value: 'a' }, { label: 'Beta', value: 'b' }], attrs: { 'aria-label': 'Category' } },
  ])
  const result = await doc.snapshot(true)
  assert.deepEqual(result.nodes.map(n => n.name), ['q', 'q', 'username', 'Local Link', 'Public', 'Agree', 'Category'])
  assert.equal(result.nodes[0].role, 'password')
  assert.equal(result.nodes[0].editable, true)
  assert.equal(result.nodes[0].value, undefined)
  assert.equal(result.nodes[2].editable, true)
  assert.equal(result.nodes[2].value, 'plain-query')
  assert.equal(result.nodes[3].href, 'http://localhost:15173/app')
  assert.equal(result.nodes[5].checkable, true)
  assert.equal(result.nodes[5].checked, true)
  assert.equal(result.nodes[6].selectable, true)
  assert.deepEqual(result.nodes[6].options, ['Alpha', 'Beta'])
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('large documents stay within maxControls and maxBytes without dropping non-heading interactive elements', async () => {
  const headings = Array.from({ length: 120 }, () => ({ localName: 'h2', innerText: 'Title' }))
  const links = Array.from({ length: 300 }, (_, i) => link('Item ' + i, '/item/' + i))
  const doc = page([...headings, ...links, search()])
  const result = await doc.snapshot(true)
  assert.equal(result.truncated, true)
  assert.ok(result.nodes.length <= limits.maxControls)
  assert.ok(Buffer.byteLength(JSON.stringify(result.nodes)) <= limits.maxBytes)
  assert.equal(new Set(result.nodes.map(n => n.ref)).size, result.nodes.length)
})

test('shadowed or malformed form attributes never crash snapshot and typing into non-editable link still fails safely', async () => {
  const shadowedForm = {
    method: { localName: 'input' },
    action: { localName: 'input' },
    elements: { localName: 'input' },
    getAttribute: attr => attr === 'action' ? 'http://[::1' : 'get',
  }
  const doc = page([
    { ...search('weird'), form: shadowedForm },
    link('Catalog', '/catalog'),
  ])
  const result = await doc.snapshot(true)
  assert.deepEqual(result.nodes.map(n => n.name), ['q', 'Catalog'])
  const ref = result.nodes[1].ref
  await doc.act({ action: 'hover', locator: 'aria-ref=' + ref })
  await assert.rejects(
    doc.act({ action: 'type', locator: 'aria-ref=' + ref, text: 'x' }),
    /Target is not editable/,
  )
})

test('localControls snapshot tags semantic regions, list containers, open modals, headings and supports smart settle', async () => {
  const sidebarList = block('ul', link('历史会话 1', '/c/1'), link('历史会话 2', '/c/2'))
  const sidebar = block('aside', sidebarList)
  const nav = block('nav', link('控制台', '/console'))
  const modal = { localName: 'div', attrs: { role: 'dialog' }, children: [
    { localName: 'h2', innerText: '编辑配置' },
    button('关闭弹窗'),
  ] }
  const main = block('main', { localName: 'h1', innerText: '核心看板' }, button('展开卡片'))
  const doc = page([nav, sidebar, main, modal])
  const result = await doc.snapshot(true, { settle: { quietMs: 80, maxMs: 250 } })
  assert.equal(result.hasModal, true)
  assert.ok(result.headings.some(h => h.region === 'modal' && h.text === '编辑配置'))
  assert.ok(result.headings.some(h => h.region === 'main' && h.text === '核心看板'))
  const byName = Object.fromEntries(result.nodes.map(n => [n.name, n]))
  assert.equal(byName['控制台'].region, 'nav')
  assert.equal(byName['历史会话 1'].region, 'sidebar')
  assert.equal(byName['历史会话 1'].listKey, byName['历史会话 2'].listKey)
  assert.ok(byName['历史会话 1'].listKey)
  assert.equal(byName['关闭弹窗'].region, 'modal')
  assert.equal(byName['展开卡片'].region, undefined)
})

test('sensitive inputs, non-modal sheets/progressbars, and scrollable ancestor scroll work safely', async () => {
  const pwd = { localName: 'input', type: 'text', value: 'topsecret', autocomplete: 'current-password', attrs: { 'aria-label': '安全口令' } }
  const sheet = { localName: 'div', attrs: { class: 'spreadsheet-panel' }, children: [button('导出表格')] }
  const progress = { localName: 'div', attrs: { role: 'progressbar', 'aria-valuenow': '50' } }
  const hiddenModal = { localName: 'div', attrs: { role: 'dialog', 'aria-hidden': 'true' }, children: [button('已关闭弹窗按钮')] }
  const hiddenSpinner = { localName: 'div', attrs: { role: 'progressbar', 'aria-hidden': 'true' } }
  const itemLink = link('侧栏条目', '/item/1')
  let scrolledTop = 0
  let innerScrolled = 0
  const horizInner = {
    localName: 'div',
    scrollWidth: 600,
    clientWidth: 200,
    style: { overflowX: 'auto' },
    scrollBy: () => { innerScrolled++ },
    children: [itemLink],
  }
  const aside = {
    localName: 'aside',
    scrollHeight: 1200,
    clientHeight: 400,
    style: { overflowY: 'auto' },
    scrollBy: ({ top }) => { scrolledTop += top },
    children: [horizInner],
  }
  const heading = { localName: 'h1', innerText: '小页标题' }
  const doc = page([heading, pwd, sheet, progress, hiddenModal, hiddenSpinner, aside])
  const snap = await doc.snapshot(true)
  assert.equal(snap.truncated, false, 'non-interactive headings must not falsely mark localControls snapshot truncated')
  assert.equal(snap.hasModal, false, 'spreadsheet class and aria-hidden dialogs must never trigger hasModal')
  assert.equal(snap.busy, false, 'determinate or aria-hidden progressbars must not trigger busy')
  const pwdNode = snap.nodes.find(n => n.name === '安全口令')
  assert.equal(pwdNode.sensitive, true)
  assert.equal(pwdNode.value, undefined)
  const linkNode = snap.nodes.find(n => n.name === '侧栏条目')
  await doc.act({ action: 'scroll', locator: 'aria-ref=' + linkNode.ref, deltaY: 320 })
  assert.equal(innerScrolled, 0, 'horizontal-only inner wrapper must not swallow vertical scroll')
  assert.equal(scrolledTop, 320, 'scrolling a child link must scroll its nearest vertical scrollable ancestor container')
})
