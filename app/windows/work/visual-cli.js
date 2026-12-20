import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve, isAbsolute } from 'node:path'
import { DESKTOP } from '../../../core/contracts/spec.js'

const { work } = DESKTOP
async function main() {
  const [action, input, extra] = process.argv.slice(2)
  const root = process.env.CHONKYFISH_VISUAL_DIR
  if (!['render','preview'].includes(action) || !input || extra || !isAbsolute(root) ||
      realpathSync.native(root) !== root || !lstatSync(root).isDirectory()) throw new Error()
  const source = input === '-' ? process.stdin : createReadStream(resolve(input))
  const chunks = []
  let size = 0
  for await (const chunk of source) {
    if ((size += chunk.length) > work.visualMaxBytes) throw new Error()
    chunks.push(chunk)
  }
  const html = new TextDecoder('utf8', {fatal:true}).decode(Buffer.concat(chunks))
  if (!html.trim() || html.includes('\0')) throw new Error()
  if (action === 'render') {
    writeFileSync(join(root, randomUUID() + '.html'), html, {flag:'wx'})
    return {published:true}
  }
  const app = join(dirname(process.execPath), DESKTOP.windows.workTools.app)
  const result = await new Promise((ok, fail) => {
    const child = execFile(app, ['--visual-preview'], {windowsHide:true, timeout:work.visualPreview.timeoutMs,
      maxBuffer:work.maxImageBytes * 2, cwd:dirname(app),
      env:Object.fromEntries(['SystemRoot','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramFiles','ProgramData']
        .map(key => [key,process.env[key]]))}, (error,stdout) => error ? fail(error) : ok(stdout))
    child.stdin.on('error',fail)
    child.stdin.end(html)
  })
  const {png, height, consoleMessages} = JSON.parse(result)
  const screenshotPath = join(root,randomUUID() + '.png')
  writeFileSync(screenshotPath,Buffer.from(png,'base64'),{flag:'wx'})
  return {screenshotPath,height,consoleMessages}
}

main().then(value => console.log(JSON.stringify(value)), () => {
  console.error('FishVisual preview or render failed. Check the HTML and current work turn.')
  process.exitCode = 1
})
