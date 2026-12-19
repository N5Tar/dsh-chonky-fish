/**
 * Cua 桌面操控能力登记（6.4 登记层）。
 * 声明支持的后端、工具分类、默认配置、参数上限与算法绑定；计算逻辑在 ./algorithms/ 中。
 */
import { DESKTOP } from '../../contracts/spec.js'
import {
  filterCuaTools,
  formatCuaToolOutput,
  injectDeliveryMode,
  isCuaToolEnabled,
  normalizeCuaConfig,
  resolveWorkCuaAttachment,
} from './algorithms/policy.js'
import { isCuaServer as isCuaServerAlgo, projectCuaCall } from './algorithms/projection.js'

export const CUA_BACKENDS = Object.freeze({
  driver: Object.freeze({
    id: 'driver',
    label: '本机桌面驱动（cua-driver）',
    available: true,
    description: '通过本机签名守护进程 CuaDriver.app 与 macOS 无障碍树安全操控桌面应用。',
  }),
  sandbox: Object.freeze({
    id: 'sandbox',
    label: '隔离虚拟机沙箱（cua-sandbox）',
    available: false,
    description: '二期规划：独立 macOS/Linux 虚拟机隔离运行与实时接管。',
  }),
})

export const CUA_TOOL_GROUPS = Object.freeze([
  Object.freeze({
    id: 'perception',
    label: '窗口感知',
    tools: Object.freeze(['list_apps', 'list_windows', 'get_window_state', 'get_accessibility_tree', 'screenshot', 'take_screenshot']),
  }),
  Object.freeze({
    id: 'interaction',
    label: '界面操作',
    tools: Object.freeze(['click', 'double_click', 'right_click', 'mouse_move', 'drag', 'scroll', 'type_text', 'press_key', 'hotkey', 'wait']),
  }),
  Object.freeze({
    id: 'lifecycle',
    label: '应用生命周期',
    tools: Object.freeze(['launch_app', 'open_app', 'bring_to_front', 'focus_window', 'kill_app', 'quit_app']),
  }),
])

export const CUA_DELIVERY_MODE_TOOLS = Object.freeze(new Set([
  'click',
  'double_click',
  'right_click',
  'mouse_move',
  'drag',
  'scroll',
  'type_text',
  'press_key',
  'hotkey',
]))

export const CUA_SERVER_NAMES = Object.freeze([
  DESKTOP.cua.serverName,
  DESKTOP.cua.binaryName,
  'cua_driver',
])

export const DEFAULT_CUA_CONFIG = Object.freeze({
  schema: DESKTOP.cua.schema,
  backend: 'driver',
  binaryPath: '',
  deliveryMode: 'background',
  codexPolicy: 'auto',
  scopes: Object.freeze({
    work: Object.freeze({ enabled: true, disabledTools: Object.freeze([]) }),
    pet: Object.freeze({ enabled: false, disabledTools: Object.freeze(['kill_app']) }),
  }),
})

export function classifyCuaTool(toolName) {
  for (const group of CUA_TOOL_GROUPS) {
    if (group.tools.includes(toolName)) return group.id
  }
  return 'interaction'
}

export const cuaRegistry = Object.freeze({
  spec: DESKTOP.cua,
  backends: CUA_BACKENDS,
  toolGroups: CUA_TOOL_GROUPS,
  serverNames: CUA_SERVER_NAMES,
  deliveryModeTools: CUA_DELIVERY_MODE_TOOLS,
  defaults: DEFAULT_CUA_CONFIG,
  normalizeConfig: raw => normalizeCuaConfig(raw, DEFAULT_CUA_CONFIG, DESKTOP.cua),
  isToolEnabled: (toolName, config, scope) => isCuaToolEnabled(toolName, config, scope),
  filterTools: (tools, config, scope) => filterCuaTools(tools, config, scope),
  resolveWorkAttachment: input => resolveWorkCuaAttachment(input),
  applyDeliveryMode: (toolName, args, deliveryMode) =>
    injectDeliveryMode(toolName, args, deliveryMode, CUA_DELIVERY_MODE_TOOLS),
  formatOutput: (result, options) => formatCuaToolOutput(result, {
    maxImageBytes: DESKTOP.cua.maxImageBytes,
    maxOutputChars: DESKTOP.cua.maxOutputChars,
    ...options,
  }),
  isCuaServer: name => isCuaServerAlgo(name, CUA_SERVER_NAMES),
  projectCall: (item, previous, limits) => projectCuaCall(item, previous, {
    serverNames: CUA_SERVER_NAMES,
    maxAppIdentifierChars: limits?.maxAppIdentifierChars || DESKTOP.work.maxAppIdentifierChars,
  }),
})
