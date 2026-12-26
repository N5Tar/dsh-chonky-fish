import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { workPlugins, windowsWorkPlugins } from '../../desktop/work/manifest.js'
import { windowsPlugins } from '../host/plugins.js'
import { buildWorkPage } from '../../desktop/ui/work/build.mjs'
import { buildWelcome } from '../../desktop/ui/welcome/build.mjs'
import { buildWindowsWorkPage } from '../build-work.mjs'
import { buildWorkAgent } from '../../desktop/work/tools/build-work-agent.mjs'
import { buildWorkTask, buildWorkPanel } from '../../desktop/work/tools/build-work-task.mjs'
import { shellInstructions } from '../../desktop/work/tool-socket.js'

// Every desktop plugin needs an explicit Windows status, including omissions.
const inventory = readFileSync(new URL('../../../docs/workbench-feature-parity.md', import.meta.url), 'utf8')
const rows = [...inventory.matchAll(/^\| `(work\.[\w.]+)` \| [^|]+ \| (共用|部分|未接入) \|/gm)]
const ids = plugins => plugins.map(p => p.id).sort()
assert.deepEqual(ids(windowsWorkPlugins), ids(workPlugins), 'Windows 和 macOS 工作台插件必须一致')
for (const item of workPlugins) {
  const win = windowsWorkPlugins.find(entry => entry.id === item.id)
  assert.deepEqual({ ...win, title:item.title }, item, item.id)
}
assert.deepEqual(rows.map(row => row[1]).sort(), ids(workPlugins))
assert.deepEqual(rows.filter(row => row[2] !== '未接入').map(row => row[1]).sort(), ids(windowsWorkPlugins))
assert.deepEqual(ids(windowsPlugins.filter(p => p.id.startsWith('work.'))), ids(windowsWorkPlugins))
for (const entry of windowsWorkPlugins) {
  const plugin = windowsPlugins.find(p => p.id === entry.id)
  for (const field of ['native', 'requires', 'permissions', 'defaultEnabled', 'defaultWith', 'follows']) {
    assert.deepEqual(plugin[field], entry[field], entry.id + ' ' + field)
  }
}
console.log('PASS 工作台清单与插件登记一致，macOS ' + rows.length + ' 项，Windows ' + windowsWorkPlugins.length + ' 项')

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
  const agentDir = join(root, 'agent')
  const agentPath = buildWorkAgent(agentDir)
  const skill = readFileSync(new URL('../../desktop/work/skills/orchestration/SKILL.md', import.meta.url), 'utf8')
  assert.equal(agentPath, join(agentDir, DESKTOP.files.workAgent))
  if (process.platform !== 'win32') assert.ok(statSync(agentPath).mode & 0o111, 'FishAgent must be executable in the app bundle')
  const guide = execFileSync(process.execPath, [agentPath, 'guide'], { encoding: 'utf8' })
  assert.equal(guide, shellInstructions(skill), 'FishAgent guide must be bundled from the shared orchestration skill with platform syntax')
  const macBuild = readFileSync(new URL('../../macos/build.mjs', import.meta.url), 'utf8')
  const winBuild = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8')
  assert.match(macBuild, /buildWorkAgent\(macos\)/)
  assert.match(macBuild, /cpSync\(join\(root, 'app\/desktop\/work\/skills'\)/)
  assert.match(winBuild, /buildWorkAgent\]/)
  assert.match(skill, /PowerShell/)
  console.log('PASS FishAgent 离线 guide、可执行权限与双端技能打包来源')

  const taskDir = join(root, 'task')
  mkdirSync(taskDir)
  const taskPath = buildWorkTask(taskDir)
  const envPath = join(taskDir, DESKTOP.files.workEnv)
  assert.match(execFileSync(process.execPath, [envPath, 'guide'], { encoding:'utf8' }), /install gh/)
  assert.equal(taskPath, join(taskDir, DESKTOP.files.workTask))
  if (process.platform !== 'win32') assert.ok(statSync(taskPath).mode & 0o111, 'FishTask must be executable in the app bundle')
  assert.match(execFileSync(process.execPath, [taskPath, 'help'], { encoding: 'utf8' }), /list[\s\S]*read[\s\S]*create[\s\S]*comment[\s\S]*report/)
  const macNative = readFileSync(new URL('../../macos/Sources/Pet/WorkWindow.m', import.meta.url), 'utf8')
  const winNative = readFileSync(new URL('../native/Workspace.cs', import.meta.url), 'utf8')
  const macHost = readFileSync(new URL('../../macos/Sources/Pet/WorkHostProcess.m', import.meta.url), 'utf8')
  assert.match(macBuild, /buildWorkTask\(macos\)/)
  assert.match(winBuild, /buildWorkTask/)
  assert.match(macNative, /CHONKYFISH_PLUGIN_WORK_TASKS/)
  assert.match(winNative, /"tasks" => grants\.Contains\("work\.tasks"\)/)
  assert.match(macHost, /CHONKYFISH_WORK_TASK_TOOL/)
  assert.match(macHost, /parent\[@"GITHUB_TOKEN"\]/)
  console.log('PASS FishTask 工具构建、双端授权门禁及宿主侧凭据边界')

  const panelPath = buildWorkPanel(taskDir)
  assert.equal(panelPath, join(taskDir, DESKTOP.files.workPanel))
  if (process.platform !== 'win32') assert.ok(statSync(panelPath).mode & 0o111)
  const panelGuide = execFileSync(process.execPath, [panelPath, 'guide'], { encoding: 'utf8' })
  assert.match(panelGuide, /scripts\.create[\s\S]*jobs\.logs/)
  assert.ok(panelGuide.includes(shellInstructions('"$CHONKYFISH_PANEL" scripts.list')))
  assert.match(macBuild, /buildWorkPanel\(macos\)/)
  assert.match(winBuild, /buildWorkPanel,/)
  assert.match(macHost, /CHONKYFISH_PLUGIN_WORK_DETAILS[\s\S]*CHONKYFISH_WORK_PANEL_TOOL/)
  const winHost = readFileSync(new URL('../work/host.js', import.meta.url), 'utf8')
  assert.match(winHost, /includes\('work\.details'\)[\s\S]*CHONKYFISH_WORK_PANEL = panel/)
  console.log('PASS FishPanel 工具构建、命令帮助与双端插件授权')

  const welcomeDir = join(root, 'welcome')
  const winWelcomeBridge = readFileSync(new URL('../ui/welcome.js', import.meta.url), 'utf8')
  buildWelcome(welcomeDir, winWelcomeBridge)
  const welcomeBundle = readFileSync(join(welcomeDir, DESKTOP.welcome.resources, DESKTOP.welcome.script), 'utf8')
  new Script(welcomeBundle)
  assert.match(macBuild, /buildWelcome\(resources\)/)
  assert.match(macBuild, /'PanelWelcome\.m'/)
  assert.match(winBuild, /buildWelcome\(res,/)
  assert.match(macNative, /\[PanelWelcome configure:config/)
  assert.match(winNative, /welcome\.Attach\(view,/)
  console.log('PASS 启动欢迎与加载幕共享构建及双端主窗口桥接一致')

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
