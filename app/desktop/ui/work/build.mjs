/** 工作窗口只加载这一个本地文档，不连接桌面陪伴服务。 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { getBuiltInSpriteSheet } from '@pierre/trees'
import { ASSETS, DESKTOP } from '../../../../core/contracts/spec.js'

const require = createRequire(import.meta.url)
// The T3 fork exposes its compiled core and WASM through bundler aliases.
const words = dirname(require.resolve('@pierre/words'))
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n?/g, '\n')
const hash = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'"

// Ship notices for the code actually bundled, including transitive dependencies.
function workNotices(inputs) {
  const packages = new Set()
  for (const input of Object.keys(inputs)) {
    const root = resolve(input).replaceAll('\\', '/').match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]
    if (root) packages.add(root)
  }
  const sections = [read('T3-LICENSE.txt'), read('terminal/ghostty/LICENSE'), read('terminal/ghostty/fonts/LICENSE')]
  for (const root of [...packages].sort()) {
    const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const files = readdirSync(root).filter(file => /^(?:licen[cs]e|notice)(?:\.(?:md|txt))?$/i.test(file))
    for (const file of files.sort()) sections.push(name + '@' + version + ' — ' + file + '\n\n' + readFileSync(join(root, file), 'utf8'))
  }
  return sections.join('\n\n')
}

export function buildWorkPage(outputFile, { bridge, style = '' } = {}) {
  const css = [read('../tokens.css'), read('../components.css'),
    read('work.css').replace('{{TOOLBAR_HEIGHT}}', String(DESKTOP.work.inspectorToolbarHeight)),
    read('details/details.css'), read('composer.css'), read('activity.css'), read('background.css'), read('timeline-minimap.css'), read('branch-toolbar.css'), read('../settings/shell.css'), read('settings.css'), read('provider-panel.css'), read('../mcp-panel.css'), read('../cua-panel.css'), read('usage.css'), read('sidebar.css'), read('new-thread.css'),
    read('inspector.css'), read('preview-content.css'), read('issues.css'), read('project/tasks.css'), read('memory-settings.css'), read('storage-settings.css'), read('monitor.css'), read('agent-roles-settings.css'),
    ...['message', 'code-block', 'table', 'diagram', 'visual-frame'].map(name => read('markdown/' + name + '.css'))].join('\n')
  const bundle = buildSync({
    metafile: true,
    entryPoints: [fileURLToPath(new URL('./client.js', import.meta.url))],
    loader: { '.wasm': 'base64', '.woff2': 'base64' },
    alias: {
      '@pierre/words/core': join(words, 'core.js'),
      '@pierre/words/wasm': join(words, 'words.wasm.mjs'),
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      __MARKDOWN_CACHE_CHARS__: String(DESKTOP.work.markdownCacheChars),
      __MINIMAP_PREVIEW_CHARS__: String(DESKTOP.work.minimapPreviewChars),
      __WORK_APP_ICONS__: String(DESKTOP.work.maxAppIcons),
      __THOUGHT_PREVIEW_CHARS__: String(DESKTOP.work.thoughtPreviewSourceChars),
      __MARKDOWN_ENTRY_OVERHEAD__: String(DESKTOP.work.markdownEntryOverheadChars),
      __TABLE_IMAGE_LIMIT__: String(DESKTOP.work.tableImageLimit),
      __IMAGE_SCHEME__: JSON.stringify(DESKTOP.work.imageScheme),
      __DETAILS__: JSON.stringify(DESKTOP.work.details),
      __USAGE_PERIODS__: JSON.stringify(DESKTOP.work.usage.periods),
      __USAGE_LIMITS_REFRESH_MS__: String(DESKTOP.work.usage.limitsRefreshMs),
      __WORK_COMPOSER__: JSON.stringify(DESKTOP.work.composer),
      __WORK_TITLE_CHARS__: String(DESKTOP.work.maxTitleChars),
      __PROVIDER_ID_LENGTH__: String(DESKTOP.work.providerSettings.name),
      __PROVIDER_COLOR__: JSON.stringify(DESKTOP.work.providerSettings.accent),
      __PROVIDER_REFRESH_MS__: String(DESKTOP.work.providerSettings.refreshMs),
      __WORK_PATH_LIMIT__: String(DESKTOP.work.maxPathChars),
      __WORK_PREVIEW_LIMITS__: JSON.stringify(DESKTOP.work.previewLimits),
      __WORK_TERMINAL_SCROLLBACK__: String(DESKTOP.work.terminal.scrollbackBytes),
      __WORK_BROWSER_TABS__: String(DESKTOP.work.browserMaxTabs),
      __WORK_BROWSER_URL__: String(DESKTOP.work.browserMaxUrl),
      __VISUAL_LAYOUT__: JSON.stringify(DESKTOP.work.visualLayout),
      __VISUAL_PREVIEW__: JSON.stringify(DESKTOP.work.visualPreview),
      __VISUAL_SCHEME__: JSON.stringify(DESKTOP.work.visualScheme),
    },
    bundle: true, write: false, minify: true, platform: 'browser', format: 'iife', target: 'safari16', charset: 'utf8', legalComments: 'inline',
  })
  const js = bundle.outputFiles[0].text
  const adapter = bridge?.outputFiles[0].text.replace(/<\/script/gi, '<\\/script') ?? ''
  if (/<\/style/i.test(style)) throw new Error('工作台样式包含无效的结束标签')
  const styles = [css, style].filter(Boolean), scripts = [adapter, js].filter(Boolean)
  writeFileSync(join(dirname(outputFile), DESKTOP.files.workNotices),
    workNotices({ ...bundle.metafile.inputs, ...bridge?.metafile.inputs }))
  const policy = [
    "default-src 'none'", "script-src 'wasm-unsafe-eval' " + scripts.map(hash).join(' '), 'style-src ' + styles.map(hash).join(' '),
    'img-src data: ' + DESKTOP.work.imageScheme + ': ' + DESKTOP.appearance.scheme + ':', 'media-src data:', "connect-src 'none'", "object-src 'none'", 'frame-src ' + DESKTOP.work.visualScheme + ':', "base-uri 'none'", "form-action 'none'",
  ].join('; ')
  const { avatar } = JSON.parse(read('../../../../' + ASSETS.file))
  if (!/^data:image\/(webp|png);base64,[a-zA-Z0-9+/=]+$/.test(avatar)) throw new Error('工作台头像资源无效')
  const icons = getBuiltInSpriteSheet('complete') + read('markdown/file-icons.svg')
  const body = read('body.html').replace('{{AVATAR}}', avatar)
    .replace('{{PAGE}}', String(DESKTOP.work.settledInitialCount)).replace('{{MORE}}', String(DESKTOP.work.settledPageCount))
    .replace(/{{(CODEX|GROK|DSH|CURSOR)}}/g, (_, id) => Buffer.from(read(id.toLowerCase() + '.svg')).toString('base64'))
    .replace('{{AGY}}', readFileSync(new URL('agy.png', import.meta.url)).toString('base64'))
    .replace('{{MAX}}', String(DESKTOP.work.maxDraftChars)).replace('{{FOLDER}}', read('folder.svg'))
  writeFileSync(outputFile, `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>工作台 · 大肥鱼</title>
<!-- ${read('T3-LICENSE.txt')} -->
<style>${styles.join('</style><style>')}</style></head>
<body class="cf-app-body" data-cf-controls="manual">${body}<div class="file-icon-sprite" aria-hidden="true">${icons}</div><script>${scripts.join('</script><script>')}</script></body></html>`)
}
