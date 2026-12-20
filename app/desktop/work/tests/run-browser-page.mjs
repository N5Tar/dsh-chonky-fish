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
const search = (value = '') => ({ localName: 'input', type: 'search', name: 'q', value })
const block = (localName, ...children) => ({ localName, children })
const stamp = (datetime, innerText, localName = 'time') => ({ localName, innerText, attrs: { datetime } })

// Run the actual isolated-world script with only the document APIs used by
// snapshots and wait_for. The references map must retain the original nodes.
function page(elements, innerText = 'page') {
  let seed = 0
  const all = []
  const document = {
    body: { innerText }, readyState: 'complete',
    querySelectorAll: selector => all.filter(el => el.matches(selector)),
    defaultView: { getComputedStyle: el => ({ visibility: el.visibility || 'visible' }) },
  }
  function install(el, parentElement) {
    all.push(el)
    const attrs = el.attrs || {}
    const selectors = ['*', el.localName]
    for (const [key,value] of Object.entries(attrs)) selectors.push('['+key+']','['+key+'='+value+']')
    if (el.localName === 'a') selectors.push('a[href]')
    if (el.localName === 'input') selectors.push('input[type=' + el.type + ']')
    const children = el.children || []
    if (el.citation) children.push({ ...el.citation, localName: 'cite' })
    if (el.heading) children.push({ ...el.heading, localName: 'h2' })
    Object.assign(el, {
      children, parentElement, ownerDocument: document, isConnected: true, getClientRects: () => [1],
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
  const world = { document, location, URL, TextEncoder, crypto: { getRandomValues: () => [++seed] } }
  const execute = vm.runInNewContext(source, world)
  return {
    snapshot: async (localTarget, localControls = true) => structuredClone(await execute(
      { operation: 'snapshot', localControls, localTarget }, limits, 1)),
    wait: (ref, generation = 1) => execute({ operation: 'wait_for', locator: 'aria-ref=' + ref }, limits, generation),
    node: ref => world.fishReferences.refs.get(ref),
  }
}

test('late links and search fields survive both ordinary limits with usable, expiring refs', async () => {
  const early = Array.from({ length: 340 }, (_, i) => link('Other ' + i + 'x'.repeat(90), '/other/' + i))
  const wanted = link('新 书 目 录', '/new')
  const field = search('新书目录')
  const doc = page([...early, wanted, field], '文'.repeat(limits.snapshotChars + 1))
  const ordinary = await doc.snapshot('新书目录', false)
  assert.equal(ordinary.truncated, true)
  const rows = ordinary.accessibilityTree.split('\n')
  assert.ok(rows.length < limits.maxControls && rows.join('').length <= limits.snapshotChars)
  assert.doesNotMatch(ordinary.accessibilityTree, /新 书 目 录|searchbox/)
  assert.equal(ordinary.controls, undefined)
  const result = await doc.snapshot('新书目录')
  assert.equal(result.truncated, true)
  assert.equal(result.accessibilityTree, undefined)
  assert.equal(result.text.length, limits.snapshotChars)
  assert.ok(result.controls.length <= limits.maxControls)
  const [best, box] = result.controls
  assert.equal(doc.node(best.ref), wanted)
  assert.equal(doc.node(box.ref), field)
  assert.equal(box.kind, 'search')
  assert.equal((await doc.wait(best.ref)).pending, false)
  await assert.rejects(doc.wait(best.ref, 2), /Stale reference/)
  await doc.snapshot('新书目录')
  await assert.rejects(doc.wait(best.ref), /Stale reference/)
})

test('exact and numeric-badge labels outrank partial matches in several writing systems', async () => {
  for (const [target, name] of [
    ['New Items', 'ＮＥＷ-Items'], ['新着情報', '新着 情報'], ['ملفات', 'ملفات'],
    ['RÉSUMÉ', 'Résumé'], ['Разделы', 'РАЗДЕЛЫ'],
  ]) {
    const doc = page([link('Other', '/1'), link('About ' + name, '/2'),
      link(name + ' （٢３）', '/3'), link(name, '/4'), link(name, '/5')])
    const result = await doc.snapshot(target)
    assert.deepEqual(result.controls.map(c => new URL(c.href).pathname), ['/4', '/5', '/3', '/2', '/1'])
  }
})

test('visible names, accessible labels, headings, decoded paths and citations all count', async () => {
  const doc = page([
    link('Other', '/other'), link('More', '/%E6%96%B0%E9%97%BB'),
    { ...link('Source', '/source'), citation: { innerText: '新闻' } },
    { ...link('Heading', '/heading'), heading: { innerText: '新闻' } },
    link('新闻', '/visible', { 'aria-label': 'Open' }), link('Read', '/label', { 'aria-label': '新闻' }),
  ])
  const { controls } = await doc.snapshot('新闻')
  assert.deepEqual(controls.map(c => c.name), ['新闻', '新闻', '新闻', 'More', 'Source', 'Other'])
})

test('sensitive, hidden, disabled, download and non-HTTPS candidates never get local refs', async () => {
  const doc = page([
    { ...search('secret'), type: 'password' }, { ...search('secret'), type: 'file' },
    { ...search('secret'), autocomplete: 'one-time-code' },
    { ...search('secret'), form: { method: 'get', action: location.href, elements: [{ type: 'password' }] } },
    { ...search('secret'), readOnly: true }, { ...search('secret'), disabled: true },
    link('secret', '/download', { download: '' }), link('secret', 'https://x:y@example.org/'),
    link('secret', 'http://example.org/'), { ...link('secret', '/hidden'), visibility: 'hidden' },
    { ...link('secret', '/hidden'), ancestor: '[aria-hidden=true]' },
    { ...link('secret', '/disabled'), ancestor: '[aria-disabled=true]' },
    link('Public', '/public'),
  ])
  const result = await doc.snapshot('secret')
  assert.deepEqual(result.controls.map(c => c.name), ['Public'])
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('without a target, noninteractive tree rows do not consume the local payload budget', async () => {
  const headings = Array.from({ length: 310 }, () => ({ localName: 'h2', innerText: 'Title' }))
  const links = Array.from({ length: 310 }, (_, i) => link('条目 ' + i, '/' + 'x'.repeat(1800) + i))
  const doc = page([...headings, ...links, search()])
  const { controls, truncated } = await doc.snapshot()
  assert.equal(truncated, true)
  assert.equal(controls[0].kind, 'search')
  assert.equal(controls[1].href, links[0].href)
  assert.ok(Buffer.byteLength(JSON.stringify(controls)) <= limits.maxBytes)
  assert.equal(new Set(controls.map(c => c.ref)).size, controls.length)
})

test('entry titles outrank earlier secondary links without changing document ordinals', async () => {
  const doc = page([
    block('nav', block('li', link('Directory', '/menu'))),
    block('article', link('Contributor', '/by'), block('h4', link('Related', '/note')),
      block('h2', link('First item', '/first')), stamp('2025-04-01', 'Tuesday')),
    block('li', link('Second item', '/second'), link('Details', '/more'), stamp('2025-04-02', 'Wednesday')),
    { ...search('current term'), attrs: { 'aria-label': 'Find items' } },
  ])
  const { controls, headings, dates } = await doc.snapshot('Second item')
  const displayed = controls.filter(c => c.featured).sort((a,b) => a.ordinal - b.ordinal)
  assert.equal(controls[0].name, 'Second item')
  assert.deepEqual(displayed.map(c => [c.ordinal, c.name]), [[3, 'First item'], [4, 'Second item']])
  assert.deepEqual(headings, ['Related', 'First item'])
  assert.equal(dates[0].context, displayed[0].context)
  assert.match(dates[0].context, /First item/)
  assert.doesNotMatch(dates[0].context, /Second item|Wednesday/)
  assert.match(dates[1].context, /Second item/)
  assert.doesNotMatch(dates[1].context, /First item|Tuesday/)
  const box = controls.find(c => c.kind === 'search')
  assert.equal(box.name, 'Find items')
  assert.equal(box.value, 'current term')
  assert.equal(box.featured, false)
  assert.equal(box.ordinal, 6)
})

test('repeated unlabelled blocks, ARIA entries and links wrapping titles can be primary', async () => {
  const doc = page([block('main',
    block('div', link('Alpha', '/a'), stamp('2025-08-20', 'A day')),
    block('div', link('Beta', '/b'), stamp('2025-08-21', 'Next day', 'span')),
    { ...block('section', link('Person', '/p'), { ...block('div', link('Gamma', '/c')),
      attrs: { role: 'heading', 'aria-level': '3' } }), attrs: { role: 'listitem' } },
    { ...link('More', '/d'), heading: { innerText: 'Delta' } })])
  const { controls, dates, headings } = await doc.snapshot()
  assert.deepEqual(controls.filter(c => c.featured).map(c => c.name), ['Alpha','Beta','Gamma','Delta'])
  assert.deepEqual(headings, ['Gamma', 'Delta'])
  assert.deepEqual(dates, [
    { value: '2025-08-20', label: 'A day', context: 'Alpha A day' },
    { value: '2025-08-21', label: 'Next day', context: 'Beta Next day' },
  ])
})

test('timestamps sharing an entry retain their own labels and machine values only', async () => {
  const first = '2024-02-29T03:30:00+03:00'
  const doc = page([block('article', block('h1', link('Entry', '/a')),
    block('p', { localName: 'span', innerText: 'Created' }, stamp(first, 'earlier')),
    block('p', { localName: 'span', innerText: 'Updated' }, stamp('2025-06-30', 'later'))),
    { ...stamp('2025-01-01', 'Hidden'), visibility: 'hidden' },
    { ...stamp('2025-01-02', 'Inert'), ancestor: '[inert]' },
    stamp('not a date', 'Monday'), stamp('2025-02-29', 'invalid date'), stamp('PT3H', 'duration'),
    { localName: 'time', innerText: '2025-06-01' },
    { localName: 'p', innerText: '2030-01-01', attrs: { title: '2030-02-01' } }])
  const { dates } = await doc.snapshot()
  assert.deepEqual(dates, [
    { value: first, label: 'earlier', context: 'Entry · Created earlier' },
    { value: '2025-06-30', label: 'later', context: 'Entry · Updated later' },
    { value: '2025-06-01', label: '2025-06-01', context: '' },
  ])
  const ordinary = await doc.snapshot(undefined, false)
  assert.ok(ordinary.accessibilityTree.includes('time "earlier" datetime="' + first + '"'))
  assert.doesNotMatch(ordinary.accessibilityTree, /datetime="(?:2025-01-|2025-02-|2030-|PT)/)
  assert.equal(ordinary.controls, undefined)
})

test('metadata and controls share one byte budget and preserve late result entries', async () => {
  const early = Array.from({ length: 310 }, (_, i) => link('Other ' + i, '/other/' + i))
  const rows = Array.from({ length: 300 }, (_, i) =>
    block('article', block('h3', link('条目'.repeat(30) + i, '/a/' + i)), stamp('2025-04-02', 'Wednesday')))
  const { controls, dates, headings, truncated } = await page([...early, ...rows]).snapshot()
  assert.equal(controls[0].ordinal, early.length)
  assert.equal(controls[0].featured, true)
  assert.ok(dates.length && headings.length && truncated)
  assert.ok(Buffer.byteLength(JSON.stringify({ controls, dates, headings })) <= limits.maxBytes)
})

test('context does not copy form fields, hidden captions or data from a nested list', async () => {
  const doc = page([
    block('header', block('li', link('Site menu', '/menu'))),
    block('article', block('h2', link('Outer', '/outer')), stamp('2025-05-01', 'first'),
      block('li', link('Inner', '/inner'), stamp('2025-06-02', 'second'),
        { localName: 'span', innerText: 'private note', attrs: { 'aria-hidden': 'true' } })),
    block('li', link('Form', '/form'), stamp('2025-07-03', 'third'),
      block('form', { localName: 'textarea', innerText: 'private draft', value: 'private draft' })),
  ])
  const { controls, dates } = await doc.snapshot()
  assert.deepEqual(controls.filter(c => c.featured).map(c => c.name), ['Outer', 'Inner', 'Form'])
  assert.deepEqual(dates.map(d => d.context), ['Outer', 'Inner', 'Form'])
  assert.doesNotMatch(JSON.stringify({ controls, dates }), /private/)
})
