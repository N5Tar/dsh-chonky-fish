import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { DESKTOP } from '../../core/contracts/spec.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const app = join(here, '.build/ChonkyFishPet.app')
const contents = join(app, 'Contents')
const resources = join(contents, 'Resources')
const macos = join(contents, 'MacOS')
rmSync(join(here, '.build'), { recursive: true, force: true })
mkdirSync(macos, { recursive: true })
mkdirSync(resources, { recursive: true })

const player = buildSync({
  entryPoints: [join(root, 'core/modules/avatar/algorithms/player.js')],
  bundle: true,
  format: 'iife',
  globalName: 'ChonkyFishAvatar',
  platform: 'neutral',
  legalComments: 'none',
  write: false,
}).outputFiles[0].text
writeFileSync(join(resources, 'avatar-player.js'), player)
cpSync(join(root, 'assets/avatar/random'), join(resources, 'random'), { recursive: true })

const mask = spawnSync('python3', ['-'], {
  input: `
from PIL import Image, ImageDraw
from pathlib import Path
source = Image.open(${JSON.stringify(join(root, 'assets/avatar/portrait.png'))}).convert('RGBA')
circle = Image.new('L', source.size, 0)
ImageDraw.Draw(circle).ellipse((0, 0, source.width - 1, source.height - 1), fill=255)
source.putalpha(circle)
iconset = Path(${JSON.stringify(join(here, '.build/icon.iconset'))})
iconset.mkdir(parents=True)
sizes = {
  'icon_16x16.png': 16, 'icon_16x16@2x.png': 32,
  'icon_32x32.png': 32, 'icon_32x32@2x.png': 64,
  'icon_128x128.png': 128, 'icon_128x128@2x.png': 256,
  'icon_256x256.png': 256, 'icon_256x256@2x.png': 512,
  'icon_512x512.png': 512, 'icon_512x512@2x.png': 1024,
}
for name, size in sizes.items():
    source.resize((size, size), Image.Resampling.LANCZOS).save(iconset / name)
source.resize((36, 36), Image.Resampling.LANCZOS).save(${JSON.stringify(join(resources, 'MenuIcon.png'))})
`,
  encoding: 'utf8',
})
if (mask.status !== 0) throw new Error(mask.stderr || 'portrait mask failed')
const iconutil = spawnSync('iconutil', ['-c', 'icns', join(here, '.build/icon.iconset'), '-o', join(resources, 'AppIcon.icns')])
if (iconutil.status !== 0) throw new Error(iconutil.stderr?.toString() || 'iconutil failed')

const node = spawnSync('which', ['node'], { encoding: 'utf8' })
if (node.status !== 0 || !node.stdout.trim()) throw new Error('node not found')
writeFileSync(join(here, '.build/PetBuildConfig.h'), `#define CHONKYFISH_NODE ${JSON.stringify(node.stdout.trim())}
#define CHONKYFISH_PAGE_SERVER ${JSON.stringify(join(root, 'app/desktop/page-server.js'))}
#define CHONKYFISH_ROUTE_PAGE ${JSON.stringify(DESKTOP.routes.page)}
#define CHONKYFISH_ROUTE_PREFERENCES ${JSON.stringify(DESKTOP.routes.preferences)}
#define CHONKYFISH_ROUTE_CHAT_SEND ${JSON.stringify(DESKTOP.routes.chatSend)}
#define CHONKYFISH_ROUTE_CHAT_STREAM ${JSON.stringify(DESKTOP.routes.chatStream)}
#define CHONKYFISH_ROUTE_CHAT_STOP ${JSON.stringify(DESKTOP.routes.chatStop)}
`)

writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>ChonkyFishPet</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundleIdentifier</key><string>local.chonkyfish.pet</string>
<key>CFBundleName</key><string>大肥鱼</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
`)

const compiled = spawnSync('clang', [
  '-fobjc-arc',
  '-mmacosx-version-min=14.0',
  '-arch', 'arm64',
  '-framework', 'Cocoa',
  '-framework', 'IOKit',
  '-framework', 'JavaScriptCore',
  '-framework', 'QuartzCore',
  '-framework', 'WebKit',
  '-I', join(here, '.build'),
  '-o', join(macos, 'ChonkyFishPet'),
  ...[
    'PetPowerGuard.m',
    'PetHostProcess.m',
    'PetChatClient.m',
    'PetOverlayLayout.m',
    'PetSpeechBubbleView.m',
    'PetQuickInputView.m',
    'PetBubbleController.m',
    'PetActions.m',
    'PetWindow.m',
    'PetView.m',
    'PetMenu.m',
    'PetApp.m',
  ].map(file => join(here, 'Sources/Pet', file)),
], { encoding: 'utf8' })
if (compiled.status !== 0) throw new Error(compiled.stderr || compiled.stdout)
console.log(app)
