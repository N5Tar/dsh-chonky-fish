const stages = { downloading: '正在下载', verifying: '正在校验', loading: '正在加载' }
const megabytes = bytes => (bytes / 1_000_000).toFixed(1) + ' MB'

export function mountQuickDecision(pane, request) {
  const find = selector => pane.querySelector(selector)
  const badge = find('.cf-pill'), button = find('.quick-row > button'), toggle = find('input[type=checkbox]')
  const modes = [...pane.querySelectorAll('.quick-modes button')], idle = find('.quick-idle')
  const hardware = find('.quick-hardware'), runtime = find('.quick-runtime'), fallback = find('.quick-fallback')
  const progress = find('progress'), detail = find('.quick-progress small')
  const error = find('.quick-error'), download = find('.quick-download'), permission = find('.quick-permission')
  const routing = find('.quick-state')
  const parallelism = find('.quick-parallelism')
  let timer, revision = 0, selected

  function devices(state, blocked) {
    selected = state.mode
    const { gpu, detecting, backend, switching } = state
    const gpuApi = state.gpuBackend || 'GPU'
    hardware.textContent = detecting ? '正在检测显卡…' : gpu ? gpu + (selected === 'auto' ? ' · 自动优先使用 GPU' : ' · ' + gpuApi) :
      state.mode ? '未检测到可用的 ' + gpuApi + ' 显卡，自动模式将使用 CPU。' : ''
    runtime.textContent = 'Q8 量化' + (backend ? ' · ' + backend.toUpperCase() + ' 推理' : '')
    fallback.hidden = !switching && !(state.fallback && backend === 'cpu')
    fallback.textContent = switching ? '当前操作结束后切换设备。' : 'GPU 启动失败，已切换到 CPU。'
    for (const b of modes) {
      const active = b.dataset.mode === selected
      b.setAttribute('aria-pressed', String(active))
      b.classList.toggle('is-active', active)
      b.disabled = blocked || (b.dataset.mode === 'gpu' && !gpu)
      b.onclick = () => { if (selected !== b.dataset.mode) configure(b.dataset.mode) }
    }
    if (!idle.options.length && state.idleOptions) {
      for (const minutes of state.idleOptions) idle.add(new Option(minutes ? minutes + ' 分钟' : '永不卸载', minutes))
    }
    if (state.idleMinutes != null && idle.value !== String(state.idleMinutes)) idle.value = state.idleMinutes
    idle.disabled = blocked
    if (!parallelism.options.length && state.maxTabs) {
      for (let n=1; n<=state.maxTabs; n++) parallelism.add(new Option(n===1?'1 · 串行':String(n),n))
    }
    if (state.parallelism && parallelism.value !== String(state.parallelism)) parallelism.value=state.parallelism
    parallelism.disabled=blocked
  }

  function showProgress({ phase, received, total }) {
    progress.parentElement.hidden = !stages[phase]
    if (!stages[phase]) return
    if (phase === 'downloading' && total > 0) {
      progress.max = total
      progress.value = received
      detail.textContent = Math.floor(progress.position * 100) + '% · ' + megabytes(received) + ' / ' + megabytes(total)
    } else {
      progress.removeAttribute('value')
      detail.textContent = phase === 'downloading' ? '已下载 ' + megabytes(received) : ''
    }
  }

  function render(state) {
    const { phase, running, installed, enabled, allowed } = state
    const busy = !!stages[phase], offline = phase === 'offline', retry = phase === 'error'
    const labels = {
      pending: '正在读取…', offline: '状态未知', absent: '未安装', idle: '已安装 · 未启动',
      ready: running ? '已安装 · 运行中' : '已安装 · 未启动',
      sleeping: '已休眠 · 按需唤醒',
      error: installed ? '已安装 · 异常' : '安装失败',
    }
    const label = stages[phase] || labels[phase]
    if (badge.textContent !== label) badge.textContent = label
    badge.className = 'cf-pill ' + (offline || retry ? 'is-danger' : busy ? 'is-accent' : running ? 'is-ok' : '')
    download.hidden = phase !== 'absent' && !(retry && !installed)
    if (!download.hidden) download.querySelector('span').textContent = state.total ? '约 ' + Math.round(state.total / 1_000_000) + ' MB' : ''
    permission.hidden = allowed !== false
    error.hidden = !state.error
    error.textContent = state.error || ''
    const cancel = busy && state.cancellable
    button.hidden = !(offline || cancel || retry || phase === 'absent')
    button.disabled = !offline && !cancel && !allowed
    button.classList.toggle('is-primary', !cancel)
    button.classList.toggle('is-secondary', cancel)
    button.textContent = offline ? '刷新状态' : cancel ? '取消安装' : retry ? '重试' : '一键安装'
    button.onclick = () => send(offline ? 'status' : cancel ? 'cancel' : retry && installed ? 'enable' : 'install')
    toggle.checked = !!enabled
    routing.textContent = offline || phase === 'pending' ? '' : enabled ? '已开启' : '已关闭'
    const canEnable = allowed && installed && (phase === 'idle' || (phase === 'ready' && running))
    toggle.disabled = !enabled && !canEnable
    showProgress(state)
    devices(state, busy || !allowed || state.detecting)
    if (busy || running || enabled || state.detecting) timer = setTimeout(() => send('status'), busy || state.detecting ? 800 : 5000)
  }

  // Late polls must not overwrite a newer action or restart polling after navigation.
  function configure(mode) {
    return send('configure', { mode, idleMinutes: Number(idle.value), parallelism: Number(parallelism.value) })
  }
  idle.onchange = () => configure(selected)
  parallelism.onchange = () => configure(selected)
  async function send(action, settings) {
    clearTimeout(timer)
    const ticket = ++revision
    if (action !== 'status') {
      button.disabled = toggle.disabled = idle.disabled = parallelism.disabled = true
      for (const b of modes) b.disabled = true
    }
    try {
      const status = await request({ action, ...settings })
      if (ticket === revision) render(status)
    } catch (reason) {
      if (ticket === revision) render({ phase: 'offline', error: reason.message })
    }
  }
  toggle.onchange = () => send(toggle.checked ? 'enable' : 'disable')
  return { show(visible) {
    clearTimeout(timer)
    revision++
    if (!visible) return
    render({ phase: 'pending' })
    send('status')
  } }
}
