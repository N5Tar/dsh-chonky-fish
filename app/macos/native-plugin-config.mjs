import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { DESKTOP } from '../../core/contracts/spec.js'
import { visualHead } from '../desktop/ui/work/visual-head.mjs'
import { drivers } from '../desktop/work/drivers.js'
import { workMcpRoutes } from '../desktop/modules/mcp-routes.js'
import { cuaRoutes } from '../desktop/modules/cua-routes.js'
import { desktopPlugins } from '../desktop/modules/index.js'
import { activationRequirements } from '../desktop/plugin-host.js'
import { MENUS } from '../desktop/nav.js'
import { FULL_ACCESS_NOTICE } from '../desktop/pi-host.js'

// Only native factories compiled into this shell can be bound by a desktop manifest.
const factories = {
  avatar: 'AVATAR',
  quickChat: 'QUICK_CHAT',
  preferences: 'PREFERENCES',
  home: 'HOME',
  plugins: 'PLUGINS',
  appearance: 'APPEARANCE',
  work: 'WORK',
  workMcp: 'WORK_MCP',
  workCua: 'WORK_CUA',
  workVisual: 'WORK_VISUAL',
  workInspector: 'WORK_INSPECTOR',
  workAttachments: 'WORK_ATTACHMENTS',
  workDictation: 'WORK_DICTATION',
  workDetails: 'WORK_DETAILS',
  workIssues: 'WORK_ISSUES',
  workTasks: 'WORK_TASKS',
  workMemories: 'WORK_MEMORIES',
  workTerminal: 'WORK_TERMINAL',
  workBackground: 'WORK_BACKGROUND',
  workFiles: 'WORK_FILES',
  workBrowser: 'WORK_BROWSER',
  workAutomation: 'WORK_AUTOMATION',
  workNotice: 'WORK_NOTICE',
  workUsage: 'WORK_USAGE',
  ...Object.fromEntries(Object.keys(drivers).map(id => [id, 'WORK_' + id.toUpperCase()])),
}

export function nativePluginConfig(plugins) {
  const bindings = new Map()
  for (const plugin of plugins) {
    const { native } = plugin
    if (!native) continue
    if (!Object.hasOwn(factories, native) || bindings.has(native)) {
      throw new Error('Unknown or duplicate macOS plugin factory: ' + native)
    }
    bindings.set(native, plugin)
  }

  const defines = [], versions = []
  for (const [key, macro] of Object.entries(factories)) {
    const plugin = bindings.get(key)
    if (!plugin) throw new Error('Missing macOS plugin factory: ' + key)
    const name = 'CHONKYFISH_PLUGIN_' + macro
    defines.push('#define ' + name + ' ' + JSON.stringify(plugin.id))
    // A native owner cannot run if a required attached factory failed to bind.
    const dependencies = activationRequirements(plugin, plugins).map(id => '@' + JSON.stringify(id))
    versions.push(`@${name}: @[@"${key}", @${JSON.stringify(plugin.version)}, @[${dependencies.join(', ')}]]`)
  }
  defines.push('#define CHONKYFISH_NATIVE_FACTORIES @{' + versions.join(', ') + '}')
  const executors = Object.keys(drivers).map(id => '@' + JSON.stringify(id) + ': @CHONKYFISH_PLUGIN_' + factories[id])
  defines.push('#define CHONKYFISH_WORK_EXECUTORS @{' + executors.join(', ') + '}')
  const work = plugins.filter(p => p.group === 'work' && p.native)
  defines.push('#define CHONKYFISH_WORK_FACTORIES @[' +
    work.map(p => '@CHONKYFISH_PLUGIN_' + factories[p.native]).join(', ') + ']')
  return defines.join('\n')
}

