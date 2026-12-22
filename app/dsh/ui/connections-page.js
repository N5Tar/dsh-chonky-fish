/** 模型厂商和外部 MCP 的配置页（DSH 端）。 */
import { ROUTES } from '../../../core/contracts/spec.js'
import { GOOGLE_MCP, MODEL_SHORTCUTS } from '../../shared/connections/presets.js'

const GOOGLE_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true">
  <path fill="#4285F4" d="M21.8 12.23c0-.68-.06-1.36-.18-2.02H12v3.83h5.5a4.7 4.7 0 0 1-2.04 3.09v2.56h3.3c1.93-1.78 3.04-4.4 3.04-7.46Z"/>
  <path fill="#34A853" d="M12 22c2.76 0 5.08-.91 6.77-2.47l-3.3-2.56c-.92.62-2.09.98-3.47.98-2.66 0-4.92-1.8-5.73-4.22H2.86v2.64A10.22 10.22 0 0 0 12 22Z"/>
  <path fill="#FBBC05" d="M6.27 13.73a6.14 6.14 0 0 1 0-3.46V7.63H2.86a10.23 10.23 0 0 0 0 8.74l3.41-2.64Z"/>
  <path fill="#EA4335" d="M12 6.05c1.5 0 2.85.52 3.91 1.53l2.93-2.93C17.07 3 14.76 2 12 2A10.22 10.22 0 0 0 2.86 7.63l3.41 2.64C7.08 7.85 9.34 6.05 12 6.05Z"/>
</svg>`

const MODEL_MARKS = {
  openai: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9 5.98 5.98 0 0 0 4.5 2.01 6.06 6.06 0 0 0 5.77-4.2 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.73-7.08Zm-9.02 12.6a4.48 4.48 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.8.8 0 0 0 .39-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.49 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.53-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.66ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.81 3.35-2.02 1.17a.08.08 0 0 1-.07 0l-4.83-2.79A4.5 4.5 0 0 1 2.34 7.9Zm16.6 3.86-5.83-3.39 2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.68 8.1v-5.67a.79.79 0 0 0-.41-.67Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.23V6.9a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86l-2.02-1.16a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.8.8 0 0 0-.39.68v6.72Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z"/></svg>`,
  deepseek: `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4D6BFE" d="M21.2 10.7c-.8-.3-1.6-.1-2.2.4-.5.4-.9 1-1.3 1.4-.3-1.4-1.1-2.8-2.3-3.8-1.4-1.2-3.2-1.8-5.1-1.7-.7-1.2-2-2.2-3.5-2.4-.5-.1-.9.3-.7.8.4 1.1.5 2.1.3 3.1-1.9 1.2-3.2 3.2-3.2 5.6 0 3.7 3.2 6.5 7.4 6.5 3.6 0 6.7-2 7.8-5 1.2-.2 2.4-.9 3.1-2 .4-.6.5-1.3.4-2 0-.4-.3-.7-.7-.9ZM9.6 14.3a1.1 1.1 0 1 1 0-2.2 1.1 1.1 0 0 1 0 2.2Zm6.6-1.1c-.4 2.1-2.4 3.6-4.9 3.6-2.2 0-4.1-1.1-4.8-2.7 1.4.8 3.2 1.1 5 .8 2-.3 3.7-1.1 4.7-1.7Z"/></svg>`,
}

const SERVICE_ICONS = {
  'google-gmail': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M3 18.2V9.8l4 3v6.7H4.3A1.3 1.3 0 0 1 3 18.2Z"/>
    <path fill="#34A853" d="M17 19.5v-6.7l4-3v8.4a1.3 1.3 0 0 1-1.3 1.3H17Z"/>
    <path fill="#FBBC04" d="M17 7.1v5.7l4-3V7.3a2 2 0 0 0-3.2-1.6L17 7.1Z"/>
    <path fill="#EA4335" d="M7 12.8V7.1l5 3.75 5-3.75v5.7L12 16.55 7 12.8Z"/>
    <path fill="#C5221F" d="M3 7.3v2.5l4 3V7.1l-.8-.6A2 2 0 0 0 3 7.3Z"/>
  </svg>`,
  'google-drive': `<svg viewBox="0 0 87.3 78" aria-hidden="true">
    <path fill="#0066DA" d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8H0c0 1.55.4 3.1 1.2 4.5l5.4 9.35Z"/>
    <path fill="#00AC47" d="M43.65 25 29.9 1.2c-1.35.8-2.5 1.9-3.3 3.3L1.2 48.5A9.06 9.06 0 0 0 0 53h27.5L43.65 25Z"/>
    <path fill="#EA4335" d="M73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5H59.8l5.85 11.5 7.9 12.3Z"/>
    <path fill="#00832D" d="M43.65 25 57.4 1.2C56.05.4 54.5 0 52.9 0H34.4c-1.6 0-3.15.45-4.5 1.2L43.65 25Z"/>
    <path fill="#2684FC" d="M59.8 53H27.5L13.75 76.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2L59.8 53Z"/>
    <path fill="#FFBA00" d="M73.4 26.5 60.7 4.5c-.8-1.4-1.95-2.5-3.3-3.3L43.65 25 59.8 53h27.45c0-1.55-.4-3.1-1.2-4.5L73.4 26.5Z"/>
  </svg>`,
  'google-docs': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M14.5 2H6.5A1.5 1.5 0 0 0 5 3.5v17A1.5 1.5 0 0 0 6.5 22h11a1.5 1.5 0 0 0 1.5-1.5V6.5L14.5 2Z"/>
    <path fill="#1967D2" d="M14.5 2v4.5H19L14.5 2Z"/>
    <path fill="#ffffff" d="M8 11.2h8v1.4H8v-1.4Zm0 3h8v1.4H8v-1.4Zm0 3h5.2v1.4H8v-1.4Z"/>
  </svg>`,
  'google-sheets': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#0F9D58" d="M14.5 2H6.5A1.5 1.5 0 0 0 5 3.5v17A1.5 1.5 0 0 0 6.5 22h11a1.5 1.5 0 0 0 1.5-1.5V6.5L14.5 2Z"/>
    <path fill="#137333" d="M14.5 2v4.5H19L14.5 2Z"/>
    <path fill="#ffffff" d="M8 11v7h8v-7H8Zm3.3 5.6H9.4v-1.5h1.9v1.5Zm0-2.6H9.4v-1.6h1.9V14Zm3.3 2.6h-2v-1.5h2v1.5Zm0-2.6h-2v-1.6h2V14Z"/>
  </svg>`,
  'google-slides': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#F4B400" d="M14.5 2H6.5A1.5 1.5 0 0 0 5 3.5v17A1.5 1.5 0 0 0 6.5 22h11a1.5 1.5 0 0 0 1.5-1.5V6.5L14.5 2Z"/>
    <path fill="#E37400" d="M14.5 2v4.5H19L14.5 2Z"/>
    <path fill="#ffffff" d="M7.8 11.2h8.4v6.6H7.8v-6.6Zm1.4 1.4v3.8h5.6v-3.8H9.2Z"/>
  </svg>`,
  'google-calendar': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M17.5 3h-11A3.5 3.5 0 0 0 3 6.5v11h4.5V7.5h10V3Z"/>
    <path fill="#1967D2" d="M17.5 3v4.5H21V6.5A3.5 3.5 0 0 0 17.5 3Z"/>
    <path fill="#FBBC04" d="M17.5 7.5H21v10h-3.5v-10Z"/>
    <path fill="#34A853" d="M7.5 17.5h10V21H6.5A3.5 3.5 0 0 1 3 17.5h4.5Z"/>
    <path fill="#188038" d="M3 17.5h4.5V21A3.5 3.5 0 0 1 3 17.5Z"/>
    <path fill="#EA4335" d="M17.5 21v-3.5H21L17.5 21Z"/>
    <rect x="7.5" y="7.5" width="10" height="10" fill="#ffffff"/>
    <text x="12.5" y="15.2" text-anchor="middle" fill="#1A73E8" font-family="-apple-system,SF Pro Display,sans-serif" font-size="7.4" font-weight="700">31</text>
  </svg>`,
  'google-chat': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#00832D" d="M17.5 7.5H9.2a1.7 1.7 0 0 0-1.7 1.7v5.3h8.3a1.7 1.7 0 0 0 1.7-1.7V7.5Z"/>
    <path fill="#00AC47" d="M19.3 7.5h-1.8v5.3a1.7 1.7 0 0 1-1.7 1.7H7.5v2.3c0 .9.8 1.7 1.7 1.7h7.3l3.7 3.3a.5.5 0 0 0 .8-.4V9.2c0-.9-.8-1.7-1.7-1.7Z"/>
    <path fill="#5BB974" d="M15.8 3H4.7A1.7 1.7 0 0 0 3 4.7v11.7a.5.5 0 0 0 .8.4l3.7-2.3h8.3a1.7 1.7 0 0 0 1.7-1.7V4.7A1.7 1.7 0 0 0 15.8 3Z"/>
    <path fill="#00832D" d="M15.8 7.5H7.5v7h8.3a1.7 1.7 0 0 0 1.7-1.7V9.2a1.7 1.7 0 0 0-1.7-1.7Z" opacity=".22"/>
  </svg>`,
  'google-tasks': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9.5" fill="#4285F4"/>
    <path fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" d="M7.6 12.4 10.6 15.4 19.6 6.4"/>
    <path fill="none" stroke="#FBBC04" stroke-width="2.4" stroke-linecap="round" d="M16.2 9.8 19.6 6.4"/>
  </svg>`,
  'google-people': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="9.5" fill="#1A73E8"/>
    <path fill="#669DF6" d="M12 2.5a9.5 9.5 0 0 1 8.4 5.1A9.5 9.5 0 0 0 12 4.8a9.5 9.5 0 0 0-8.4 2.8A9.5 9.5 0 0 1 12 2.5Z"/>
    <circle cx="12" cy="9.4" r="3.1" fill="#ffffff"/>
    <path fill="#ffffff" d="M12 13.7c-3.1 0-5.7 1.6-6.2 3.8a9.5 9.5 0 0 0 12.4 0c-.5-2.2-3.1-3.8-6.2-3.8Z"/>
  </svg>`,
  'google-maps': `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#EA4335" d="M12 2.5a6.8 6.8 0 0 0-5.7 3.1l3.2 2.7A3 3 0 0 1 12 6.3V2.5Z"/>
    <path fill="#4285F4" d="M12 2.5v3.8a3 3 0 0 1 2.9 3.6l3.4 2.8a6.8 6.8 0 0 0 .5-3.4A6.8 6.8 0 0 0 12 2.5Z"/>
    <path fill="#FBBC04" d="M6.3 5.6a6.8 6.8 0 0 0-.2 7.2l3.4-2.8a3 3 0 0 1 0-1.7L6.3 5.6Z"/>
    <path fill="#34A853" d="M14.9 9.9a3 3 0 0 1-5.4.1l-3.4 2.8c1.5 2.4 4.1 4.6 5.4 8.3.2.5.8.5 1 0 1.1-3.3 3.3-5.4 5.8-8.4l-3.4-2.8Z"/>
    <circle cx="12" cy="9.3" r="2.6" fill="#ffffff"/>
  </svg>`,
}

