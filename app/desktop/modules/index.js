/** 唯一的桌面内置目录。仅加载随应用审查的工厂，不执行数据目录里的脚本。 */
import { join } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'
import { getActiveProvider } from '../../shared/models/store.js'
import { createPiHost, personaPrompt } from '../pi-host.js'
import { createFishRuntime } from '../fish-runtime.js'
import { registerChatRoutes } from '../chat-http.js'
import { workPlugins } from '../work/manifest.js'
import { contributions } from './contributions.js'
import { installPage, installUiAssets } from './pages.js'
import { install as installPreferences } from './preferences.js'
import { install as installConfig } from './config.js'
import { install as installHello } from './hello.js'
import { install as installTools } from './builtin-tools.js'
import { installMcpManager } from './mcp-manager.js'
import { install as installMcpTools } from './mcp-tools.js'
import { cuaPlugin } from './cua-http.js'
import { install as installCuaTools } from './cua-tools.js'
import { install as installProactive } from './proactive.js'
import { install as installMemory } from './memory.js'
import { install as installVoice } from './voice.js'
import { install as installTasks } from './tasks.js'
import { schedulePlugin, skillsPlugin, migrationPlugin, perceptionPlugin } from './services.js'
import { statePlugin } from './panel-state.js'
import { homePlugin, absPlugin, diaryPlugin, socialPlugin, eventsPlugin, connectionPlugin } from './desktop-services.js'

function scopedPorts({ registry, active, entry, track, signal }, declaredOptional = []) {
  const chat = active.get('companion.chat')
  const has = permission => entry.permissions.includes(permission)
  const allowedPeers = new Set([...(entry.requires || []), ...(entry.optional || []), ...declaredOptional, ...(entry.notify || [])])
  const peer = id => {
    if (!allowedPeers.has(id)) throw new Error('未声明的插件依赖 ' + id)
    return active.get(id)
  }
  const runtime = { notice: registry.notice, readOnly: registry.readOnly }
  const shim = registry.shim()
  const ctx = { logger: shim.logger, connection: shim.connection, get: shim.get }
  if (has('routes')) {
    ctx.webServer = runtime.routes = {
      register(registration) {
        signal.throwIfAborted()
        if (!entry.paths.some(({ path, kind }) => path === registration.path && kind === (registration.kind || 'exact'))) {
          throw new Error('未声明的插件路由 ' + registration.path)
        }
        return track(registry.routes.register(registration))
      },
    }
  }
  if (has('events')) {
    ctx.on = runtime.on = (...args) => {
      signal.throwIfAborted()
      return track(registry.on(...args))
    }
    ctx.off = shim.off
  }
  if (has('tools') && !registry.readOnly) {
    ctx.tools = runtime.tools = {
      register(tool, options) {
        signal.throwIfAborted()
        if (!entry.tools.includes(tool.name) && !(entry.toolPrefix && tool.name.startsWith(entry.toolPrefix))) {
          throw new Error('未声明的插件工具 ' + tool.name)
        }
        return track(registry.tools.register(tool, options))
      },
    }
  }
  if (has('tools.inspect')) runtime.tools = { ...runtime.tools, has: registry.tools.has }
  if (has('tools.execute')) {
    runtime.tools.definitions = registry.tools.definitions
    runtime.tools.execute = registry.tools.execute
  }
  if (chat && (has('chat.read') || has('chat.deliver'))) {
    Object.defineProperties(runtime, {
      sessionId: { get: () => chat.sessionId },
      epoch: { get: () => chat.epoch },
    })
    runtime.isRunning = chat.isRunning
    if (has('chat.read')) runtime.getEntries = chat.getEntries
    if (!registry.readOnly && has('chat.deliver')) runtime.deliver = chat.deliver
    if (!registry.readOnly && has('chat.send')) {
      runtime.send = chat.send
      runtime.stop = chat.stop
    }
  }
  const route = (path, handler, kind = 'exact') => runtime.routes.register({ kind, path, handler })
  return { runtime, ctx, route, peer }
}

