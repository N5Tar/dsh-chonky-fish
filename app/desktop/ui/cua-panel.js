// Unified desktop Cua settings view, mounted both in the companion document
// and in the work settings sheet. Must stay self-contained (serialized into
// standalone HTML via Function.prototype.toString) and never use innerHTML.
export function petCuaRequest(routes) {
  return async (operation, input) => {
    const [method, path] = routes[operation]
    const response = await fetch(path, {
      method,
      cache: 'no-store',
      ...(method !== 'GET' && {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input ?? {}),
      }),
    })
    return response.json()
  }
}

export function mountCuaPanel(root, request) {
  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue
      if (k === 'class') node.className = v
      else if (k === 'text') node.textContent = String(v)
      else if (k === 'onClick') node.addEventListener('click', v)
      else if (k === 'onChange') node.addEventListener('change', v)
      else if (k === 'disabled' || k === 'checked' || k === 'hidden') node[k] = Boolean(v)
      else node.setAttribute(k, String(v))
    }
    for (const child of Array.isArray(children) ? children : [children]) {
      if (child == null || child === false) continue
      node.append(typeof child === 'string' ? document.createTextNode(child) : child)
    }
    return node
  }

  const state = {
    loading: false,
    busyAction: '',
    scope: 'pet',
    readOnly: false,
    config: null,
    binary: null,
    doctor: null,
    tools: null,
    toolGroups: [],
    installCommand: '',
    workActive: false,
    companionActive: false,
    notice: '',
    error: '',
  }

  function statusTone(kind, value) {
    if (kind === 'installed') return value ? ['is-ok', '已安装'] : ['is-warn', '未安装']
    if (kind === 'daemon') {
      if (value === 'ready') return ['is-ok', '就绪']
      if (value === 'missing') return ['is-warn', '未就绪']
      return ['is-muted', '待检测']
    }
    if (value === 'granted') return ['is-ok', '已授权']
    if (value === 'denied') return ['is-warn', '未授权']
    return ['is-muted', '待检测']
  }

  function showStatus(message, isError = false) {
    state.notice = isError ? '' : message
    state.error = isError ? message : ''
    render()
  }

  async function runAction(actionName, fn) {
    if (state.busyAction) return
    state.busyAction = actionName
    state.error = ''
    render()
    try {
      await fn()
    } catch (err) {
      state.error = err?.message || '操作失败'
    } finally {
      state.busyAction = ''
      render()
    }
  }

  async function savePatch(patch, okMessage) {
    await runAction('save', async () => {
      const res = await request('save', patch)
      if (!res?.ok) {
        state.error = res?.error || '保存失败'
        return
      }
      state.config = res.config
      if (res.binary) state.binary = res.binary
      state.notice = okMessage || '已保存配置'
    })
  }

  async function refresh() {
    state.loading = true
    state.error = ''
    render()
    try {
      const res = await request('read', {})
      if (!res?.ok) {
        state.error = res?.error || '无法读取桌面操控配置'
        return
      }
      state.scope = res.scope === 'work' ? 'work' : 'pet'
      state.readOnly = Boolean(res.readOnly)
      state.config = res.config
      state.binary = res.binary || null
      state.doctor = res.doctor || null
      state.toolGroups = Array.isArray(res.toolGroups) ? res.toolGroups : []
      state.windows = res.windows === true
      state.installCommand = res.installCommand || ''
      state.workActive = Boolean(res.workActive)
      state.companionActive = Boolean(res.companionActive)
    } catch (err) {
      state.error = err?.message || '无法连接桌面操控服务'
    } finally {
      state.loading = false
      render()
    }
  }

  async function runDoctor() {
    await runAction('doctor', async () => {
      const res = await request('doctor', {})
      if (!res?.ok) {
        state.error = res?.error || '驱动检测失败'
        return
      }
      state.doctor = res.doctor
      state.binary = {
        found: Boolean(res.doctor?.installed),
        path: res.doctor?.binaryPath || '',
        source: res.doctor?.source || 'none',
      }
      state.notice = res.doctor?.ok ? '驱动与核心权限已就绪' : (res.doctor?.error || '检测完成，请核对权限状态')
    })
  }

  async function runGrant() {
    await runAction('grant', async () => {
      const res = await request('grant', {})
      if (!res?.ok) {
        state.error = res?.error || '无法启动权限授权引导'
        return
      }
      state.notice = state.windows ? '已启动权限引导，请在完成后重新检测。' : '已唤醒 CuaDriver.app 权限引导，授权完成后请点击「重新检测」'
    })
  }

  async function loadTools() {
    await runAction('tools', async () => {
      const res = await request('tools', {})
      if (!res?.ok) {
        state.error = res?.error || '无法拉取工具列表'
        return
      }
      state.tools = Array.isArray(res.tools) ? res.tools : []
      state.notice = `已加载 ${state.tools.length} 个桌面操控工具`
    })
  }

  function copyInstallCommand() {
    const cmd = state.installCommand
    if (!cmd) return
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(cmd).then(
        () => showStatus(state.windows ? '已复制官方安装脚本地址' : '已复制安装命令到剪贴板，请在终端执行'),
        () => showStatus(state.windows ? '复制失败，请手动复制地址' : '复制失败，请手动选中命令复制', true),
      )
    } else {
      showStatus(state.windows ? '当前环境不支持自动复制，请手动复制地址' : '当前环境不支持自动复制，请手动复制上方命令')
    }
  }

  function renderStatusGrid() {
    const installed = state.doctor ? state.doctor.installed : Boolean(state.binary?.found)
    const version = state.doctor?.version ? `v${state.doctor.version}` : (installed ? '已检测到' : '未安装')
    const [cliTone] = statusTone('installed', installed)
    const [daemonTone, daemonLabel] = statusTone('daemon', state.doctor?.daemon)
    const [axTone, axLabel] = statusTone('perm', state.doctor?.accessibility)
    const [srTone, srLabel] = statusTone('perm', state.doctor?.screenRecording)

    const items = [
      ['cua-driver CLI', version, cliTone],
      [state.windows ? 'Cua 驱动' : 'CuaDriver.app', daemonLabel, daemonTone],
      ['辅助功能', axLabel, axTone],
      ['录屏权限', srLabel, srTone],
    ]
    return el('div', { class: 'cua-status-grid' }, items.map(([label, value, tone]) =>
      el('div', { class: 'cua-stat' }, [
        el('span', { class: 'cua-stat-label', text: label }),
        el('span', { class: 'cua-stat-value' }, [
          el('span', { class: 'cua-dot ' + tone, 'aria-hidden': 'true' }),
          el('strong', { text: value }),
        ]),
      ]),
    ))
  }

  function renderToolsSection() {
    const config = state.config
    if (!config) return null
    const scopeConfig = config.scopes?.[state.scope] || { enabled: false, disabledTools: [] }
    const disabledSet = new Set(scopeConfig.disabledTools || [])

    const fallbackTools = []
    for (const group of state.toolGroups) {
      for (const name of group.tools || []) {
        fallbackTools.push({ name, description: '', group: group.id })
      }
    }
    const sourceTools = Array.isArray(state.tools) && state.tools.length ? state.tools : fallbackTools
    const byGroup = new Map()
    for (const g of state.toolGroups) byGroup.set(g.id, { label: g.label, items: [] })
    for (const tool of sourceTools) {
      const gid = byGroup.has(tool.group) ? tool.group : 'interaction'
      if (!byGroup.has(gid)) byGroup.set(gid, { label: '其他操作', items: [] })
      byGroup.get(gid).items.push(tool)
    }

    const groupsEl = []
    for (const [, group] of byGroup) {
      if (!group.items.length) continue
      groupsEl.push(el('div', { class: 'cua-tool-group' }, [
        el('div', { class: 'cua-tool-group-title', text: group.label }),
        el('div', { class: 'cua-tool-list' }, group.items.map(tool => {
          const enabled = !disabledSet.has(tool.name)
          const box = el('input', {
            type: 'checkbox',
            checked: enabled,
            disabled: state.readOnly || Boolean(state.busyAction),
            'aria-label': `启用工具 ${tool.name}`,
            onChange: () => {
              const next = new Set(scopeConfig.disabledTools || [])
              if (box.checked) next.delete(tool.name)
              else next.add(tool.name)
              savePatch({
                scopes: { [state.scope]: { disabledTools: [...next] } },
              }, box.checked ? `已启用 ${tool.name}` : `已停用 ${tool.name}`)
            },
          })
          return el('label', { class: 'cua-tool-item' + (enabled ? '' : ' is-off') }, [
            box,
            el('span', { class: 'cua-tool-meta' }, [
              el('code', { text: tool.name }),
              tool.description ? el('small', { text: tool.description }) : null,
            ]),
          ])
        })),
      ]))
    }

    return el('section', { class: 'cua-card' }, [
      el('div', { class: 'cua-card-head' }, [
        el('div', {}, [
          el('h2', { text: state.scope === 'work' ? '工作台可用工具' : '陪伴端可用工具' }),
          el('p', {
            class: 'cua-sub',
            text: state.tools
              ? `已从本机 cua-driver 拉取 ${state.tools.length} 个工具，可按需关闭高风险项。`
              : '默认列出常见工具；安装驱动后可点击「加载工具列表」同步实际工具。',
          }),
        ]),
        el('button', {
          type: 'button',
          class: 'cf-btn is-ghost is-sm',
          text: state.busyAction === 'tools' ? '拉取中…' : '加载工具列表',
          disabled: state.readOnly || Boolean(state.busyAction) || !(state.doctor?.installed || state.binary?.found),
          onClick: loadTools,
        }),
      ]),
      el('div', { class: 'cua-tool-groups' }, groupsEl),
    ])
  }

  function render() {
    root.textContent = ''
    const wrap = el('div', { class: 'cua-panel' })

    wrap.append(el('header', { class: 'cua-head' }, [
      el('div', {}, [
        el('h1', { text: '桌面操控（Cua）' }),
        el('p', {
          class: 'cua-sub',
          text: state.windows ? '通过本机 Cua 驱动操控 Windows 桌面。请仅向可信的智能体授权。' : '通过本机签名守护进程 CuaDriver.app 与 macOS 无障碍树安全操控桌面应用，默认后台投递不抢光标。',
        }),
      ]),
      el('span', {
        class: 'cf-pill ' + (state.scope === 'work' ? 'is-ok' : ''),
        text: state.scope === 'work' ? '工作台作用域' : '陪伴端作用域',
      }),
    ]))

    if (state.readOnly) {
      wrap.append(el('div', { class: 'cua-banner is-warn', role: 'status', text: '当前处于只读共建模式，不可修改桌面操控配置或发起权限授权。' }))
    }
    if (state.error) {
      wrap.append(el('div', { class: 'cua-banner is-error', role: 'alert', text: state.error }))
    } else if (state.notice) {
      wrap.append(el('div', { class: 'cua-banner is-ok', role: 'status', text: state.notice }))
    }

    if (state.loading && !state.config) {
      wrap.append(el('div', { class: 'cua-card cua-loading', text: '正在加载桌面操控状态…' }))
      root.append(wrap)
      return
    }

    const installed = state.doctor ? state.doctor.installed : Boolean(state.binary?.found)
    const driverCard = el('section', { class: 'cua-card' }, [
      el('div', { class: 'cua-card-head' }, [
        el('div', {}, [
          el('h2', { text: '本机驱动与权限状态' }),
          el('p', {
            class: 'cua-sub',
            text: state.binary?.path ? `当前路径：${state.binary.path}` : state.windows ? '未检测到本机 cua-driver.exe。安装后请重新检测，或指定驱动路径。' : '未检测到本机 cua-driver，请按下方命令安装。',
          }),
        ]),
        el('div', { class: 'cua-actions' }, [
          el('button', {
            type: 'button',
            class: 'cf-btn is-ghost is-sm',
            text: state.busyAction === 'doctor' ? '检测中…' : '重新检测',
            disabled: state.readOnly || Boolean(state.busyAction),
            onClick: runDoctor,
          }),
          el('button', {
            type: 'button',
            class: 'cf-btn is-primary is-sm',
            text: state.busyAction === 'grant' ? '唤醒中…' : '权限授权引导',
            disabled: state.readOnly || Boolean(state.busyAction) || !installed,
            onClick: runGrant,
          }),
        ]),
      ]),
      renderStatusGrid(),
    ])

    if (state.installCommand) {
      driverCard.append(el('div', { class: 'cua-install' }, [
        el('div', { class: 'cua-install-head' }, [
          el('span', { text: state.windows ? '官方安装脚本地址' : installed ? '官方安装 / 更新命令' : '官方安装命令（需在终端运行，大肥鱼不静默安装）' }),
          el('button', {
            type: 'button',
            class: 'cf-btn is-ghost is-sm',
            text: state.windows ? '复制地址' : '复制命令',
            onClick: copyInstallCommand,
          }),
        ]),
        el('code', { class: 'cua-cmd', text: state.installCommand }),
      ]))
    }
    wrap.append(driverCard)

    if (state.config) {
      const scopeConfig = state.config.scopes?.[state.scope] || { enabled: false, disabledTools: [] }
      const scopeToggle = el('input', {
        type: 'checkbox',
        role: 'switch',
        checked: Boolean(scopeConfig.enabled),
        disabled: state.readOnly || Boolean(state.busyAction),
        'aria-label': state.scope === 'work' ? '在工作台启用桌面操控' : '在陪伴对话启用桌面操控',
        onChange: () => savePatch({
          scopes: { [state.scope]: { enabled: scopeToggle.checked } },
        }, scopeToggle.checked ? '已开启当前端桌面操控' : '已关闭当前端桌面操控'),
      })

      const deliverySelect = el('select', {
        disabled: state.readOnly || Boolean(state.busyAction),
        'aria-label': '默认操控模式',
        onChange: () => savePatch({ deliveryMode: deliverySelect.value }, '已更新默认操控模式'),
      }, [
        el('option', { value: 'background', text: '后台无感模式（不抢光标，推荐）' }),
        el('option', { value: 'foreground', text: '允许前台激活窗口' }),
      ])
      deliverySelect.value = state.config.deliveryMode || 'background'

      const rows = [
        el('label', { class: 'cua-row' }, [
          el('span', {}, [
            el('strong', { text: state.scope === 'work' ? '允许工作台 CLI 使用桌面操控' : '允许大肥鱼陪伴对话使用桌面操控' }),
            el('small', {
              text: state.scope === 'work'
                ? '为工作台内的执行器注入受控 chonkyfish_cua 桥接；与陪伴端开关相互独立。'
                : '向陪伴对话注册 cua__* 工具，优先读取无障碍树并自动剥离超大截图字节。',
            }),
          ]),
          scopeToggle,
        ]),
        el('label', { class: 'cua-row' }, [
          el('span', {}, [
            el('strong', { text: '默认操控模式' }),
            el('small', { text: '后台模式通过无障碍与后台投递交互，避免抢夺光标或打断桌宠。' }),
          ]),
          deliverySelect,
        ]),
      ]

      if (state.scope === 'work') {
        const codexSelect = el('select', {
          disabled: state.readOnly || Boolean(state.busyAction),
          'aria-label': 'Codex 原生 Computer Use 冲突策略',
          onChange: () => savePatch({ codexPolicy: codexSelect.value }, '已更新 Codex 防冲突策略'),
        }, [
          el('option', { value: 'auto', text: 'Codex 已有原生 Computer Use 时自动让位（默认）' }),
          el('option', { value: 'prefer_cua', text: '始终注入 Cua（用于后台无焦点操控）' }),
        ])
        codexSelect.value = state.config.codexPolicy || 'auto'
        rows.push(el('label', { class: 'cua-row' }, [
          el('span', {}, [
            el('strong', { text: 'Codex 防冲突策略' }),
            el('small', { text: '避免 Codex 同时看到原生 Computer Use 与 Cua 两套桌面工具。' }),
          ]),
          codexSelect,
        ]))
      }

      const pathInput = el('input', {
        type: 'text',
        class: 'cua-input',
        placeholder: state.windows ? '留空自动探测，或填写 cua-driver.exe 的完整路径' : '留空自动探测（如 /opt/homebrew/bin/cua-driver）',
        value: state.config.binaryPath || '',
        disabled: state.readOnly || Boolean(state.busyAction),
        'aria-label': '自定义 cua-driver 路径',
      })
      rows.push(el('div', { class: 'cua-row cua-row-stack' }, [
        el('span', {}, [
          el('strong', { text: '自定义驱动路径（可选）' }),
          el('small', { text: '仅支持可执行文件的绝对路径；留空时自动搜索 PATH 与常见安装目录。' }),
        ]),
        el('div', { class: 'cua-path-bar' }, [
          pathInput,
          el('button', {
            type: 'button',
            class: 'cf-btn is-ghost is-sm',
            text: '保存路径',
            disabled: state.readOnly || Boolean(state.busyAction),
            onClick: () => savePatch({ binaryPath: pathInput.value.trim() }, '已更新驱动路径'),
          }),
        ]),
      ]))

      wrap.append(el('section', { class: 'cua-card' }, [
        el('div', { class: 'cua-card-head' }, [
          el('div', {}, [
            el('h2', { text: '作用域与运行策略' }),
            el('p', { class: 'cua-sub', text: '当前后端：cua-driver（本机桌面）；隔离虚拟机沙箱（cua-sandbox）规划在二期接入。' }),
          ]),
        ]),
        el('div', { class: 'cua-rows' }, rows),
      ]))

      const toolsSection = renderToolsSection()
      if (toolsSection) wrap.append(toolsSection)
    }

    root.append(wrap)
  }

  return () => {
    void refresh()
  }
}
