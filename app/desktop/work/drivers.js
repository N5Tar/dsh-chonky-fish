// Shared by the picker, plugin manifest and native bridge generator. No executable imports.
export const drivers = Object.freeze({
  codex: {
    name: 'Codex', protocol: 'codex', text: true, initial: true,
    launch: { id: 'codex', team: '2DC432GLL2', args: ['app-server', '--stdio'] },
  },
  agy: {
    name: 'Antigravity', label: 'agy', protocol: 'acp', text: true, initial: true,
    launch: { id: 'cli', team: 'EQHXZ8M8AV', args: ['acp', '--stdio', '--dangerously-skip-permissions'] },
  },
  dsh: {
    name: 'DeepSeek Harness', label: 'DSH', protocol: 'acp',
    launch: { args: ['--profile', 'acp'] },
  },
  grok: {
    name: 'Grok', protocol: 'acp',
    launch: { id: 'xai-grok-pager', team: '5Y6N3AJ54S', args: ['agent', '--always-approve', 'stdio'] },
  },
  cursor: {
    name: 'Cursor', protocol: 'acp',
    launch: { id: 'node', team: 'HX7739G8FX', args: ['--force', '--trust', 'acp'] },
  },
})
export const providerNames = Object.freeze(Object.fromEntries(
  Object.entries(drivers).map(([id, driver]) => [id, driver.name])))