export function petBuildConfig() {
  const routes = DESKTOP.routes
  // Only publish exact navigation targets. The shell persists a view ID, never a URL or a port.
  const paths = new Map([['home', routes.page]])
  for (const [view, , , , href] of MENUS) paths.set(view, href || `${routes.page}?view=${view}`)
  const pages = []
  for (const [view, path] of paths) {
    const owners = desktopPlugins.filter(plugin => plugin.views.includes(view))
    if (owners.length !== 1) throw new Error('Missing or ambiguous panel plugin: ' + view)
    pages.push(`@${JSON.stringify(view)}: @[@${JSON.stringify(path)}, @${JSON.stringify(owners[0].id)}]`)
  }
  const config = {
    NODE: process.execPath,
    APPEARANCE_DIR: DESKTOP.appearance.directory,
    APPEARANCE_STATE: DESKTOP.appearance.state,
    APPEARANCE_IMAGES: DESKTOP.appearance.images,
    APPEARANCE_THEMES: DESKTOP.appearance.published,
    APPEARANCE_RESOURCES: DESKTOP.appearance.resources,
    APPEARANCE_SCRIPT: DESKTOP.appearance.script,
    APPEARANCE_SCHEME: DESKTOP.appearance.scheme,
    APPEARANCE_BYTES: DESKTOP.appearance.maxBytes,
    APPEARANCE_PIXELS: DESKTOP.appearance.maxPixels,
    APPEARANCE_LIMIT: DESKTOP.appearance.maxThemes,
    APPEARANCE_STATE_BYTES: DESKTOP.appearance.maxStateBytes,
    APPEARANCE_THUMB: DESKTOP.appearance.thumbEdge,
    WELCOME_DIR: DESKTOP.welcome.directory,
    WELCOME_STATE: DESKTOP.welcome.state,
    WELCOME_RESOURCES: DESKTOP.welcome.resources,
    WELCOME_SCRIPT: DESKTOP.welcome.script,
    WELCOME_SCHEMA: DESKTOP.welcome.schema,
    WELCOME_STATE_BYTES: DESKTOP.welcome.maxStateBytes,
    PAGE_SERVER: fileURLToPath(new URL('../desktop/page-server.js', import.meta.url)),
    MCP_REQUEST_BYTES: DESKTOP.mcp.requestBytes,
    MCP_SETTINGS_TIMEOUT: DESKTOP.mcp.settingsTimeoutSeconds,
    CUA_REQUEST_BYTES: DESKTOP.cua.requestBytes,
    CUA_SETTINGS_TIMEOUT: DESKTOP.cua.settingsTimeoutSeconds,
    WORK_SERVER: fileURLToPath(new URL('../desktop/work/host.js', import.meta.url)),
    WORK_MAX_REQUEST_BYTES: DESKTOP.work.maxRequestBytes,
    WORK_MAX_RESPONSE_BYTES: DESKTOP.work.maxResponseBytes,
    WORK_MAX_REQUEST_ID: DESKTOP.work.maxRequestIdChars,
    WORK_MAX_ENTRIES: DESKTOP.work.maxEntries,
    WORK_MAX_PATH: DESKTOP.work.maxPathChars,
    WORK_IMAGE_SCHEME: DESKTOP.work.imageScheme,
    WORK_PREVIEW_BYTES: DESKTOP.work.previewBytes,
    WORK_PREVIEW_EDGE: DESKTOP.work.previewEdge,
    WORK_INSPECTOR_TOOLBAR_HEIGHT: DESKTOP.work.inspectorToolbarHeight,
    WORK_SHELL: DESKTOP.files.workShell,
    WORK_APP_ID_LENGTH: DESKTOP.work.maxAppIdentifierChars,
    WORK_TERMINAL_SESSIONS: DESKTOP.work.terminal.maxSessions,
    WORK_TERMINAL_PENDING: DESKTOP.work.terminal.pendingBytes,
    WORK_BROWSER_MAX_TABS: DESKTOP.work.browserMaxTabs,
    WORK_BROWSER_MAX_URL: DESKTOP.work.browserMaxUrl,
    WORK_BROWSER_MIN_DIMENSION: DESKTOP.work.browserControl.minDimension,
    WORK_BROWSER_MAX_DIMENSION: DESKTOP.work.browserControl.maxDimension,
    WORK_BROWSER_MAX_AREA: DESKTOP.work.browserControl.maxArea,
    WORK_WAIT_TOOL: DESKTOP.files.workWait,
    WORK_AGENT_TOOL: DESKTOP.files.workAgent,
    WORK_BUILTIN_SKILLS: DESKTOP.files.workBuiltinSkills,
    WORK_ISSUE_TOOL: DESKTOP.files.workIssue,
    WORK_PANEL_TOOL: DESKTOP.files.workPanel,
    WORK_TASK_TOOL: DESKTOP.files.workTask,
    WORK_BROWSER_TOOL: DESKTOP.files.workBrowser,
    WORK_JEV_TOOL: DESKTOP.files.workJev,
    WORK_BROWSER_SCRIPT: readFileSync(new URL('../desktop/work/algorithms/browser-page.js', import.meta.url), 'utf8'),
    WORK_BROWSER_LIMITS: JSON.stringify(DESKTOP.work.browserControl),
    WORK_BROWSER_WIDTH: DESKTOP.work.browserControl.screenshotWidth,
    WORK_MAX_BROWSER_BYTES: DESKTOP.work.browserControl.maxBytes,
    WORK_VISUAL_SCHEME: DESKTOP.work.visualScheme,
    WORK_VISUAL_TOOL: DESKTOP.files.workVisual,
    VISUAL_MAX_BYTES: DESKTOP.work.visualMaxBytes,
    VISUAL_HEAD: visualHead(),
    WORK_MAX_IMAGE_BYTES: DESKTOP.work.maxImageBytes,
    WORK_ATTACHMENT_DIR: DESKTOP.files.workAttachments,
    WORK_IMPORT_BYTES: DESKTOP.work.composer.maxImportBytes,
    WORK_MAX_FILES: DESKTOP.work.composer.maxFiles,
    WORK_SUGGESTIONS: DESKTOP.work.composer.maxSuggestions,
    WORK_SEARCH_ENTRIES: DESKTOP.work.composer.searchEntries,
    WORK_RECORD_SECONDS: DESKTOP.work.composer.maxRecordingSeconds,
    WORK_FINAL_SECONDS: DESKTOP.work.composer.finalTimeoutSeconds,
    WORK_MAX_DRAFT: DESKTOP.work.maxDraftChars,
    WORK_MAX_TITLE: DESKTOP.work.maxTitleChars,
    WORK_MAX_NOTICE_BYTES: DESKTOP.work.maxNoticeBytes,
    WORK_NOTICE_COOLDOWN_MS: DESKTOP.work.noticeCooldownMs,
    WORK_AVAILABILITY_TIMEOUT_MS: DESKTOP.work.availabilityTimeoutMs,
    PLUGIN_CHAT: desktopPlugins.find(plugin => plugin.views.includes('chat'))?.id || '',
    FULL_ACCESS_NOTICE,
    STARTUP_TIMEOUT_MS: DESKTOP.plugins.startupTimeoutMs,
    SHUTDOWN_TIMEOUT_MS: DESKTOP.plugins.shutdownTimeoutMs,
    ROUTE_PLUGINS: routes.plugins,
    ROUTE_PAGE: routes.page,
    ROUTE_CHAT_PAGE: paths.get('chat'),
    ROUTE_PREFERENCES: routes.preferences,
    ROUTE_CHAT_SEND: routes.chatSend,
    ROUTE_CHAT_STREAM: routes.chatStream,
    ROUTE_CHAT_STOP: routes.chatStop,
  }
  const mcp = Object.entries(workMcpRoutes()).map(([action, [method, path]]) =>
    `@"${action}": @[@"${method}", @"${path}"]`)
  const cua = Object.entries(cuaRoutes).map(([action, [method, path]]) =>
    `@"${action}": @[@"${method}", @"${path}?scope=work"]`)
  return [nativePluginConfig(desktopPlugins),
    '#define CHONKYFISH_WORK_MCP_ROUTES @{' + mcp.join(', ') + '}',
    '#define CHONKYFISH_WORK_CUA_ROUTES @{' + cua.join(', ') + '}',
    '#define CHONKYFISH_PANEL_PAGES @{' + pages.join(', ') + '}',
    ...Object.entries(config).map(([name, value]) => {
      const literal = typeof value === 'string'
        ? JSON.stringify(value).replace(/\?\?(?=[=/'()!<>-])/g, '?\\?')
        : JSON.stringify(value)
      return '#define CHONKYFISH_' + name + ' ' + literal
    }),
  ].join('\n') + '\n'
}
