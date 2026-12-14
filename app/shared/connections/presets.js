/**
 * 快捷接入。地址和模型名是厂商公开的默认值，密钥不放在这里。
 * 谷歌用的是已公开的远程 MCP 地址；通讯录只有 /mcp/v1，其余 Workspace 用完整工具集。
 */
export const MODEL_SHORTCUTS = Object.freeze([
  Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.3-astra',
    models: Object.freeze(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.4']),
  }),
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    models: Object.freeze(['deepseek-chat', 'deepseek-reasoner']),
  }),
])

/** 范围来自各服务的 oauth-protected-resource。Gmail 用官方配置页列出的四项，其余取可读写的主范围，避免把同一权限的只读别名全部塞进同意页。 */
export const GOOGLE_MCP = Object.freeze([
  Object.freeze({ id: 'google-gmail', name: 'Gmail', transport: 'http', url: 'https://gmailmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.settings.basic']) }),
  Object.freeze({ id: 'google-drive', name: 'Google 云端硬盘', transport: 'http', url: 'https://drivemcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/drive']) }),
  Object.freeze({ id: 'google-docs', name: 'Google 文档', transport: 'http', url: 'https://docsmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/documents', 'https://www.googleapis.com/auth/drive.file']) }),
  Object.freeze({ id: 'google-sheets', name: 'Google 表格', transport: 'http', url: 'https://sheetsmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/spreadsheets']) }),
  Object.freeze({ id: 'google-slides', name: 'Google 幻灯片', transport: 'http', url: 'https://slidesmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/presentations']) }),
  Object.freeze({ id: 'google-calendar', name: 'Google 日历', transport: 'http', url: 'https://calendarmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/calendar']) }),
  Object.freeze({ id: 'google-chat', name: 'Google Chat', transport: 'http', url: 'https://chatmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/chat.spaces', 'https://www.googleapis.com/auth/chat.messages', 'https://www.googleapis.com/auth/chat.memberships']) }),
  Object.freeze({ id: 'google-tasks', name: 'Google 任务', transport: 'http', url: 'https://tasksmcp.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/tasks']) }),
  Object.freeze({ id: 'google-people', name: 'Google 通讯录', transport: 'http', url: 'https://people.googleapis.com/mcp/v1', scopes: Object.freeze(['https://www.googleapis.com/auth/contacts.readonly', 'https://www.googleapis.com/auth/userinfo.profile', 'https://www.googleapis.com/auth/directory.readonly']) }),
  Object.freeze({ id: 'google-maps', name: 'Google 地图', transport: 'http', url: 'https://mapstools.googleapis.com/mcp', scopes: Object.freeze(['https://www.googleapis.com/auth/maps-platform.mapstools']) }),
])
