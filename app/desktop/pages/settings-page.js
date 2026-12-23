/**
 * 桌面端设置与资料迁移页（/desktop/settings）。
 */
import { DESKTOP, LIMITS, ROUTES } from '../../../core/contracts/spec.js'
import { hostI18n, isPluginActive } from '../nav.js'
import { SCHEDULE_LIST_CLIENT_JS, escapeHtml, renderPageShell, safeJsonScript } from './page-shell.js'

export function settingsPageHtml({ notice, hostMode }) {
  const { t } = hostI18n(hostMode)
  const localeState = hostMode?.localeState?.() || { locale: 'system', resolvedLocale: 'zh-CN' }
  const readOnly = Boolean(hostMode?.readOnly)
  const active = id => isPluginActive(hostMode, id)
  const preferences = active('desktop.preferences')
  const voice = active('companion.voice')
  const schedule = active('companion.schedule')
  const migration = active('desktop.migration')
  const transfer = migration || (readOnly && hostMode?.catalog?.plugins.some(plugin =>
    plugin.id === 'desktop.migration' && plugin.enabled && plugin.status === 'blocked'))
  const tabs = [
    ['voice', t('companion.settings.tabVoice'), voice],
    ['schedule', t('companion.settings.tabSchedule'), schedule],
    ['transfer', t('companion.settings.tabTransfer'), transfer],
  ].filter(([, , available]) => available)
  const switches = [
    { key: 'proactive', title: t('companion.settings.switch.proactive.title'), desc: t('companion.settings.switch.proactive.desc') },
    { key: 'eventEngine', title: t('companion.settings.switch.eventEngine.title'), desc: t('companion.settings.switch.eventEngine.desc') },
    { key: 'diary', title: t('companion.settings.switch.diary.title'), desc: t('companion.settings.switch.diary.desc') },
    { key: 'skills', title: t('companion.settings.switch.skills.title'), desc: t('companion.settings.switch.skills.desc') },
    { key: 'perception', title: t('companion.settings.switch.perception.title'), desc: t('companion.settings.switch.perception.desc') },
    { key: 'memory', title: t('companion.settings.switch.memory.title'), desc: t('companion.settings.switch.memory.desc') },
  ].filter(item => active('companion.' + (item.key === 'eventEngine' ? 'events' : item.key)))
  const extraCss = `
  .switches-grid {
    display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px;
  }
  .switch-card {
    display: flex; align-items: center; justify-content: space-between; gap: 14px;
    padding: 14px 16px; border-radius: 14px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
  }
  .switch-copy { display: grid; gap: 3px; min-width: 0; }
  .switch-copy strong { font-size: 13.5px; font-weight: 640; color: var(--ink); }
  .switch-copy span { font-size: 12px; color: var(--ink-secondary); line-height: 1.45; }
  .switch-btn {
    position: relative; flex: none; width: 44px; height: 26px; padding: 0;
    border: 0; border-radius: 999px; background: rgba(23, 43, 70, 0.18); cursor: pointer;
    transition: background-color 180ms var(--ease-out), transform 140ms var(--ease-out);
  }
  .switch-btn::after {
    content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px;
    border-radius: 50%; background: #ffffff;
    box-shadow: 0 1px 3px rgba(15, 30, 52, 0.22);
    transition: transform 180ms var(--ease-out);
  }
  .switch-btn[aria-checked="true"] { background: #2bb673; }
  .switch-btn[aria-checked="true"]::after { transform: translateX(18px); }
  .switch-btn:active:not(:disabled) { transform: scale(0.95); }
  .switch-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .switch-btn:disabled { opacity: 0.5; cursor: not-allowed; }

  .tabs-header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding-bottom: 14px; border-bottom: 1px solid rgba(23, 43, 70, 0.07); margin-bottom: 18px;
  }
  .voice-current-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 14px 16px; border-radius: 14px; background: #eef5ff;
    box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.16); margin-bottom: 16px;
  }
  .voice-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
  .provider-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .provider-card {
    width: 100%; text-align: left; padding: 14px; border-radius: 13px;
    border: 1px solid rgba(23, 43, 70, 0.10); background: var(--surface-subtle);
    color: var(--ink); font: inherit; cursor: pointer; display: grid; gap: 5px;
    transition: transform 150ms var(--ease-out), border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
  }
  .provider-card.is-selected {
    background: #ffffff; border-color: var(--accent);
    box-shadow: 0 0 0 2px rgba(44, 109, 178, 0.14);
  }
  .provider-card:active:not(:disabled) { transform: scale(0.985); }
  .provider-card:disabled { opacity: 0.55; cursor: not-allowed; }
  .provider-card strong { font-size: 13.5px; }
  .provider-card span { font-size: 11.5px; color: var(--ink-secondary); line-height: 1.45; }
  .form-stack { display: grid; gap: 12px; align-content: start; }
  .field { display: grid; gap: 5px; }
  .field label { font-size: 12px; font-weight: 620; color: var(--ink-secondary); }
  .field-hint { font-size: 11.5px; color: var(--ink-tertiary); line-height: 1.5; margin: 0; }
  .voice-catalog-box {
    max-height: 240px; overflow: auto; display: grid; gap: 8px; padding: 2px;
  }
  .voice-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 12px; border-radius: 11px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065);
  }
  .voice-row.is-chosen { background: #eef5ff; box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.30); }
  .voice-savebar {
    margin-top: 16px; padding-top: 14px; border-top: 1px solid rgba(23, 43, 70, 0.07);
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  }
  .transfer-counts { display: flex; gap: 10px; flex-wrap: wrap; }
  .transfer-chip {
    padding: 8px 12px; border-radius: 10px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065); font-size: 12px; color: var(--ink-secondary);
  }
  .storage-summary {
    display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .storage-total { font-size: 24px; font-weight: 680; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; color: var(--ink); }
  .storage-meta { font-size: 12px; color: var(--ink-tertiary); margin-top: 2px; }
  .storage-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .storage-bar {
    display: flex; height: 10px; border-radius: 999px; overflow: hidden;
    background: rgba(23, 43, 70, 0.08); gap: 2px; margin-bottom: 14px;
  }
  .storage-bar-seg { height: 100%; min-width: 4px; transition: width 220ms var(--ease-out); }
  .storage-list { display: grid; gap: 8px; }
  .storage-row {
    border-radius: 12px; background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.065); overflow: hidden;
  }
  .storage-row-head {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 11px 14px;
  }
  .storage-row-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .storage-dot { width: 9px; height: 9px; border-radius: 50%; flex: none; }
  .storage-row-copy { display: grid; gap: 2px; min-width: 0; }
  .storage-row-title { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; font-weight: 620; color: var(--ink); }
  .storage-row-desc { font-size: 11.5px; color: var(--ink-secondary); }
  .storage-row-right { display: flex; align-items: center; gap: 10px; flex: none; }
  .storage-size { font-size: 13px; font-weight: 620; font-variant-numeric: tabular-nums; color: var(--ink); text-align: right; }
  .storage-sub { font-size: 11px; color: var(--ink-tertiary); font-variant-numeric: tabular-nums; text-align: right; }
  .storage-toggle {
    border: 0; background: transparent; color: var(--ink-secondary); cursor: pointer;
    font: inherit; font-size: 11.5px; padding: 4px 8px; border-radius: 8px;
  }
  .storage-toggle:hover { background: rgba(23, 43, 70, 0.06); color: var(--ink); }
  .storage-children {
    border-top: 1px solid rgba(23, 43, 70, 0.065); padding: 8px 14px 10px 33px;
    display: grid; gap: 6px; background: rgba(255, 255, 255, 0.5);
  }
  .storage-child {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    font-size: 12px; color: var(--ink-secondary);
  }
  .storage-child-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .storage-child-size { flex: none; font-variant-numeric: tabular-nums; font-weight: 560; color: var(--ink); }
  @media (hover: hover) and (pointer: fine) {
    .provider-card:hover:not(:disabled) { border-color: rgba(44, 109, 178, 0.35); background: #f4f8fd; }
  }
  @media (max-width: 780px) {
    .voice-grid-2, .provider-cards { grid-template-columns: 1fr; }
  }
  `

  const headControlsHtml = `<button type="button" class="btn btn-ghost" id="settings-refresh">${escapeHtml(t('companion.settings.refresh'))}</button>`

  const bodyHtml = `
  <section class="card section-main" aria-label="${escapeHtml(t('companion.settings.languageSection'))}">
    <div class="card-head">
      <div>
        <h2>${escapeHtml(t('companion.settings.languageSection'))}</h2>
        <p class="lead" style="margin-top:3px;font-size:12.5px">${escapeHtml(t('companion.settings.languageLead'))}</p>
      </div>
      <span class="pill is-muted">${escapeHtml(t('companion.settings.languageBadge'))}</span>
    </div>
    <div class="switch-card" id="desktop-locale-card">
      <div class="switch-copy">
        <strong>${escapeHtml(t('settings.general.languageLabel'))}</strong>
        <span>${escapeHtml(t('settings.general.languageHelp'))}</span>
      </div>
      <select id="desktop-locale-select" aria-label="${escapeHtml(t('settings.general.languageLabel'))}" style="width:180px;flex:none">
        <option value="system"${localeState.locale === 'system' ? ' selected' : ''}>${escapeHtml(t('settings.general.language.system'))}</option>
        <option value="zh-CN"${localeState.locale === 'zh-CN' ? ' selected' : ''}>${escapeHtml(t('settings.general.language.zh-CN'))}</option>
        <option value="en"${localeState.locale === 'en' ? ' selected' : ''}>${escapeHtml(t('settings.general.language.en'))}</option>
      </select>
    </div>
  </section>

  <section class="card section-main" aria-label="${escapeHtml(t('companion.settings.switchesTitle'))}">
    <div class="card-head">
      <div>
        <h2>${escapeHtml(t('companion.settings.switchesTitle'))}</h2>
        <p class="lead" style="margin-top:3px;font-size:12.5px">${escapeHtml(switches.length ? t('companion.settings.switchesLead') : t('companion.settings.switchesEmpty'))}</p>
      </div>
      <span class="pill" id="config-status-pill">${escapeHtml(t('companion.settings.configLoading'))}</span>
    </div>
    <div id="config-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
    <div class="switches-grid" id="config-switches"></div>
  </section>

${preferences ? `  <section class="card section-main" aria-label="${escapeHtml(t('companion.settings.desktopRun'))}">
    <div class="card-head">
      <div>
        <h2>${escapeHtml(t('companion.settings.desktopRun'))}</h2>
        <p class="lead" style="margin-top:3px;font-size:12.5px">${escapeHtml(t('companion.settings.desktopRunLead'))}</p>
      </div>
      <span class="pill is-muted">${escapeHtml(t('companion.settings.desktopPrefBadge'))}</span>
    </div>
    <div class="switch-card" id="desktop-sleep-card">
      <div class="switch-copy">
        <strong>${escapeHtml(t('companion.settings.keepAwake'))}</strong>
        <span>${hostMode?.shell?.sleepDescription ? escapeHtml(hostMode.shell.sleepDescription) : escapeHtml(t('companion.settings.keepAwakeDesc'))}</span>
      </div>
      <button type="button" class="switch-btn" role="switch" id="desktop-sleep-switch" aria-checked="false" aria-label="${escapeHtml(t('companion.settings.keepAwake'))}" disabled></button>
    </div>
  </section>

  <section class="card section-main" id="desktop-storage-section" aria-label="${escapeHtml(t('settings.storage.title'))}">
    <div class="card-head">
      <div>
        <h2>${escapeHtml(t('settings.storage.title'))}</h2>
        <p class="lead" style="margin-top:3px;font-size:12.5px">${escapeHtml(t('settings.storage.description'))}</p>
      </div>
      <div class="storage-actions">
        <button type="button" class="btn btn-ghost btn-compact" id="desktop-storage-refresh">${escapeHtml(t('settings.storage.recalculate'))}</button>
        <button type="button" class="btn btn-primary btn-compact" id="desktop-storage-clean" disabled>${escapeHtml(t('settings.storage.cleanCache'))}</button>
      </div>
    </div>
    <div id="desktop-storage-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
    <div id="desktop-storage-notice" class="info-banner" role="status" hidden style="margin-bottom:12px"></div>
    <div class="storage-summary">
      <div>
        <div class="storage-total" id="desktop-storage-total">—</div>
        <div class="storage-meta" id="desktop-storage-meta">${escapeHtml(t('settings.storage.loading'))}</div>
      </div>
    </div>
    <div class="storage-bar" id="desktop-storage-bar" role="img" aria-label="${escapeHtml(t('settings.storage.title'))}"></div>
    <div class="storage-list" id="desktop-storage-list"></div>
  </section>` : ''}

${tabs.length ? `  <section class="card section-sub" aria-label="详细设置">
    <div class="tabs-header">
      <div class="tabs-seg" role="tablist" aria-label="设置分类">
        ${tabs.map(([id, label], index) => `<button type="button" class="tab-btn" role="tab" id="tab-btn-${id}" data-tab="${id}" aria-controls="panel-${id}" aria-selected="${index === 0}">${label}</button>`).join('')}
      </div>
    </div>

${voice ? `    <!-- Tab 1: 语音设置 -->
    <div id="panel-voice" role="tabpanel" aria-labelledby="tab-btn-voice">
      <div id="voice-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
      <div id="voice-notice" class="info-banner" role="status" hidden style="margin-bottom:12px"></div>
      <div id="voice-loading" class="empty-state">正在读取语音设置…</div>
      <div id="voice-content" hidden>
        <div class="voice-current-banner">
          <div>
            <strong id="voice-current-title">当前语音服务：—</strong>
            <div class="field-hint" id="voice-current-meta">正在读取能力…</div>
          </div>
          <span class="pill" id="voice-cred-pill">待确认</span>
        </div>

        <div class="voice-grid-2">
          <div class="form-stack">
            <h3>提供方预设</h3>
            <div class="provider-cards">
              <button type="button" class="provider-card" data-provider="aliyun-qwen-tts">
                <strong>阿里云百炼</strong>
                <span>连接已配置的阿里云百炼语音服务，支持边生成边播放。</span>
              </button>
              <button type="button" class="provider-card" data-provider="windows-system-speech">
                <strong>本机系统语音</strong>
                <span>使用本机系统语音（Windows 客户端可用，其他平台作备选）。</span>
              </button>
            </div>

            <div id="voice-aliyun-fields" class="form-stack">
              <div class="voice-grid-2">
                <div class="field">
                  <label for="voice-model">云端音色模型</label>
                  <select id="voice-model">
                    <option value="qwen-audio-3.1-tts-flash">轻快自然（qwen-audio-3.1-tts-flash）</option>
                    <option value="qwen-audio-3.1-tts-plus">细腻表现（qwen-audio-3.1-tts-plus）</option>
                  </select>
                </div>
                <div class="field">
                  <label for="voice-region">服务区域</label>
                  <select id="voice-region">
                    <option value="cn-beijing">中国（北京）</option>
                    <option value="ap-southeast-1">新加坡</option>
                  </select>
                </div>
              </div>
              <div class="field">
                <label for="voice-workspace">阿里云业务空间 ID</label>
                <input type="text" id="voice-workspace" maxlength="128" autocomplete="off" placeholder="例如：llm-xxxxxx"/>
                <p class="field-hint">凭证由 Host 环境提供（DASHSCOPE_API_KEY），请勿在此输入密钥。</p>
              </div>
            </div>

            <div class="field">
              <label for="voice-rate">语速（<span id="voice-rate-val">0</span>）</label>
              <input type="range" id="voice-rate" min="-10" max="10" step="1" value="0"/>
            </div>
          </div>

          <div class="form-stack">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <h3>音色与试听</h3>
              <button type="button" class="btn btn-ghost btn-compact" id="voice-catalog-refresh">刷新音色</button>
            </div>
            <div class="field">
              <label for="voice-manual-id">音色 ID</label>
              <input type="text" id="voice-manual-id" maxlength="200" autocomplete="off" placeholder="从下方目录选用或手动输入音色 ID"/>
            </div>
            <div class="field">
              <label for="voice-search">搜索音色</label>
              <input type="search" id="voice-search" placeholder="搜索音色名称、ID 或语言"/>
            </div>
            <div class="voice-catalog-box" id="voice-catalog-list"></div>
            <div class="field" id="voice-preview-box">
              <label for="voice-preview-text">试听内容</label>
              <textarea id="voice-preview-text" maxlength="120" placeholder="输入一小段文字试听当前音色"></textarea>
              <div class="head-controls">
                <button type="button" class="btn btn-ghost btn-compact" id="voice-preview-btn">生成试听</button>
                <span class="field-hint" id="voice-preview-status">仅在点击后生成试听。</span>
              </div>
            </div>
          </div>
        </div>

        <div class="voice-savebar">
          <span class="field-hint" id="voice-dirty-note">设置已同步</span>
          <div class="head-controls">
            <button type="button" class="btn btn-ghost btn-compact" id="voice-check-btn">检查本地配置</button>
            <button type="button" class="btn btn-primary" id="voice-save-btn"${readOnly ? ' disabled' : ''}>保存语音设置</button>
          </div>
        </div>
      </div>
    </div>` : ''}

${schedule ? `    <!-- Tab 2: 鱼鱼的日程 -->
    <div id="panel-schedule" role="tabpanel" aria-labelledby="tab-btn-schedule" hidden>
      <div class="card-head">
        <div>
          <h3>只读查看内部日程</h3>
          <p class="field-hint">到点会投递到桌面会话；改日程请跟鱼鱼说，让它用 fish_schedule 调整。</p>
        </div>
        <div class="head-controls">
          <button type="button" class="btn btn-ghost btn-compact" id="settings-schedule-refresh">刷新</button>
          <a class="btn btn-ghost btn-compact" href="${escapeHtml(DESKTOP.routes.schedulePage)}">打开独立日程页</a>
        </div>
      </div>
      <div id="settings-schedule-error" class="error-banner" role="alert" hidden style="margin-bottom:12px"></div>
      <div id="settings-schedule-list"><div class="empty-state">正在读取日程…</div></div>
    </div>` : ''}

${transfer ? `    <!-- Tab 3: 资料导入 / 导出 -->
    <div id="panel-transfer" role="tabpanel" aria-labelledby="tab-btn-transfer" hidden>
      <div class="form-stack">
        <div>
          <h3>资料导入 / 导出</h3>
          <p class="lead" style="margin-top:4px;font-size:12.5px">在另一台电脑上继续保留大肥鱼的养成资料。</p>
        </div>
        <div class="info-banner" role="note">
          包含：身份与人格、钱包与账本、日记、活动技能库、通用偏好，以及已经整理好的记忆。<br/>
          不包含：聊天、工作区、事件记忆、本机会话索引、社交连接和定时任务。资料含私人数据请妥善保管。
        </div>
        <div id="migration-status-note" class="field-hint">${!migration ? '只读模式下无法检查或迁移资料。' : ''}</div>
        <div id="migration-error" class="error-banner" role="alert" hidden></div>
        <div id="migration-notice" class="info-banner" role="status" hidden></div>

        <div class="head-controls">
          <button type="button" class="btn btn-primary" id="migration-export-btn"${readOnly ? ' disabled' : ''}>导出资料</button>
          <button type="button" class="btn btn-ghost" id="migration-import-btn"${readOnly ? ' disabled' : ''}>导入资料（.fishpack）</button>
          <button type="button" class="btn btn-ghost btn-compact" id="migration-status-btn"${!migration ? ' disabled' : ''}>检查迁移状态</button>
          <input type="file" id="migration-file-input" accept=".fishpack,application/zip" hidden aria-label="选择 .fishpack 文件"/>
        </div>

        <div id="migration-preview-card" class="card" style="background:var(--surface-subtle);box-shadow:inset 0 0 0 1px rgba(44,109,178,0.22)" hidden>
          <div class="card-head" style="margin-bottom:10px">
            <h3 id="migration-preview-title">资料包预览</h3>
            <span class="pill" id="migration-preview-bytes">—</span>
          </div>
          <div class="transfer-counts" id="migration-preview-counts"></div>
          <p class="field-hint" id="migration-preview-warnings" style="margin-top:10px"></p>
          <div id="migration-replace-warn" class="readonly-banner" style="margin-top:10px" hidden>
            导入会替换已整理的记忆和其他纳入迁移的资料。现有资料会先备份；本机会话索引保持不变。
          </div>
          <div class="head-controls" style="margin-top:12px">
            <button type="button" class="btn btn-primary" id="migration-download-btn" hidden>下载资料包</button>
            <button type="button" class="btn btn-primary" id="migration-commit-btn" hidden${readOnly ? ' disabled' : ''}>确认替换</button>
            <button type="button" class="btn btn-ghost" id="migration-cancel-btn" hidden>取消</button>
          </div>
        </div>
      </div>
    </div>` : ''}

  </section>` : ''}`

  const inlineScript = `
  var CONFIG_URL = ${safeJsonScript(ROUTES.config)}
  var DESKTOP_LOCALE_URL = ${safeJsonScript(DESKTOP.routes.locale)}
  var SETTINGS_L = ${safeJsonScript({
    configUnavailable: t('companion.settings.configUnavailable'),
    configReadonly: t('companion.settings.configReadonly'),
    configConnected: t('companion.settings.configConnected'),
    configUpdated: t('companion.settings.configUpdated'),
    keepAwakeOn: t('companion.settings.keepAwakeOn'),
    keepAwakeOff: t('companion.settings.keepAwakeOff'),
    keepAwakeFailed: t('companion.settings.keepAwakeFailed'),
    languageSaveFailed: t('companion.settings.languageSaveFailed'),
    refreshed: t('companion.settings.refreshed'),
    storage: {
      loading: t('settings.storage.loading'),
      scanning: t('settings.storage.scanning'),
      recalculate: t('settings.storage.recalculate'),
      stop: t('settings.storage.stop'),
      cleanCache: t('settings.storage.cleanCache'),
      cleanCacheWithSize: t('settings.storage.cleanCacheWithSize'),
      cleaning: t('settings.storage.cleaning'),
      cleaned: t('settings.storage.cleaned'),
      nothingToClean: t('settings.storage.nothingToClean'),
      cleanFailed: t('settings.storage.cleanFailed'),
      scanFailed: t('settings.storage.scanFailed'),
      sharedWithDsh: t('settings.storage.sharedWithDsh'),
      partial: t('settings.storage.partial'),
      filesCount: t('settings.storage.filesCount'),
      details: t('settings.storage.details'),
      hideDetails: t('settings.storage.hideDetails'),
      updatedAt: t('settings.storage.updatedAt'),
      categories: {
        worktrees: { title: t('settings.storage.cat.worktrees.title'), desc: t('settings.storage.cat.worktrees.desc') },
        companion: { title: t('settings.storage.cat.companion.title'), desc: t('settings.storage.cat.companion.desc') },
        jevModel: { title: t('settings.storage.cat.jevModel.title'), desc: t('settings.storage.cat.jevModel.desc') },
        scratch: { title: t('settings.storage.cat.scratch.title'), desc: t('settings.storage.cat.scratch.desc') },
        workData: { title: t('settings.storage.cat.workData.title'), desc: t('settings.storage.cat.workData.desc') },
        browserCache: { title: t('settings.storage.cat.browserCache.title'), desc: t('settings.storage.cat.browserCache.desc') },
        attachments: { title: t('settings.storage.cat.attachments.title'), desc: t('settings.storage.cat.attachments.desc') },
        appearance: { title: t('settings.storage.cat.appearance.title'), desc: t('settings.storage.cat.appearance.desc') },
        other: { title: t('settings.storage.cat.other.title'), desc: t('settings.storage.cat.other.desc') },
      },
    },
  })}
${preferences ? `  var DESKTOP_PREFS_URL = ${safeJsonScript(DESKTOP.routes.preferences)}
  var DESKTOP_STORAGE_URL = ${safeJsonScript(DESKTOP.routes.storage)}` : ''}

${voice ? `  var VOICE_SETTINGS_URL = ${safeJsonScript(ROUTES.voiceSettings)}
  var VOICE_CAPABILITIES_URL = ${safeJsonScript(ROUTES.voiceCapabilities)}
  var VOICE_PREVIEW_URL = ${safeJsonScript(ROUTES.voicePreview)}` : ''}

${schedule ? `  var SCHEDULE_URL = ${safeJsonScript(ROUTES.schedule)}` : ''}

${migration ? `  var MIGRATION_EXPORT_URL = ${safeJsonScript(ROUTES.migrationExport)}
  var MIGRATION_INSPECT_URL = ${safeJsonScript(ROUTES.migrationImportInspect)}
  var MIGRATION_COMMIT_URL = ${safeJsonScript(ROUTES.migrationImportCommit)}
  var MIGRATION_CANCEL_URL = ${safeJsonScript(ROUTES.migrationImportCancel)}
  var MIGRATION_STATUS_URL = ${safeJsonScript(ROUTES.migrationStatus)}
  var MIGRATION_MAX_BYTES = ${safeJsonScript(LIMITS.migrationArchiveBytes)}` : ''}

  ${schedule ? SCHEDULE_LIST_CLIENT_JS : ''}

  /* ---------------- 通用开关 ---------------- */
  var SWITCH_ITEMS = ${safeJsonScript(switches)}
  var configState = { config: null, revision: '', busyKey: '', unavailable: false }

  function renderConfigSwitches() {
    var container = document.getElementById('config-switches')
    var pill = document.getElementById('config-status-pill')
    if (!configState.config) {
      pill.className = 'pill is-warn'
      pill.textContent = SETTINGS_L.configUnavailable
      container.innerHTML = SWITCH_ITEMS.map(function (item) {
        return '<div class="switch-card"><div class="switch-copy"><strong>' + esc(item.title) + '</strong><span>' + esc(item.desc) + '</span></div>'
          + '<button type="button" class="switch-btn" role="switch" aria-checked="false" aria-label="' + esc(item.title) + '" disabled></button></div>'
      }).join('')
      return
    }
    pill.className = 'pill is-ok'
    pill.textContent = HOST_MODE.readOnly ? SETTINGS_L.configReadonly : SETTINGS_L.configConnected
    container.innerHTML = SWITCH_ITEMS.map(function (item) {
      var section = configState.config[item.key]
      var on = !section || section.enabled !== false
      var disabled = HOST_MODE.readOnly || Boolean(configState.busyKey)
      return '<div class="switch-card">'
        + '<div class="switch-copy"><strong>' + esc(item.title) + '</strong><span>' + esc(item.desc) + '</span></div>'
        + '<button type="button" class="switch-btn" role="switch" data-config-key="' + esc(item.key) + '" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + esc(item.title) + '"' + (disabled ? ' disabled' : '') + '></button>'
        + '</div>'
    }).join('')
  }

  async function loadConfig() {
    var errEl = document.getElementById('config-error')
    errEl.hidden = true
    try {
      var res = await fetch(CONFIG_URL, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.config) {
        configState.config = null
        errEl.textContent = describeHttpError(res.status, data, '通用开关配置不可用')
        errEl.hidden = false
        renderConfigSwitches()
        return
      }
      configState.config = data.config
      configState.revision = data.configRevision || ''
      renderConfigSwitches()
    } catch (_) {
      configState.config = null
      errEl.textContent = '无法连接通用配置接口（' + CONFIG_URL + '）'
      errEl.hidden = false
      renderConfigSwitches()
    }
  }

  document.getElementById('config-switches').addEventListener('click', async function (event) {
    var btn = event.target.closest('[data-config-key]')
    if (!btn || HOST_MODE.readOnly || configState.busyKey || !configState.config) return
    var key = btn.getAttribute('data-config-key')
    if (!SWITCH_ITEMS.some(function (item) { return item.key === key })) return
    var current = !configState.config[key] || configState.config[key].enabled !== false
    var next = !current
    configState.busyKey = key
    renderConfigSwitches()
    var errEl = document.getElementById('config-error')
    errEl.hidden = true
    try {
      var patch = {}
      patch[key] = { enabled: next }
      var headers = { 'content-type': 'application/json' }
      if (configState.revision) headers['x-config-revision'] = configState.revision
      var res = await fetch(CONFIG_URL, {
        method: 'PUT',
        cache: 'no-store',
        headers: headers,
        body: JSON.stringify(patch),
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        errEl.textContent = describeHttpError(res.status, data, '保存开关失败')
        errEl.hidden = false
        if (res.status === 409) await loadConfig()
        return
      }
      configState.config = data.config || configState.config
      configState.revision = data.configRevision || configState.revision
      showToast(SETTINGS_L.configUpdated)
    } catch (_) {
      errEl.textContent = '更新配置请求失败'
      errEl.hidden = false
    } finally {
      configState.busyKey = ''
      renderConfigSwitches()
    }
  })

${preferences ? `  /* ---------------- 桌面端防休眠开关 ---------------- */
  var desktopPrefState = { loaded: false, preventIdleSleep: true, busy: false }
  function renderDesktopSleepSwitch() {
    var btn = document.getElementById('desktop-sleep-switch')
    if (!btn) return
    btn.setAttribute('aria-checked', desktopPrefState.preventIdleSleep ? 'true' : 'false')
    btn.disabled = !desktopPrefState.loaded || desktopPrefState.busy
  }
  async function loadDesktopPreferences() {
    try {
      var res = await fetch(DESKTOP_PREFS_URL, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.preferences) return
      desktopPrefState.loaded = true
      desktopPrefState.preventIdleSleep = data.preferences.preventIdleSleep !== false
      renderDesktopSleepSwitch()
    } catch (_) {
      renderDesktopSleepSwitch()
    }
  }
  var desktopSleepBtn = document.getElementById('desktop-sleep-switch')
  if (desktopSleepBtn) {
    desktopSleepBtn.addEventListener('click', async function () {
      if (!desktopPrefState.loaded || desktopPrefState.busy) return
      var next = !desktopPrefState.preventIdleSleep
      desktopPrefState.busy = true
      renderDesktopSleepSwitch()
      try {
        var res = await fetch(DESKTOP_PREFS_URL, {
          method: 'PUT',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ preventIdleSleep: next }),
        })
        var data = null
        try { data = await res.json() } catch (_) { data = null }
        if (!res.ok || !data || data.ok !== true || !data.preferences) {
          showToast(SETTINGS_L.keepAwakeFailed)
          return
        }
        desktopPrefState.preventIdleSleep = data.preferences.preventIdleSleep !== false
        showToast(desktopPrefState.preventIdleSleep ? SETTINGS_L.keepAwakeOn : SETTINGS_L.keepAwakeOff)
      } catch (_) {
        showToast(SETTINGS_L.keepAwakeFailed)
      } finally {
        desktopPrefState.busy = false
        renderDesktopSleepSwitch()
      }
    })
  }

  /* ---------------- 磁盘空间使用情况 ---------------- */
  var storageState = { scanning: false, cleaning: false, report: null, expanded: {} }
  function formatStorageBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
    var units = ['B', 'KB', 'MB', 'GB', 'TB']
    var v = bytes, u = 0
    while (v >= 1024 && u < units.length - 1) { v /= 1024; u++ }
    var d = u === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2
    return Number(v.toFixed(d)) + ' ' + units[u]
  }
  function fmtStorage(tpl, vars) {
    return String(tpl || '').replace(/\\{(\\w+)\\}/g, function (_, k) { return vars && vars[k] != null ? String(vars[k]) : '' })
  }
  function renderDesktopStorage() {
    var totalEl = document.getElementById('desktop-storage-total')
    var metaEl = document.getElementById('desktop-storage-meta')
    var barEl = document.getElementById('desktop-storage-bar')
    var listEl = document.getElementById('desktop-storage-list')
    var refreshBtn = document.getElementById('desktop-storage-refresh')
    var cleanBtn = document.getElementById('desktop-storage-clean')
    if (!totalEl || !listEl) return
    var L = SETTINGS_L.storage
    var rep = storageState.report
    refreshBtn.textContent = storageState.scanning ? L.stop : L.recalculate
    refreshBtn.disabled = storageState.cleaning
    var reclaimable = rep ? rep.reclaimableBytes : 0
    cleanBtn.textContent = storageState.cleaning
      ? L.cleaning
      : (reclaimable > 0 ? fmtStorage(L.cleanCacheWithSize, { size: formatStorageBytes(reclaimable) }) : L.cleanCache)
    cleanBtn.disabled = storageState.scanning || storageState.cleaning || !rep || reclaimable <= 0
    if (!rep) {
      totalEl.textContent = '—'
      metaEl.textContent = storageState.scanning ? L.scanning : L.loading
      barEl.innerHTML = ''
      listEl.innerHTML = ''
      return
    }
    totalEl.textContent = formatStorageBytes(rep.totalBytes)
    var stamp = new Date(rep.scannedAt).toLocaleTimeString()
    metaEl.textContent = (storageState.scanning ? L.scanning + ' · ' : '')
      + fmtStorage(L.updatedAt, { time: stamp })
      + (rep.partial ? ' · ' + L.partial : '')
    barEl.innerHTML = (rep.segments || []).map(function (seg) {
      var cat = L.categories[seg.id] || { title: seg.id }
      return '<div class="storage-bar-seg" style="width:' + Math.max(seg.percent, 1) + '%;background:' + esc(seg.color) + '" title="' + esc(cat.title + ' · ' + formatStorageBytes(seg.bytes) + ' (' + seg.percent + '%)') + '"></div>'
    }).join('')
    listEl.innerHTML = (rep.categories || []).map(function (item) {
      var cat = L.categories[item.id] || { title: item.id, desc: '' }
      var hasChildren = Array.isArray(item.topItems) && item.topItems.length > 0
      var open = Boolean(storageState.expanded[item.id])
      var badges = ''
      if (item.sharedWithDsh) badges += '<span class="pill is-muted">' + esc(L.sharedWithDsh) + '</span>'
      if (item.partial) badges += '<span class="pill is-muted">' + esc(L.partial) + '</span>'
      var childrenHtml = ''
      if (hasChildren && open) {
        childrenHtml = '<div class="storage-children">' + item.topItems.map(function (child) {
          return '<div class="storage-child"><span class="storage-child-name" title="' + esc(child.name) + '">' + esc(child.name) + '</span>'
            + '<span class="storage-child-size">' + esc(formatStorageBytes(child.bytes)) + '</span></div>'
        }).join('') + '</div>'
      }
      return '<div class="storage-row">'
        + '<div class="storage-row-head">'
        + '<div class="storage-row-left"><span class="storage-dot" style="background:' + esc(item.color) + '"></span>'
        + '<div class="storage-row-copy"><div class="storage-row-title"><span>' + esc(cat.title) + '</span>' + badges + '</div>'
        + '<span class="storage-row-desc">' + esc(cat.desc) + '</span></div></div>'
        + '<div class="storage-row-right">'
        + (hasChildren ? '<button type="button" class="storage-toggle" data-storage-toggle="' + esc(item.id) + '">' + esc(open ? L.hideDetails : L.details) + '</button>' : '')
        + '<div><div class="storage-size">' + esc(formatStorageBytes(item.bytes)) + '</div>'
        + '<div class="storage-sub">' + esc(fmtStorage(L.filesCount, { count: item.files })) + (item.percent > 0 ? ' · ' + item.percent + '%' : '') + '</div></div>'
        + '</div></div>' + childrenHtml + '</div>'
    }).join('')
  }
  async function loadDesktopStorage(force) {
    var errEl = document.getElementById('desktop-storage-error')
    var noticeEl = document.getElementById('desktop-storage-notice')
    if (errEl) errEl.hidden = true
    if (force && noticeEl) noticeEl.hidden = true
    storageState.scanning = true
    renderDesktopStorage()
    try {
      var res = await fetch(DESKTOP_STORAGE_URL + (force ? '?refresh=1' : ''), { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        if (errEl) { errEl.textContent = SETTINGS_L.storage.scanFailed; errEl.hidden = false }
        return
      }
      if (data.report) storageState.report = data.report
    } catch (_) {
      if (errEl) { errEl.textContent = SETTINGS_L.storage.scanFailed; errEl.hidden = false }
    } finally {
      storageState.scanning = false
      renderDesktopStorage()
    }
  }
  var storageRefreshBtn = document.getElementById('desktop-storage-refresh')
  if (storageRefreshBtn) {
    storageRefreshBtn.addEventListener('click', async function () {
      if (storageState.scanning) {
        try {
          await fetch(DESKTOP_STORAGE_URL, {
            method: 'POST', cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'cancel' }),
          })
        } catch (_) {}
        return
      }
      loadDesktopStorage(true)
    })
  }
  var storageCleanBtn = document.getElementById('desktop-storage-clean')
  if (storageCleanBtn) {
    storageCleanBtn.addEventListener('click', async function () {
      if (storageState.cleaning || storageState.scanning) return
      var errEl = document.getElementById('desktop-storage-error')
      var noticeEl = document.getElementById('desktop-storage-notice')
      if (errEl) errEl.hidden = true
      if (noticeEl) noticeEl.hidden = true
      storageState.cleaning = true
      renderDesktopStorage()
      try {
        var res = await fetch(DESKTOP_STORAGE_URL, {
          method: 'POST', cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'clearCache' }),
        })
        var data = null
        try { data = await res.json() } catch (_) { data = null }
        if (!res.ok || !data || data.ok !== true) {
          if (errEl) { errEl.textContent = SETTINGS_L.storage.cleanFailed; errEl.hidden = false }
          return
        }
        if (data.report) storageState.report = data.report
        var msg = data.removedCount > 0
          ? fmtStorage(SETTINGS_L.storage.cleaned, { size: formatStorageBytes(data.freedBytes), count: data.removedCount })
          : SETTINGS_L.storage.nothingToClean
        if (noticeEl) { noticeEl.textContent = msg; noticeEl.hidden = false }
        showToast(msg)
      } catch (_) {
        if (errEl) { errEl.textContent = SETTINGS_L.storage.cleanFailed; errEl.hidden = false }
      } finally {
        storageState.cleaning = false
        renderDesktopStorage()
      }
    })
  }
  var storageListEl = document.getElementById('desktop-storage-list')
  if (storageListEl) {
    storageListEl.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-storage-toggle]')
      if (!btn) return
      var id = btn.getAttribute('data-storage-toggle')
      storageState.expanded[id] = !storageState.expanded[id]
      renderDesktopStorage()
    })
  }` : ''}

  /* ---------------- Tabs ---------------- */
  var tabOrder = ${safeJsonScript(tabs.map(([id]) => id))}
  var activeTab = tabOrder[0]
  function switchTab(tab) {
    activeTab = tab
    tabOrder.forEach(function (name) {
      var btn = document.getElementById('tab-btn-' + name)
      var panel = document.getElementById('panel-' + name)
      var selected = name === tab
      btn.setAttribute('aria-selected', selected ? 'true' : 'false')
      btn.tabIndex = selected ? 0 : -1
      panel.hidden = !selected
    })
    ${schedule ? "if (tab === 'schedule') loadSettingsSchedule(false)" : ''}
    ${migration ? "if (tab === 'transfer') loadMigrationStatus()" : ''}
  }
  tabOrder.forEach(function (name, idx) {
    var btn = document.getElementById('tab-btn-' + name)
    btn.addEventListener('click', function () { switchTab(name) })
    btn.addEventListener('keydown', function (event) {
      var nextIdx
      if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabOrder.length
      else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length
      else if (event.key === 'Home') nextIdx = 0
      else if (event.key === 'End') nextIdx = tabOrder.length - 1
      if (nextIdx !== undefined) {
        event.preventDefault()
        switchTab(tabOrder[nextIdx])
        document.getElementById('tab-btn-' + tabOrder[nextIdx]).focus()
      }
    })
  })

${voice ? `  /* ---------------- 语音设置 ---------------- */
  var voiceState = { settings: null, capabilities: null, draft: null, voices: [], previewAbort: null, busy: false }
  function validWorkspace(id) {
    return /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(String(id || ''))
  }
  function voiceBinding(tts) {
    return {
      providerId: tts.providerId || 'windows-system-speech',
      modelId: tts.modelId || 'qwen-audio-3.1-tts-flash',
      region: tts.region || 'cn-beijing',
      workspaceId: tts.workspaceId || '',
      credentialRef: tts.providerId === 'aliyun-qwen-tts' ? 'DASHSCOPE_API_KEY' : null,
    }
  }
  function isVoiceDirty() {
    if (!voiceState.draft || !voiceState.settings || !voiceState.settings.tts) return false
    var keys = ['providerId', 'modelId', 'region', 'workspaceId', 'voiceId', 'rate']
    return keys.some(function (k) { return (voiceState.draft[k] ?? null) !== (voiceState.settings.tts[k] ?? null) })
  }
  function renderVoiceCatalog() {
    var listEl = document.getElementById('voice-catalog-list')
    var search = (document.getElementById('voice-search').value || '').trim().toLowerCase()
    var filtered = (voiceState.voices || []).filter(function (v) {
      if (!search) return true
      var text = [v.name, v.label, v.voiceId, v.id, v.language, v.description].filter(Boolean).join(' ').toLowerCase()
      return text.indexOf(search) >= 0
    })
    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state" style="padding:16px">暂无可选音色（可直接在上方的「音色 ID」栏输入）。</div>'
      return
    }
    var curVoiceId = voiceState.draft && voiceState.draft.voiceId
    listEl.innerHTML = filtered.map(function (v) {
      var id = v.voiceId || v.id || ''
      var chosen = id && id === curVoiceId
      return '<div class="voice-row' + (chosen ? ' is-chosen' : '') + '">'
        + '<div style="min-width:0">'
        + '<strong style="font-size:12.5px">' + esc(v.name || v.label || id) + '</strong>'
        + (v.language ? ' <span class="pill" style="padding:2px 7px;font-size:10.5px">' + esc(v.language) + '</span>' : '')
        + '<div class="field-hint">' + esc(v.description || id) + '</div>'
        + '</div>'
        + '<button type="button" class="btn btn-ghost btn-compact" data-pick-voice="' + esc(id) + '"' + (HOST_MODE.readOnly || chosen ? ' disabled' : '') + '>' + (chosen ? '已选用' : '选用') + '</button>'
        + '</div>'
    }).join('')
  }
  function renderVoice() {
    if (!voiceState.draft) return
    var d = voiceState.draft
    var s = voiceState.settings || {}
    var cap = (voiceState.capabilities && voiceState.capabilities.synthesis) || {}
    var aliyun = d.providerId === 'aliyun-qwen-tts'
    var savedProvider = s.tts && s.tts.providerId === 'aliyun-qwen-tts' ? '阿里云百炼' : '本机系统语音'
    document.getElementById('voice-current-title').textContent = '当前语音服务：' + savedProvider
    var modeText = s.capabilities && s.capabilities.audioOutput === 'stream' ? '边生成边播放'
      : s.capabilities && s.capabilities.audioOutput === 'complete' ? '生成完成后播放' : '播放方式待确认'
    document.getElementById('voice-current-meta').textContent =
      (s.tts && s.tts.providerId === 'aliyun-qwen-tts' ? ((s.tts.modelId || '') + ' · ' + (s.tts.region || '')) : '本机系统合成') + ' · ' + modeText
    var credReady = Boolean(s.credentialConfigured || cap.credentialConfigured)
    var credPill = document.getElementById('voice-cred-pill')
    credPill.className = 'pill ' + (credReady ? 'is-ok' : 'is-warn')
    credPill.textContent = s.tts && s.tts.providerId === 'aliyun-qwen-tts' ? (credReady ? '语音服务已连接' : '凭证未配置') : '本地备选'

    document.querySelectorAll('.provider-card').forEach(function (card) {
      card.classList.toggle('is-selected', card.getAttribute('data-provider') === d.providerId)
      card.disabled = HOST_MODE.readOnly || voiceState.busy
    })
    document.getElementById('voice-aliyun-fields').hidden = !aliyun
    document.getElementById('voice-model').value = d.modelId || 'qwen-audio-3.1-tts-flash'
    document.getElementById('voice-region').value = d.region || 'cn-beijing'
    document.getElementById('voice-workspace').value = d.workspaceId || ''
    document.getElementById('voice-manual-id').value = d.voiceId || ''
    document.getElementById('voice-rate').value = String(Number.isInteger(d.rate) ? d.rate : 0)
    document.getElementById('voice-rate-val').textContent = String(Number.isInteger(d.rate) ? d.rate : 0)
    ;['voice-model', 'voice-region', 'voice-workspace', 'voice-manual-id', 'voice-rate'].forEach(function (id) {
      document.getElementById(id).disabled = HOST_MODE.readOnly || voiceState.busy
    })
    document.getElementById('voice-save-btn').disabled = HOST_MODE.readOnly || voiceState.busy
    document.getElementById('voice-dirty-note').textContent = isVoiceDirty() ? '草稿尚未保存；保存后将应用到对话回复。' : '语音设置已保存。'
    renderVoiceCatalog()
  }

  async function refreshVoiceCatalog() {
    if (!voiceState.draft) return
    var d = voiceState.draft
    if (d.providerId === 'aliyun-qwen-tts') {
      try {
        var b = voiceBinding(d)
        if (!validWorkspace(d.workspaceId)) b.workspaceId = ''
        var res = await fetch(VOICE_PREVIEW_URL, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'catalog', binding: b }),
        })
        if (res.ok) {
          var payload = await res.json()
          if (payload && payload.ok && payload.data && Array.isArray(payload.data.voices)) {
            voiceState.voices = payload.data.voices
            renderVoiceCatalog()
            return
          }
        }
      } catch (_) {}
    }
    var capVoices = voiceState.capabilities && voiceState.capabilities.synthesis && Array.isArray(voiceState.capabilities.synthesis.voices)
      ? voiceState.capabilities.synthesis.voices
      : []
    voiceState.voices = capVoices
    renderVoiceCatalog()
  }

  async function loadVoice() {
    var loadingEl = document.getElementById('voice-loading')
    var contentEl = document.getElementById('voice-content')
    var errEl = document.getElementById('voice-error')
    errEl.hidden = true
    loadingEl.hidden = false
    contentEl.hidden = true
    try {
      var results = await Promise.all([
        fetch(VOICE_SETTINGS_URL, { cache: 'no-store' }),
        fetch(VOICE_CAPABILITIES_URL, { cache: 'no-store' }).catch(function () { return null }),
      ])
      var sRes = results[0], cRes = results[1]
      var sJson = null
      try { sJson = await sRes.json() } catch (_) { sJson = null }
      if (!sRes.ok || !sJson || sJson.ok !== true || !sJson.data) {
        loadingEl.hidden = true
        errEl.textContent = describeHttpError(sRes.status, sJson, '语音设置暂不可用')
        errEl.hidden = false
        return
      }
      var cJson = null
      if (cRes && cRes.ok) {
        try { cJson = await cRes.json() } catch (_) { cJson = null }
      }
      voiceState.settings = sJson.data
      voiceState.capabilities = cJson && cJson.ok ? cJson : null
      voiceState.draft = JSON.parse(JSON.stringify(sJson.data.tts || {
        providerId: 'windows-system-speech', voiceId: null, rate: 0, credentialRef: null, region: 'cn-beijing', workspaceId: '', modelId: 'qwen-audio-3.1-tts-flash'
      }))
      loadingEl.hidden = true
      contentEl.hidden = false
      renderVoice()
      await refreshVoiceCatalog()
    } catch (_) {
      loadingEl.hidden = true
      errEl.textContent = '无法读取语音设置接口，请确认桌面宿主服务正常。'
      errEl.hidden = false
    }
  }

  document.querySelectorAll('.provider-card').forEach(function (card) {
    card.addEventListener('click', function () {
      if (HOST_MODE.readOnly || !voiceState.draft) return
      var id = card.getAttribute('data-provider')
      if (id === voiceState.draft.providerId) return
      voiceState.draft.providerId = id
      voiceState.draft.voiceId = null
      if (id === 'aliyun-qwen-tts') {
        voiceState.draft.credentialRef = 'DASHSCOPE_API_KEY'
        voiceState.draft.modelId = voiceState.draft.modelId || 'qwen-audio-3.1-tts-flash'
        voiceState.draft.region = voiceState.draft.region || 'cn-beijing'
      } else {
        voiceState.draft.credentialRef = null
      }
      renderVoice()
      refreshVoiceCatalog()
    })
  })
  document.getElementById('voice-model').addEventListener('change', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.modelId = e.target.value
    voiceState.draft.voiceId = null
    renderVoice()
    refreshVoiceCatalog()
  })
  document.getElementById('voice-region').addEventListener('change', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.region = e.target.value
    voiceState.draft.voiceId = null
    renderVoice()
    refreshVoiceCatalog()
  })
  document.getElementById('voice-workspace').addEventListener('input', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.workspaceId = e.target.value.trim()
    document.getElementById('voice-dirty-note').textContent = isVoiceDirty() ? '草稿尚未保存；保存后将应用到对话回复。' : '语音设置已保存。'
  })
  document.getElementById('voice-manual-id').addEventListener('input', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.voiceId = e.target.value.trim() || null
    renderVoiceCatalog()
  })
  document.getElementById('voice-rate').addEventListener('input', function (e) {
    if (!voiceState.draft) return
    voiceState.draft.rate = Number(e.target.value)
    document.getElementById('voice-rate-val').textContent = String(voiceState.draft.rate)
  })
  document.getElementById('voice-search').addEventListener('input', renderVoiceCatalog)
  document.getElementById('voice-catalog-refresh').addEventListener('click', refreshVoiceCatalog)
  document.getElementById('voice-catalog-list').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-pick-voice]')
    if (!btn || HOST_MODE.readOnly || !voiceState.draft) return
    voiceState.draft.voiceId = btn.getAttribute('data-pick-voice')
    renderVoice()
  })
  document.getElementById('voice-check-btn').addEventListener('click', function () {
    var n = document.getElementById('voice-notice')
    if (!voiceState.draft) return
    if (voiceState.draft.providerId === 'aliyun-qwen-tts' && !validWorkspace(voiceState.draft.workspaceId)) {
      n.textContent = '请输入有效的业务空间 ID（3–128 位字母、数字、下划线或连字符）。'
      n.hidden = false
      return
    }
    n.textContent = '本地配置格式校验通过；未向厂商发起网络合成请求。'
    n.hidden = false
  })
  document.getElementById('voice-save-btn').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || !voiceState.draft || voiceState.busy) return
    var errEl = document.getElementById('voice-error')
    var noteEl = document.getElementById('voice-notice')
    errEl.hidden = true
    noteEl.hidden = true
    if (voiceState.draft.providerId === 'aliyun-qwen-tts' && !validWorkspace(voiceState.draft.workspaceId)) {
      errEl.textContent = '请输入有效的业务空间 ID（3–128 位字母、数字、下划线或连字符）。'
      errEl.hidden = false
      return
    }
    voiceState.busy = true
    renderVoice()
    try {
      var payload = Object.assign({}, voiceState.draft, {
        credentialRef: voiceState.draft.providerId === 'aliyun-qwen-tts' ? 'DASHSCOPE_API_KEY' : null,
      })
      var res = await fetch(VOICE_SETTINGS_URL, {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tts: payload }),
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.data) {
        errEl.textContent = describeHttpError(res.status, data, '保存语音设置失败')
        errEl.hidden = false
        return
      }
      voiceState.settings = data.data
      voiceState.draft = JSON.parse(JSON.stringify(data.data.tts || payload))
      noteEl.textContent = '语音设置已保存。'
      noteEl.hidden = false
      showToast('语音设置已保存')
    } catch (_) {
      errEl.textContent = '保存语音设置失败，请重试'
      errEl.hidden = false
    } finally {
      voiceState.busy = false
      renderVoice()
    }
  })

  document.getElementById('voice-preview-btn').addEventListener('click', async function () {
    var statusEl = document.getElementById('voice-preview-status')
    var btn = document.getElementById('voice-preview-btn')
    if (voiceState.previewAbort) {
      voiceState.previewAbort.abort()
      voiceState.previewAbort = null
      btn.textContent = '生成试听'
      statusEl.textContent = '试听已停止。'
      return
    }
    if (!voiceState.draft) return
    var text = (document.getElementById('voice-preview-text').value || '').trim()
    if (!text) { statusEl.textContent = '请先输入试听文字。'; return }
    if (!voiceState.draft.voiceId && voiceState.draft.providerId === 'aliyun-qwen-tts') {
      statusEl.textContent = '请先选择或输入音色 ID。'; return
    }
    var controller = new AbortController()
    voiceState.previewAbort = controller
    btn.textContent = '停止试听'
    statusEl.textContent = '正在请求试听…'
    try {
      var res = await fetch(VOICE_PREVIEW_URL, {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'synthesize',
          binding: voiceBinding(voiceState.draft),
          operationId: 'preview-' + Date.now(),
          text: text,
          voiceId: voiceState.draft.voiceId || '',
          rate: voiceState.draft.rate || 0,
        }),
      })
      if (!res.ok || !res.body) {
        var errJson = null
        try { errJson = await res.json() } catch (_) {}
        statusEl.textContent = describeHttpError(res.status, errJson, '试听暂不可用')
        return
      }
      var reader = res.body.getReader()
      var dec = new TextDecoder()
      var buf = ''
      var wavBytes = []
      while (true) {
        var chunk = await reader.read()
        if (chunk.done) break
        buf += dec.decode(chunk.value, { stream: true })
        var sep
        while ((sep = buf.indexOf('\\n\\n')) >= 0) {
          var block = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          var lines = block.split('\\n').filter(function (l) { return l.indexOf('data:') === 0 })
          lines.forEach(function (line) {
            try {
              var evt = JSON.parse(line.slice(5).trim())
              if (evt.type === 'audio' && evt.data && evt.format && evt.format.codec === 'wav') {
                var bin = atob(evt.data)
                var bytes = new Uint8Array(bin.length)
                for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
                wavBytes.push(bytes)
              } else if (evt.type === 'error') {
                statusEl.textContent = '试听失败：' + (evt.code || 'TTS_FAILED')
              }
            } catch (_) {}
          })
        }
      }
      if (wavBytes.length) {
        var audioUrl = URL.createObjectURL(new Blob(wavBytes, { type: 'audio/wav' }))
        var audio = new Audio(audioUrl)
        audio.onended = function () { URL.revokeObjectURL(audioUrl); statusEl.textContent = '试听播放完成。' }
        await audio.play().catch(function () { statusEl.textContent = '已生成试听音频，但浏览器阻止自动播放。' })
      } else {
        statusEl.textContent = '试听请求已完成。'
      }
    } catch (error) {
      if (error.name !== 'AbortError') statusEl.textContent = '试听暂不可用。'
    } finally {
      voiceState.previewAbort = null
      btn.textContent = '生成试听'
    }
  })` : ''}

${schedule ? `  /* ---------------- 设置页内嵌日程 ---------------- */
  async function loadSettingsSchedule(notify) {
    var wrap = document.getElementById('settings-schedule-list')
    var errEl = document.getElementById('settings-schedule-error')
    errEl.hidden = true
    try {
      var res = await fetch(SCHEDULE_URL, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        errEl.textContent = describeHttpError(res.status, data, '日程暂不可用')
        errEl.hidden = false
        wrap.innerHTML = ''
        return
      }
      renderScheduleItems(wrap, Array.isArray(data.items) ? data.items : [], data.timezoneDefault || 'Asia/Shanghai')
      if (notify) showToast('日程已刷新')
    } catch (_) {
      errEl.textContent = '无法连接日程接口'
      errEl.hidden = false
      wrap.innerHTML = ''
    }
  }
  document.getElementById('settings-schedule-refresh').addEventListener('click', function () {
    loadSettingsSchedule(true)
  })` : ''}

${migration ? `  /* ---------------- 导入导出 ---------------- */
  var migState = { busy: false, exportId: null, importId: null, preview: null }
  var WARNING_TEXT = {
    'custom-profile-path-not-included': '自定义资料目录未包含',
    'browser-profile-excluded': '浏览器运行资料未包含',
    'autonomous-actions-disabled-on-import': '导入后不会自动启用主动行为',
  }
  function migrationFailText(status, payload) {
    var code = extractErrorCode(payload)
    if (code === 'UNSAFE_PATH') return '个人资料中包含不支持的链接或特殊文件；请移除后重试。'
    if (code === 'INVALID_DATA' || code === 'INVALID_ARCHIVE') return '资料内容无法通过校验，未导出或修改现有资料。'
    if (code === 'LIMIT_EXCEEDED') return '资料包超过大小限制。'
    if (code === 'MIGRATION_BUSY' || code === 'STALE_TARGET') return '资料正在写入或已被修改，请稍后重试。'
    if (code === 'RECOVERY_REQUIRED') return '恢复未能自动完成。请保留备份并联系维护人员。'
    return describeHttpError(status, payload, '迁移操作未完成')
  }
  function renderMigrationPreview() {
    var card = document.getElementById('migration-preview-card')
    if (!migState.preview) {
      card.hidden = true
      return
    }
    var p = migState.preview
    document.getElementById('migration-preview-title').textContent = migState.exportId ? '导出包已就绪' : '导入检查完成，请确认替换'
    document.getElementById('migration-preview-bytes').textContent = (p.bytes != null ? p.bytes : '—') + ' 字节'
    var sections = p.sections || {}
    document.getElementById('migration-preview-counts').innerHTML = Object.keys(sections).map(function (k) {
      return '<span class="transfer-chip">' + esc(k) + '：' + esc(sections[k]) + ' 项</span>'
    }).join('')
    var warnings = Array.isArray(p.warnings) ? p.warnings : []
    document.getElementById('migration-preview-warnings').textContent = warnings.map(function (w) {
      return WARNING_TEXT[w] || w
    }).join(' · ')
    document.getElementById('migration-replace-warn').hidden = Boolean(migState.exportId)
    document.getElementById('migration-download-btn').hidden = !migState.exportId
    document.getElementById('migration-commit-btn').hidden = !migState.importId
    document.getElementById('migration-commit-btn').disabled = HOST_MODE.readOnly || migState.busy
    document.getElementById('migration-cancel-btn').hidden = !migState.importId
    card.hidden = false
  }
  function setMigrationNotice(msg, isErr) {
    var errEl = document.getElementById('migration-error')
    var okEl = document.getElementById('migration-notice')
    errEl.hidden = !isErr || !msg
    okEl.hidden = Boolean(isErr) || !msg
    if (isErr) errEl.textContent = msg || ''
    else okEl.textContent = msg || ''
  }

  async function loadMigrationStatus() {
    var noteEl = document.getElementById('migration-status-note')
    try {
      var query = migState.importId ? ('?id=' + encodeURIComponent(migState.importId)) : ''
      var res = await fetch(MIGRATION_STATUS_URL + query, { cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        noteEl.textContent = describeHttpError(res.status, data, '迁移服务暂不可用')
        return
      }
      var d = data.data || {}
      noteEl.textContent = d.busy ? '状态：迁移任务正在执行中…' : (d.state ? ('任务状态：' + d.state) : '状态：迁移服务就绪')
    } catch (_) {
      noteEl.textContent = '状态：无法连接迁移服务'
    }
  }

  document.getElementById('migration-status-btn').addEventListener('click', loadMigrationStatus)
  document.getElementById('migration-export-btn').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || migState.busy) return
    migState.busy = true
    migState.exportId = null
    migState.importId = null
    migState.preview = null
    renderMigrationPreview()
    setMigrationNotice('正在准备导出资料…', false)
    try {
      var res = await fetch(MIGRATION_EXPORT_URL, { method: 'POST', cache: 'no-store' })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.data) {
        setMigrationNotice(migrationFailText(res.status, data), true)
        return
      }
      migState.exportId = data.data.exportId
      migState.preview = data.data
      setMigrationNotice('导出资料包已生成，请点击「下载资料包」。', false)
      renderMigrationPreview()
    } catch (_) {
      setMigrationNotice('无法连接导出接口', true)
    } finally {
      migState.busy = false
    }
  })

  document.getElementById('migration-download-btn').addEventListener('click', async function () {
    if (!migState.exportId) return
    try {
      var res = await fetch(MIGRATION_EXPORT_URL + '?id=' + encodeURIComponent(migState.exportId), { cache: 'no-store' })
      if (!res.ok) throw new Error()
      var blob = await res.blob()
      var url = URL.createObjectURL(blob)
      var a = document.createElement('a')
      a.href = url
      a.download = 'chonkyfish.fishpack'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
      showToast('已下载 chonkyfish.fishpack')
    } catch (_) {
      setMigrationNotice('下载资料包失败，请重新导出。', true)
    }
  })

  document.getElementById('migration-import-btn').addEventListener('click', function () {
    if (HOST_MODE.readOnly || migState.busy) return
    document.getElementById('migration-file-input').click()
  })

  document.getElementById('migration-file-input').addEventListener('change', async function (event) {
    var file = event.target.files && event.target.files[0]
    event.target.value = ''
    if (!file || HOST_MODE.readOnly) return
    if (file.size > MIGRATION_MAX_BYTES) {
      setMigrationNotice('资料包超过大小限制。', true)
      return
    }
    migState.busy = true
    migState.exportId = null
    migState.importId = null
    migState.preview = null
    renderMigrationPreview()
    setMigrationNotice('正在上传并检查 .fishpack 资料包…', false)
    try {
      var res = await fetch(MIGRATION_INSPECT_URL, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/zip' },
        body: file,
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true || !data.data) {
        setMigrationNotice(migrationFailText(res.status, data), true)
        return
      }
      migState.importId = data.data.importId
      migState.preview = data.data
      setMigrationNotice('检查完成，请确认要替换当前资料。', false)
      renderMigrationPreview()
      await loadMigrationStatus()
    } catch (_) {
      setMigrationNotice('上传检查失败，请检查桌面宿主服务。', true)
    } finally {
      migState.busy = false
    }
  })

  document.getElementById('migration-commit-btn').addEventListener('click', async function () {
    if (HOST_MODE.readOnly || !migState.importId || migState.busy) return
    migState.busy = true
    renderMigrationPreview()
    setMigrationNotice('正在提交替换资料…', false)
    try {
      var res = await fetch(MIGRATION_COMMIT_URL, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: migState.importId }),
      })
      var data = null
      try { data = await res.json() } catch (_) { data = null }
      if (!res.ok || !data || data.ok !== true) {
        setMigrationNotice(migrationFailText(res.status, data), true)
        return
      }
      migState.importId = null
      migState.preview = null
      renderMigrationPreview()
      setMigrationNotice('资料已恢复。' + (data.data && data.data.restartRequired ? ' 部分偏好需要重启后生效。' : ''), false)
      showToast('资料已恢复')
      await loadConfig()
    } catch (_) {
      setMigrationNotice('确认替换请求失败。', true)
    } finally {
      migState.busy = false
      renderMigrationPreview()
    }
  })

  document.getElementById('migration-cancel-btn').addEventListener('click', async function () {
    var id = migState.importId
    migState.importId = null
    migState.preview = null
    renderMigrationPreview()
    setMigrationNotice('', false)
    if (id) {
      try {
        await fetch(MIGRATION_CANCEL_URL, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: id }),
        })
      } catch (_) {}
    }
    loadMigrationStatus()
  })` : ''}

  var desktopLocaleSelect = document.getElementById('desktop-locale-select')
  if (desktopLocaleSelect) {
    desktopLocaleSelect.addEventListener('change', async function () {
      var next = desktopLocaleSelect.value
      desktopLocaleSelect.disabled = true
      try {
        var res = await fetch(DESKTOP_LOCALE_URL, {
          method: 'PUT',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ locale: next }),
        })
        var data = null
        try { data = await res.json() } catch (_) { data = null }
        if (!res.ok || !data || data.ok !== true) {
          showToast(SETTINGS_L.languageSaveFailed)
          desktopLocaleSelect.disabled = false
          return
        }
        window.location.reload()
      } catch (_) {
        showToast(SETTINGS_L.languageSaveFailed)
        desktopLocaleSelect.disabled = false
      }
    })
  }

  function refreshSettings() {
    loadConfig()
    ${preferences ? 'loadDesktopPreferences(); loadDesktopStorage(false)' : ''}
    ${voice ? 'loadVoice()' : ''}
    if (activeTab) switchTab(activeTab)
  }
  document.getElementById('settings-refresh').addEventListener('click', function () {
    refreshSettings()
    showToast(SETTINGS_L.refreshed)
  })
  refreshSettings()
  `

  return renderPageShell({
    activeNav: 'preferences',
    title: t('companion.settings.title'),
    eyebrow: 'Preferences & Transfer',
    heading: t('companion.settings.title'),
    lead: t('companion.settings.lead'),
    headControlsHtml,
    bodyHtml,
    extraCss,
    inlineScript,
    notice,
    hostMode,
  })
}