function plugin(id, title, permissions, install, options = {}) {
  const declaredOptional = options.optional || []
  return {
    id, title, group: id.split('.')[0], permissions, version: '1.0.0', api: DESKTOP.plugins.api,
    platforms: ['macos'], activation: 'startup', requires: [], optional: [], views: [],
    defaultEnabled: true, required: false, ...contributions(id), ...options,
    async start(host) {
      const { runtime, ctx, route, peer } = scopedPorts(host, declaredOptional)
      const { resources, hostMode, logger, active, track, ready, entry } = host
      const context = { resources, hostMode, logger, isActive: key => active.has(key) }
      const ports = {
        runtime, ctx, route, peer, ...context, context, track, ready, signal: host.signal, notice: runtime.notice,
        ...(entry.id === 'desktop.preferences' && { desktopDir: host.desktopDir, onPreferenceChange: host.onPreferenceChange }),
        ...(entry.id === 'companion.pi' && { desktopDir: host.desktopDir }),
        ...(entry.id === 'companion.chat' && {
          desktopDir: host.desktopDir,
          createChatRuntime: opts => createFishRuntime({ ...opts, registry: host.registry, readOnly: host.registry.readOnly, sendTurn: host.sendTurn }),
        }),
        ...(['companion.proactive', 'companion.schedule'].includes(entry.id) && { desktopResources: host.desktopResources }),
        ...(entry.id === 'desktop.migration' && { pluginVersion: host.pluginVersion }),
        ...(entry.id === 'desktop.hello' && { installationExisting: host.installationExisting }),
      }
      const api = await install?.(ports)
      if (entry.page) {
        try { installPage(runtime, context, entry.page) }
        catch (error) {
          await api?.close?.()
          throw error
        }
      }
      return api
    },
  }
}

function persona({ resources, isActive }) {
  return {
    statePath: resources.paths.state, profileDirectory: resources.paths.personalProfile,
    memoryRoot: resources.paths.memory, memoryEnabled: resources.getConfig().memory?.enabled !== false, isActive,
  }
}

async function chatPlugin({ runtime, logger, notice, peer, desktopDir, hostMode, createChatRuntime }) {
  const driver = peer('companion.pi')
  const chat = createChatRuntime({
    logger, notice,
    desktopName: hostMode?.shell?.name,
    sessionFile: join(desktopDir, DESKTOP.files.session),
    getProvider: () => peer('connections.models')?.getProvider(),
    systemPrompt: () => personaPrompt(peer('companion.persona')),
    fallbackSend: driver ? (text, options) => driver.send(text, options) : undefined,
  })
  try {
    registerChatRoutes({ ...chat, routes: runtime.routes })
    return chat
  } catch (error) {
    await chat.close()
    throw error
  }
}

const chat = ['companion.chat']
const feature = install => ({ runtime, context }) => install(runtime, context)
const native = (key, requires = []) => ({ native: key, requires, local: true })
const page = key => ({ page: key, views: [key] })

