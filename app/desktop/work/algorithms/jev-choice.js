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

// Parallel merge-tournament (归并法): divide candidates into chunks of at most
// maxOptions - 1, evaluate up to worker.capacity chunks concurrently (packed
// into one GPU decode batch), collect non-defer winners in source order, and
// recursively merge until a single winner (or defer) remains.
export async function chooseAction(worker, { state, question, choices }, signal) {
  signal?.throwIfAborted()
  const defer = choices.at(-1)
  if (defer?.op !== 'defer') throw Error('缺少交还智能体的选项')
  let candidates = choices.slice(0, -1)
  let width = DESKTOP.work.browserControl.jev.maxOptions - 1
  const concurrency = Math.max(1, Number.isInteger(worker?.capacity) ? worker.capacity : 1)
  let ms = 0

  while (candidates.length) {
    const winners = []
    let offset = 0
    while (offset < candidates.length) {
      signal?.throwIfAborted()
      const wave = []
      let end = offset
      while (wave.length < concurrency && end < candidates.length) {
        const group = candidates.slice(end, end + width)
        wave.push(group)
        end += group.length
      }
      let outcomes
      try {
        outcomes = await Promise.all(wave.map(async group => {
          const labels = group.map(action => action.label)
          labels.push(defer.label)
          const answer = await ask(worker, state, question, labels, signal)
          return { group, labels, answer }
        }))
      } catch (error) {
        signal?.throwIfAborted()
        // The native encoder already shortened the page to fit its context.
        // Retry from the current offset with smaller chunks, never skip an option.
        if (error?.code !== 'JEV_INPUT') throw error
        const largest = Math.max(...wave.map(g => g.length))
        if (largest <= 1) return { action: defer, ms }
        width = Math.ceil(largest / 2)
        continue
      }
      signal?.throwIfAborted()
      for (const { group, labels, answer } of outcomes) {
        const { index } = answer
        if (!Number.isInteger(index) || index < 0 || index >= labels.length) throw Error('本地决策返回无效选项')
        ms += answer.ms ?? 0
        if (index < group.length) winners.push(group[index])
      }
      offset = end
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
