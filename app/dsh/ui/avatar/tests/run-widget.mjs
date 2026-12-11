import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const widget = await readFile(new URL('../widget.js', import.meta.url), 'utf8')
const build = await readFile(new URL('../../../build.mjs', import.meta.url), 'utf8')
assert.match(widget, /ChonkyFishAvatar\.createAvatarPlayer/)
assert.match(widget, /prefers-reduced-motion: reduce/)
assert.match(widget, /visibilitychange/)
assert.match(widget, /removeEventListener/)
assert.match(widget, /player\.pause\(Date\.now\(\)\)/)
assert.match(widget, /clearTimeout/)
assert.match(widget, /image\.decode\(\)/)
assert.match(widget, /pointer-events:none/)
assert.match(widget, /pointer-events:auto/)
assert.match(build, /name: 'shell.overlay', id: 'chonkyfish-avatar'/)
assert.match(build, /globalName: 'ChonkyFishAvatar'/)
assert.doesNotMatch(widget, /innerHTML|setInterval/)
console.log('PASS avatar widget: overlay, visibility, and dueAt scheduling')
