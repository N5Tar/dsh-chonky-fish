import { desktopPlugins } from '../../desktop/modules/index.js'
import { activationRequirements, planPlugins } from '../../desktop/plugin-host.js'
import { windowsWorkPlugins } from '../../desktop/work/manifest.js'

// Opt in individually. An additional Mac plugin must never receive a Windows
// grant, a route, a timer or a subprocess just because it was added upstream.
const work = new Map(windowsWorkPlugins.map(entry => [entry.id, entry]))
const supported = new Set([
  ...work.keys(),
  'desktop.plugins', 'desktop.appearance', 'desktop.home', 'desktop.preferences', 'desktop.config',
  'desktop.hello', 'desktop.migration', 'connections.models', 'connections.mcp', 'connections.cua',
  'companion.state', 'companion.wallet', 'companion.persona', 'companion.chat',
  'companion.proactive', 'companion.schedule', 'companion.skills', 'companion.diary',
  'companion.memory', 'companion.events', 'companion.abs', 'companion.voice',
  'companion.tasks', 'companion.social', 'pet.avatar', 'pet.quick-chat',
])

export const windowsPlugins = Object.freeze(desktopPlugins.filter(entry => supported.has(entry.id)).map(entry => {
  // A required attachment may point back to an owner, e.g. work.visual.
  // Check against the unfiltered catalog so that omissions fail at build time.
  for (const id of activationRequirements(entry, desktopPlugins)) {
    if (!supported.has(id)) throw new Error(`Windows 插件 ${entry.id} 缺少依赖 ${id}`)
  }
  if (entry.permissions.includes('full-access')) throw new Error('Windows 陪伴版没有全权限工具')
  return Object.freeze({
    ...entry, platforms: ['windows'],
    optional: entry.optional.filter(id => supported.has(id)),
    ...work.get(entry.id),
  })
}))
if (windowsPlugins.length !== supported.size) throw new Error('Windows 插件清单与桌面登记不匹配')
planPlugins(windowsPlugins)
