/** Two loopback fixtures, one for a site and one for the private host it must never reach. */
import assert from 'node:assert/strict'
import { execFileSync, execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { petBuildConfig } from '../native-plugin-config.mjs'
import { buildWorkBrowser } from '../../desktop/work/tools/build-work-browser.mjs'
import { buildWorkPage } from '../../desktop/ui/work/build.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS sidebar browser')
  process.exit(0)
}

const dir = mkdtempSync(join(realpathSync(tmpdir()), 'cf-sidebar-browser-'))
const src = fileURLToPath(new URL('../Sources/Pet/', import.meta.url))
const requests = [], leaked = []
const companion = createServer((request, response) => {
  leaked.push(request.url)
  response.writeHead(200, { 'Access-Control-Allow-Origin': '*' })
  response.end('private')
})
const site = createServer((request, response) => {
  requests.push(request.url)
  const host = 'http://127.0.0.1:' + companion.address().port
  if (request.url === '/redirect') {
    response.writeHead(302, { Location: host + '/private' })
    return response.end()
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  const edges = request.url === '/next' ? `<style>
    @media (width: 1280px) and (height: 800px) {
      body::after { content: ""; position: fixed; inset: 0; border: 32px solid;
        border-color: red lime blue magenta; z-index: 2; pointer-events: none }
    }</style>` : ''
  response.end(`<title>${request.url}</title>${edges}<input id="field" aria-label="名字">
    <button onclick="document.querySelector('output').innerText = document.getElementById('field').value">提交</button>
    <select><option>one</option><option>two</option></select><output></output>
    <input type="password" value="password-marker"><input type="file" id="upload"><script>
    fetch("${host}/data").then(() => document.title = "leak", () => document.title += " ready")
    window.open("http://127.0.0.1:${site.address().port}/popup")
    </script><img src="${host}/image"><iframe src="${host}/frame"></iframe>`)
})
try {
  const binary = join(dir, 'browser-test')
  const fixture = fileURLToPath(new URL('./browser-host-fixture.mjs', import.meta.url))
  writeFileSync(join(dir, 'PetBuildConfig.h'), petBuildConfig().replace(/^#define CHONKYFISH_WORK_SERVER .+$/m,
    '#define CHONKYFISH_WORK_SERVER ' + JSON.stringify(fixture)))
  buildWorkPage(join(dir, 'work.html'))
  const tool = buildWorkBrowser(dir)
  // .build runs under the repo's package.json. Installed apps have no package scope.
  const manifest = join(dir, 'package.json')
  writeFileSync(manifest, '{"type":"module"}')
  assert.match(execFileSync(tool, ['help'], { encoding: 'utf8' }), /automatic pointer/)
  rmSync(manifest)
  writeFileSync(join(dir, 'attachment-test.txt'), 'fixture')
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Werror', '-mmacosx-version-min=14.0', '-I', src, '-I', dir,
    '-framework', 'Cocoa', '-framework', 'WebKit', '-framework', 'QuartzCore', join(src, 'WorkBrowser.m'), join(src, 'WorkMiniPlayer.m'), join(src, 'WorkHostProcess.m'),
    fileURLToPath(new URL('./work-browser.m', import.meta.url)), '-o', binary,
  ], { stdio: 'inherit' })
  for (const fixture of [site, companion]) {
    fixture.listen(0, '127.0.0.1')
    await once(fixture, 'listening')
  }
  const { stdout } = await promisify(execFile)(binary, [String(site.address().port), String(companion.address().port)], {
    cwd: dir, timeout: 45000, env: { HOME: dir, CFFIXED_USER_HOME: dir, TMPDIR: tmpdir(), PATH: '/usr/bin:/bin' },
  })
  if (stdout) console.log(stdout.trim())
  assert.deepEqual(leaked, [])
  assert(!requests.includes('/popup'))
  assert(requests.includes('/a') && requests.includes('/b') && requests.includes('/redirect'))
  assert(requests.includes('/form') && requests.includes('/other'))
  console.log('PASS FishBrowser pipe and socket, background tabs, workbench reload, real sidebar, fitted desktop edges, pointer pixels, refs, form input, file selection, screenshots, viewport, appearance, takeover, cleanup and private host isolation')
} finally {
  for (const fixture of [site, companion]) { fixture.close(); fixture.closeAllConnections() }
  rmSync(dir, { recursive: true, force: true })
}
