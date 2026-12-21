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
    defaultView: {
      innerWidth: 1280, innerHeight: 800,
      getComputedStyle: el => ({ visibility: el.visibility || 'visible' }),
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
      children, parentElement, ownerDocument: document, isConnected: true, getClientRects: () => [1],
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
    document, location, URL, TextEncoder,
    crypto: { getRandomValues: () => [++seed] },
    window: { webkit: { messageHandlers: { agentPointer: { postMessage: async () => {} } } } },
  }
  const execute = vm.runInNewContext(source, world)
  return {
    snapshot: async (localControls = true) => structuredClone(await execute({ operation: 'snapshot', localControls }, limits, 1)),
    wait: (ref, generation = 1) => execute({ operation: 'wait_for', locator: 'aria-ref=' + ref }, limits, generation),
    act: (command, generation = 1) => execute({ operation: 'act', ...command }, limits, generation),
    node: ref => world.fishReferences.refs.get(ref),
  }
}

test('single unified snapshot shares accessibilityTree refs with links, buttons, tabs and searchboxes', async () => {
  const navLink = link('Home', '/home')
  const tabBtn = button('Releases', { role: 'tab' })
  const field = search('metal', { 'aria-label': 'Filter issues' })
  const card = block('article', link('Metal guide', '/metal'), { localName: 'cite', innerText: 'example.org › metal' }, stamp('2026-12-21', 'Dec 21'))
  const doc = page([block('nav', navLink), tabBtn, field, card])

  const ordinary = await doc.snapshot(false)
  assert.equal(ordinary.nodes, undefined)
  assert.match(ordinary.accessibilityTree, /tab "Releases"/)
  assert.match(ordinary.accessibilityTree, /searchbox "Filter issues" value="metal"/)

  const local = await doc.snapshot(true)
  assert.match(local.accessibilityTree, /tab "Releases"/)
  assert.equal(local.nodes.length, 4)
  assert.equal(local.nodes[0].inNav, true)
  assert.equal(local.nodes[1].role, 'tab')
  assert.equal(local.nodes[1].name, 'Releases')
  assert.equal(doc.node(local.nodes[1].ref), tabBtn)
  assert.equal(local.nodes[2].search, true)
  assert.equal(local.nodes[2].value, 'metal')
  assert.equal(local.nodes[3].citation, 'example.org › metal')
  assert.equal(local.dates[0].value, '2026-12-21')
  assert.equal((await doc.wait(local.nodes[1].ref)).pending, false)
  await assert.rejects(doc.wait(local.nodes[1].ref, 2), /Stale reference/)
})

test('sensitive, hidden, disabled, download and non-HTTPS candidates never get local nodes or leak values', async () => {
  const doc = page([
    { ...search('secret'), type: 'password' },
    { ...search('secret'), type: 'file' },
    { ...search('secret'), autocomplete: 'one-time-code' },
    { ...search('secret'), form: { method: 'get', action: location.href, elements: [{ type: 'password' }] } },
    { ...search('secret'), readOnly: true },
    { ...search('secret'), disabled: true },
    link('secret', '/download', { download: '' }),
    link('secret', 'https://x:y@example.org/'),
    link('secret', 'http://example.org/'),
    { ...link('secret', '/hidden'), visibility: 'hidden' },
    { ...link('secret', '/hidden'), ancestor: '[aria-hidden=true]' },
    { ...link('secret', '/disabled'), ancestor: '[aria-disabled=true]' },
    link('Public', '/public'),
  ])
  const result = await doc.snapshot(true)
  assert.deepEqual(result.nodes.map(n => n.name), ['Public'])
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

test('shadowed or malformed form attributes never crash snapshot and localSearch hover works on links', async () => {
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
  assert.deepEqual(result.nodes.map(n => n.name), ['Catalog'])
  const ref = result.nodes[0].ref
  await doc.act({ action: 'hover', locator: 'aria-ref=' + ref, localSearch: true })
  await assert.rejects(
    doc.act({ action: 'type', locator: 'aria-ref=' + ref, text: 'x', localSearch: true }),
    /Search field is no longer available/,
  )
})
