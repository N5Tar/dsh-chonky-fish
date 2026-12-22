# ChonkyFish（大肥鱼）功能模块清单

本清单以代码仓当前实际实现为准，按「业务核心 / 共享能力 / DSH 插件 / 桌面端宿主」四层梳理全部功能模块、代码落点、工具/路由契约与自动化测试入口。配套回归执行流程见 [regression-testing-guide.md](regression-testing-guide.md)。

> 状态图例：`✅ 已就绪`（已接入且有自动化测试）｜`⚠️ 部分/只读受限`（见备注与平台差异）｜`🚧 仅 DSH 或桌面特定`

---

## 一、底层契约与共享基础设施

| 编号 | 模块 | 职责与核心能力 | 代码位置 | 自动化测试 |
| --- | --- | --- | --- | --- |
| `INF-01` | 资源规格（单一事实源） | 统一定义文件名、HTTP 路由、限额、版本、配置默认值与桌面路径/参数 | [core/contracts/spec.js](../core/contracts/spec.js)、[app/shared/resources/index.js](../app/shared/resources/index.js) | `npm run test:resources` |
| `INF-02` | 平台与路径抽象 | POSIX/Win32 路径语义、目录同步（fsync）、感知采集目标与系统 TTS 目标判定 | [app/shared/platform/index.js](../app/shared/platform/index.js) | `npm run test:platform` |
| `INF-03` | 存储与 SQLite 适配 | 日程、技能、感知、ABS、事件引擎、迁移、语音、任务、Hello 持久化（支持只读模式） | [app/shared/storage/](../app/shared/storage/) | 随各业务测试运行 |
| `INF-04` | 模型厂商管理与流式客户端 | OpenAI 兼容端点配置、`activeId` 默认模型切换、`apiKeyMask` 脱敏、`/models` 拉取、流式补全与工具调用循环 | [app/shared/models/store.js](../app/shared/models/store.js)、[openai-stream.js](../app/shared/models/openai-stream.js)、[agent-loop.js](../app/shared/models/agent-loop.js) | `npm run test:connections` |
| `INF-05` | 外部 MCP 与 Google OAuth | 自定义 HTTP / 本机 stdio MCP 服务管理、`listMcpTools` / `callMcpTool`、Google OAuth（PKCE + 离线刷新令牌） | [app/shared/mcp/store.js](../app/shared/mcp/store.js)、[client.js](../app/shared/mcp/client.js)、[google-oauth.js](../app/shared/mcp/google-oauth.js) | `npm run test:connections` |
| `INF-06` | 模型 / MCP 连接页面与 HTTP 接口 | 模型厂商页（`/chonkyfish/models/page`）、外部 MCP 页（`/chonkyfish/mcp/page`）与对应 REST/probe 接口 | [app/shared/connections/http.js](../app/shared/connections/http.js)、[presets.js](../app/shared/connections/presets.js)、[app/dsh/ui/connections-page.js](../app/dsh/ui/connections-page.js)、[app/desktop/pages/connections-page.js](../app/desktop/pages/connections-page.js) | `npm run test:connections` |

---

## 二、业务核心与双端模块对照

