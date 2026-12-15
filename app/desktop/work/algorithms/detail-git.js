// Same priorities as ThreadDetailsPanel's GitActionsControl.
export function quickAction({ repo, dirty, remote, branch, primary, behind, ahead, pr, outgoing, forge, upstream, conflicts, head }) {
  if (!repo) return 'init'
  if (conflicts) return 'conflict'
  if (!branch) return dirty ? 'commit' : 'detached'
  const propose = forge && !primary && !pr
  if (dirty) return behind || !remote ? 'commit' : propose ? 'commitPushPR' : 'commitPush'
  if (!head) return 'clean'
  if (!remote) return 'publish'
  if (behind) return ahead ? 'diverged' : 'pull'
  if (ahead || !upstream) return propose ? 'pushPR' : 'push'
  return propose && outgoing ? 'pr' : 'clean'
}

export function parseChanges(status, stats, maxFiles) {
  const dirty = status.split('\0').filter(Boolean).map(s => ({ path:s.slice(3), status:s.slice(0,2) }))
  const files = []
  let added = 0, deleted = 0
  for (const row of stats.split('\0')) {
    if (!row) continue
    const [, a, d, path] = row.match(/^([^\t]+)\t([^\t]+)\t([\s\S]+)$/)
    const file = { path, added:Number(a)||0, deleted:Number(d)||0, binary:a === '-' }
    added += file.added
    deleted += file.deleted
    files.push(file)
  }
  return { added, deleted, count:files.length, files:files.slice(0,maxFiles),
    dirty:dirty.length, entries:dirty.slice(0,maxFiles), conflicts:dirty.some(f=>/U|AA|DD/.test(f.status)) }
}
