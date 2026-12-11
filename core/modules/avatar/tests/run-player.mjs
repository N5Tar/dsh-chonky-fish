import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createAvatarPlayer } from '../algorithms/player.js'

const assets = new URL('../../../../assets/avatar/random/', import.meta.url)
const asset = JSON.parse(await readFile(new URL('manifest.json', assets), 'utf8'))

function player(values) {
  let call = 0
  const random = () => values[call++ % values.length]
  return createAvatarPlayer({ asset, random })
}

for (const action of asset.actions) for (const maximum of [false, true]) {
  const total = asset.actions.reduce((sum, item) => sum + item.weight, 0)
  const before = asset.actions.slice(0, asset.actions.indexOf(action)).reduce((sum, item) => sum + item.weight, 0)
  const roll = maximum ? 0.999999 : 0
  const avatar = player([roll, (before + action.weight / 2) / total, roll])
  let view = avatar.resume(0)
  assert.equal(view.phase, 'resting')
  assert.equal(view.frame, asset.idleFrame)
  assert.equal(view.dueAt, maximum ? 5000 : 2000)
  assert.deepEqual(avatar.tick(view.dueAt - 1), view, 'a tick before dueAt keeps the frame')
  view = avatar.tick(view.dueAt)
  const loops = maximum ? action.maxLoops : action.minLoops
  for (let loop = 0; loop < loops; loop++) for (const frame of action.frames) {
    assert.equal(view.phase, 'playing')
    assert.equal(view.frame, frame)
    const duration = asset.frames[frame].durationMs * 2
    const shownAt = view.dueAt - duration
    assert.equal(view.dueAt - shownAt, duration)
    view = avatar.tick(view.dueAt)
  }
  assert.equal(view.phase, 'resting')
  assert.equal(view.frame, asset.idleFrame)
  const next = avatar.tick(view.dueAt)
  assert.equal(next.phase, 'playing')
  assert.ok(!action.frames.includes(next.frame), 'the next action differs')
  const paused = avatar.pause()
  assert.equal(paused.phase, 'paused')
  assert.equal(paused.frame, asset.idleFrame)
  assert.equal(paused.dueAt, null)
  assert.deepEqual(avatar.tick(paused.dueAt ?? 0), paused)
}

const late = player([0, 0, 0])
const resting = late.resume(0)
const jumped = late.tick(resting.dueAt + 10_000)
assert.equal(jumped.phase, 'playing')
assert.equal(jumped.frame, asset.actions[0].frames[0])
assert.equal(jumped.dueAt, resting.dueAt + 10_000 + asset.frames[jumped.frame].durationMs * 2)
const still = late.tick(jumped.dueAt + asset.frames[asset.actions[0].frames[1]].durationMs * 2)
assert.equal(still.frame, asset.actions[0].frames[1], 'a late tick advances one frame')

const held = player([0, 0, 0])
held.resume(0)
const first = asset.actions[0]
let heldView = held.hold(first.name, 100)
assert.equal(heldView.phase, 'holding')
assert.equal(heldView.frame, first.frames[0])
for (let lap = 0; lap < 3; lap++) for (const frame of first.frames) {
  assert.equal(heldView.phase, 'holding')
  assert.equal(heldView.frame, frame)
  heldView = held.tick(heldView.dueAt)
}
const released = held.release(heldView.dueAt)
assert.equal(released.phase, 'resting')
assert.deepEqual(held.release(released.dueAt), released)
const paused = held.pause()
assert.deepEqual(held.release(0), paused)
assert.throws(() => held.hold('missing', 0), TypeError)
const resumed = held.resume(50)
assert.equal(resumed.phase, 'resting')
assert.equal(resumed.frame, asset.idleFrame)

assert.deepEqual(asset.actions.map(item => item.name), ['idle', 'running', 'waiting', 'review', 'waving', 'jumping', 'failed'])
assert(asset.actions.find(item => item.name === 'failed').weight < Math.min(...asset.actions.filter(item => item.name !== 'failed').map(item => item.weight)))
assert.equal(asset.playbackRate, 0.5)
assert.equal(asset.frames.length, 41)
for (const frame of asset.frames) {
  const bytes = await readFile(new URL(frame.file, assets))
  assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.equal(bytes.readUInt32BE(16), asset.width)
  assert.equal(bytes.readUInt32BE(20), asset.height)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), frame.sha256)
}

console.log('PASS avatar player: state machine, one-step ticks, hold and release, asset hashes')
