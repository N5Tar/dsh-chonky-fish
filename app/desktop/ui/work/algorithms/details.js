export function cardLayout(width,height,limits) {
  const {cardWidth,cardGap,clearance,minChatWidth,minCardHeight} = limits
  const space = cardWidth + cardGap + clearance
  const inline = width - space - 23 >= minChatWidth && height - 2 * cardGap >= minCardHeight
  // The gap to the chat column includes its own trailing gutter.
  return {inline,inset:inline ? space-23 : 0}
}

export function gitOptions(git) {
  if (!git.repo) return ['init']
  const options = []
  if (git.dirty && !git.conflicts) {
    options.push('commit')
    if (git.remote && git.branch && !git.behind) {
      options.push('commitPush')
      if (git.forge && !git.pr) options.push('commitPushPR')
    }
  }
  if (!git.remote && git.head) options.push('publish')
  if (git.behind && !git.ahead) options.push('pull')
  if (git.remote && git.branch && git.head && !git.behind && (git.ahead || !git.upstream)) {
    options.push('push')
    if (git.forge && !git.primary && !git.pr) options.push('pushPR')
  }
  if (git.forge && !git.primary && !git.pr && git.outgoing && git.upstream && !git.ahead) options.push('pr')
  return options
}

export function keyChord(event) {
  return [event.metaKey && 'cmd',event.ctrlKey && 'ctrl',event.altKey && 'alt',event.shiftKey && 'shift',
    event.key.toLowerCase()].filter(Boolean).join('+')
}

export function groupAgents(messages) {
  const running = [], finished = []
  for (const item of messages || []) {
    if (item.role !== 'agent') continue
    if (item.status === 'running') running.push(item)
    else finished.push(item)
  }
  return { running, finished: finished.reverse() }
}