export function connectionPageParts({ kind, back = '' }) {
  const models = kind === 'models'
  const title = models ? '模型厂商' : '外部 MCP'
  const eyebrow = models ? 'Model Providers' : 'External MCP Servers'
  const intro = models
    ? '用 HTTP API 接入，走 OpenAI 兼容接口，回复使用 stream。可自定义 API 根地址、拉取并选择模型，并设为桌面端当前对话模型。'
    : '配置 Google OAuth 桌面客户端后按服务授权登录，或在下方添加自定义 HTTP / 本机命令 MCP。'
  const activeBar = models
    ? `<section class="active-bar" id="active-model-bar" aria-label="当前对话模型">
        <div class="active-bar-info">
          <span class="active-bar-label">当前对话模型</span>
          <strong id="active-model-label">尚未配置模型</strong>
          <small id="active-model-sub">配置并选中一个模型厂商后，桌面端「悄悄话」会直接使用该模型回复。</small>
        </div>
        <div class="active-bar-control">
          <select id="active-provider-select" aria-label="切换默认对话模型" disabled>
            <option value="">请先接入模型厂商</option>
          </select>
        </div>
      </section>`
    : ''
  const shortcuts = models
    ? MODEL_SHORTCUTS.map(item => {
        const options = (item.models || [item.model]).map(m => `<option value="${m}">${m}</option>`).join('')
        return `<article class="provider" data-provider="${item.id}">
        <button type="button" class="face" data-pick="${item.id}">
          <span class="mark mark-${item.id}" aria-hidden="true">${MODEL_MARKS[item.id] || item.name.slice(0, 1)}</span>
          <span class="copy">
            <span class="copy-top">
              <strong>${item.name}</strong>
              <span class="model-tag" data-model-badge="${item.id}">${item.model}</span>
            </span>
            <small data-url-badge="${item.id}" title="${item.baseUrl}">${item.baseUrl}</small>
          </span>
          <span class="pill" data-pill="${item.id}" hidden><span class="pill-dot" aria-hidden="true"></span><span data-pill-text="${item.id}">已接入</span></span>
        </button>
        <div class="provider-fields">
          <label>API 根地址<input data-base-url="${item.id}" type="url" autocomplete="off" value="${item.baseUrl}" placeholder="${item.baseUrl}"></label>
          <div class="model-picker">
            <label>选择模型
              <div class="model-select-row">
                <select data-model-select="${item.id}">${options}<option value="__custom__">自定义模型名…</option></select>
                <button type="button" class="btn-ghost btn-compact" data-fetch-models="${item.id}">拉取模型</button>
              </div>
            </label>
            <input data-model-custom="${item.id}" type="text" autocomplete="off" placeholder="输入模型 ID，如 deepseek-chat" hidden>
          </div>
          <label>API Key
            <div class="model-select-row">
              <input data-key="${item.id}" type="password" autocomplete="off" placeholder="粘贴 ${item.name} API Key">
              <button type="button" class="btn-ghost btn-compact" data-toggle-key="${item.id}" aria-pressed="false">显示</button>
            </div>
          </label>
        </div>
        <p class="note" data-note="${item.id}" role="status" aria-live="polite"></p>
        <div class="actions">
          <button type="button" class="btn-primary" data-model="${item.id}">接入</button>
          <button type="button" class="btn-ghost" data-try="${item.id}" hidden>试一句</button>
          <button type="button" class="btn-secondary" data-set-active="${item.id}" hidden>设为默认</button>
        </div>
      </article>`
      }).join('')
    : `<section class="suite">
        <div class="suite-head">
          <div class="suite-brand">
            <span class="google-badge" aria-hidden="true">${GOOGLE_MARK}</span>
            <div>
              <div class="suite-title-row">
                <h2>谷歌 MCP</h2>
                <span class="pill" id="google-client-pill" hidden><span class="pill-dot" aria-hidden="true"></span>客户端已保存</span>
              </div>
              <p>每个服务需要单独用 Google 账号授权。先在 <a href="https://developers.google.com/workspace/guides/configure-mcp-servers" target="_blank" rel="noreferrer">Google Cloud</a> 创建桌面应用 OAuth 客户端并勾选「用于 AI 代理」，客户端只需填写一次。</p>
            </div>
          </div>
        </div>
        <div class="step-block">
          <div class="step-label"><span class="step-num">1</span>配置桌面应用 OAuth 客户端</div>
          <form id="google-client" class="client">
            <label>客户端 ID<input name="clientId" autocomplete="off" placeholder="xxxx.apps.googleusercontent.com"></label>
            <label>客户端密钥<input name="clientSecret" type="password" autocomplete="off" placeholder="已保存则留空"></label>
            <button type="submit" class="btn-primary">保存客户端</button>
          </form>
        </div>
        <div class="step-block">
          <div class="step-label"><span class="step-num">2</span>按服务连接授权</div>
          <div class="suite-grid">${GOOGLE_MCP.map(item => {
            const host = item.url.replace('https://', '')
            const icon = SERVICE_ICONS[item.id] || item.name.slice(0, 1)
            return `<article class="service" data-service="${item.id}">
              <span class="service-mark" aria-hidden="true">${icon}</span>
              <div class="service-meta">
                <span class="service-name-row">
                  <span class="service-name">${item.name}</span>
                  <span class="service-dot" aria-hidden="true"></span>
                </span>
                <small title="${host}">${host}</small>
              </div>
              <div class="service-actions">
                <button type="button" class="btn-ghost btn-compact" data-try="${item.id}" hidden>工具</button>
                <button type="button" class="btn-secondary btn-compact" data-auth="${item.id}">连接</button>
                <button type="button" class="btn-danger btn-compact" data-disconnect="${item.id}" hidden>断开</button>
              </div>
            </article>`
          }).join('')}</div>
        </div>
        <p class="note" data-note="google" role="status" aria-live="polite"></p>
      </section>`

  const headStyle = `<style>
  :root {
    --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
    --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
    --ink: #14263f;
    --ink-secondary: #4c6480;
    --ink-tertiary: #7a91ab;
    --accent: #0a66d6;
    --accent-strong: #0855b6;
    --success: #1c7a4e;
    --success-bg: rgba(34, 150, 96, 0.11);
    --danger: #c9343f;
    --danger-bg: rgba(201, 52, 63, 0.10);
    --surface: rgba(255, 255, 255, 0.94);
    --surface-subtle: rgba(20, 38, 63, 0.042);
    --ring: rgba(20, 38, 63, 0.08);
    --ring-strong: rgba(20, 38, 63, 0.14);
    --ring-focus: rgba(10, 102, 214, 0.24);
    --shadow-card: 0 0 0 1px var(--ring), 0 1px 2px rgba(20, 38, 63, 0.04), 0 10px 26px -10px rgba(34, 72, 118, 0.09);
    --shadow-card-hover: 0 0 0 1px rgba(10, 102, 214, 0.24), 0 4px 12px rgba(20, 38, 63, 0.06), 0 16px 34px -12px rgba(34, 72, 118, 0.14);
    --mono: "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    color: var(--ink);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", Inter, system-ui, sans-serif;
    font-optical-sizing: auto;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
    font-variant-numeric: tabular-nums;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { margin: 0; min-height: 100%; }
  body {
    min-height: 100vh;
    background:
      radial-gradient(60% 42% at 88% 0%, rgba(186, 224, 255, 0.36) 0%, rgba(224, 241, 255, 0.14) 44%, transparent 74%),
      linear-gradient(180deg, #fbfdff 0%, #f3f7fc 100%);
  }

  /* Translucent sticky top bar */
  .bar {
    position: sticky;
    top: 0;
    z-index: 40;
    height: 48px;
    padding: 0 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    background: rgba(251, 253, 255, 0.80);
    backdrop-filter: blur(20px) saturate(180%);
    -webkit-backdrop-filter: blur(20px) saturate(180%);
    box-shadow: inset 0 -1px 0 rgba(23, 43, 70, 0.07);
    font-size: 13px;
  }
  .bar-left {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .bar-back {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 10px 0 7px;
    border-radius: 9px;
    background: rgba(23, 43, 70, 0.045);
    color: #24456b;
    font-size: 12.5px;
    font-weight: 600;
    text-decoration: none;
    transition: transform 160ms var(--ease-out), background-color 150ms ease, color 150ms ease;
  }
  .bar-back svg {
    width: 15px;
    height: 15px;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .bar-back:active { transform: scale(0.97); }
  .bar-back:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .bar-title {
    font-weight: 640;
    color: var(--ink);
    letter-spacing: -0.01em;
  }
  .bar-switch {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 3px;
    border-radius: 10px;
    background: rgba(23, 43, 70, 0.045);
  }
  .bar-tab {
    padding: 4px 10px;
    border-radius: 7px;
    color: var(--ink-secondary);
    text-decoration: none;
    font-size: 12px;
    font-weight: 560;
    transition: transform 140ms var(--ease-out), background-color 150ms ease, color 150ms ease;
  }
  .bar-tab.is-active {
    background: #ffffff;
    color: var(--ink);
    font-weight: 640;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.08), 0 0 0 1px rgba(23, 43, 70, 0.04);
  }
  .bar-tab:active { transform: scale(0.97); }
  .bar-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

  main {
    width: min(980px, calc(100% - 44px));
    margin: 26px auto 64px;
  }

  @keyframes riseIn {
    from { opacity: 0; transform: translateY(var(--rise, 8px)); }
    to { opacity: 1; transform: translateY(0); }
  }
  .page-head {
    --rise: 7px;
    margin-bottom: 22px;
    animation: riseIn 210ms var(--ease-out) 0ms both;
  }
  .eyebrow {
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ink-tertiary);
    margin-bottom: 5px;
  }
  h1 {
    margin: 0;
    font-size: 28px;
    font-weight: 700;
    line-height: 1.15;
    letter-spacing: -0.025em;
    color: var(--ink);
  }
  h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 680;
    letter-spacing: -0.015em;
    color: var(--ink);
  }
  .lead {
    margin: 7px 0 0;
    color: var(--ink-secondary);
    font-size: 14px;
    line-height: 1.55;
    max-width: 78ch;
  }
  .kicker {
    margin: 0 2px 11px;
    font-size: 12px;
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--ink-tertiary);
  }

  .shortcuts-section {
    --rise: 5px;
    animation: riseIn 200ms var(--ease-out) 35ms both;
  }
  .shortcuts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 14px;
  }
  .provider, .suite, details.manual-box, .saved, .active-bar {
    border-radius: 18px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
  }

  .active-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    padding: 16px 20px;
    margin-bottom: 20px;
    --rise: 6px;
    animation: riseIn 200ms var(--ease-out) 20ms both;
  }
  .active-bar-info {
    display: grid;
    gap: 3px;
    min-width: 0;
  }
  .active-bar-label {
    font-size: 11px;
    font-weight: 650;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: var(--ink-tertiary);
  }
  .active-bar-info strong {
    font-size: 16px;
    font-weight: 680;
    color: var(--ink);
  }
  .active-bar-info small {
    font-size: 12px;
    color: var(--ink-secondary);
  }
  .active-bar-control {
    min-width: 240px;
  }
  .provider-fields {
    display: grid;
    gap: 11px;
  }
  .model-picker {
    display: grid;
    gap: 8px;
  }
  .model-select-row {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .model-select-row select, .model-select-row input, .model-select-row > .cf-dropdown {
    flex: 1;
    min-width: 0;
  }
  .model-select-row > button {
    height: 38px;
    flex: none;
  }

  /* Model provider cards */
  .provider {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    gap: 14px;
    padding: 20px;
    transition: box-shadow 180ms ease, transform 180ms var(--ease-out);
  }
  .provider.is-selected {
    box-shadow: 0 0 0 1.5px var(--accent), 0 12px 30px -12px rgba(44, 109, 178, 0.22);
  }
  .provider.is-connected {
    box-shadow: 0 0 0 1px rgba(34, 150, 96, 0.24), 0 1px 2px rgba(23, 43, 70, 0.04), 0 10px 26px -10px rgba(31, 116, 76, 0.11);
  }
  .face {
    display: flex;
    gap: 13px;
    align-items: center;
    width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    text-align: left;
    cursor: pointer;
    border-radius: 12px;
    transition: transform 160ms var(--ease-out);
  }
  .face:active { transform: scale(0.988); }
  .face:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
  .mark {
    flex: none;
    width: 42px;
    height: 42px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    background: linear-gradient(150deg, #ebf5ff, #d6e9ff);
    font-size: 17px;
    font-weight: 760;
    color: var(--accent);
    box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.12);
  }
  .mark-openai { background: #f2f5f9; color: #172b46; box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.08); }
  .mark-deepseek { background: #eef3ff; color: #4d6bfe; box-shadow: inset 0 0 0 1px rgba(77, 107, 254, 0.14); }
  .mark svg { width: 22px; height: 22px; display: block; }
  .copy {
    display: grid;
    gap: 3px;
    min-width: 0;
    flex: 1;
  }
  .copy-top {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .copy strong {
    font-size: 16px;
    font-weight: 660;
    letter-spacing: -0.015em;
    color: var(--ink);
  }
  .model-tag {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 6px;
    background: rgba(23, 43, 70, 0.055);
    color: var(--ink-secondary);
    font-family: var(--mono);
    font-size: 11px;
    font-weight: 500;
  }
  .copy small {
    color: var(--ink-tertiary);
    font-family: var(--mono);
    font-size: 11.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pill {
    margin-left: auto;
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border-radius: 999px;
    background: var(--success-bg);
    color: var(--success);
    font-size: 11.5px;
    font-weight: 640;
    padding: 4px 9px;
    transition: opacity 180ms var(--ease-out), transform 180ms var(--ease-out);
  }
  .pill[hidden] { display: none; }
  .pill-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #2bb673;
  }
  .pill.is-muted {
    background: rgba(23, 43, 70, 0.065);
    color: var(--ink-tertiary);
  }
  .pill.is-muted .pill-dot {
    background: var(--ink-tertiary);
  }

  /* Form controls */
  label {
    display: grid;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-secondary);
  }
  input, select {
    width: 100%;
    min-width: 0;
    height: 38px;
    font: inherit;
    font-size: 13px;
    color: var(--ink);
    border: 1px solid var(--ring-strong);
    border-radius: 10px;
    padding: 0 12px;
    background: #ffffff;
    box-shadow: inset 0 1px 2px rgba(23, 43, 70, 0.03);
    transition: border-color 150ms ease, box-shadow 150ms ease, background-color 150ms ease;
  }
  select {
    appearance: none;
    -webkit-appearance: none;
    padding-right: 32px;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%234c6480' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M5 6.2 8 3.2 11 6.2M5 9.8 8 12.8 11 9.8'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 9px center;
    background-size: 14px 14px;
    cursor: pointer;
  }
  input::placeholder { color: #9ab0c7; }
  input:focus, select:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px var(--ring-focus);
  }

  .actions, .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }
  button {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    height: 36px;
    border-radius: 10px;
    border: 1px solid transparent;
    padding: 0 14px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    white-space: nowrap;
    transition: transform 160ms var(--ease-out), background-color 150ms ease, border-color 150ms ease, color 150ms ease, box-shadow 180ms ease;
  }
  button:active { transform: scale(0.97); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button:disabled { opacity: 0.55; cursor: wait; transform: none; }

  .btn-primary {
    background: var(--accent);
    color: #ffffff;
    box-shadow: 0 1px 2px rgba(23, 43, 70, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.18);
  }
  .btn-secondary {
    background: #f2f7fd;
    color: var(--accent);
    border-color: rgba(44, 109, 178, 0.16);
  }
  .btn-ghost {
    background: #ffffff;
    color: var(--ink-secondary);
    border-color: var(--ring-strong);
  }
  .btn-danger {
    background: #ffffff;
    color: var(--danger);
    border-color: rgba(180, 60, 68, 0.22);
  }
  .btn-compact {
    height: 30px;
    padding: 0 10px;
    font-size: 12px;
    border-radius: 8px;
  }

  .note {
    min-height: 1.35em;
    min-width: 0;
    margin: 0;
    font-size: 12.5px;
    line-height: 1.5;
    color: var(--ink-secondary);
    overflow-wrap: anywhere; white-space: pre-line;
    word-break: break-word;
    transition: color 150ms ease;
  }
  .note[data-tone="ok"] { color: var(--success); font-weight: 560; }
  .note[data-tone="error"] { color: var(--danger); font-weight: 560; }

  /* Google MCP suite */
  .suite {
    grid-column: 1 / -1;
    padding: 22px;
    display: grid;
    gap: 20px;
  }
  .suite-brand {
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }
  .google-badge {
    flex: none;
    width: 42px;
    height: 42px;
    border-radius: 12px;
    display: grid;
    place-items: center;
    background: #ffffff;
    box-shadow: 0 0 0 1px var(--ring), 0 2px 8px rgba(23, 43, 70, 0.06);
  }
  .google-badge svg { width: 22px; height: 22px; }
  .suite-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .suite-title-row .pill { margin-left: 0; }
  .suite-head p {
    margin: 5px 0 0;
    color: var(--ink-secondary);
    font-size: 13px;
    line-height: 1.58;
  }
  .suite-head a {
    color: var(--accent);
    font-weight: 600;
    text-decoration: none;
    border-bottom: 1px solid rgba(44, 109, 178, 0.3);
  }

  .step-block {
    display: grid;
    gap: 12px;
    padding-top: 16px;
    border-top: 1px solid rgba(23, 43, 70, 0.065);
  }
  .step-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
    font-weight: 640;
    color: var(--ink);
  }
  .step-num {
    width: 20px;
    height: 20px;
    border-radius: 999px;
    display: grid;
    place-items: center;
    background: rgba(44, 109, 178, 0.11);
    color: var(--accent);
    font-size: 11px;
    font-weight: 700;
  }

  .client {
    display: grid;
    grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr) auto;
    gap: 10px;
    align-items: end;
  }
  .client button { height: 38px; }

  .suite-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .service {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 13px;
    border-radius: 14px;
    background: var(--surface-subtle);
    box-shadow: inset 0 0 0 1px rgba(23, 43, 70, 0.07);
    transition: background-color 150ms ease, box-shadow 180ms ease, transform 160ms var(--ease-out);
  }
  .service.is-connected {
    background: #f3fbf6;
    box-shadow: inset 0 0 0 1px rgba(34, 150, 96, 0.28);
  }
  .service-mark {
    flex: none;
    width: 36px;
    height: 36px;
    border-radius: 10px;
    display: grid;
    place-items: center;
    background: #ffffff;
    box-shadow: 0 0 0 1px rgba(23, 43, 70, 0.07), 0 1px 2px rgba(23, 43, 70, 0.04);
  }
  .service-mark svg {
    width: 21px;
    height: 21px;
    display: block;
  }
  .service-meta {
    display: grid;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .service-name-row {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .service-name {
    font-size: 13.5px;
    font-weight: 640;
    color: var(--ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .service small {
    color: var(--ink-tertiary);
    font-family: var(--mono);
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .service-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: transparent;
    transition: background-color 180ms ease, box-shadow 180ms ease;
  }
  .service.is-connected .service-dot {
    background: #2bb673;
    box-shadow: 0 0 0 3px rgba(43, 182, 115, 0.18);
  }
  .service-actions {
    flex: none;
    margin-left: auto;
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .service-actions [data-auth] {
    min-width: 52px;
    height: 30px;
    padding: 0 11px;
    font-size: 12px;
    border-radius: 8px;
  }
  .service.is-connected [data-auth] {
    background: #ffffff;
    color: var(--success);
    border-color: rgba(34, 150, 96, 0.28);
  }

  /* Custom manual form */
  details.manual-box {
    margin-top: 18px;
    padding: 0;
    overflow: hidden;
    --rise: 4px;
    animation: riseIn 200ms var(--ease-out) 65ms both;
  }
  details.manual-box > summary {
    list-style: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 15px 20px;
    font-size: 14px;
    font-weight: 640;
    color: var(--ink);
    user-select: none;
    transition: background-color 150ms ease;
  }
  details.manual-box > summary::-webkit-details-marker { display: none; }
  details.manual-box > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .summary-left {
    display: flex;
    align-items: center;
    gap: 9px;
  }
  .summary-hint {
    font-size: 12px;
    font-weight: 450;
    color: var(--ink-tertiary);
  }
  .summary-chevron {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: var(--ink-tertiary);
    stroke-width: 1.9;
    stroke-linecap: round;
    stroke-linejoin: round;
    transition: transform 200ms var(--ease-out);
  }
  details.manual-box[open] .summary-chevron {
    transform: rotate(90deg);
  }
  #form {
    padding: 4px 20px 20px;
    border-top: 1px solid rgba(23, 43, 70, 0.065);
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  #form .form-actions {
    grid-column: 1 / -1;
    display: flex;
    justify-content: flex-end;
    margin-top: 4px;
  }
  #form label[hidden] { display: none; }

  /* Saved custom entries */
  #list {
    display: grid;
    gap: 10px;
    margin-top: 16px;
  }
  .saved {
    padding: 15px 18px;
    display: flex;
    justify-content: space-between;
    gap: 14px;
    align-items: center;
    transition: opacity 160ms ease, background-color 160ms ease;
  }
  .saved.is-disconnected {
    background: var(--surface-subtle);
  }
  .saved.is-disconnected .saved-info strong {
    color: var(--ink-secondary);
  }
  .saved-info {
    display: grid;
    gap: 3px;
    min-width: 0;
  }
  .saved-info strong {
    font-size: 14.5px;
    font-weight: 640;
    color: var(--ink);
  }
  .saved-info small {
    font-family: var(--mono);
    font-size: 11.5px;
    color: var(--ink-tertiary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .saved-info .note {
    margin-top: 2px;
    min-height: 0;
  }

  /* Sonner-style interruptible toast */
  .toast {
    position: fixed;
    left: 50%;
    bottom: 24px;
    z-index: 100;
    padding: 10px 16px;
    border-radius: 999px;
    background: rgba(23, 43, 70, 0.92);
    backdrop-filter: blur(12px);
    -webkit-backdrop-filter: blur(12px);
    color: #ffffff;
    font-size: 12.5px;
    font-weight: 560;
    box-shadow: 0 12px 32px -8px rgba(15, 30, 52, 0.34);
    pointer-events: none;
    opacity: 0;
    transform: translate(-50%, 100%);
    transition: opacity 400ms ease, transform 400ms ease;
  }
  .toast.is-visible {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  @media (hover: hover) and (pointer: fine) {
    .bar-back:hover { background: rgba(23, 43, 70, 0.085); color: var(--ink); }
    .bar-tab:not(.is-active):hover { color: var(--ink); background: rgba(255, 255, 255, 0.55); }
    .provider:hover { box-shadow: var(--shadow-card-hover); }
    .btn-primary:hover { background: var(--accent-strong); }
    .btn-secondary:hover { background: #e5effc; border-color: rgba(44, 109, 178, 0.28); }
    .btn-ghost:hover { background: #f4f8fd; color: var(--ink); border-color: rgba(23, 43, 70, 0.22); }
    .btn-danger:hover { background: var(--danger-bg); border-color: rgba(180, 60, 68, 0.35); }
    .service:hover { box-shadow: inset 0 0 0 1px rgba(44, 109, 178, 0.22); }
    .service.is-connected:hover { box-shadow: inset 0 0 0 1px rgba(34, 150, 96, 0.42); }
    details.manual-box > summary:hover { background: rgba(23, 43, 70, 0.025); }
    .suite-head a:hover { border-bottom-color: var(--accent); }
  }

  @media (max-width: 860px) {
    .shortcuts, .suite-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .client { grid-template-columns: 1fr; }
  }
  @media (max-width: 580px) {
    main { width: calc(100% - 28px); margin-top: 18px; }
    .shortcuts, .suite-grid, #form { grid-template-columns: 1fr; }
    .saved { flex-direction: column; align-items: stretch; }
    .bar { padding: 0 14px; }
    .bar-title { display: none; }
  }

  @media (prefers-reduced-motion: reduce) {
    .page-head, .shortcuts-section, details.manual-box {
      animation: reducedFade 160ms ease both;
    }
    @keyframes reducedFade {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    button:active, .face:active, .bar-back:active, .bar-tab:active { transform: none !important; }
    .toast { transform: translate(-50%, 0); transition: opacity 200ms ease; }
  }
  @media (prefers-reduced-transparency: reduce) {
    .bar {
      background: #fbfdff;
      backdrop-filter: none;
      -webkit-backdrop-filter: none;
      box-shadow: inset 0 -1px 0 rgba(23, 43, 70, 0.14);
    }
    .toast { background: #172b46; backdrop-filter: none; -webkit-backdrop-filter: none; }
  }
  @media (prefers-contrast: more) {
    :root {
      --ring: rgba(23, 43, 70, 0.28);
      --ring-strong: rgba(23, 43, 70, 0.42);
      --ink-secondary: #2c435e;
      --ink-tertiary: #425a75;
    }
  }
</style>`
  const barHtml = back
    ? `<header class="bar"><div class="bar-left"><a class="bar-back" href="${back}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8 10 12.5"/></svg><span>返回</span></a><span class="bar-title">${title}</span></div><nav class="bar-switch" aria-label="接入切换"><a class="bar-tab${models ? ' is-active' : ''}" href="${ROUTES.modelsPage}"${models ? ' aria-current="page"' : ''}>模型厂商</a><a class="bar-tab${!models ? ' is-active' : ''}" href="${ROUTES.mcpPage}"${!models ? ' aria-current="page"' : ''}>外部 MCP</a></nav></header>`
    : ''
  const mainHtml = `<main>
  <header class="page-head">
    <div class="eyebrow">${eyebrow}</div>
    <h1>${title}</h1>
    <p class="lead">${intro}</p>
  </header>
  ${activeBar}
  <section class="shortcuts-section">
    <p class="kicker">快捷接入</p>
    <div id="shortcuts" class="shortcuts">${shortcuts}</div>
  </section>
  <details class="manual-box">
    <summary>
      <span class="summary-left">
        <span>自己填写</span>
        <span class="summary-hint">${models ? '自定义 OpenAI 兼容端点' : '自定义 HTTP 或本机 stdio MCP'}</span>
      </span>
      <svg class="summary-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5"/></svg>
    </summary>
    <form id="form"></form>
  </details>
  <div id="list"></div>
</main>`
  const tailHtml = `<div id="toast" class="toast" role="status" aria-live="polite"></div>
<script>
var kind = ${JSON.stringify(kind)}
var CONN_ROUTES = ${JSON.stringify({
  models: ROUTES.models, modelsCatalog: ROUTES.modelsCatalog, modelsProbe: ROUTES.modelsProbe,
  mcp: ROUTES.mcp, mcpTools: ROUTES.mcpTools, mcpGoogleAuth: ROUTES.mcpGoogleAuth, mcpGoogleClient: ROUTES.mcpGoogleClient,
})}
var MODEL_SHORTCUTS = ${JSON.stringify(MODEL_SHORTCUTS)}
var GOOGLE_MCP = ${JSON.stringify(GOOGLE_MCP)}
var shortcutIds = {}
var savedState = { providers: [], activeId: '' }
MODEL_SHORTCUTS.forEach(function (item) { shortcutIds[item.id] = true })
GOOGLE_MCP.forEach(function (item) { shortcutIds[item.id] = true })
var toastTimer = null
function showToast(text, kind) {
  if (!text) return
  if (window.ChonkyFishUI && typeof window.ChonkyFishUI.toast === 'function') {
    window.ChonkyFishUI.toast(text, kind)
    return
  }
  var el = document.getElementById('toast')
  if (!el) return
  el.textContent = text
  el.classList.add('is-visible')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(function () { el.classList.remove('is-visible') }, 2400)
}
function escapeText(value) {
  return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
function pathFor(nextKind) { return nextKind === 'models' ? CONN_ROUTES.models : CONN_ROUTES.mcp }
function keyFor(nextKind) { return nextKind === 'models' ? 'providers' : 'servers' }
function note(id, text, tone) {
  var node = document.querySelector('[data-note="' + id + '"]')
  if (!node) return
  node.textContent = text || ''
  if (tone) node.setAttribute('data-tone', tone)
  else node.removeAttribute('data-tone')
}
function saveRows(nextKind, change, nextActiveId) {
  var path = pathFor(nextKind)
  var key = keyFor(nextKind)
  return fetch(path).then(function (response) { return response.json() }).then(function (body) {
    var rows = change((body[key] || []).slice())
    var payload = nextKind === 'models'
      ? Object.assign({ providers: rows }, nextActiveId !== undefined ? { activeId: nextActiveId } : {})
      : { servers: rows }
    return fetch(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
  }).then(function () { return load() })
}
function setModelOptions(providerId, list, currentModel) {
  var select = document.querySelector('[data-model-select="' + providerId + '"]')
  var customInput = document.querySelector('[data-model-custom="' + providerId + '"]')
  if (!select) return
  var merged = []
  var seen = {}
  function add(id) {
    var clean = String(id || '').trim()
    if (!clean || seen[clean]) return
    seen[clean] = true
    merged.push(clean)
  }
  var preset = MODEL_SHORTCUTS.find(function (item) { return item.id === providerId })
  if (currentModel) add(currentModel)
  ;(list || []).forEach(add)
  if (preset && Array.isArray(preset.models)) preset.models.forEach(add)
  if (preset && preset.model) add(preset.model)
  select.innerHTML = merged.map(function (m) {
    return '<option value="' + escapeText(m) + '">' + escapeText(m) + '</option>'
  }).join('') + '<option value="__custom__">自定义模型名…</option>'
  if (currentModel && seen[currentModel]) {
    select.value = currentModel
    if (customInput) customInput.hidden = true
  } else if (merged.length) {
    select.value = merged[0]
    if (customInput) customInput.hidden = true
  }
}
function readCardValues(providerId) {
  var preset = MODEL_SHORTCUTS.find(function (item) { return item.id === providerId }) || { id: providerId, name: providerId, baseUrl: '', model: '' }
  var urlInput = document.querySelector('[data-base-url="' + providerId + '"]')
  var select = document.querySelector('[data-model-select="' + providerId + '"]')
  var customInput = document.querySelector('[data-model-custom="' + providerId + '"]')
  var keyInput = document.querySelector('[data-key="' + providerId + '"]')
  var baseUrl = urlInput ? urlInput.value.trim() : preset.baseUrl
  var model = select && select.value === '__custom__'
    ? (customInput ? customInput.value.trim() : '')
    : (select ? select.value.trim() : preset.model)
  var apiKey = keyInput ? keyInput.value.trim() : ''
  return { preset: preset, baseUrl: baseUrl, model: model, apiKey: apiKey, keyInput: keyInput }
}
function field(name, label, type, value, extra) {
  return '<label' + (extra || '') + '>' + label + '<input name="' + name + '" type="' + (type || 'text') + '" value="' + escapeText(value) + '"></label>'
}
function syncTransportFields() {
  var select = document.querySelector('#form [name="transport"]')
  if (!select) return
  var isStdio = select.value === 'stdio'
  document.querySelectorAll('#form [data-for="http"]').forEach(function (el) { el.hidden = isStdio })
  document.querySelectorAll('#form [data-for="stdio"]').forEach(function (el) { el.hidden = !isStdio })
}
function paintForm() {
  var manual = kind === 'models'
    ? field('name', '名称', 'text', '') + field('baseUrl', 'API 根地址', 'url', 'https://api.openai.com/v1') + field('model', '模型名', 'text', '') + field('apiKey', 'API Key', 'password', '')
    : field('name', '名称', 'text', '') + '<label>传输方式<select name="transport"><option value="http">HTTP 远程服务</option><option value="stdio">本机命令 (stdio)</option></select></label>' + field('url', 'HTTP 地址', 'url', '', ' data-for="http"') + field('command', '命令', 'text', '', ' data-for="stdio"') + field('args', '参数（空格分开）', 'text', '', ' data-for="stdio"')
  document.getElementById('form').innerHTML = manual + '<div class="form-actions"><button type="submit" class="btn-primary">保存</button></div>'
  var select = document.querySelector('#form [name="transport"]')
  if (select) select.addEventListener('change', syncTransportFields)
  syncTransportFields()
}
function paintActiveBar(rows, activeId) {
  var label = document.getElementById('active-model-label')
  var sub = document.getElementById('active-model-sub')
  var select = document.getElementById('active-provider-select')
  if (!label || !select) return
  if (!rows.length) {
    label.textContent = '尚未配置模型'
    if (sub) sub.textContent = '配置并选中一个模型厂商后，桌面端「悄悄话」会直接使用该模型回复。'
    select.innerHTML = '<option value="">请先接入模型厂商</option>'
    select.disabled = true
    return
  }
  var active = rows.find(function (r) { return r.id === activeId }) || rows[0]
  label.textContent = active.name + ' · ' + active.model
  if (sub) sub.textContent = active.baseUrl + '（桌面端「悄悄话」当前默认使用）'
  select.innerHTML = rows.map(function (r) {
    return '<option value="' + escapeText(r.id) + '">' + escapeText(r.name + ' · ' + r.model) + '</option>'
  }).join('')
  select.value = active.id
  select.disabled = false
}
function paint(rows, signedIn, hasGoogleSecret, activeId) {
  var clientPill = document.getElementById('google-client-pill')
  if (clientPill) clientPill.hidden = !hasGoogleSecret
  if (kind === 'models') paintActiveBar(rows, activeId)
  rows.forEach(function (row) {
    var card = document.querySelector('[data-provider="' + row.id + '"]')
    if (card) {
      var isActive = row.id === activeId
      card.classList.add('is-connected')
      var pill = card.querySelector('[data-pill]')
      if (pill) pill.hidden = false
      var pillText = card.querySelector('[data-pill-text]')
      if (pillText) pillText.textContent = isActive ? '当前默认' : '已接入'
      var probe = card.querySelector('[data-try]')
      if (probe) probe.hidden = false
      var setActiveBtn = card.querySelector('[data-set-active]')
      if (setActiveBtn) setActiveBtn.hidden = isActive
      var saveBtn = card.querySelector('[data-model]')
      if (saveBtn) saveBtn.textContent = '保存配置'
      var urlInput = card.querySelector('[data-base-url]')
      if (urlInput && row.baseUrl) urlInput.value = row.baseUrl
      var urlBadge = card.querySelector('[data-url-badge]')
      if (urlBadge && row.baseUrl) { urlBadge.textContent = row.baseUrl; urlBadge.title = row.baseUrl }
      var modelBadge = card.querySelector('[data-model-badge]')
      if (modelBadge && row.model) modelBadge.textContent = row.model
      setModelOptions(row.id, row.models, row.model)
      var keyInput = card.querySelector('[data-key]')
      if (keyInput && row.hasApiKey) {
        keyInput.placeholder = row.apiKeyMask
          ? ('已保存密钥：' + row.apiKeyMask + '（留空保持不变）')
          : '已保存密钥（留空保持不变）'
      }
    }
  })
  ;(signedIn || []).forEach(function (id) {
    var service = document.querySelector('[data-service="' + id + '"]')
    if (!service) return
    service.classList.add('is-connected')
    var button = service.querySelector('[data-auth]')
    if (button) { button.textContent = '重连'; button.title = '重新连接授权' }
    var probe = service.querySelector('[data-try]')
    if (probe) probe.hidden = false
    var disconnect = service.querySelector('[data-disconnect]')
    if (disconnect) disconnect.hidden = false
  })
  document.getElementById('list').innerHTML = rows.filter(function (row) { return !shortcutIds[row.id] }).map(function (row) {
    var isActive = kind === 'models' && row.id === activeId
    var isDisconnected = kind === 'mcp' && row.enabled === false
    var sub = kind === 'models'
      ? (row.model || '') + (row.baseUrl ? ' · ' + row.baseUrl : '')
      : (row.transport === 'stdio' ? [row.command].concat(row.args || []).filter(Boolean).join(' ') : (row.url || ''))
    var badge = kind === 'models'
      ? (isActive ? ' <span class="pill"><span class="pill-dot" aria-hidden="true"></span>当前默认</span>' : '')
      : (isDisconnected
          ? ' <span class="pill is-muted"><span class="pill-dot" aria-hidden="true"></span>已断开</span>'
          : ' <span class="pill"><span class="pill-dot" aria-hidden="true"></span>已连接</span>')
    var setDefaultBtn = kind === 'models' && !isActive ? '<button type="button" class="btn-secondary btn-compact" data-set-active="' + escapeText(row.id) + '">设为默认</button>' : ''
    var toggleMcpBtn = kind === 'mcp'
      ? (isDisconnected
          ? '<button type="button" class="btn-secondary btn-compact" data-toggle-mcp="' + escapeText(row.id) + '" data-next-enabled="true">连接</button>'
          : '<button type="button" class="btn-ghost btn-compact" data-toggle-mcp="' + escapeText(row.id) + '" data-next-enabled="false">断开</button>')
      : ''
    var probeBtnHtml = isDisconnected ? '' : '<button type="button" class="btn-ghost btn-compact" data-try="' + escapeText(row.id) + '">' + (kind === 'models' ? '试一句' : '读取工具') + '</button>'
    return '<article class="saved' + (isDisconnected ? ' is-disconnected' : '') + '"><div class="saved-info"><strong>' + escapeText(row.name) + badge + '</strong>' + (sub ? '<small title="' + escapeText(sub) + '">' + escapeText(sub) + '</small>' : '') + '<p class="note" data-note="saved-' + escapeText(row.id) + '" role="status" aria-live="polite"></p></div><div class="actions">' + setDefaultBtn + probeBtnHtml + toggleMcpBtn + '<button type="button" class="btn-danger btn-compact" data-drop="' + escapeText(row.id) + '">删除</button></div></article>'
  }).join('')
}
function load() {
  document.querySelectorAll('.is-connected').forEach(function (node) { node.classList.remove('is-connected') })
  document.querySelectorAll('[data-pill]').forEach(function (node) { node.hidden = true })
  document.querySelectorAll('.provider [data-try], .provider [data-set-active], .service [data-try], .service [data-disconnect]').forEach(function (node) { node.hidden = true })
  document.querySelectorAll('.provider [data-model]').forEach(function (node) { node.textContent = '接入' })
  document.querySelectorAll('.service [data-auth]').forEach(function (node) { node.textContent = '连接'; node.removeAttribute('title') })
  return fetch(pathFor(kind)).then(function (response) { return response.json() }).then(function (body) {
    var google = body.google || {}
    var clientId = document.querySelector('#google-client [name="clientId"]')
    if (clientId && !clientId.value) clientId.value = google.clientId || ''
    if (kind === 'models') {
      savedState = { providers: body.providers || [], activeId: body.activeId || '' }
    }
    paint(kind === 'models' ? body.providers || [] : body.servers || [], google.signedIn || [], Boolean(google.clientId && google.hasSecret), body.activeId || '')
  })
}
var activeSelect = document.getElementById('active-provider-select')
if (activeSelect) activeSelect.addEventListener('change', function () {
  var nextId = activeSelect.value
  if (!nextId) return
  fetch(CONN_ROUTES.models, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ activeId: nextId }),
  }).then(function () { return load() }).then(function () { showToast('已切换默认对话模型') })
})
document.getElementById('shortcuts').addEventListener('change', function (event) {
  var select = event.target.closest('[data-model-select]')
  if (!select) return
  var id = select.getAttribute('data-model-select')
  var customInput = document.querySelector('[data-model-custom="' + id + '"]')
  if (!customInput) return
  var isCustom = select.value === '__custom__'
  customInput.hidden = !isCustom
  if (isCustom) customInput.focus()
})
document.getElementById('shortcuts').addEventListener('click', function (event) {
  var pick = event.target.closest('[data-pick]')
  if (pick) {
    var card = pick.closest('.provider')
    var selected = card.classList.toggle('is-selected')
    if (selected) {
      var input = card.querySelector('[data-key]')
      if (input) input.focus()
    }
    return
  }
  var toggleKeyBtn = event.target.closest('[data-toggle-key]')
  if (toggleKeyBtn) {
    var tid = toggleKeyBtn.getAttribute('data-toggle-key')
    var targetInput = document.querySelector('[data-key="' + tid + '"]')
    if (targetInput) {
      var show = targetInput.type === 'password'
      targetInput.type = show ? 'text' : 'password'
      toggleKeyBtn.textContent = show ? '隐藏' : '显示'
      toggleKeyBtn.setAttribute('aria-pressed', show ? 'true' : 'false')
    }
    return
  }
  var fetchModelsBtn = event.target.closest('[data-fetch-models]')
  if (fetchModelsBtn) {
    var fid = fetchModelsBtn.getAttribute('data-fetch-models')
    var vals = readCardValues(fid)
    fetchModelsBtn.disabled = true
    note(fid, '正在从 ' + vals.baseUrl + ' 拉取可用模型…')
    fetch(CONN_ROUTES.modelsCatalog, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: fid, baseUrl: vals.baseUrl, apiKey: vals.apiKey }),
    })
      .then(function (response) { return response.json() })
      .then(function (body) {
        if (!body.ok) throw new Error(body.error || '拉取模型失败')
        var list = Array.isArray(body.models) ? body.models : []
        if (!list.length) throw new Error('接口返回了空的模型列表')
        setModelOptions(fid, list, list.indexOf(vals.model) >= 0 ? vals.model : list[0])
        note(fid, '已拉取 ' + list.length + ' 个可用模型，请选择后保存', 'ok')
        showToast('已拉取 ' + list.length + ' 个模型')
      })
      .catch(function (error) { note(fid, error.message || '拉取模型失败', 'error') })
      .then(function () { fetchModelsBtn.disabled = false })
    return
  }
  var setActiveBtn = event.target.closest('[data-set-active]')
  if (setActiveBtn) {
    var aid = setActiveBtn.getAttribute('data-set-active')
    fetch(CONN_ROUTES.models, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ activeId: aid }),
    }).then(function () { return load() }).then(function () { showToast('已设为默认对话模型') })
    return
  }
  var disconnectButton = event.target.closest('[data-disconnect]')
  if (disconnectButton) {
    var discId = disconnectButton.getAttribute('data-disconnect')
    var svc = GOOGLE_MCP.find(function (item) { return item.id === discId })
    var svcName = svc ? svc.name : discId
    var ask = window.ChonkyFishUI && typeof window.ChonkyFishUI.dialog === 'function'
      ? window.ChonkyFishUI.dialog({
          title: '断开 ' + svcName,
          message: '断开后将清除本地授权并撤回访问令牌，鱼鱼将不再调用该服务，之后可随时重新连接。',
          okLabel: '断开',
          cancelLabel: '取消',
          destructive: true,
        })
      : Promise.resolve(window.confirm('确认断开 ' + svcName + '？断开后将清除本地授权。'))
    ask.then(function (confirmed) {
      if (!confirmed) return
      disconnectButton.disabled = true
      note('google', '正在断开 ' + svcName + '…')
      return fetch(CONN_ROUTES.mcpGoogleAuth, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: discId }),
      })
        .then(function (response) { return response.json() })
        .then(function (body) {
          if (!body.ok) throw new Error(body.error || '断开失败')
          note('google', '已断开 ' + svcName + ' 连接', 'ok')
          showToast('已断开 ' + svcName, 'ok')
          return load()
        })
        .catch(function (error) { note('google', error.message || '断开失败', 'error') })
        .then(function () { disconnectButton.disabled = false })
    })
    return
  }
  var authButton = event.target.closest('[data-auth]')
  if (authButton) {
    var authId = authButton.getAttribute('data-auth')
    authButton.disabled = true
    note('google', '正在打开 Google 授权页面…')
    fetch(CONN_ROUTES.mcpGoogleAuth, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: authId }) })
      .then(function (response) { return response.json() })
      .then(function (body) {
        if (!body.ok) throw new Error(body.error || '登录失败')
        note('google', '授权成功，服务已连接', 'ok')
        showToast('Google 服务已授权')
        return load()
      })
      .catch(function (error) { note('google', error.message || '登录失败', 'error') })
      .then(function () { authButton.disabled = false })
    return
  }
  var modelButton = event.target.closest('[data-model]')
  if (modelButton) {
    var modelId = modelButton.getAttribute('data-model')
    var values = readCardValues(modelId)
    var existing = (savedState.providers || []).find(function (row) { return row.id === modelId })
    if (!values.baseUrl) { note(modelId, '请填写 API 根地址', 'error'); return }
    if (!values.model) { note(modelId, '请选择或填写模型名称', 'error'); return }
    if (!values.apiKey && !(existing && existing.hasApiKey)) {
      note(modelId, '请先填写 API Key', 'error')
      if (values.keyInput) values.keyInput.focus()
      return
    }
    modelButton.disabled = true
    note(modelId, '正在保存配置…')
    saveRows('models', function (rows) {
      var next = { id: values.preset.id, name: values.preset.name, baseUrl: values.baseUrl, model: values.model }
      if (values.apiKey) next.apiKey = values.apiKey
      var index = rows.findIndex(function (row) { return row.id === values.preset.id })
      if (index >= 0) rows[index] = Object.assign({}, rows[index], next)
      else rows.push(next)
      return rows
    }, savedState.activeId || values.preset.id).then(function () {
      if (values.keyInput) values.keyInput.value = ''
      if (values.apiKey) {
        note(modelId, '已保存新密钥与配置（' + values.model + '），可点「试一句」验证连通性', 'ok')
      } else {
        var mask = existing && existing.apiKeyMask ? (' ' + existing.apiKeyMask) : ''
        note(modelId, '已保存地址与模型（沿用原密钥' + mask + '），如需更换密钥请先输入再保存', 'ok')
      }
      showToast(values.preset.name + ' 配置已保存')
    }).catch(function (error) {
      note(modelId, error.message || '保存失败', 'error')
    }).then(function () { modelButton.disabled = false })
    return
  }
  var probeButton = event.target.closest('[data-try]')
  if (probeButton) {
    var probeId = probeButton.getAttribute('data-try')
    var isProvider = Boolean(probeButton.closest('.provider'))
    var targetNote = isProvider ? probeId : 'google'
    runProbe(probeId, targetNote, probeButton, isProvider ? readCardValues(probeId) : null)
  }
})
document.getElementById('shortcuts').addEventListener('input', function (event) {
  var keyField = event.target.closest('[data-key]')
  if (!keyField) return
  var kid = keyField.getAttribute('data-key')
  var v = keyField.value.trim()
  if (!v) { note(kid, ''); return }
  var m = v.length <= 8 ? v.slice(0, 2) + '…' + v.slice(-2) : v.slice(0, 4) + '…' + v.slice(-4)
  note(kid, '已输入新密钥 ' + m + '（' + v.length + ' 位），保存或「试一句」时使用', 'ok')
})
var googleClient = document.getElementById('google-client')
if (googleClient) googleClient.addEventListener('submit', function (event) {
  event.preventDefault()
  var data = Object.fromEntries(new FormData(event.currentTarget).entries())
  var submitBtn = event.currentTarget.querySelector('button[type="submit"]')
  if (submitBtn) submitBtn.disabled = true
  fetch(CONN_ROUTES.mcpGoogleClient, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    .then(function (response) { return response.json() })
    .then(function (body) {
      if (!body.ok) throw new Error(body.error || '保存失败')
      note('google', 'OAuth 客户端已保存', 'ok')
      showToast('客户端已保存')
      return load()
    })
    .catch(function (error) { note('google', error.message || '保存失败', 'error') })
    .then(function () { if (submitBtn) submitBtn.disabled = false })
})
document.getElementById('form').addEventListener('submit', function (event) {
  event.preventDefault()
  var form = event.currentTarget
  var data = Object.fromEntries(new FormData(form).entries())
  saveRows(kind, function (rows) {
    var next = kind === 'models'
      ? { name: data.name, baseUrl: data.baseUrl, model: data.model, apiKey: data.apiKey }
      : { name: data.name, transport: data.transport, url: data.url, command: data.command, args: data.args ? data.args.split(/\\s+/).filter(Boolean) : [] }
    rows.push(next)
    return rows
  }).then(function () {
    form.reset()
    syncTransportFields()
    showToast('已保存')
  }).catch(function (error) { note(kind === 'models' ? 'openai' : 'google', error.message || '保存失败', 'error') })
})
document.getElementById('list').addEventListener('click', function (event) {
  var setActiveBtn = event.target.closest('[data-set-active]')
  if (setActiveBtn && setActiveBtn.closest('#list')) {
    var aid = setActiveBtn.getAttribute('data-set-active')
    fetch(CONN_ROUTES.models, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ activeId: aid }),
    }).then(function () { return load() }).then(function () { showToast('已设为默认对话模型') })
    return
  }
  var toggleMcpBtn = event.target.closest('[data-toggle-mcp]')
  if (toggleMcpBtn && toggleMcpBtn.closest('#list')) {
    var toggleId = toggleMcpBtn.getAttribute('data-toggle-mcp')
    var nextEnabled = toggleMcpBtn.getAttribute('data-next-enabled') === 'true'
    toggleMcpBtn.disabled = true
    saveRows('mcp', function (rows) {
      return rows.map(function (row) {
        if (row.id !== toggleId) return row
        var copy = Object.assign({}, row)
        if (nextEnabled) delete copy.enabled
        else copy.enabled = false
        return copy
      })
    }).then(function () {
      showToast(nextEnabled ? '已重新连接 MCP' : '已断开 MCP 连接', 'ok')
    }).catch(function (error) {
      note('saved-' + toggleId, error.message || '操作失败', 'error')
      toggleMcpBtn.disabled = false
    })
    return
  }
  var dropBtn = event.target.closest('[data-drop]')
  if (dropBtn && dropBtn.closest('#list')) {
    var drop = dropBtn.getAttribute('data-drop')
    saveRows(kind, function (rows) { return rows.filter(function (row) { return row.id !== drop }) })
      .then(function () { showToast('已删除') })
    return
  }
  var probeBtn = event.target.closest('[data-try]')
  if (!probeBtn || probeBtn.closest('.provider')) return
  var probe = probeBtn.getAttribute('data-try')
  runProbe(probe, 'saved-' + probe, probeBtn, null)
})
function runProbe(id, noteId, button, override) {
  if (button) button.disabled = true
  if (noteId) note(noteId, '正在连接…')
  var probePath = kind === 'models' ? CONN_ROUTES.modelsProbe : CONN_ROUTES.mcpTools
  var bodyPayload = { id: id }
  if (override && kind === 'models') {
    if (override.baseUrl) bodyPayload.baseUrl = override.baseUrl
    if (override.model) bodyPayload.model = override.model
    if (override.apiKey) bodyPayload.apiKey = override.apiKey
  }
  fetch(probePath, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bodyPayload) })
    .then(function (response) { return response.json() })
    .then(function (body) {
      if (!body.ok) throw new Error(body.error || '连接失败')
      var text = kind === 'models' ? ('连通成功（' + (body.model || '') + '）：' + body.text) : ('工具：' + (body.tools.map(function (tool) { return tool.name }).join('、') || '无可用工具'))
      if (noteId) note(noteId, text, 'ok')
    })
    .catch(function (error) { if (noteId) note(noteId, error.message || '连接失败', 'error') })
    .then(function () { if (button) button.disabled = false })
}
paintForm()
load()
</script>`
  return { kind, title, headStyle, barHtml, mainHtml, tailHtml }
}

export function connectionPage({ kind, back = '' }) {
  const { title, headStyle, barHtml, mainHtml, tailHtml } = connectionPageParts({ kind, back })
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${title}</title>
${headStyle}
</head>
<body>
${barHtml}
${mainHtml}
${tailHtml}
</body>
</html>`
}
