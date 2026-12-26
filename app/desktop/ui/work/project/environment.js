import { t } from '../../i18n.js'

function element(tag, text, className = '') {
  const item = document.createElement(tag)
  item.className = className
  item.textContent = text
  return item
}

export function connectionEnvironment({ request, projectId, draft, current, initial, login, verified }) {
  let state = initial, managing = false, confirming = false, busy = false, notice = '', until = 0, timer
  let generation = 0, host, form, lastError = '', waiting = '', url = '', owner = ''
  const live = serial => serial === generation && current() && draft.adapter === 'github'
  const message = key => t('tasks.env.' + key)
  function stop() {
    clearTimeout(timer)
    waiting = ''
  }
  function watch(kind) {
    stop()
    waiting = kind
    url = draft.repositoryUrl.trim()
    until = Date.now() + state.timeoutMs
    notice = kind === 'auth' ? 'waitingAuth' : 'waitingInstall'
    render()
    schedule()
  }
  function schedule() {
    clearTimeout(timer)
    if (!live(generation) || !waiting) return
    if (Date.now() >= until) {
      stop()
      notice = 'expired'
      render()
    } else timer = setTimeout(() => check(true), state.pollMs)
  }
  async function check(automatic = false) {
    const serial = generation
    if (!live(serial) || busy) return
    if (automatic && (document.hidden || document.hasFocus?.() === false)) return schedule()
    const previous = waiting
    clearTimeout(timer)
    busy = true
    confirming = false
    if (!automatic) { notice = 'checking'; render() }
    try {
      const next = await request('environment', { projectId })
      if (!live(serial)) return
      state = next
      if (!state.gh && previous === 'install' && !state.failed) {
        notice = 'waitingInstall'
        return
      }
      if (previous === 'install') stop()
      if (previous === 'install' && state.failed && !state.gh) { notice = 'failed'; return }
      if (managing && !previous) { notice = 'inspected'; return }
      if (!state.gh && !state.tokenAvailable) {
        notice = state.failed ? 'failed' : ''
        stop()
        return
      }
      const target = draft.repositoryUrl.trim()
      if (!target || (previous && target !== url)) { stop(); notice = 'checked'; return }
      const result = await request('testConnection', { projectId, config: { adapter: 'github', repositoryUrl: target } })
      if (!live(serial) || draft.repositoryUrl.trim() !== target) return
      stop()
      owner = result.authenticatedUser
      notice = 'verified'
      verified(result)
    } catch (cause) {
      if (!live(serial)) return
      if (previous === 'auth' && cause.code === 'AUTH_REQUIRED') { notice = 'waitingAuth'; return }
      stop()
      notice = ({ AUTH_REQUIRED:'login', GH_NOT_INSTALLED:'missing', NOT_FOUND:'access', TIMEOUT:'timeout',
        INVALID_REPOSITORY_URL:'url' })[cause.code] || 'checkFailed'
    } finally {
      if (live(serial)) { busy = false; render(); schedule() }
    }
  }
  async function start(action) {
    const serial = generation
    if (!live(serial) || busy) return
    busy = true
    confirming = false
    stop()
    render()
    try {
      const result = await request(action, { projectId })
      if (!live(serial)) return
      if (result?.started) watch('install')
      else notice = 'failed'
    } catch { if (live(serial)) notice = 'failed' }
    finally { if (live(serial)) { busy = false; render() } }
  }
  function render() {
    if (!host) return
    host.replaceChildren()
    form.classList.toggle('task-manage-env', managing)
    const button = (text, fn, primary = false) => {
      const control = element('button', text, 'cf-btn is-sm ' + (primary ? 'is-primary' : 'is-ghost'))
      control.type = 'button'
      control.disabled = busy
      control.addEventListener('click', fn)
      return control
    }
    const header = element('div', '', 'task-env-line')
    header.append(element('strong', message(managing ? 'tools' : 'heading')),
      button(message(managing ? 'back' : 'tools'), () => { managing = !managing; render() }))
    host.append(header)
    const row = (title, status, ready) => {
      const line = element('div', '', 'task-env-line')
      line.append(element('span', title), element('span', status, ready ? 'task-env-ok' : 'task-muted'))
      host.append(line)
    }
    row('Git', message(state.git ? 'ready' : state.gitPresent ? 'gitBlocked' : 'notFound'), state.git)
    row('GitHub CLI (gh)', message(state.gh ? 'ready' : 'notFound'), state.gh)
    if (managing) {
      row(message('manager'), state.manager || message('notFound'), !!state.manager)
      row(message('system'), state.platform === 'windows' ? 'Windows' : 'macOS', false)
    }
    if (!state.gh) {
      const box = element('div', '', 'task-env-guide')
      box.append(element('p', message(state.tokenAvailable ? 'token' : 'reason')))
      if (confirming) {
        box.append(element('code', state.command), element('p', message('permission')),
          button(message('confirm'), () => start('installGh'), true),
          button(t('tasks.cancel'), () => { confirming = false; render() }))
      } else if (!waiting && !state.running) {
        if (state.manager) box.append(button(message('install'), () => { confirming = true; render() }, true))
        box.append(button(message('download'), () => start('openGhDownload')))
      }
      host.append(box)
    }
    const user = owner || draft.connected?.authenticatedUser
    row(message('account'), user || message('pending'), !!user)
    if (!state.gh && managing && state.expectedPath) host.append(element('code', state.expectedPath))
    if (!notice && state.running) host.append(element('p', message('running'), 'task-env-notice'))
    if (notice) host.append(element('p', message(notice), 'task-env-notice'))
    const actions = element('div', '', 'task-env-actions')
    if (state.gh && (!user || notice === 'login' || notice === 'access') && !waiting && (managing || lastError !== 'AUTH_REQUIRED') && draft.repositoryUrl.trim())
      actions.append(button(t('tasks.loginGitHub'), login, true))
    if (waiting) actions.append(button(message('stop'), () => { stop(); notice = ''; render() }))
    actions.append(button(t('tasks.retryDetect'), () => check()))
    host.append(actions)
  }
  return {
    mount(container, code, wrapper) {
      host = container
      form = wrapper
      lastError = code
      render()
    },
    loginStarted: () => watch('auth'),
    reset() { generation++; busy = false; stop(); owner = ''; notice = ''; confirming = false; render() },
    close() { generation++; busy = false; confirming = false; notice = ''; stop() },
  }
}
