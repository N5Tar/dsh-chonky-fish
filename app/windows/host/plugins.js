import { desktopPlugins } from '../../desktop/modules/index.js'
import { activationRequirements, planPlugins } from '../../desktop/plugin-host.js'
import { windowsCodexPlugin, windowsDetailsPlugin } from '../../desktop/work/manifest.js'

// Opt in individually. An additional Mac plugin must never receive a Windows
// grant, a route, a timer or a subprocess just because it was added upstream.
const supported = new Set([
  'desktop.plugins', 'desktop.home', 'desktop.preferences', 'desktop.config',
  'desktop.hello', 'desktop.migration', 'connections.models',
  'companion.state', 'companion.wallet', 'companion.persona', 'companion.chat',
  'companion.proactive', 'companion.schedule', 'companion.skills', 'companion.diary',
  'companion.memory', 'companion.events', 'companion.abs', 'companion.voice',
  'companion.tasks', 'companion.social', 'pet.avatar', 'pet.quick-chat',
  'work.workspace', 'work.visual', 'work.inspector', 'work.files', 'work.browser', 'work.codex', 'work.details', 'work.issues', 'work.notice',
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
    // Installation is not consent to run a CLI. Re-enabling the workbench
    // must not enable this provider as a side effect either.
    ...(entry.id === windowsCodexPlugin.id ? windowsCodexPlugin : {}),
    ...(entry.id === windowsDetailsPlugin.id ? windowsDetailsPlugin : {}),
  })
}))
if (windowsPlugins.length !== supported.size) throw new Error('Windows 插件清单与桌面登记不匹配')
planPlugins(windowsPlugins)
