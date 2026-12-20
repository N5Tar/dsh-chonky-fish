import { DESKTOP } from '../../../../core/contracts/spec.js'

// The native worker is shared across turns. Stop waiting on cancellation, but
// still consume its eventual reply (including rejection) without acting on it.
async function ask(worker, state, question, labels, signal) {
  signal?.throwIfAborted()
  let abort
  try {
    return await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal?.addEventListener('abort', abort, { once: true })
      Promise.resolve(worker.decide(state, question, labels, ...(signal ? [signal] : []))).then(resolve, reject)
    })
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

export async function chooseAction(worker, { state, question, choices }, signal) {
  signal?.throwIfAborted()
  const defer = choices.at(-1)
  if (defer?.op !== 'defer') throw Error('缺少交还智能体的选项')
  let candidates = choices.slice(0, -1)
  let width = DESKTOP.work.browserControl.jev.maxOptions - 1
  let ms = 0
  // Compare winners in their original order. A defer eliminates only the
  // current group. Scores from different prompts are not comparable.
  while (candidates.length) {
    const winners = []
    for (let offset = 0; offset < candidates.length;) {
      const group = candidates.slice(offset, offset + width)
      const labels = group.map(action => action.label)
      labels.push(defer.label)
      let answer
      try {
        answer = await ask(worker, state, question, labels, signal)
      } catch (error) {
        signal?.throwIfAborted()
        // The native encoder already shortened the page to fit its context.
        // Retry the same offset with fewer intact labels, never skip an action.
        if (error?.code !== 'JEV_INPUT') throw error
        if (group.length === 1) return { action: defer, ms }
        width = Math.ceil(group.length / 2)
        continue
      }
      signal?.throwIfAborted()
      const { index } = answer
      if (!Number.isInteger(index) || index < 0 || index >= labels.length) throw Error('本地决策返回无效选项')
      ms += answer.ms ?? 0
      if (index < group.length) winners.push(group[index])
      offset += group.length
    }
    if (winners.length < 2) return { action: winners[0] ?? defer, ms }
    // Even two alternatives plus defer may not fit. If every single-option
    // comparison passed, there is no fair winner and repeating cannot help.
    if (winners.length === candidates.length) break
    width = Math.max(2, width)
    candidates = winners
  }
  return { action: defer, ms }
}
