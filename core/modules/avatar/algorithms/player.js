/**
 * Avatar playback. The caller owns the clock and passes `now` in milliseconds.
 * `dueAt` is an absolute time on that same clock. One `tick` never skips a frame.
 */
function integer(random, min, max) {
  return min + Math.floor(random() * (max - min + 1))
}

export function createAvatarPlayer({ asset, random = Math.random }) {
  let phase = 'paused'
  let frame = asset.idleFrame
  let dueAt = null
  let previous = null
  let action = null
  let position = 0
  let loops = 0

  const duration = index => asset.frames[index].durationMs / asset.playbackRate
  const snapshot = () => ({ phase, frame, dueAt })

  function beginRest(now) {
    phase = 'resting'
    frame = asset.idleFrame
    action = null
    dueAt = now + integer(random, asset.waitMinMs, asset.waitMaxMs)
    return snapshot()
  }

  function beginAction(next, now, holding) {
    action = next
    previous = next.name
    position = 0
    loops = holding ? 0 : integer(random, next.minLoops, next.maxLoops)
    phase = holding ? 'holding' : 'playing'
    frame = next.frames[0]
    dueAt = now + duration(frame)
    return snapshot()
  }

  function pickAction() {
    const choices = asset.actions.filter(item => item.name !== previous)
    const pool = choices.length ? choices : asset.actions
    const total = pool.reduce((sum, item) => sum + item.weight, 0)
    let pick = random() * total
    let chosen = pool[pool.length - 1]
    for (const item of pool) {
      pick -= item.weight
      if (pick < 0) { chosen = item; break }
    }
    return chosen
  }

  function advance(now) {
    if (phase === 'resting') return beginAction(pickAction(), now, false)
    const frames = action.frames
    if (position + 1 < frames.length) {
      position += 1
      frame = frames[position]
      dueAt = now + duration(frame)
      return snapshot()
    }
    if (phase === 'holding' || loops > 1) {
      if (phase === 'playing') loops -= 1
      position = 0
      frame = frames[0]
      dueAt = now + duration(frame)
      return snapshot()
    }
    return beginRest(now)
  }

  return {
    resume(now) { return beginRest(now) },
    pause() {
      phase = 'paused'
      frame = asset.idleFrame
      dueAt = null
      action = null
      return snapshot()
    },
    tick(now) {
      if (phase === 'paused' || dueAt == null || now < dueAt) return snapshot()
      return advance(now)
    },
    hold(name, now) {
      const next = asset.actions.find(item => item.name === name)
      if (!next) throw new TypeError('Unknown avatar action')
      return beginAction(next, now, true)
    },
    release(now) {
      if (phase === 'resting' || phase === 'paused') return snapshot()
      return beginRest(now)
    },
  }
}
