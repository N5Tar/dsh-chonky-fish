// Check the complete graph before issuing any command. Client task names are
// correlation labels only. They never select the host session or a browser tab.
export function browserTasks(tasks, validate) {
  if (!Array.isArray(tasks) || !tasks.length) throw Error('Expected independent browser tasks')
  const byId = new Map()
  const entries = tasks.map(item => {
    const { id, dependsOn = [], ...command } = item ?? {}
    if (typeof id !== 'string' || !id.trim() || byId.has(id) || !Array.isArray(dependsOn))
      throw Error('Invalid or duplicate browser task ID')
    if (!['open','navigate','act','execute','snapshot','wait_for'].includes(command.operation) ||
        command.includeImage || command.returnScreenshot || command.action === 'upload' || command.paths || command.tasks)
      throw Error('Use a single browser command for this operation')
    const opensFreshTab = command.operation === 'open' ||
      (command.operation === 'execute' && (typeof command.url === 'string' || command.target?.kind === 'environment-port') && !command.tabId)
    if (opensFreshTab) {
      if (command.tabId != null || command.reuseExistingTab === true) throw Error('Parallel open requires a new tab')
      command.reuseExistingTab = false
    } else if (!command.tabId) throw Error('Specify an explicit tabId for each task')
    validate(command)
    const entry = { id, dependsOn, command }
    byId.set(id, entry)
    return entry
  })
  const checked = new Set(), visiting = new Set()
  function visit(id) {
    if (checked.has(id)) return
    if (visiting.has(id) || !byId.has(id)) throw Error('Invalid browser task dependency')
    visiting.add(id)
    for (const parent of byId.get(id).dependsOn) visit(parent)
    visiting.delete(id)
    checked.add(id)
  }
  for (const {id} of entries) visit(id)
  return byId
}