| 编号 | 模块 | 核心模块 (`core/modules/`) | DSH 插件实现 (`app/dsh/`) | 桌面版实现 (`app/desktop/`) | 暴露工具 / 关键路由 |
| --- | --- | --- | --- | --- | --- |
| `MOD-01` | 对话与人格（Chat / Persona） | [core/modules/persona/](../core/modules/persona/)（模块提示词、面板补充、个人档案目录） | `✅` DSH `chonkyfish` 预设会话 + 面板 UI（[build.mjs](../app/dsh/build.mjs)） | `✅` 持久会话运行时 + 工具循环 + SSE 推送 + Pi 兜底（[fish-runtime.js](../app/desktop/fish-runtime.js)、[chat-http.js](../app/desktop/chat-http.js)） | `/desktop/chat`、`/desktop/chat/send`、`/desktop/chat/stream`、`/desktop/chat/reset`、`/desktop/chat/stop`、`/chonkyfish/state` |
| `MOD-02` | 零花钱与状态（Wallet / State） | 面板状态契约（名字、贝壳余额、小卖部、账本、补充人格） | `✅` 侧栏零花钱 / 人格页 + `/chonkyfish/state` | `✅` 复用前端页面 + `/chonkyfish/state`（DSH 运行时只读 409） | `ROUTES.state`（`/chonkyfish/state`）、`/page?view=wallet`、`settings` |
| `MOD-03` | 内部日程（Schedule） | [core/modules/schedule/](../core/modules/schedule/)（`once`/`daily`/`weekly`、下次触发、退避） | `✅` `installSchedule` + 定时器投递（[adapters/schedule/](../app/dsh/adapters/schedule/)） | `✅` 复用 `installSchedule` 经 `runtime.deliver` 旁白投递 + 只读日程独立页（[pages.js](../app/desktop/modules/pages.js)） | 工具：`fish_schedule`<br>路由：`ROUTES.schedule`、`/desktop/schedule` |
| `MOD-04` | 日记（Diary） | [core/modules/diary/](../core/modules/diary/)（每日 Markdown 读写、字符上限） | `✅` `diary` 工具 + 只读路由（[host/index.js](../app/dsh/host/index.js)） | `✅` `diary` 工具 + 只读路由（与日程联动触发） | 工具：`diary`<br>路由：`ROUTES.diary`、`/page?view=diary` |
| `MOD-05` | 自主行为系统（ABS） | [core/modules/abs/](../core/modules/abs/)（内驱力、免疫曲线、节律、行为选择、活动库） | `✅` `installAbs` + ABS 实验台面板（[adapters/abs/](../app/dsh/adapters/abs/)） | `✅` 行动宿主（隐藏旁白 `deliver`、工具证据观测）+ 实验台独立页（[abs-host.js](../app/desktop/abs-host.js)、[abs-page.js](../app/desktop/abs-page.js)） | 路由：`ROUTES.abs`、`ROUTES.absActivities`、`/page?view=abs` |
| `MOD-06` | 主动搭话（Proactive） | [core/modules/proactive/](../core/modules/proactive/)（活跃会话登记、未读计数、revisit 规划） | `✅` `startProactive` + 未读清零（[adapters/proactive/delivery.js](../app/dsh/adapters/proactive/delivery.js)） | `✅` 桌面独立 `proactive.json` + 焦点上报 `panelFocused` + 路由（[modules/proactive.js](../app/desktop/modules/proactive.js)） | 路由：`ROUTES.session`、`ROUTES.proactive`、`ROUTES.proactiveUnreadClear` |
| `MOD-07` | 技能库（Skills） | [core/modules/skills/](../core/modules/skills/)（指南、经验、修订历史、导入导出） | `✅` `installSkills` + 技能面板（[adapters/skills/](../app/dsh/adapters/skills/)） | `✅` 复用 `installSkills` + 技能管理独立页（只读模式禁导入）（[modules/index.js](../app/desktop/modules/index.js)、[pages.js](../app/desktop/modules/pages.js)） | 工具：`fish_skill`、`fish_skill_learn`<br>路由：`ROUTES.skills`、`/desktop/skills` |
| `MOD-08` | 事件引擎（Event Engine） | [core/modules/event-engine/](../core/modules/event-engine/)（turn 采集、语义抽取、查询） | `✅` 监听 `session/event` + DSH `llm` 定时抽取（[adapters/event-engine/](../app/dsh/adapters/event-engine/)） | `✅` 桥接 `fish-runtime` 事件 + 当前激活模型定时抽取（[modules/events.js](../app/desktop/modules/events.js)） | 路由：`ROUTES.events`、`/page?view=sense` |
| `MOD-09` | 记忆系统（Memory） | [core/modules/memory/](../core/modules/memory/)（记忆规范 `SKILL.md`、目录结构） | `✅` `installMemory`（发布记忆技能 + 写活跃会话）（[adapters/memory/](../app/dsh/adapters/memory/)） | `✅` 对接 `runtime.on('message')` 写活跃会话并发布技能（[modules/memory.js](../app/desktop/modules/memory.js)） | 文件：`memory/sessions/`、`skills/memory` |
| `MOD-10` | 社交与通道（Social） | [core/modules/social/](../core/modules/social/)（收件箱、身份绑定、钉钉适配器、回投泵） | `✅` `installSocial`（主人主会话 + 访客隔离 `peer-session`）（[adapters/social/](../app/dsh/adapters/social/)） | `⚠️` 主会话工具 + 主人私聊投递/回投已接入；**访客/群聊子会话隔离暂不建子会话**（[modules/social-tools.js](../app/desktop/modules/social-tools.js)） | 工具：`social_send_owner_message`、`social_*`<br>路由：`ROUTES.social`、`/page?view=social` |
| `MOD-11` | 桌面活动感知（Perception） | [core/modules/perception/](../core/modules/perception/)（活动采集、汇总与过期清理） | `✅` `installPerception`（原生采集器 + 工具 + 路由）（[adapters/perception/](../app/dsh/adapters/perception/)） | `✅` 复用 `installPerception`（只读模式下不启采集）（[modules/index.js](../app/desktop/modules/index.js)） | 工具：`perception_get_owner_state`<br>路由：`ROUTES.perception` |
| `MOD-12` | 语音与实时通话（Voice） | [core/modules/voice/](../core/modules/voice/)、`app/shared/audio/`、`app/shared/voice/` | `✅` `registerVoiceRoutes` + 全双工通话与系统/阿里云 TTS（[adapters/voice/](../app/dsh/adapters/voice/)） | `⚠️` `/chonkyfish/voice/*` 与前端包已接入；macOS 无系统 TTS（仅支持阿里云 TTS）且缺 DSH `remote.speech` 全双工 ASR（[modules/voice.js](../app/desktop/modules/voice.js)、[voice-bundle.js](../app/desktop/voice-bundle.js)） | 路由：`ROUTES.voice*`、`/desktop/voice-bundle.js` |
| `MOD-13` | 数据迁移与配置（Migration & Config） | [core/modules/migration/](../core/modules/migration/)（`.fishpack` 打包、校验、导入导出） | `✅` `installMigration` + `/chonkyfish/config` + 设置面板 | `✅` 复用 `installMigration` + 回环防跨站 + `ROUTES.config` + 设置独立页（[modules/config.js](../app/desktop/modules/config.js)、[pages.js](../app/desktop/modules/pages.js)） | 路由：`ROUTES.config`、`ROUTES.migration*`、`/desktop/settings` |
| `MOD-14` | 首次引导（Hello Onboarding） | [core/modules/hello/](../core/modules/hello/)（引导步骤、草稿与提交） | `✅` 面板首次门控与状态路由（[adapters/hello/](../app/dsh/adapters/hello/)） | `✅` 对接桌面宿主与只读拦截路由（[modules/hello.js](../app/desktop/modules/hello.js)） | 路由：`ROUTES.hello` |
| `MOD-15` | 后台托管任务（Tasks） | [core/modules/tasks/](../core/modules/tasks/)（状态机、版本、SQLite） | `✅` `installManagedTasks`（子 Agent 执行）（[adapters/tasks/](../app/dsh/adapters/tasks/)） | `✅` 后台独立 `runToolLoop` + 工具执行，结束经 `runtime.deliver` 回投旁白（[modules/tasks.js](../app/desktop/modules/tasks.js)） | 工具：`fish_task_start`、`fish_task_list`、`fish_task_inspect`、`fish_task_cancel` |
| `MOD-16` | 内置执行与外部工具桥（Desktop Tools） | —（DSH 侧由 Harness 原生提供） | `✅` Harness 内置工具与 MCP 集成 | `✅` `bash`/`read`/`write`/`edit`/`read_image`/`web_search`/`web_fetch` + `mcp__*` 工具（[builtin-tools.js](../app/desktop/modules/builtin-tools.js)、[mcp-tools.js](../app/desktop/modules/mcp-tools.js)） | 工具：`bash`、`read`、`write`、`edit`、`read_image`、`web_search`、`web_fetch`、`mcp__*` |
| `MOD-17` | 形象立绘与 macOS 桌宠壳（Avatar & macOS Pet） | [core/modules/avatar/](../core/modules/avatar/)（播放状态机与姿态切换） | `✅` DSH 悬浮挂件（[dsh/ui/avatar/](../app/dsh/ui/avatar/)） | `✅` 透明置顶桌宠窗口、主菜单（支持 `⌘V`/`⌘C`/`⌘A`）、点击打开主页与多视图顶栏（[app/macos/Sources/Pet/](../app/macos/Sources/Pet/)、[nav.js](../app/desktop/nav.js)） | `npm run test:avatar`、`node app/macos/build.mjs` |

---

## 三、双宿主互斥机制（数据安全边界）

- **机制模块**：[app/desktop/host-lock.js](../app/desktop/host-lock.js)、[app/desktop/readonly-views.js](../app/desktop/readonly-views.js)
- **核心契约**：
  1. 当桌面端数据目录指向 `~/.dsh` 且检测到 DSH 宿主进程运行中（`detectDshProcess()`）时，桌面端自动切换为 **「共用 DSH · 只读观察」**（`hostMode.readOnly = true`）：不起后台循环/定时器、不注册写入工具、所有写接口返回 `409`（如 `STATE_HOSTED_BY_DSH`、`ABS_HOSTED_BY_DSH`、`CONFIG_HOSTED_BY_DSH` 等）。
  2. DSH 未运行时，桌面端进入 **「共用 DSH · 桌面托管」** 接管读写；桌面对话日志与 `proactive.json` 始终独立存放于 `~/.chonkyfish/desktop/`，不污染 DSH 会话。
