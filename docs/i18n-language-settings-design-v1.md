# 多语言设置（简体中文 / English）设计与实施计划 v1

状态：Phase 1 与 Phase 2 已实现并验证；Phase 3 按需规划。  
关联文档：[架构与依赖边界](architecture-refactoring-design-v1.md)、[桌面插件与工作台设计](desktop-plugins-and-work-design-v1.md)、[双端功能对等清单](workbench-feature-parity.md)。

---

## 1. 目标与已确认决策

1. **语言选项（三项）**
   - `system`：**跟随系统**（默认）——按当前 OS / WebView 系统语言自动解析为 `zh-CN` 或 `en`（`zh*` 归入 `zh-CN`，其余归入 `en`）。
   - `zh-CN`：**简体中文**。
   - `en`：**English**。
2. **生效范围（仅应用界面文案）**
   - 仅作用于应用自身 UI（桌面工作台、桌面宠物陪伴页面、原生菜单/托盘/弹窗/插件管理页、前端状态与提示文案）。
   - **不干预模型回复语言**：不向工作台 CLI 执行器注入语言指令，也不修改宠物人格或对话 prompt；Agent 与宠物继续自然跟随用户输入语言回复。
3. **架构原则**
   - 保持轻量、离线、零外部网络请求，满足工作台严格 CSP（`default-src 'none'`）。
   - 宠物陪伴与工作台仍**不共享对话上下文**，仅共享本机应用级语言偏好。
   - 不在 `core/` 放 UI 或平台代码；macOS 与 Windows 继续共用 `app/desktop/ui/work/` 并保持 `npm run test:parity` 通过。

---

## 2. 目录落位与模块设计

严格遵守 [AGENTS.md](../AGENTS.md) 与 §6.4（登记与算法分离）：

| 内容 | 落点 | 说明 |
| --- | --- | --- |
| 支持的语言枚举、默认值、偏好文件名、事件名 | `core/contracts/spec.js` | 单一事实源（`LOCALE` / `DESKTOP.files.localePreference`） |
| 语言解析、插值、日期/时长格式化纯算法 | `app/shared/i18n/algorithms/locale.js` | 纯函数，Node 与浏览器双端可复用，不依赖 DOM/OS |
| 词典与轻量运行时（`createI18n` / `t`） | `app/shared/i18n/index.js`、`app/shared/i18n/messages/{zh-CN,en}/*.js` | 按域拆分词典：`common`、`work`、`details`、`settings`、`companion`、`native`、`errors` |
| 词典完整性静态校验测试 | `app/shared/i18n/tests/run-i18n.mjs` | 校验 `zh-CN` / `en` key 集合 100% 对齐、占位符集合一致、无空值 |
| 桌面前端绑定（静态 DOM 刷写 + React Hook） | `app/desktop/ui/i18n.js` | 提供 `t()`、`useLocale()`、`applyI18n(root)`、`formatTime()` |
| macOS 原生读写与菜单重建 | `app/macos/Sources/Pet/` | 读写私有偏好文件、向各 WebView 注入初始语言并广播变更、刷新菜单栏/插件窗 |
| Windows 原生读写与托盘/WPF 刷新 | `app/windows/native/`、`app/windows/ui/` | 与 macOS 同结构偏好文件、WebView2 注入广播、刷新托盘与 WPF 对话框 |

### 2.1 语言解析算法（纯函数）

```js
// app/shared/i18n/algorithms/locale.js
export function resolveLocale(preference, systemLocale = 'zh-CN') {
  if (preference === 'zh-CN' || preference === 'en') return preference
  const raw = String(systemLocale || '').trim().toLowerCase()
  return raw.startsWith('zh') ? 'zh-CN' : 'en'
}
```

- 模板插值采用简单命名占位符 `{name}`（如 `清理所选（{count}）` / `Clean selected ({count})`），避免引入大型 ICU 运行时。
- 缺 key 回退顺序：当前语言词典 → `zh-CN` 词典 → key 本身，绝不抛异常。
- 复数/时间展示：数字与时间走原生 `Intl.NumberFormat(resolvedLocale)`、`Intl.DateTimeFormat(resolvedLocale, ...)`；英文单复数用轻量 `plural(count, one, other)` 辅助。

