import { mcpManagementTools } from './mcp-manager.js'
import { DESKTOP, ROUTES } from '../../../core/contracts/spec.js'
import { SKILL_TOOL_NAMES } from '../../../core/modules/skills/tools.js'

// 只引用合约键。嵌入页共享一个分发器，所有权通过 views 校验。
const routes = {
  'desktop.plugins': ['plugins', 'uiTokens', 'uiComponentsCss', 'uiComponentsJs'],
  'desktop.preferences': ['preferences', 'storage'],
  'desktop.ui-kit': ['uiKitPage'],
  'desktop.config': ['config', 'settingsPage'],
  'desktop.migration': ['migrationExport', 'migrationImportInspect', 'migrationImportCommit', 'migrationImportCancel', 'migrationStatus'],
  'desktop.hello': ['hello'],
  'connections.models': ['models'],
  'connections.mcp': ['mcp'],
  'connections.cua': ['cua'],
  'companion.state': ['state'],
  'companion.chat': ['chat', 'chatSend', 'chatReset', 'chatStop', 'chatStream', 'turn'],
  'companion.proactive': ['session', 'proactive', 'proactiveUnreadClear'],
  'companion.schedule': ['schedule', 'schedulePage'],
  'companion.skills': ['skills', 'skillsPage'],
  'companion.diary': ['diary'],
  'companion.abs': ['abs', 'absActivities'],
  'companion.events': ['events'],
  'companion.perception': ['perception'],
  'companion.social': ['social'],
  'companion.voice': ['voiceBundle', 'voiceCapabilities', 'voiceSettings', 'voiceSources', 'voicePreview', 'voiceAudio',
    'voiceCalls', 'voiceForeground', 'voiceSynthesis', 'voiceCancel', 'voiceAssets',
    ...(ROUTES.voiceCredentials ? ['voiceCredentials'] : [])],
}

const layout = {
  'desktop.config': 'config',
  'companion.chat': 'workspace',
  'companion.diary': 'diary',
  'companion.persona': 'personalProfile',
  'companion.voice': 'voice',
  'companion.memory': 'memory',
}

const tools = {
  'companion.mcp-manager': mcpManagementTools.map(tool => tool.name),
  'companion.tools': ['bash', 'read', 'write', 'edit', 'read_image', 'web_search', 'web_fetch'],
  'companion.tasks': ['fish_task_start', 'fish_task_list', 'fish_task_inspect', 'fish_task_cancel'],
  'companion.skills': SKILL_TOOL_NAMES,
  'companion.diary': ['diary'],
  'companion.perception': ['perception_get_owner_state'],
  'companion.schedule': ['fish_schedule'],
  'companion.social': ['social_send_owner_message', 'social_list_identities', 'social_list_inbox', 'social_read_messages', 'social_send_message'],
}

export function contributions(id) {
  const paths = (routes[id] || []).map(key => ({
    path: DESKTOP.routes[key] || ROUTES[key],
    kind: ['models', 'mcp', 'cua'].includes(key) ? 'prefix' : 'exact',
  }))
  const toolPrefix = id === 'companion.mcp-tools' ? 'mcp__'
    : id === 'companion.cua-tools' ? DESKTOP.cua.toolPrefix
    : null
  return { paths, layout: layout[id], tools: tools[id] || [], toolPrefix }
}
