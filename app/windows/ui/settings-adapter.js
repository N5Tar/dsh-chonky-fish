const threadId = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i

// The panel owns its section defaults, menus, branch and project operations.
// Only preferences and opening an installed application are native concerns.
export function installWindowsSettings(grants, port) {
  if (!grants.includes('work.details')) return
  const storageKey = 'WorkThreadDetails'
  const icon = svg => 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' + svg + '</svg>')
  const editors = [
    {id:'explorer',label:'资源管理器',icon:icon('<path fill="#daa52f" d="M2 4h8l3 3h9v13H2z"/>')},
    {id:'powershell',label:'PowerShell',terminal:true,icon:icon('<rect x="1" y="3" width="22" height="18" rx="3" fill="#2864bc"/><path stroke="white" fill="none" stroke-width="2" d="M6 7l5 5-5 5m7 0h5"/>')},
  ]
  let settings = {}
  try { settings = JSON.parse(localStorage.getItem(storageKey)) || {} } catch {}
  const prefs = {settings,editors,folderId:'explorer',folderLabel:'在资源管理器中显示'}
  return { async postMessage(input) {
    const { action,key,value } = input
    if (action === 'settings') return prefs
    if (action !== 'save') return port.postMessage(input)
    if (!(key === 'preferred' && editors.some(e => e.id === value) ||
      key === 'hidden' && Array.isArray(value) && value.every(item => typeof item === 'string') ||
      threadId.test(key) && typeof value === 'boolean')) throw new Error('无法保存显示偏好。')
    prefs.settings = {...prefs.settings,[key]:value}
    localStorage.setItem(storageKey, JSON.stringify(prefs.settings))
    return true
  } }
}