export const desktopPlugins = [
  plugin('desktop.plugins', '插件管理', ['routes', 'plugins.manage'], ({ runtime }) => {
    installUiAssets(runtime)
  }, { ...page('plugins'), ...native('plugins'), required: true, recovery: true }),
  plugin('desktop.appearance', '外观与皮肤', [], null, {
    ...native('appearance', ['desktop.plugins']), defaultWith: 'desktop.plugins',
    introducedAfter: DESKTOP.plugins.preAppearanceSchema,
  }),
  plugin('desktop.home', '桌面主页', ['routes'], homePlugin, { ...native('home'), views: ['home'] }),
  plugin('desktop.ui-kit', '组件库', ['routes'], null, { ...page('ui-kit'), local: true }),
  plugin('desktop.preferences', '桌面偏好', ['routes', 'power'], ({ runtime, context, desktopDir, onPreferenceChange }) =>
    installPreferences(runtime, { ...context, desktopDir, onPreferenceChange }), native('preferences')),
  plugin('desktop.config', '系统设置', ['routes', 'config.write'], feature(installConfig), page('preferences')),
  plugin('connections.models', '模型厂商', ['routes', 'models.manage', 'network'], ports => {
    connectionPlugin({ ...ports, kind: 'models' })
    return { getProvider: () => getActiveProvider(ports.resources.paths.models) }
  }, { views: ['models'] }),
  plugin('connections.mcp', 'MCP 服务', ['routes', 'mcp.manage', 'network', 'process'], ports =>
    connectionPlugin({ ...ports, kind: 'mcp', onChange: scope => ports.peer('companion.mcp-tools')?.changed?.(scope) }),
    { views: ['mcp'], notify: ['companion.mcp-tools'] }),
  plugin('connections.cua', '桌面操控驱动（Cua）', ['routes', 'cua.manage', 'process'], ports =>
    cuaPlugin({ ...ports, onChange: scope => ports.peer('companion.cua-tools')?.changed?.(scope) }),
    { views: ['cua'], notify: ['companion.cua-tools'], defaultEnabled: false, introducedAfter: DESKTOP.plugins.preCuaSchema }),
  plugin('companion.state', '陪伴资料', ['routes', 'state.write'], statePlugin),
  plugin('companion.wallet', '零花钱与投喂', ['wallet.write'], null, { requires: ['companion.state'], views: ['wallet'] }),
  plugin('companion.persona', '鱼鱼人格', ['profile.read'], persona, { requires: ['companion.state'], views: ['settings'] }),
  plugin('companion.pi', 'Pi 全权限兼容驱动', ['full-access', 'process'], ({ peer, desktopDir }) =>
    createPiHost({ sessionDir: join(desktopDir, DESKTOP.files.piSessions), personaContext: peer('companion.persona') }),
    { requires: ['companion.persona', 'connections.models'], writeOnly: true, defaultEnabled: false }),
  plugin('companion.chat', '悄悄话', ['routes', 'session.write', 'models.use'], chatPlugin,
    { requires: ['companion.persona'], optional: ['connections.models', 'companion.pi'], views: ['chat'] }),
  plugin('companion.tools', '内置工具', ['tools', 'full-access', 'process', 'network'], feature(installTools),
    { requires: chat, writeOnly: true }),
  plugin('companion.mcp-tools', 'MCP 工具', ['tools', 'events', 'network', 'process'], feature(installMcpTools),
    { requires: [...chat, 'connections.mcp'], writeOnly: true }),
  plugin('companion.mcp-manager', '鱼鱼管理 MCP', ['tools', 'mcp.manage', 'network', 'process'], installMcpManager,
    { requires: ['companion.mcp-tools'], defaultWith: 'companion.mcp-tools', introducedAfter: DESKTOP.plugins.preMcpSchema, writeOnly: true }),
  plugin('companion.cua-tools', '陪伴桌面操控（Cua）', ['tools', 'events', 'cua.use', 'process'], feature(installCuaTools),
    { requires: [...chat, 'connections.cua'], writeOnly: true, defaultEnabled: false, introducedAfter: DESKTOP.plugins.preCuaSchema }),
  plugin('companion.proactive', '主动搭话', ['routes', 'chat.deliver'], ({ runtime, context, desktopResources }) =>
    installProactive(runtime, { ...context, desktopResources }), { requires: chat }),
  plugin('companion.schedule', '日程', ['routes', 'tools', 'chat.deliver', 'timer'], ports =>
    schedulePlugin({ ...ports, getActiveSessionId: ports.peer('companion.proactive')?.service?.activeSessionId }), { ...page('schedule'), optional: [...chat, 'companion.proactive'] }),
  plugin('companion.skills', '技能', ['tools', 'routes', 'skills.write'], skillsPlugin, page('skills')),
  plugin('companion.diary', '日记', ['tools', 'routes', 'diary.write'], diaryPlugin, { views: ['diary'], requires: ['companion.state'] }),
  plugin('companion.memory', '记忆', ['events', 'chat.read', 'memory.write'], ({ runtime, context, peer }) =>
    installMemory(runtime, { ...context, skillsService: peer('companion.skills')?.service }),
    { requires: chat, optional: ['companion.skills'] }),
  plugin('companion.events', '感知记录', ['routes', 'events', 'chat.read', 'models.use', 'timer'], eventsPlugin,
    { requires: chat, optional: ['connections.models'], views: ['sense'] }),
  plugin('companion.perception', '本机感知', ['routes', 'tools', 'perception', 'process'], perceptionPlugin, { writeOnly: true }),
  plugin('desktop.migration', '导入与导出', ['routes', 'migration'], ports =>
    migrationPlugin({ ...ports, perception: ports.peer('companion.perception') }),
    { writeOnly: true, optional: ['companion.perception'] }),
  plugin('companion.abs', '自主行为', ['routes', 'events', 'chat.deliver', 'tools.inspect', 'timer'], absPlugin,
    { requires: chat, views: ['abs'] }),
  plugin('companion.social', '社交', ['routes', 'tools', 'events', 'chat.read', 'chat.deliver', 'network'], socialPlugin,
    { requires: chat, views: ['social'] }),
  plugin('desktop.hello', '首次设置', ['routes', 'onboarding'], ({ runtime, context, peer, installationExisting }) =>
    installHello(runtime, { ...context, installationExisting, panel: peer('companion.state').panel, perception: peer('companion.perception'),
      absService: peer('companion.abs')?.service, social: peer('companion.social')?.social }),
    { requires: ['companion.state'], optional: ['companion.abs', 'companion.social', 'companion.perception'], required: true, follows: 'companion.state' }),
  plugin('companion.voice', '语音', ['routes', 'events', 'chat.read', 'chat.send', 'microphone', 'network'],
    ({ runtime, context, ready, ctx }) => installVoice(runtime, { ...context, ctx, ready }), { requires: chat }),
  plugin('companion.tasks', '陪伴任务', ['tools', 'tools.inspect', 'tools.execute', 'events', 'chat.read', 'chat.deliver', 'models.use'],
    feature(installTasks), { requires: [...chat, 'connections.models'], writeOnly: true }),
  ...workPlugins.map(entry => plugin(entry.id, entry.title, entry.permissions, null,
    { ...native(entry.native, entry.requires), ...entry, activation: 'window' })),
  plugin('pet.avatar', '桌面大肥鱼', ['native.avatar'], null, native('avatar')),
  plugin('pet.quick-chat', '快捷对话与气泡', ['native.input', 'chat.send'], null, native('quickChat', ['pet.avatar', ...chat])),
]
