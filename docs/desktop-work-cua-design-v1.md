# 桌面端 · Cua（`cua-driver`）桌面操控插件设计 v1

**状态**　2026-12-18 · 方案设计（一期聚焦本机桌面操控 `cua-driver`，双端可选接入；二期预留 `cua-sandbox` / `lume` 隔离虚拟机沙箱）。\
**参考**　[桌面插件与工作台总设计](desktop-plugins-and-work-design-v1.md) · [议题插件设计 v1](desktop-work-issues-design-v1.md) · [trycua/cua](https://github.com/trycua/cua)

大肥鱼已有面向内嵌浏览器的「网页自动化」（`FishBrowser`），以及依赖本机 Codex 原生插件的 Computer Use 展示。但 agy、Cursor、Grok、DSH 与大肥鱼陪伴对话尚不具备统一的 macOS 原生桌面 App 操控能力。

本设计将 `trycua/cua` 的 **`cua-driver`** 以大肥鱼原生插件体系接入，让**工作台全执行器**和**宠物陪伴对话**都能在显式授权后，通过 macOS 无障碍树与后台投递（`delivery_mode: "background"`）安全操控本机原生应用，同时与工作台/陪伴的隔离边界、只读模式和插件启停规范保持一致。

---

## 1. 设计目标与边界

### 1.1 一期目标（`cua-driver` 本机桌面操控）

1. **全执行器统一桌面操控**：工作台内的 Codex、agy、Cursor、Grok、DSH（不接入 Claude Code）均可通过受控 MCP 桥接调用 `cua-driver`，无需逐个 CLI 手动改配置文件。
2. **陪伴与工作台双端独立开关**：共用一套本机 `cua-driver` 驱动探测与权限引导，但「工作台是否暴露给 CLI」和「陪伴对话是否注册给鱼鱼」由各自独立插件控制，互不隐式连带。
3. **不捆绑重运行时、不破坏 TCC 签名**：大肥鱼开发版使用 adhoc 签名，每次重编译签名都会变化。沿用 `cua-driver` 官方架构，由用户本机安装其签名守护应用 `CuaDriver.app` 承接 macOS 辅助功能与录屏权限，大肥鱼只负责探测、诊断、引导授权和受控桥接。
4. **后台优先、不抢占焦点与桌宠**：默认使用 `cua-driver` 的无障碍树 + 后台投递模式，操控目标 App 时不强抢物理光标，也不干扰浮在桌面的大肥鱼桌宠。
5. **可观测与可中断**：工作台步骤流复用现有 Computer Use 展示（显示目标 App 图标、窗口与动作摘要），随时可通过现有停止按钮中止本轮调用。

### 1.2 明确不在一期范围（留作二期）

- **隔离虚拟机沙箱（`cua-sandbox` + `lume`）**：不在一期捆绑或调度 Apple Silicon macOS/Linux VM，但后端注册表和路由契约预留 `backend: 'driver' | 'sandbox'` 扩展位，二期可无缝扩展到右侧栏「沙箱桌面」实时画面与接管。
- **自动下载安装脚本**：大肥鱼不在后台静默执行 `curl | sh`；未安装时只展示官方安装命令、状态检测与一键复制/终端打开指引。
- **DSH 浏览器插件端**：桌面原生能力仅面向 macOS 桌面端（`platforms: ['macos']`），DSH 插件端不加载。

---

## 2. 插件拆分与权限模型

沿用 `connections.mcp` + `work.mcp` + `companion.mcp-tools` 的三层分离架构，拆分为三个独立内置插件，**全部默认关闭（`defaultEnabled: false`）**，启用前必须经原生二次确认弹窗展示风险与权限：

| 插件 ID | 所属分组 | 依赖 (`requires`) | 权限声明 (`permissions`) | 职责 |
| --- | --- | --- | --- | --- |
| `connections.cua` | `connections` | 无 | `routes`, `cua.manage`, `process` | 探测本机 `cua-driver` 与 `CuaDriver.app`、执行只读健康检查（`cua-driver doctor`）、触发权限引导（`cua-driver permissions grant`）、读写本机配置 `cua.json`、提供统一设置面板 |
| `work.cua` | `work`（原生键 `workCua`） | `work.workspace`, `connections.cua` | `cua.use`, `process` | 为工作台各 CLI 会话注入受控 `cua-driver` stdio 桥接；与 Codex 原生 Computer Use 防冲突；步骤流识别与 App 图标投影 |
| `companion.cua-tools` | `companion` | `companion.chat`, `connections.cua` | `tools`, `cua.use`, `process`（`writeOnly: true`） | 将 `cua-driver` 工具以 `cua__*` 前缀注册给大肥鱼陪伴对话；复用受控会话并安全处理截图载荷 |

### 2.1 权限提示与安全边界

- **原生确认弹窗**（[PetMenu.m](../app/macos/Sources/Pet/PetMenu.m)）：启用任意含 `cua.use` / `cua.manage` 的插件时，显式说明：
  > 桌面操控通过本机 `CuaDriver.app` 读取窗口无障碍树与屏幕画面，并向本机应用发送点击、输入或快捷键。屏幕内容与界面结构可能发送给当前所选模型。请仅在可信场景启用，可随时在插件管理或设置页关闭。
- **只读共建模式（`hostMode.readOnly`）**：与运行中的 DSH 共用陪伴目录时，`companion.cua-tools` 不注册工具，`connections.cua` 拒绝写配置或发起授权命令；`work.cua` 不受陪伴只读模式影响。
- **跨站与入口保护**：`connections.cua` 的 HTTP 管理路由沿用 [desktop-services.js](../app/desktop/modules/desktop-services.js) 的 loopback + 同源校验，原生设置弹窗通过可信主文档桥转发，不暴露无保护公网接口。
- **数据隔离**：屏幕截图与无障碍树仅作为当轮工具输出返回给调用方模型，**不落盘**到工作库、陪伴记忆或日记；`cua.json` 只存用户偏好（启停状态、投递模式、禁用工具列表、Codex 防冲突策略、自定义二进制路径）。

---

## 3. 核心架构与模块落点

严格遵守 `AGENTS.md` 目录归属与「登记与算法分离（6.4）」原则：

```text
core/
  contracts/spec.js                          单一事实源：插件 schema、路由、文件名、限额、工具前缀
  modules/cua/                               业务无关宿主的纯规则
    registry.js                              登记：驱动能力、工具分类、默认参数、算法绑定
    algorithms/
      policy.js                              纯函数：工具过滤、Codex 冲突判定、多模态载荷裁剪
      projection.js                          纯函数：cua-driver 工具调用 → 统一桌面操作步骤投影

app/shared/
  cua/
    store.js                                 cua.json 原子读写与 schema 归一化
    driver.js                                本机 cua-driver 探测（PATH / 常见安装位）、doctor 解析、permissions grant 调用
    session.js                               复用型 stdio MCP 客户端（idle 超时自动回收、单活断线清理）

app/desktop/
  modules/
    cua-routes.js                            桌面端管理路由映射表
    cua-tools.js                             companion.cua-tools 插件装配（cua__* 注册、多模态裁剪）
  ui/
    cua-panel.js / cua-panel.css             统一设置面板（状态灯、安装/授权引导、投递模式、工具级开关）
  work/
    manifest.js                              登记 work.cua 插件
    cua.js                                   生成工作台 CLI 的 cua 桥接计划（复用 workMcpPlan 防冲突）
    cua-bridge.js                            受控 stdio 桥接进程（工具白/黑名单过滤、注入默认 delivery_mode）

app/macos/
  native-plugin-config.mjs                   绑定 workCua 原生工厂键与编译常量
  Sources/Pet/
    PetMenu.m                                补充 cua.use / cua.manage 权限确认文案
    WorkHostProcess.m / WorkWindow.m         传递 work.cua 激活状态与设置桥接
  work/
    settings.js                              在工作台设置弹窗挂入「桌面操控（Cua）」分栏
    algorithms/codex-computer.js             接入 core/modules/cua/algorithms/projection.js，统一显示 App 图标
```

### 3.1 登记与算法边界（6.4 落地）

- **登记**（`core/modules/cua/registry.js`）：声明支持的后端（一期 `cua-driver`，二期预留 `cua-sandbox`）、默认超时、截图载荷上限、危险/敏感工具默认分类（如 `kill_app` 可默认提示或允许按工具单独关闭）、绑定的投影与裁剪算法。
- **算法**（`core/modules/cua/algorithms/`）：
  - `policy.js`：只接收配置、原生 CLI 清单与工具列表，输出 `{ attach, reason, allowedTools }`（决定是否向某工作台会话注入 Cua、过滤哪些工具）。
  - `projection.js`：把 `cua-driver` 的工具名（`get_window_state`, `click`, `type_text`, `launch_app`, `hotkey`, `scroll` 等）与参数映射为工作台统一的 `{ kind: 'computer', title, summary, appId }`，供 [computer.js](../app/desktop/ui/work/computer.js) 解析原生 macOS App 图标。

---

## 4. 关键技术设计

### 4.1 本机驱动探测与权限诊断（`app/shared/cua/driver.js`）

`cua-driver` 在 macOS 上通过签名应用 `CuaDriver.app` 代理执行以保持 TCC 权限稳定。探测与诊断流程如下：

1. **可执行文件定位**：按顺序检查「用户在 `cua.json` 指定的绝对路径」→ `$PATH` → 常见用户目录（`~/.local/bin/cua-driver`、`~/.cua/bin/cua-driver`、`/opt/homebrew/bin/cua-driver`）。校验文件存在且可执行，禁止 shell 拼接执行（一律 `execFile` / `spawn` 参数数组）。
2. **健康检查（`cua-driver doctor`）**：点击「检测状态」或首次打开设置面板时触发，带超时（默认 8 秒），解析以下状态项展示给用户：
   - CLI 是否安装及版本号；
   - `CuaDriver.app` 守护进程是否就绪；
   - macOS **辅助功能（Accessibility）** 权限状态；
   - macOS **录屏（Screen Recording）** 权限状态。
3. **一键授权引导**：用户点击「打开权限授权」按钮（仅前台点击触发），调用 `cua-driver permissions grant` 唤醒 `CuaDriver.app` 并跳转系统设置；完成后用户点「重新检测」刷新状态。

### 4.2 工作台接入链路（`work.cua` + `cua-bridge.js`）

```mermaid
flowchart LR
  CLI["工作台 CLI (Codex / agy / Cursor / Grok / DSH)"] -->|MCP stdio| Bridge["cua-bridge.js (工具过滤 + 默认参数)"]
  Bridge -->|MCP stdio| Driver["cua-driver mcp"]
  Driver -->|IPC| Daemon["CuaDriver.app (持有 TCC 权限)"]
  Daemon -->|Accessibility / CGWindow| Target["本机 macOS 应用"]
```

- **注入方式**：在工作台启动/恢复 CLI 会话时（与 [mcp.js](../app/desktop/work/mcp.js) 的 `workMcpPlan` 并行），若 `work.cua` 已激活且用户开启了工作台作用域，则向会话追加一条名为 `chonkyfish_cua` 的 stdio MCP 声明，命令指向 `node cua-bridge.js <cuaConfigFile>`。
- **Codex 防冲突策略**（`policy.js`）：
  - 若当前会话提供方为 `codex`，且 `inventory('codex', ...)` 检测到用户已启用 Codex 原生 `computer-use` / `unified-computer-use` / `cua_repl`：
    - 默认策略 `auto`：**不重复注入** `chonkyfish_cua`，避免模型同时看到两套桌面控制工具造成混淆；
    - 用户也可在设置页切换为 `prefer_cua`（强制注入，供需要后台无焦点操控的场景使用）。
  - 对于 **agy / Cursor / Grok / DSH**，直接注入 `chonkyfish_cua`。
- **桥接层职责（`cua-bridge.js`）**：
  - 实时读取 `cua.json`，在 `tools/list` 和 `tools/call` 两阶段执行工作台作用域的开关与单工具禁用过滤（类似 [mcp-bridge.js](../app/desktop/work/mcp-bridge.js)）；
  - 当用户在设置中固定「后台投递优先」且调用参数未显式指定 `delivery_mode` 时，为支持的交互工具补齐默认 `delivery_mode: "background"`；
  - 工作台会话取消或父进程断开 stdin 时，立即向子进程发送退出信号并在超时后强杀，不留孤儿进程。

### 4.3 陪伴对话接入链路（`companion.cua-tools`）

陪伴对话（[agent-loop.js](../app/shared/models/agent-loop.js)）与工作台 CLI 有两个本质差异，设计上必须专门处理：

1. **复用型长连接会话（`app/shared/cua/session.js`）**：
   - 现有外部 MCP（[client.js](../app/shared/mcp/client.js)）每次工具调用都会新建并销毁一个 stdio 子进程；而桌面操作通常在单轮内连续执行 5–15 步（列窗口 → 读状态 → 点击 → 输入 → 校验）。
   - `companion.cua-tools` 维护一个按需拉起的 `cua-driver mcp` 持久会话，连续多步复用同一管道，空闲超过 `idleTimeoutMs`（如 60 秒）或关闭插件时自动回收；连接异常时自动重建一次。
2. **截图多模态载荷保护（避免撑爆上下文）**：
   - 现有 [mcp-tools.js](../app/desktop/modules/mcp-tools.js) 对 `image` 类型内容块会走 `JSON.stringify(block)`，若 `cua-driver` 返回 PNG base64 截图会直接把几十万字符塞进文本上下文。
   - `companion.cua-tools` 在 `formatCuaResult` 中显式处理 `block.type === 'image'`：
     - 优先在工具说明中引导模型默认传 `include_screenshot: false`，优先使用轻量无障碍树；
     - 当返回 `image` 块且字节数在限额内（由 `spec.js` 定义）时：若当前陪伴模型支持视觉输入，按多模态结构透传；否则剥离原始 base64，只保留 `[已捕获截图 WxH，当前模型不支持视觉输入，请使用无障碍树字段]` 提示。
   - 陪伴侧可单独禁用高风险工具（例如默认将 `kill_app` 设为可按需勾选关闭）。

### 4.4 用户界面设计

1. **统一设置面板**（`cua-panel.js`，同时挂载到工作台设置与陪伴设置弹窗，类似 [mcp-panel.js](../app/desktop/ui/mcp-panel.js)）：
   - **驱动状态卡**：展示 `cua-driver` 版本、守护进程、`辅助功能`、`录屏` 4 项实时状态点，配「重新检测」与「授权引导」按钮；未安装时显示官方安装命令与复制按钮。
   - **作用域与策略**：
     - 当前端（工作台 / 陪伴）独立启停开关；
     - 默认操控模式：「后台无感模式（不抢光标，推荐）」/「允许前台激活」；
     - Codex 冲突策略（仅工作台端显示）：「Codex 已有原生 Computer Use 时自动让位（默认）」/「始终使用 Cua」。
   - **工具列表与单工具开关**：拉取 `cua-driver` 实际暴露的工具列表，按「窗口感知 / 界面操作 / 应用生命周期」分组，支持逐项开关。
2. **工作台对话步骤卡片**：
   - 在 [codex-computer.js](../app/desktop/work/algorithms/codex-computer.js) 与 [computer.js](../app/desktop/ui/work/computer.js) 中识别 `chonkyfish_cua` / `cua-driver` 调用，展示目标应用图标（经原生 `workCodexAppIcon` 读取真实 macOS App Icon）与简洁动作说明（如 `Finder · 点击「下载」`、`Safari · 读取窗口状态`），不把大段无障碍树 JSON 摊在主消息流里。

---

## 5. 本机配置结构（`cua.json`）

存放于桌面数据目录（由 `core/contracts/spec.js` 的 `DESKTOP.files.cua` 统一定义），不含任何凭证、聊天记录或截图：

```json
{
  "schema": 1,
  "backend": "driver",
  "binaryPath": "",
  "deliveryMode": "background",
  "codexPolicy": "auto",
  "scopes": {
    "work": { "enabled": true, "disabledTools": [] },
    "pet": { "enabled": false, "disabledTools": ["kill_app"] }
  }
}
```

- 升级与停用行为：
  - 新增 `DESKTOP.plugins.preCuaSchema` 标记，旧用户升级后 `connections.cua` / `work.cua` / `companion.cua-tools` 保持**默认关闭**，不静默授予桌面操控权限。
  - 停用插件并重启后，全部路由、桥接与工具立即撤销，本机 `cua.json` 保留以便重新启用时恢复。

---

## 6. 实施阶段与验收清单

### 分步实施计划

1. **契约与纯算法**：更新 `core/contracts/spec.js`，落地 `core/modules/cua/registry.js`、`algorithms/policy.js`、`algorithms/projection.js` 与纯单测。
2. **共享驱动层**：落地 `app/shared/cua/store.js`、`driver.js`、`session.js`（使用 mock CLI 进程完成探测、doctor 解析、复用与空闲回收测试）。
3. **插件与双端桥接**：
   - 登记 `connections.cua`、`work.cua`、`companion.cua-tools` 及原生工厂绑定；
   - 实现 `app/desktop/work/cua.js`、`cua-bridge.js` 与 `app/desktop/modules/cua-tools.js`；
   - 扩展 `codex-computer.js` 支持 `cua-driver` 步骤投影。
4. **设置面板与原生文案**：落地 `cua-panel.js` / `cua-panel.css`，挂载至工作台与陪伴设置弹窗，补充 `PetMenu.m` 权限说明。
5. **自动化与真机验收**：
   - [ ] 插件默认关闭，启用前弹出完整风险与权限说明，停用重启后入口、桥接与工具完全消失；
   - [ ] 只启用 `work.cua` 时陪伴页不注册 `cua__*` 工具；只启用 `companion.cua-tools` 时工作台 CLI 不注入 `chonkyfish_cua`；
   - [ ] Codex 已开启原生 Computer Use 且策略为 `auto` 时不重复注入；agy / Cursor / Grok / DSH 正常获得 `chonkyfish_cua`；
   - [ ] `cua-bridge.js` 拦截已禁用工具，在取消轮次或父进程退出时无残留子进程；
   - [ ] 陪伴端遇到 `image` 内容块时不会以原始 base64 文本撑爆上下文，空闲超时后正确回收子进程；
   - [ ] 真实本机安装 `cua-driver` 并通过 `cua-driver permissions grant` 授权后，用 agy 与大肥鱼陪伴分别完成一次后台读窗口与点击操作验收。

### 二期演进预留（`cua-sandbox` + `lume`）

当一期稳定后，只需在 `core/modules/cua/registry.js` 注册第二个后端 `sandbox`（对接 `cua daemon mcp` / `lume serve --mcp`），在 `app/desktop/ui/work/inspector.jsx` 新增「沙箱桌面」右侧栏标签与人工接管控制，即可复用一期全部权限模型、插件边界、桥接协议与步骤投影。
