import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'
import { DEFAULT_VOICE_CONFIG } from '../../../../../core/modules/voice/config.js'

const source = readFileSync(new URL('../panel.js', import.meta.url), 'utf8')
let slots = [], cursor = 0, effects = [], dirty = true, active = true, configured = false, failure = null
const keyWrites = [], previews = [], settingsWrites = []
const settings = { tts: structuredClone(DEFAULT_VOICE_CONFIG.tts), capabilities: {}, credentialConfigured: false }
const controller = {
  async readVoiceSettings() { return structuredClone(settings) },
  getVoiceVoices() { return [] },
  async getVoicePreviewCatalog(binding) { return { voices: [{ id: 'longanhuan_v3.1', name: '龙安欢', language: 'zh-CN' }], credentialConfigured: configured, audioOutput: 'stream', emotionTags: [] } },
  async saveVoiceCredential(value) { keyWrites.push(value); configured = true; return { configured: true, source: 'local' } },
  async updateVoiceSettings(value) { settingsWrites.push(value); return { ...settings, tts: value } },
  async playVoicePreview(value) { previews.push(value); if (failure) throw failure; return { played: true, receipt: { requestId: 'live-receipt-123', bytes: 48000 } } },
  stopVoicePreview() {},
}
const context = vm.createContext({ zh: {}, en: {}, MODULE_SURFACE: '', RESOURCES: { routes: {} }, URL,
  fishChat: { onVoiceController(fn) { fn(controller); return () => {} } },
  React: {
    Fragment: 'fragment',
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; dirty = true }] },
    useRef(value) { const i = cursor++; if (!(i in slots)) slots[i] = { current: value }; return slots[i] },
    useEffect(effect, deps) { const i = cursor++, old = slots[i]; if (!old || !deps || deps.some((value, n) => value !== old.deps[n])) { slots[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { old?.cleanup?.(); slots[i].cleanup = effect() }) } },
  },
  h(type, props, ...children) { return { type, props: props || {}, children: children.flat(Infinity).filter(v => v != null && v !== false) } },
})
vm.runInContext(source, context)
const View = context.createVoiceSettings(key => context.zh[key])
let tree
const all = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(all)] : []
async function flush() {
  for (let i = 0; i < 30; i++) {
    if (dirty) { dirty = false; cursor = 0; tree = View({ active }) }
    for (const effect of effects.splice(0)) effect()
    await new Promise(resolve => setImmediate(resolve))
    if (!dirty && !effects.length) return
  }
  throw new Error('Voice settings did not settle')
}
const button = label => all(tree).find(n => n.type === 'button' && n.children.includes(label))
const text = () => all(tree).flatMap(n => n.children.filter(c => typeof c === 'string')).join(' ')
await flush()
const cloud = all(tree).find(n => n.type === 'button' && all(n).some(c => c.type === 'h3' && c.children.includes('阿里云百炼')))
cloud.props.onClick(); await flush()
assert(button('测试连接并试听').props.disabled)
const workspace = all(tree).find(n => n.type === 'label' && n.children.includes('阿里云业务空间 ID')).children.find(n => n.type === 'input')
workspace.props.onChange({ target: { value: 'llm-test-workspace' } }); await flush()
let password = all(tree).find(n => n.type === 'input' && n.props.type === 'password')
password.props.onChange({ target: { value: 'sk-ui-test-key-12345678' } }); await flush()
await button('保存 KEY').props.onClick(); await flush()
assert.equal(keyWrites.length, 1)
assert.equal(keyWrites[0].region, 'cn-beijing')
assert.equal(keyWrites[0].apiKey, 'sk-ui-test-key-12345678')
assert.equal(all(tree).find(n => n.props.type === 'password').props.value, '', 'saved keys leave component state immediately')
assert.equal(settingsWrites.length, 0, 'saving a key never switches the saved conversation provider')
assert.equal(previews.length, 0, 'saving credentials never triggers a billable request')
assert.equal(button('测试连接并试听').props.disabled, false)
await button('测试连接并试听').props.onClick(); await flush()
assert.equal(previews.length, 1, 'the connection button invokes real synthesis through the controller')
assert.equal(previews[0].binding.workspaceId, 'llm-test-workspace')
assert.equal(previews[0].voiceId, 'longanhuan_v3.1')
assert(!JSON.stringify(previews).includes('sk-ui-test-key'), 'synthesis payloads contain credential references only')
assert(text().includes('live-receipt-123'))
failure = Object.assign(new Error('do not display raw provider details'), { code: 'INVALID_CREDENTIAL', requestId: 'failed-123' })
await button('测试连接并试听').props.onClick(); await flush()
assert(text().includes('API Key 无效'))
assert(text().includes('failed-123'))
assert(!text().includes('do not display raw provider details'))
password = all(tree).find(n => n.props.type === 'password')
password.props.onChange({ target: { value: 'sk-unsaved-secret-123456' } }); await flush()
active = false; dirty = true; await flush()
assert.equal(all(tree).find(n => n.props.type === 'password').props.value, '', 'leaving the voice tab clears an unsaved key')
for (const value of slots) value?.cleanup?.()
console.log('Voice settings connection: key saving, no implicit billing/provider switch, live synthesis button, receipts, actionable errors and secret cleanup passed')
