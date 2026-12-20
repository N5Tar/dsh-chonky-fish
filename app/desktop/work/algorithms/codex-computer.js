// Adapted from T3 Code's toolActivity, CodexToolPresentation and
// CodexMcpElicitation. See app/desktop/ui/work/T3-LICENSE.txt.
import { appIdentifier } from './step.js'
import { cuaRegistry } from '../../../../core/modules/cua/registry.js'

const text = value => typeof value === 'string' ? value.trim() : ''
const appNames = new Map(Object.entries({
  'com.apple.finder': 'Finder', 'com.apple.safari': 'Safari', 'com.google.chrome': 'Chrome',
  'com.microsoft.edgemac': 'Microsoft Edge', 'org.mozilla.firefox': 'Firefox', 'company.thebrowser.browser': 'Arc',
}))

export const isComputerServer = name => ['cua_repl', 'computer-use', 'unified-computer-use'].includes(name)

export function projectComputer(item, previous, limits) {
  const cua = cuaRegistry.projectCall(item, previous, limits)
  if (cua) return cua
  const surface = item.result?._meta?.['codex/toolSurface']
  const server = text(item.server || item.namespace).replace(/^mcp__|__$/g, '')
  const tool = text(item.tool).replace(/^mcp__/, '').replace('__', '.')
  const name = server && !tool.includes('.') ? server + '.' + tool : tool
  const args = item.arguments
  const repl = isComputerServer(server) || isComputerServer(name.split('.')[0]) ||
    (['node_repl.js', 'js'].includes(name) && /\bsky\s*\.|["']@oai\/sky["']/u.test(text(args?.code)))
  const retained = previous?.kind === 'computer' || previous?.kind === 'web' ? previous : undefined
  const summary = text(args?.title) || retained?.summary || text(item.appContext?.actionName)
  // The unified REPL also drives browsers. A completed surface wins over
  // the preliminary classification, including on a reused item id.
  if (surface?.kind === 'browserUse' || (!surface && retained?.kind === 'web')) {
    return { kind: 'web', title: text(item.appContext?.appName) || text(surface?.browserFamily) || (retained?.kind === 'web' && retained.title) || '浏览器', summary }
  }
  if (surface?.kind !== 'computerUse' && !repl && !retained) return
  const app = surface?.app
  const appId = app ? (app.kind === 'appId' ? appIdentifier(app.appId, limits) : undefined) : retained?.appId
  const title = text(item.appContext?.appName) || text(args?.appName) || text(args?.application) || text(args?.app) ||
    (app?.kind === 'displayName' && text(app.displayName)) || appNames.get(appId?.toLowerCase()) ||
    retained?.title || 'Computer Use'
  return { kind: 'computer', title, summary, appId }
}

// T3's full-access response acknowledges this invocation only. Do not
// request persistence, guess a user input or treat a URL as a confirmation.
const once = /^(?:once|accept|approve|allow)(?:[_\s-]*(?:once(?:[_\s-]*only)?|this[_\s-]*time))?$/i
const persistence = /session|always|permanent|forever|persistent/i

export function computerAccess({ mode, requestedSchema: schema }) {
  if (mode !== 'form' || schema?.type !== 'object' ||
      (schema.required != null && !Array.isArray(schema.required)) ||
      (schema.properties != null && (typeof schema.properties !== 'object' || Array.isArray(schema.properties)))) return
  const entries = []
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    if (!field || typeof field !== 'object') return
    if (field.type === 'boolean' && (key.toLowerCase() === 'persist' ||
        [key, field.title, field.description].some(value => persistence.test(text(value))))) {
      entries.push([key, false])
      continue
    }
    const values = Array.isArray(field.oneOf) ? field.oneOf.map(option => option?.const) : field.enum
    if (!Array.isArray(values) || (field.type != null && field.type !== 'string')) return
    const choice = values.find(value => once.test(text(value)))
    if (!choice) return
    entries.push([key, choice])
  }
  const content = Object.fromEntries(entries)
  if (schema.required?.some(key => typeof key !== 'string' || !Object.hasOwn(content, key))) return
  return { action: 'accept', content }
}
