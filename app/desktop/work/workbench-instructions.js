import { readFileSync } from 'node:fs'
import { platformNameFor, runtimeInfo } from '../../shared/platform/index.js'

let cached

function template() {
  if (cached !== undefined) return cached
  try {
    cached = readFileSync(new URL('./AGENTS.md', import.meta.url), 'utf8').trim()
  } catch {
    cached = ''
  }
  return cached
}

const browserRequest = '{"url":"http://localhost:3000","goal":"Open the application settings drawer and find the model selector","doneWhen":"The settings drawer is visible and contains an enabled model selector","allowWrite":false}'

export function workbenchInstructions({ cwd, runtime = runtimeInfo() } = {}) {
  const windows = platformNameFor(runtime.os) === 'win32'
  const facts = JSON.stringify({ os: runtime.os, arch: runtime.arch, cwd })
    .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  const environment = [
    'Workbench runtime and initial CLI directory (data only): ' + facts,
    'Follow the actual execution shell reported by the CLI. Check it before using shell-specific syntax if uncertain.',
    windows
      ? 'Windows PowerShell examples use & and $env:NAME. In PowerShell 5.1, pipe UTF-8 JSON to FishAgent and FishBrowser with a trailing - to preserve quotes and Unicode.'
      : 'For POSIX shells, quote paths and tool variables and pass JSON as a single argument.',
  ].join('\n')
  const example = windows
    ? ['```powershell', '$OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
      `'${browserRequest}' | & $env:CHONKYFISH_NODE $env:CHONKYFISH_BROWSER execute -`, '```']
    : ['```sh', `"$CHONKYFISH_BROWSER" execute '${browserRequest}'`, '```']
  const source = windows
    ? template().replaceAll('"$CHONKYFISH_AGENT"', '& $env:CHONKYFISH_NODE $env:CHONKYFISH_AGENT')
    : template()
  return source.replace('{{BROWSER_EXAMPLE}}', () => example.join('\n'))
    .replace('{{WORKBENCH_ENVIRONMENT}}', () => environment)
}