---

## 3. 偏好持久化与跨窗口同步

**不绑定到 `desktop.appearance` 插件**：外观插件允许被用户停用（`PanelAppearance.m` 会按插件启用状态关闭通道），而语言属于应用基础能力，停用外观插件时仍必须可用。

### 3.1 存储格式
在桌面私有数据目录落单个轻量 JSON 文件（文件名登记于 `core/contracts/spec.js`，如 `locale.json`）：

```json
{ "version": 1, "locale": "system" }
```

- 原子写盘（临时文件 + rename）；文件不存在或损坏时安全回退 `{ version: 1, locale: 'system' }`。
- macOS / Windows 原生入口在启动时同步读取，确保菜单栏/托盘与首个 WebView 首次渲染即显示正确语言（无中英闪烁）。

### 3.2 同步通道与热切换
1. **工作台与工作宿主**：
   - 新增工作台命令 `setLocale`（参数 `['locale']`，校验 `['system', 'zh-CN', 'en']`），同步登记于 `app/desktop/work/commands.js`、`app/desktop/work/store.js`、`app/macos/Sources/Pet/WorkWindow.m`（Windows `Workspace.cs` 与 `session.js` 自动从 `commands.js` 读取）。
   - `snapshot()` 返回 `locale`（用户选择）与 `resolvedLocale`（实际生效语言）。
   - 切换语言后：工作宿主写入 `locale.json`，推送新 `state` 快照；原生侧收到变更通知后刷新原生菜单并通知陪伴页 WebView。
2. **宠物陪伴端**：
   - 陪伴宿主提供读取/更新同一 `locale.json` 的本地接口（或复用原生偏好桥），切换后广播 `fish-locale-change`，陪伴页与工作台保持一致。
3. **前端无刷新更新策略**：
   - **静态 HTML**（如 `app/desktop/ui/work/body.html`）：为固定文案标注 `data-i18n`、`data-i18n-title`、`data-i18n-aria`、`data-i18n-placeholder`，监听语言变化调用 `applyI18n(document)` 一次刷写，同时同步 `document.documentElement.lang` 与 `document.title`。
   - **React 组件**（`details/panel.jsx`、`message.jsx`、`issues.jsx`、`usage.jsx`、`provider-panel.jsx`、`appearance/settings.jsx` 等）：通过 `useLocale()` 订阅 `fish-locale-change` 自动重渲染。
   - **Vanilla DOM 模块**（`client.js`、`sidebar.js`、`follow-ups.js`、`composer.js`、`settings.js`、`activity.js`、`agents.js` 等）：在 `fish-locale-change` 触发时清空局部渲染指纹缓存并调用现有 `render()`。
4. **设置入口**：
   - 工作台「设置 → 通用」（`body.html` `[data-panel=general]`）：新增「语言 / Language」分组（使「通用」面板始终可用，不再仅在 `noticeEnabled` 时显示）。
   - 陪伴端设置面板同步提供相同选择器。

---

## 4. 后端报错与状态文案双语化策略

直接把 `app/desktop/work/` 和 `core/modules/` 里的 100+ 处 `reject('中文...')` 一次性替换风险高，会大面积破坏现有单测断言。建议分两步：

1. **第一阶段（无破坏兼容）**：
   - 前端已有的枚举映射表（轮次状态 `statusLabel`、步骤标题与折叠文案、子智能体状态、工作树状态、上下文用量提示等）**全部迁入 `app/shared/i18n/`**。
   - 后端校验与业务报错：保留 `reject(message)` 默认中文文本不破坏现有后端单测；工作宿主/前端出口按 `resolvedLocale` 查 `messages/en/errors.js` 映射高频报错（未命中的冷门错误安全回退原文本）。
2. **第二阶段（逐步收敛）**：
   - 新代码统一走错误码/词典 key；高频报错在补充中英双语测试后逐步切换为结构化 `code + params`。

