import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { buildSync } from 'esbuild'
import { petBuildConfig } from './native-plugin-config.mjs'
import { buildAppearance } from '../desktop/ui/appearance/build.mjs'
import { buildWelcome } from '../desktop/ui/welcome/build.mjs'
import { buildWorkPage } from '../desktop/ui/work/build.mjs'
import { buildWorkShell } from './build-work-shell.mjs'
import { buildWorkFiles } from './build-work-files.mjs'
import { buildWorkVisual } from './build-work-visual.mjs'
import { buildWorkWait } from '../desktop/work/tools/build-work-wait.mjs'
import { buildWorkAgent } from '../desktop/work/tools/build-work-agent.mjs'
import { buildWorkIssue } from '../desktop/work/tools/build-work-issue.mjs'
import { buildWorkTask, buildWorkPanel } from '../desktop/work/tools/build-work-task.mjs'
import { buildWorkBrowser } from '../desktop/work/tools/build-work-browser.mjs'
import { buildWorkJev } from './build-work-jev.mjs'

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
# The Dock artwork already includes the rounded square, padding and shadow.
app_icon = Image.open(${JSON.stringify(join(root, 'app/desktop/ui/AppIcon.png'))}).convert('RGBA')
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
    app_icon.resize((size, size), Image.Resampling.LANCZOS).save(iconset / name)
source.resize((36, 36), Image.Resampling.LANCZOS).save(${JSON.stringify(join(resources, 'MenuIcon.png'))})
`,
  encoding: 'utf8',
})
if (mask.status !== 0) throw new Error(mask.stderr || 'portrait mask failed')
const iconutil = spawnSync('iconutil', ['-c', 'icns', join(here, '.build/icon.iconset'), '-o', join(resources, 'AppIcon.icns')])
if (iconutil.status !== 0) throw new Error(iconutil.stderr?.toString() || 'iconutil failed')

writeFileSync(join(here, '.build/PetBuildConfig.h'), petBuildConfig())
buildWorkFiles(macos)
buildWorkShell(macos)
buildWorkVisual(macos)
buildWorkBrowser(macos)
buildWorkJev(macos, resources, contents)
buildWorkWait(macos)
buildWorkAgent(macos)
cpSync(join(root, 'app/desktop/work/skills'), join(resources, 'skills'), { recursive: true })
buildWorkIssue(macos)
buildWorkTask(macos)
buildWorkPanel(macos)
buildWorkPage(join(resources, 'work.html'))
buildAppearance(resources)
buildWelcome(resources)

writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>ChonkyFishPet</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundleIdentifier</key><string>local.chonkyfish.pet</string>
<key>CFBundleName</key><string>大肥鱼</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSMicrophoneUsageDescription</key><string>工作台仅在你点击麦克风后录音，用于语音输入。</string>
<key>NSSpeechRecognitionUsageDescription</key><string>将语音转成工作台草稿。优先在本机识别，不支持时会使用 Apple 的语音识别服务。</string>
<key>NSFocusStatusUsageDescription</key><string>允许大肥鱼在你开启专注模式时静默工作提醒。</string>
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
  '-framework', 'CoreGraphics',
  '-framework', 'ImageIO',
  '-framework', 'UniformTypeIdentifiers',
  '-framework', 'QuickLookUI',
  '-larchive',
  '-framework', 'Intents',
  '-framework', 'AVFoundation',
  '-framework', 'Speech',
  '-framework', 'Accelerate',
  '-I', join(here, '.build'),
  '-o', join(macos, 'ChonkyFishPet'),
  ...[
    'WorkHostProcess.m',
    'WorkWindow.m',
    'WorkTerminal.m',
    'WorkTabMenu.m',
    'WorkComposer.m', 'WorkApplicationIcon.m', 'WorkDetails.m',
    'PanelAppearance.m',
    'PanelWelcome.m',
    'WorkDictation.m',
    'WorkPreviewFiles.m',
    'WorkPreviewOffice.m',
    'WorkBrowser.m',
    'WorkMiniPlayer.m',
    'WorkFilePanel.m',
    'WorkVisualStore.m',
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
