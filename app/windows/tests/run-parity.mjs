import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { buildWorkPage } from '../../macos/work/build.mjs'
import { buildWindowsWorkPage } from '../build-work.mjs'

const root = mkdtempSync(join(tmpdir(), 'chonky-work-parity-'))
const hash = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"

async function page(name, build, count) {
  const dir = join(root, name)
  mkdirSync(dir)
  const output = join(dir, 'work.html')
  await build(output)
  const html = readFileSync(output, 'utf8')
  const notices = readFileSync(join(dir, DESKTOP.files.workNotices), 'utf8')
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1]
  // 主脚本内也有字面量 <script>，按完整的内联块提取。
  const blocks = /<(script|style)>([\s\S]*?)<\/\1>/g
  const inline = { script: [], style: [] }
  for (const [, tag, text] of html.matchAll(blocks)) inline[tag].push(text)
  const rules = policy.split('; ')
  for (const [tag, contents] of Object.entries(inline)) {
    assert.equal(contents.length, count, name + ' 工作台 ' + tag + ' 数量')
    const key = tag + '-src'
    const expected = [key, ...contents.map(hash)]
    if (tag === 'script') expected.push("'wasm-unsafe-eval'")
    const matching = rules.filter(rule => rule.startsWith(key + ' '))
    assert.equal(matching.length, 1)
    assert.deepEqual(matching[0].split(' ').sort(), expected.sort(), name + ' 工作台 ' + key)
  }
  return {
    ...inline, notices,
    document: html.replace(policy, '').replace(blocks, (_, tag) => '<' + tag + '></' + tag + '>'),
    policy: rules.filter(rule => !/^(?:script|style)-src /.test(rule)),
  }
}

try {
  const mac = await page('macOS', buildWorkPage, 1)
  const win = await page('Windows', buildWindowsWorkPage, 2)
  const [bridge, main] = win.script
  new Script(bridge)
  assert.match(bridge, /chrome\??\.webview/)
  assert.ok(main === mac.script[0], 'Windows 工作台主脚本与 macOS 不一致')
  assert.ok(win.style[0] === mac.style[0], 'Windows 工作台样式与 macOS 不一致')
  const inspector = readFileSync(new URL('../ui/inspector-adapter.css', import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
  assert.ok(inspector.trim() && win.style[1] === inspector, 'Windows 工作台额外样式应仅包含检查器适配')
  const expected = mac.document.replace('</head>', '<style></style></head>')
    .replace('<script>', '<script></script><script>')
  assert.ok(win.document === expected, 'Windows 工作台文档或脚本加载顺序与 macOS 不一致')
  assert.deepEqual(win.policy, mac.policy)
  assert.ok(win.notices.startsWith(mac.notices), '工作台原有许可声明丢失')
  for (const name of ['@pierre/words', '@pierre/highlights', '@pierre/trees', '@dnd-kit/core',
    'lucide-react', 'react-dom', 'pele', 'katex', 'prosemirror-view', 'scheduler']) {
    assert.ok(win.notices.includes(name + '@'), '工作台缺少依赖许可 ' + name)
  }
  console.log('PASS Windows 工作台文档、样式、主脚本、CSP 和依赖许可')
} finally {
  rmSync(root, { recursive: true, force: true })
}