---

## 5. 分阶段实施路线图

### Phase 1：基础设施 + 桌面工作台（macOS & Windows 共用）
1. **核心与共享层**：
   - `core/contracts/spec.js` 新增语言规格常量。
   - 新建 `app/shared/i18n/`（`algorithms/locale.js`、`index.js`、`messages/zh-CN/`、`messages/en/`）及 `tests/run-i18n.mjs`（key/占位符对齐静态检查）。
2. **持久化与原生桥**：
   - `commands.js`、`store.js` 接入 `setLocale` 与 `locale.json` 读写。
   - `app/macos/Sources/Pet/WorkWindow.m` 校验 `setLocale` 并注入系统语言。
   - Windows `Workspace.cs` / `session.js` 自动同步 `commands.js` 并透传系统语言。
3. **工作台全量 UI 文案迁移**（`app/desktop/ui/work/**`）：
   - `body.html`、`client.js`、`sidebar.js`、`composer.js`、`follow-ups.js`、`branch-toolbar.js`、`model-picker.js`、`new-thread.js`、`settings.js`、`provider-panel.jsx`、`usage.jsx`、`issues.jsx`、`details/panel.jsx`、`details/dialogs.jsx`、`inspector.jsx`、`markdown/*.jsx`、`activity.js`、`agents.js`、`timeline-minimap.js`、`quick-decision.js`、`mcp-panel.js`、`cua-panel.js`、`appearance/settings.jsx`。
   - 设置弹窗「通用」加入「语言 / Language」三项选择器（跟随系统 / 简体中文 / English）。
4. **测试与验收**：
   - 新增 `npm run test:i18n`（词典完整性 + `resolveLocale` / 插值单测）。
   - 补充 WKWebView 切换回归（`app/macos/work/tests/` 验证英文切换后无中文残余、热更新不丢草稿、布局无溢出）。
   - 全量通过 `test:platform`、`test:parity`、`run-turns.mjs`、`run-work.mjs`、`run-work-page.mjs`、`run-work-window.mjs`。

### Phase 2：原生壳（macOS / Windows）+ 桌面宠物陪伴页面
1. **macOS 原生壳**（`app/macos/Sources/Pet/`）：菜单栏项、确认弹窗（删除会话/项目/工作树/退出确认）、插件管理窗口双语化；切换语言即时重建菜单。
2. **Windows 原生壳**（`app/windows/native/`）：托盘菜单、确认框、WPF 插件管理窗口双语化。
3. **宠物陪伴页面**（`app/desktop/pages/`、`app/desktop/home-page.js`、`abs-page.js` 等）：导航、主页、聊天、人格、日记、感知、社交、设置页双语化。

### Phase 3（按需）：DSH 插件与残余报错收尾
1. 后端低频错误提示全面补齐英文词典。
2. DSH 插件面板（`app/dsh/ui/`）接入同一 `app/shared/i18n/` 词典。

---

## 6. 关键风险与防护清单

| 风险 | 影响 | 防护措施 |
| --- | --- | --- |
| 既有单测大量断言中文文案 | 改成默认跟随系统后，英文环境 CI 可能大面积失败 | 所有测试夹具默认固定 `zh-CN`；单独编写 `en` 与 `system` 解析测试 |
| 英文文案普遍比中文长 30%–80% | 窄栏按钮、顶部工具栏、分段控件、详情卡片文字截断或换行错位 | Phase 1 必须在 WKWebView 3 种视口（`1140×780`、`1041×600`、`720×490`）下实测英文版布局 |
| 热切换遗漏静态 HTML 或缓存指纹 | 切换语言后出现“半中半英” | 静态模板统一 `data-i18n-*` 刷写；React 统一 `useLocale()`；DOM 模块指纹包含 `locale` |
| macOS / Windows 漂移 | 两端构建或命令白名单不一致 | 全部工作台文案和逻辑留在 `app/shared/i18n/` 与 `app/desktop/`，每次改动跑 `npm run test:parity` 与 `npm run test:platform` |
