/** macOS-only control pipe contract. No NSApplication, live chat, assertion or user home. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { DESKTOP, ROUTES } from '../../../core/contracts/spec.js'
import { VIEWS } from '../../desktop/nav.js'
import { nativePluginConfig, petBuildConfig } from '../native-plugin-config.mjs'

if (process.platform !== 'darwin') {
  console.log('SKIP macOS native plugin host')
  process.exit(0)
}
const { desktopPlugins } = await import('../../desktop/modules/index.js')
const native = desktopPlugins.filter(plugin => plugin.native)
const config = nativePluginConfig(native)
assert.throws(() => nativePluginConfig([...native, native[0]]), /duplicate/)
assert.throws(() => nativePluginConfig(native.slice(1)), /Missing/)
const pages = petBuildConfig().match(/^#define CHONKYFISH_PANEL_PAGES (.+)$/m)[1]
const { routes } = DESKTOP
const expected = {
  home: routes.page, plugins: routes.plugins, schedule: routes.schedulePage, skills: routes.skillsPage,
  preferences: routes.settingsPage, 'ui-kit': routes.uiKitPage, models: ROUTES.modelsPage, mcp: ROUTES.mcpPage, cua: ROUTES.cuaPage,
}
for (const view of VIEWS) expected[view] = routes.page + '?view=' + view
assert.equal(pages.match(/@\[/g).length, Object.keys(expected).length)
for (const [view, path] of Object.entries(expected)) {
  const owner = desktopPlugins.find(plugin => plugin.views.includes(view))
  assert.ok(pages.includes(`@"${view}": @[@"${path}", @"${owner.id}"]`))
}
const src = fileURLToPath(new URL('../Sources/Pet/', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'chonkyfish-plugin-pipe-'))
const file = name => join(temp, name)
try {
  writeFileSync(file('PetBuildConfig.h'), [
    '#define CHONKYFISH_NODE ' + JSON.stringify(process.execPath),
    '#define CHONKYFISH_PAGE_SERVER ' + JSON.stringify(file('fixture.mjs')),
    '#define CHONKYFISH_ROUTE_PREFERENCES ' + JSON.stringify(DESKTOP.routes.preferences),
    config,
    '#define CHONKYFISH_STARTUP_TIMEOUT_MS 3000',
    '#define CHONKYFISH_SHUTDOWN_TIMEOUT_MS 2000',
    '#define CHONKYFISH_WORK_AVAILABILITY_TIMEOUT_MS ' + DESKTOP.work.availabilityTimeoutMs,
    '#define CHONKYFISH_WORK_ATTACHMENT_DIR ' + JSON.stringify(DESKTOP.files.workAttachments),
  ].join('\n'))
  writeFileSync(file('fixture.mjs'), String.raw`
import { createInterface } from 'node:readline'
import { existsSync, writeFileSync } from 'node:fs'
if (!existsSync('attempt')) {
  writeFileSync('attempt', '1')
  process.stdout.write('PLUGINS={}\nPORT=4531\n')
  process.exit(1)
}
const active = ['pet.avatar', 'pet.quick-chat', 'desktop.preferences']
const plugins = ${JSON.stringify(native.map(({ id, native, version }) => ({ id, native, version })))}
active.push(...plugins.filter(row => row.id.startsWith('work.')).map(row => row.id))
plugins.find(row => row.native === 'workBrowser').version = 'stale'
plugins.find(row => row.native === 'avatar').title = '鱼鱼'
plugins.find(row => row.native === 'quickChat').version = 'stale'
plugins.find(row => row.native === 'preferences').native = 'other'
const catalog = Buffer.from('PLUGINS=' + JSON.stringify({ active, revision: 'a', plugins }) + '\n')
const cut = catalog.indexOf('鱼') + 1
process.stdout.write('PORT=3\nPLUGINS={}\n')
process.stdout.write(catalog.subarray(0, cut))
await new Promise(resolve => setTimeout(resolve, 25))
process.stdout.write(catalog.subarray(cut))
process.stdout.write('PORT=70000\nPORT=55oops\nPORT=3456\nPREF:preventIdleSleep=1\n')
const commands = []
for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line)
  commands.push(command)
  if (command.type === 'shutdown') {
    await new Promise(resolve => setTimeout(resolve, 40))
    writeFileSync('drained.json', JSON.stringify(commands))
    process.exit(0)
  }
  if (command.enabled) {
    process.stdout.write('PLUGIN_RESULT={"ok":false,"error":"数据只读"}\n')
    continue
  }
  process.stdout.write('PLUGINS=' + JSON.stringify({active:[], revision:'b', plugins}) + '\n')
  process.stdout.write('PLUGIN_RESULT={"ok":true,"revision":"b"}\n')
}
`)
  writeFileSync(file('main.m'), `
#import "PetHostProcess.h"
#import "PetPowerGuard.h"
int main(void) {
    @autoreleasepool {
        PetHostProcess *host = [PetHostProcess new];
        assert([host ensureRunningPort] == 0);
        assert(![host isPluginActive:@"pet.avatar"]);
        assert([host ensureRunningPort] == 3456);
        assert([host isPluginActive:@"pet.avatar"]);
        assert(![host isPluginActive:@"pet.quick-chat"]);
        assert(![host isPluginActive:@"desktop.preferences"]);
        assert([host isPluginActive:@"work.workspace"]);
        assert([host isPluginActive:@"work.files"]);
        assert(![host isPluginActive:@"work.browser"]);
        assert(![host isPluginActive:@"work.browser.automation"]);
        assert(!PetPowerGuard.shared.preventIdleSleep);
        assert([[host plugin:@"pet.avatar" revision:@"a"][@"title"] isEqual:@"鱼鱼"]);
        assert(![host requestPlugin:@"unknown" enabled:YES revision:@"a"]);
        assert(![host requestPlugin:@"pet.avatar" enabled:YES revision:@"stale"]);
        __block NSDictionary *result = nil;
        id token = [NSNotificationCenter.defaultCenter addObserverForName:ChonkyFishPluginResultNotification object:host
            queue:nil usingBlock:^(NSNotification *n) { result = n.userInfo; }];
        assert([host requestPlugin:@"pet.avatar" enabled:NO revision:@"a"]);
        for (int i=0;i<100 && !result;i++) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        assert([result[@"ok"] isEqual:@YES]);
        assert([host plugin:@"pet.avatar" revision:@"b"]);
        assert([host isPluginActive:@"pet.avatar"]);
        assert(![host requestPlugin:@"pet.avatar" enabled:YES revision:@"a"]);
        result = nil;
        assert([host requestPlugin:@"pet.avatar" enabled:YES revision:@"b"]);
        for (int i=0;i<100 && !result;i++) [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        assert([result[@"ok"] isEqual:@NO]);
        assert([result[@"error"] isEqual:@"数据只读"]);
        assert([host plugin:@"pet.avatar" revision:@"b"]);
        [NSNotificationCenter.defaultCenter removeObserver:token];
        [host shutdown];
        [host shutdown];
        assert(!host.currentPort && ![host isPluginActive:@"pet.avatar"]);
    }
    return 0;
}`)
  execFileSync('clang', [
    '-fobjc-arc', '-Wall', '-Werror', '-I', src, '-I', temp,
    '-framework', 'Foundation', '-framework', 'IOKit', '-o', file('test'),
    file('main.m'), join(src, 'PetHostProcess.m'), join(src, 'PetPowerGuard.m'),
  ])
  execFileSync(file('test'), [], { cwd: temp, timeout: 10000 })
  assert.deepEqual(JSON.parse(readFileSync(file('drained.json'), 'utf8')), [
    { type: 'plugins.set', id: 'pet.avatar', enabled: false, revision: 'a' },
    { type: 'plugins.set', id: 'pet.avatar', enabled: true, revision: 'b' },
    { type: 'shutdown' },
  ])
  console.log('PASS macOS startup recovery, UTF-8 frames, revision checks, rejected save, restart boundary and shutdown')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
