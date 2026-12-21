import { connectTool as connect } from '../tool-socket.js'
import { copyFileSync, constants, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function fail(error) {
  console.error(JSON.stringify({ error: error.message || String(error) }))
  process.exitCode = 1
}

function main() {
  const [, , verb = 'help', raw = '{}'] = process.argv
  const operation = verb.replace(/^preview_/, '')
  if (operation === 'help' || operation === '--help') return console.log([
    'FishBrowser <operation> [JSON object or - to read stdin]. Optional tabId, timeoutMs. Commands also accept the preview_ prefix.',
    'status   List tabs in the work thread and show control, viewport and loading state.',
    'Tabs remain usable in the background during this turn. Keep using the same tabId when visibility changes.',
    'parallel (Windows) {"tasks":[{"id":"A","operation":"open","url":"https://a.example/"},{"id":"B","operation":"open","url":"https://b.example/"}]}',
    'Parallel open reuses idle work tabs. Set keepTab:true for persistent pages. Use dependsOn for prerequisites and snapshot with the returned tabId to restore archived pages by URL. Use steps on open or act when local decisions are available.',
    'open     {"url":"https://example.org","reuseExistingTab":false} or {"url":"http://localhost:3000","steps":[...]} or {"target":{"kind":"environment-port","port":3000,"path":"/"}}',
    'navigate {"url":"https://example.org"}',
    'resize   {"mode":"preset","preset":"iphone-12-pro","orientation":"landscape"} | {"mode":"freeform","width":1280,"height":800} | {"mode":"fill"}',
    'set_appearance {"colorScheme":"dark"} | light | system',
    'snapshot {"includeImage":true} returns text, accessibilityTree refs and a temporary screenshotPath. To keep a PNG use {"save":true,"path":"page.png"}.',
    'Use act for interactions. The floating preview or sidebar shows an automatic pointer outside the page and its screenshots.',
    'act      {"action":"click","locator":"aria-ref=REF"} or {"action":"click","target":"Submit button"} (JEV semantic match) or {"steps":[{"action":"type","target":"Username","text":"admin","clear":true},{"action":"click","target":"Login"}]}',
    'act      {"action":"type","selector":"#query","text":"hello","clear":true} | {"action":"press","key":"Enter"}',
    'act      {"action":"select","locator":"aria-ref=REF","values":["red"]} | {"action":"scroll","deltaY":500}',
    'act      {"action":"hover","locator":"aria-ref=REF"} | {"action":"drag","source":"#from","target":"#to"}',
    'act      {"action":"upload","selector":"input[type=file]","paths":["/absolute/path"]} only for files the user asks to upload.',
    'act      {"action":"back"} | {"action":"forward"} | {"action":"reload"}',
    'wait_for {"text":"Ready","urlIncludes":"/results","selector":"main"} matches all given conditions.',
    'evaluate {"expression":"document.title"} returns a JSON value from the website.',
    'handoff  Give control to the person in this tab. They can return it in the mini player or sidebar.',
    'close    Close the targeted browser tab.',
  ].join('\n'))
  const path = process.env.CHONKYFISH_BROWSER_SOCKET
  if (!path) throw new Error('Run in an active ChonkyFish work turn.')
  const input = JSON.parse(raw === '-' ? readFileSync(0, 'utf8') : raw)
  const { path: savePath, ...fields } = input
  const message = JSON.stringify({ ...fields, operation })
  if (Buffer.byteLength(message) > __BROWSER_LIMIT__) throw new Error('Browser command too large')
  // Keep the request side open. A host seeing EOF can immediately stop work.
  const socket = connect(path, () => socket.write(message + '\n'))
  let response = ''
  socket.setEncoding('utf8')
  socket.setTimeout(__BROWSER_TIMEOUT__, () => socket.destroy(new Error('Browser timed out')))
  socket.on('error', fail)
  socket.on('data', part => {
    // Only the authenticated host can acknowledge a multi-step delegation.
    if (!response && part.startsWith('\n')) {
      socket.setTimeout(0)
      part = part.slice(1)
    }
    response += part
  })
  socket.on('end', () => {
    try {
      if (!response) throw new Error('The browser session ended')
      const result = JSON.parse(response)
      if (result.error) return fail(result.error)
      if (operation === 'snapshot' && fields.save && result.screenshotPath) {
        const output = resolve(savePath || ('browser-' + Date.now() + '.png'))
        copyFileSync(result.screenshotPath, output, constants.COPYFILE_EXCL)
        result.screenshotPath = output
      }
      console.log(JSON.stringify(result))
    } catch (error) { fail(error) }
  })
}
try { main() } catch (error) { fail(error) }
