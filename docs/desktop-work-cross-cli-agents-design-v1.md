# 桌面工作台跨 CLI 子智能体协同与记忆偏好路由设计（v1）

状态：已对抗审查并修正，可按阶段实施  
适用范围：macOS / Windows 桌面端工作台（共用 `app/desktop/`，双端对等）  
相关文档：[desktop-plugins-and-work-design-v1.md](desktop-plugins-and-work-design-v1.md)、[work-memories-design-v1.md](work-memories-design-v1.md)、[workbench-feature-parity.md](workbench-feature-parity.md)、[architecture-refactoring-design-v1.md](architecture-refactoring-design-v1.md)

---

## 1. 背景与目标

当前工作台会话只能拉起**当前所选 CLI 自身的内置子智能体**，无法在一次对话中跨 CLI 协同（例如 Codex 主力写代码、AGY 做 UI 设计与独立 Code Review）。同时，重型编排工具（如 [stablyai/orca](https://github.com/stablyai/orca)）的 Run / Task DAG / Supervisor 面板和独立子工作树心智偏重。

### 核心目标
1. **工具化跨 CLI 调用**：当前会话保持普通对话体验，按需通过统一宿主工具 `$CHONKYFISH_AGENT`（`guide / spawn / send / read / stop`）拉起任意其他已授权 CLI 的子智能体，复用现有 `background.js` 异步并行唤醒与 `#agentPane` 实时流式展示。
2. **内置多智能体编排 SKILL（`orchestration`）**：借鉴 Orca「精简触发 + 按需加载与版本对齐的编排指南」模式，内置 `app/desktop/work/skills/orchestration/SKILL.md`；既支持 Agent 经 `"$CHONKYFISH_AGENT" guide` 按需加载，也支持用户在输入框经 `$orchestration` 显式唤起，日常单轮对话保持极低上下文开销。
3. **记忆自学习路由闭环**：扩展现有两阶段工作台记忆（Stage 1 + Stage 2）提炼「模型使用偏好」，自动更新未锁定的「子智能体分工配置」；每轮动态注入 `<fish_agents>`（含本机项目级可用 CLI 与实时余量），解决「何时用哪个 CLI、哪个模型」的问题。
4. **极简与双端对等**：零多余状态机、零假沙箱约束、零双写冲突；全部核心落在 `app/desktop/`，macOS 与 Windows 共享协议、技能、命令白名单与 UI。

### 非目标（v1 不做）
- 不做独立的 Run / Task DAG / 编排看板 UI。
- 不做子智能体自动新建独立 `worktree`（跨 CLI 子智能体统一继承当前会话 `cwd`；需要目录隔离时直接使用工作台已有的多会话工作树）。
- 不允许跨 CLI 子智能体递归嵌套调用下级跨 CLI 子智能体（子进程不传工具环境变量，天然深度 = 1）。
- 不把主会话全文自动复制进子智能体（由主协调者在 `prompt` 中传递任务简报与必要文件路径）。

---

## 2. 总体闭环

```mermaid
flowchart LR
    Chat["主会话（任意 CLI）"] -->|"会话完成（附 turn 模型/强度事实）"| M1["记忆 Stage 1：提取证据"]
    M1 --> M2["记忆 Stage 2：整合 MEMORY.md + modelPreferences"]
    M2 -->|"同事务同步模型偏好"| Roles["SQLite: agentRole"]
    Roles --> Prompt["路由组装\ninspect(id, projectId) + runner.status(id).quota"]
    Usage["runner.status(id).quota"] --> Prompt
    Catalog["providerSettings.inspect(id, projectId)"] --> Prompt
    Prompt -->|"<fish_agents> 注入主轮次"| Chat
    Chat -->|"$CHONKYFISH_AGENT spawn/send/stop"| Bridge["agent-bridge.js（挂于 entry.agent）"]
    Bridge -->|"runner.run({ subagent: true }) 隔离执行"| Child["跨 CLI 子智能体"]
    Child -->|"节流合并后发标准 type:'agent' 事件"| UI["时间线 + #agentPane + 会话详情"]
    Child -->|"复用 background.js subagent 唤醒"| Chat
```

---

## 3. 记忆「模型使用偏好」与自动同步

### 3.1 扩展现有记忆流水线
直接复用 [phase1.js](../app/desktop/work/memories/phase1.js) 与 [phase2.js](../app/desktop/work/memories/phase2.js)，不新建后台任务系统：

1. **防自回灌（先堵住输入污染）**：
   - 在 [memories/algorithms/prompts.js](../app/desktop/work/memories/algorithms/prompts.js#L5) 将 `controls` 正则扩展为 `fish_(?:wait|visual|browser|memory|language|agents)`，确保 `<fish_agents>` 绝不进入 Stage 1 证据文本。

2. **Stage 1（单会话提炼）**：
   - SQLite v32 为 `turn` 补充 `selectedEffort TEXT`（由 `timeline.js` 在开轮时写入 `effort || null`）。
   - `phase1.js` 查询本会话已完成 `turn` 的去重 `(coalesce(instanceId, provider), selectedModel, selectedEffort)` 列表，以轻量字段附入 `stage1Prompt` 输入。
   - 提示词规则：仅记录用户明确的长期偏好或稳定使用习惯（如「UI 和 Review 用 AGY」「编码用 Codex」），忽略因报错/限流导致的临时切换，延续既有 `untrusted evidence` 防注入规则。

3. **Stage 2（全量整合）**：
   - `stage2Prompt` 传入当前精简的 `{ roles, providers }` 清单，确保模型复用既有角色 slug（如 `ui`、`review`）与真实注册提供方 ID。
   - `MEMORY.md` 保留客观证据归档用于追溯；**明确要求 `memory_summary.md` 不重复写入模型路由规则**，避免与 `<fish_agents>` 双重注入及手动修改后互相打架。
   - [parse.js](../app/desktop/work/memories/algorithms/parse.js) 扩展 `parseStage2`：允许可选字段 `modelPreferences`（仍严格拒绝其他未知键）；当 `noOp: true`（Markdown 文档无变化）时，依然允许携带可选 `modelPreferences` 数组以独立更新分工，避免被迫重写文档：
     ```json
     {
       "noOp": false,
       "memoryMd": "...",
       "memorySummaryMd": "...",
       "modelPreferences": [
         {
           "role": "ui",
           "title": "UI 与前端",
           "providerId": "agy",
           "model": "gemini-2.5-pro",
           "effort": "",
           "whenToUse": "界面设计、视觉布局、样式打磨与前端交互"
         }
       ]
     }
     ```
   - 严格区分 `undefined` 与数组语义：
     - `modelPreferences === undefined`（如旧格式模型未返回该键）：**跳过 `agentRole` 同步**，绝不误清空现有配置。
     - `Array.isArray(modelPreferences)` 表示所有角色的全量期望态。未出现在数组中的预置角色保留行并清空 `(providerId, model, effort)`，未出现在数组中的自定义角色删除。证据不足以更新分工时省略该字段。
     - [phase2.js](../app/desktop/work/memories/phase2.js) 在发布事务内同步 `agentRole`。最后一条有效证据被删除或禁用时，以空期望态重置分工。
     - 用户点击「重置全部记忆」时，[memories/index.js](../app/desktop/work/memories/index.js) 在清空提炼记录的同一事务内恢复分工的预置默认。

### 3.2 校验与自动合并（遵循架构 6.4，纯算法）
落位 `app/desktop/work/memories/algorithms/model-preferences.js` 与 `app/desktop/work/algorithms/agent-routing.js`，由 `store.js` 向 `createMemories` 注入只读的提供方/模型校验回调：

- **白名单与驱动约束校验**：
  - `role` 规范化为小写 ASCII slug（`^[a-z0-9][a-z0-9_-]{0,31}$`）。
  - `providerId` 必须是本机已注册提供方实例（支持按 driver 名回退匹配默认实例），无法解析则丢弃该条。
  - `model` 对照该提供方已发现/自定义模型列表校验，不匹配时置空（运行时回退默认模型）。
  - **`effort` 强约束**（对齐 [protocol/agy.js](../app/desktop/work/protocol/agy.js#L285-L287) 与 [store.js](../app/desktop/work/store.js#L331)）：只要 `driverOf(providerId) !== 'codex' || !model`，`effort` **强制归一化为 `''`**（仅 Codex 指定模型时允许非空思考强度）。
- **手动编辑与记忆同步**：用户保存分工后立即生效。后续 Stage 2 产出有证据支持的新期望态时可以覆盖保存的配置，并在总数 `< maxRoles` 时新增角色。
- **记忆重置与提供方删除联动**：
  - 记忆生成沿用现有 `generateMemories` 总开关。
  - [provider-settings.js](../app/desktop/work/provider-settings.js#L232-L236) 删除自定义提供方实例时，在同一事务中执行 `UPDATE agentRole SET providerId='',model='',effort='' WHERE providerId=?`，同时在 `active()` / `releaseInstance()` 感知并中止该实例上运行中的跨 CLI 子智能体。

---

## 4. 分工配置与 `<fish_agents>` 动态路由

### 4.1 预置角色（查询时自动补齐缺失的预置项或首次迁移写入）

| `id` | 默认名称 | 默认 `whenToUse` |
| --- | --- | --- |
| `coding` | 主力编码 | 复杂代码实现、重构、调试与测试修复 |
| `ui` | UI 与前端 | 界面设计、视觉布局、样式打磨与前端交互 |
| `review` | 独立审查 | 只读 Code Review、方案挑刺与边缘问题排查（优先选与当前主会话不同的可用 CLI） |
| `fast` | 快速检索 | 批量读文件、资料整理与信息摘要 |

### 4.2 `<fish_agents>` 轮次注入与三层门禁
1. **解耦「Bridge 挂载」与「`<fish_agents>` 注入」（保证 parked 进程环境恒定）**：
   - **`agentBridge` 挂载条件**（对齐 `waitBridge`）：仅看 `options.background && process.env.CHONKYFISH_WORK_AGENT && !options.subagent`，确保 `entry.environment` 在普通轮、`/` 命令与 `wake` 续跑之间恒定不变，绝不会因环境差异触发 `turn-executor.js:143` 关闭父进程。
   - **`<fish_agents>` 提示词生成条件**：仅当 `agentBridge` 已挂载且当前项目下至少存在 1 个可用提供方时生成 `agentInstructions`。
2. **项目级可用性与余量组装**（`buildAgentRoster`）：
   - 对每个提供方严格调用 `providerSettings.inspect(id, projectId)` 并校验 `enabled(providers[driverOf(id)])`，完整尊重实例启用开关与项目级 `providerOverride`。
   - 余量通过 `runner.status(id).quota` 读取（返回 `number[] | undefined`）：存在数组时取峰值 `Math.round(Math.max(...quota))` 标注为 `[used 83%]`；无余量数据（如 DSH 预充值或未开用量访问）时直接省略括号。
3. **跨平台命令语法与各协议注入点**：
   - 提示词经 [tool-socket.js](../app/desktop/work/tool-socket.js#L46-L50) 的 `shellInstructions()` 转换（Windows 自动转为 `& $env:CHONKYFISH_NODE $env:CHONKYFISH_AGENT`）。
   - Codex 经 [protocol/codex.js](../app/desktop/work/protocol/codex.js#L180-L192) 与 `fish_wait / fish_visual / fish_browser` 一致**无条件**写入 `context.fish_agents`（确保手动 `/compact` 走 `thread/compact/start` 后由 `thread/inject_items` 自动重注）；ACP 驱动（AGY / DSH / Grok / Cursor）经 [protocol/agy.js](../app/desktop/work/protocol/agy.js#L299-L307) 作为 `<fish_agents>` 前缀块拼接到 `prompt`，并在 `!text.trimStart().startsWith('/')` 时跳过 `/` 命令。
   - 示例（编排方法论收进内置 SKILL 按需加载，`<fish_agents>` 保持极简）：
     ```text
     <fish_agents>
     Delegate independent subtasks to other enabled CLIs via "$CHONKYFISH_AGENT" (guide, spawn, send, read, stop).
     Current host CLI: codex (gpt-5.4).
     Roles:
     - coding -> codex / gpt-5.4 (high) [used 44%]: 复杂代码实现、重构、调试与测试修复
     - ui -> agy / gemini-2.5-pro [used 83%]: 界面设计、视觉布局、样式打磨与前端交互
     - review -> agy / gemini-2.5-pro [used 83%]: 只读 Code Review、方案挑刺与边缘问题排查
     Available providers: codex (used 44%), agy (used 83%), dsh.
     Rule: Follow explicit user CLI/model requests; handle small local tasks directly; for parallel fan-out, staged workflows (code -> cross-CLI review -> fix), or multi-agent recovery, run "$CHONKYFISH_AGENT" guide once first.
     Spawn (inline JSON, --file <path>, or stdin; never use heredocs <<): "$CHONKYFISH_AGENT" spawn '{"role":"review","title":"AGY 独立审查","prompt":"只读审查当前改动，不要修改文件..."}'
     Finish this turn after spawning; ChonkyFish runs agents and resumes you with results. Do not poll.
     </fish_agents>
     ```

---

## 5. `$CHONKYFISH_AGENT` 工具桥接与子进程生命周期

### 5.1 宿主桥接与进程隔离（解决 `turn-executor.js` 关键接缝）
1. **父进程桥接生命周期对齐 `waitBridge`**（[turn-executor.js](../app/desktop/work/turn-executor.js#L29,L128-L131,L144,L152,L186-L187)）：
   - `agentBridge` 挂载在 parked 进程对象 `entry.agent` 上跨轮复用（不随每轮重建，保证 `CHONKYFISH_AGENT_SOCKET` 在 `wake` 续跑时与 `previous` 完全一致，不会触发 `environment !== previous` 导致唤醒失败）。
   - 每轮进入 `session` 时 `entry.agent.bind(options, transport.background)`，`finally` 中 `entry.agent.bind(null)`，仅在 `closeEntry(entry)` 时关闭 Socket。
2. **子 CLI 进程严格隔离（`subagent: true`）**：
   - `turn-executor.js` 增加内部选项 `subagent: true`：
     - 强制 `threadId: undefined`：不读、不写 `idle` 进程池，结束后必 `closeEntry`，绝不覆盖父线程的 parked 进程。
     - 跳过 `visual`、`browser`、`wait`、`issue`、`agent`、`browserTool`（Windows `withWindowsTools`）与 `withQuickDecisions`。
     - 固定 `canApprove: () => false`、`approve: undefined`、`ask: undefined`（若子 CLI 意外请求交互审批，立即中止并返回清晰失败摘要）。
3. **环境变量白名单防套娃**（[cli.js](../app/desktop/work/cli.js#L310-L315)）：
   - `cli.js` 采用严格白名单转发机制：将 `CHONKYFISH_AGENT`、`CHONKYFISH_AGENT_SOCKET` 加入 `spawnCli` 白名单供主协调者使用；子 CLI 调用不传入 `agent` 工具环境，天然无法获得这两个变量（深度硬锁定为 `1`）。

### 5.2 支持命令契约（支持位置参数 JSON、`--file <path>` 与 `stdin`）
当前命令：`guide`、`models`、`roles`、`spawn`、`send`、`read`、`stop`。
为避免 Windows `cmd.exe` 8KB 命令行上限、多行引号转义问题以及 heredoc（`<<`）在部分 shell 中挂死的风险，`FishAgent`（`app/desktop/work/tools/agent-cli.js`）支持三种输入方式：① 位置参数 JSON；② `--file <path>`（由 `agent-cli.js` 校验 `statSync().isFile()` 并按 `crossAgents.maxFrameBytes` 做有界读取后走 JSON 帧发给宿主，宿主绝不代读任意路径）；③ 省略参数或 `-` 时按 `maxFrameBytes` 做有界 `stdin` 读取：

1. **`guide`**：打印与当前应用版本严格匹配的内置多智能体编排指南（详见 §5.4）
   ```bash
   "$CHONKYFISH_AGENT" guide
   ```
   - 100% 在 `agent-cli.js` 本地离线响应（不连接 Socket，也不走 `agent-bridge.js` RPC）：打包时由 `build-work-agent.mjs` 通过 esbuild `define: { __AGENT_GUIDE__ }` 内嵌 `orchestration/SKILL.md`（未打包开发态回退 `readFileSync`），输出前自动套用 `shellInstructions()` 适配当前平台（Windows 自动转为 PowerShell 命令格式）。

2. **`models`**：查询当前项目可用 CLI 实例和模型 ID；可选按提供方 ID 过滤。
   ```bash
   "$CHONKYFISH_AGENT" models
   "$CHONKYFISH_AGENT" models '{"provider":"agy"}'
   ```

3. **`roles`**：读取或保存工作台设置中的「子智能体分工」。无参数默认为读取；仅支持 `read` 和 `save`，不提供删除或恢复默认操作。
   ```bash
   "$CHONKYFISH_AGENT" roles
   "$CHONKYFISH_AGENT" roles '{"action":"save","role":{"id":"review","title":"代码审查","providerId":"agy","model":"gemini-2.5-pro","effort":"","whenToUse":"独立审查代码改动"}}'
   ```
   - 只允许未取消的普通主轮次执行；wake、子智能体轮次、斜杠命令和已取消轮次均拒绝。命令只在用户要求查看或修改「设置 → 子智能体分工」时使用。
   - 保存必须提供 `id`、`title`、`providerId`、`model`、`effort`、`whenToUse` 六个字段。它直接调用与设置 UI 相同的 `store.js` `agentRoles(input)` 校验、归一化和 SQLite 写入实现；写入置于现有 store transaction 中，提交后复用状态 push。响应返回持久化后的实际角色列表，归一化后的模型与 effort 以响应为准。
   - 该设置供后续子智能体派发读取，不会改写已运行子智能体的模型或提示词。工作台打开设置时现有读取流程会显示最新值。

4. **`spawn`**：启动单个或批量并行启动多个跨 CLI 子智能体（立即返回，不阻塞）
   ```bash
   # 单个启动
   "$CHONKYFISH_AGENT" spawn '{"role":"review","title":"AGY 独立审查","prompt":"只读审查当前 git diff，不要修改文件，输出分级问题清单。"}'
   # 批量并行（单次命令同时拉起最多 4 个独立子任务，免去 shell 后台并发脚本模板）
   "$CHONKYFISH_AGENT" spawn --file /tmp/agents.json
   ```
   批量 JSON 格式：`{ "tasks": [ { "role": "ui", "title": "...", "prompt": "..." }, { "role": "review", "title": "...", "prompt": "..." } ] }`（要求 `1 <= tasks.length <= crossAgents.maxConcurrent`）。
   - 每条任务中 `role` 与 `provider` 至少提供一个；显式 `provider / model / effort` 优先覆盖角色绑定，并对非 Codex/无模型时强制将 `effort` 归一化为 `''`。
   - 批量模式按序逐条校验并扣减名额（单条参数错误不影响同批其他有效任务）：① 目标实例通过 `inspect(instanceId, projectId)` 与 `enabled(providers[driver])`；② 整条会话跨 `[group, ...retained]` 活跃的跨 CLI 子智能体数 `< crossAgents.maxConcurrent`（4）且当前轮 `group.items.size < background.maxTasks`。
   - 校验失败时返回 `{ "error": "...", "roles": [...], "providers": [...] }`，附带当前可用清单便于主协调者直接修正。
   - 统一继承父会话当前工作目录 `cwd`。
   - 返回：单条 `{ "agentId": "agt_...", "provider": "agy", "model": "gemini-2.5-pro", "status": "running" }`；批量 `{ "results": [ ... ] }`。

5. **`send`**：复用同一个跨 CLI 子智能体继续追问 / 复审
   ```bash
   "$CHONKYFISH_AGENT" send '{"agentId":"agt_...","prompt":"已按第 2 条修复，请复审最新 diff。"}'
   ```
   - 从 SQLite `visibleMessage m JOIN agentThread a ON m.id=a.messageId WHERE m.viewId=? AND a.childId=? AND a.instanceId<>'' ORDER BY m.seq DESC` 恢复最新 `instanceId`、最新非空 `model / title` 与最新非空 `nativeSessionId`（避免单次失败 `send` 的 `NULL` 遮蔽前序有效会话，也不依赖父进程内存，且兼容分叉会话）。
   - **分叉会话保护**：若命中的历史记录 `m.threadId !== 当前 threadId`（继承自父分叉），强制走受控 `handoff` 开启新子会话，严禁复用原分叉的 `nativeSessionId` 串改对方子会话。
   - 校验该 `agentId` 未在运行中（遍历 `[group, ...retained]` 检查当前轮及先前轮次残留后台组，与 [wait-bridge.js](../app/desktop/work/wait-bridge.js#L46) 对齐，同时拒绝已分离或已中止轮次的新 socket 请求）且 `inspect(instanceId, projectId)` 仍可用。
   - 每次 `spawn` / `send` 分配独立 `invocationId`（并对写入的 `agentItem.itemKey` 加 `invocationId` 前缀），防止同轮多次 `send` 覆写前序 `agentItem`。
   - 若目标 ACP CLI 不支持 `session/resume` 或 `session/load`（[agy.js](../app/desktop/work/protocol/agy.js#L93-L97)），自动从 `agentItem` 组装受控长度的 `handoff` 摘要在新会话中续跑。

6. **`read`**：补读指定跨 CLI 子智能体的完整历史输出（解决唤醒摘要 4096 截断）
   ```bash
   "$CHONKYFISH_AGENT" read '{"agentId":"agt_..."}'
   ```
   - 查询 `agentItem i JOIN agentThread a ON i.messageId=a.messageId JOIN visibleMessage m ON m.id=a.messageId WHERE m.viewId=? AND a.childId=? AND a.instanceId<>'' ORDER BY m.seq DESC, i.seq DESC`，从最新条目倒序累计至 `crossAgents.maxReadChars`（`16_000`）后再 `.reverse()` 返回（与 [agent-threads.js](../app/desktop/work/agent-threads.js#L62-L71) 一致，确保不会截掉最新回复且兼容分叉会话与多次 `send`）。
   - `status` 优先检查活跃 `[group, ...retained]` 中是否存在 `agent:<agentId>`（存在即为 `'running'`），否则取最新一条 `m.status`（`ORDER BY m.seq DESC LIMIT 1`），返回 `{ "agentId", "provider", "model", "status", "messages": [...], "truncated": boolean }`。

7. **`stop`**：取消运行中的指定子智能体
   ```bash
   "$CHONKYFISH_AGENT" stop '{"agentId":"agt_..."}'
   ```
   - 遍历 `[group, ...retained]` 查找目标 `agent:<agentId>` 并触发 `item.stop()`，支持停止先前轮次仍在后台运行的跨 CLI 子智能体。

### 5.3 复用 `background.js` 与 `agent-threads.js`（关键接缝修正）
1. **接入 `background.js` 唤醒队列**：
   - `agent-bridge.js` 向父轮次发送标准 `event = { type: 'agent', agentId, invocationId, instanceId, model, name, status, message, helper: true, awaited: true }`，直接复用 `background.js` 的 `kind: 'subagent'` 机制。
   - 首条 `running` 事件发出后，立即在 `group.items.get('agent:' + agentId)` 上绑定 `item.stop = () => childController.abort()`（**不依赖 `group.dispose`**，因为 `turn-executor.js:173-176` 会在轮次结束时覆写 `group.dispose`）。
   - **流式事件节流**：子 CLI 的 `delta` 在 `agent-bridge.js` 内按 `DESKTOP.work.pushDelayMs` 节流合并后再以稳定 `itemKey` 写入父 `onEvent`，防止高频 chunk 触发父轮次 `maxTurnEvents`（10,000）保护上限。
   - **结果预算、元信息透传与失败可见性**：
     - 在 [background.js](../app/desktop/work/background.js#L36-L49) `observe` 中记录跨 CLI 任务项的 `agentId`（`event.agentId`）、`provider`（`event.instanceId`）与 `model`（`event.model`），并由 [algorithms/background.js](../app/desktop/work/algorithms/background.js#L6-L14) 输出到永不被尾部截断的 JSON `summary` 行中（不拼接到 `output` 或 `message.text`，避免被 `tailChars` 4096 尾部截断或污染 `#agentPane` 正文）；当 `output` 发生截断时在 `summary` 行显式附加 `"truncated": true`，让主协调者确定性地按需调用 `read`。
     - 续跑正文预算直接对齐 `DESKTOP.work.background.tailChars`（4096 字符）；子 CLI 不设固定执行超时（通过 `stop`/取消/关闭控制生命周期），失败或因未处理审批中止时，由 `agent-bridge.js` 追加一条脱敏后的 `assistant` 错误说明，确保 `item.output` 与主协调者续跑上下文始终可见清晰原因。
2. **修复 `agent-threads.js` 与 `store.js` 的跨 CLI 写入、读取与投影**：
   - [agent-threads.js](../app/desktop/work/agent-threads.js#L30-L43)：`recordAgents` 在 `INSERT` `agentThread` 时写入 `instanceId` 与 `model`；在 `UPDATE` 时仅当 `event.model` 为非空字符串时更新 `model`，避免 `spawn` 缺省模型由子 CLI `session` 晚到补全后被后续 `delta` 的空串覆写。
   - [agent-threads.js](../app/desktop/work/agent-threads.js#L75-L138)：`find` 增选 `a.instanceId agentInstanceId, a.model agentModel`。当 `row.agentInstanceId` 非空时，使用独立跨 CLI 历史查询 `WHERE m.viewId=? AND a.childId=? AND a.instanceId<>'' AND m.seq<=(SELECT seq FROM message WHERE id=?) ORDER BY i.seq DESC LIMIT ?`，并在进入原生 `agy`/`codex` 回溯分支（line 112）前直接 `return local`。
   - [store.js](../app/desktop/work/store.js#L155-L167,L212)：`recent` SQL 补查 `a.instanceId agentInstanceId, a.model agentModel`，非空时投影到返回给前端的 `agent` 消息对象中。

### 5.4 内置多智能体编排 SKILL（`orchestration`）
参考 Orca `skills/orchestration/SKILL.md` 的核心思想——**把编排方法论从常驻系统提示词剥离为按需加载的、与二进制版本严格一致的 SKILL**，同时去除 Orca 偏重的 Run / Task DAG / SSH / 子工作树部分。

1. **单一事实源与双端发现**：
   - 源文件：`app/desktop/work/skills/orchestration/SKILL.md`（macOS 拷贝至 `Contents/Resources/skills/orchestration/SKILL.md`；Windows 随 [app/windows/build.mjs](../app/windows/build.mjs#L110-L121) 已自动打包进 `resources/app/desktop/work/skills/orchestration/SKILL.md`，不做重复拷贝，开发态/测试态与打包态路径完全一致；**绝不写入用户 `~/.agents/skills` 或 `~/.codex/skills`**）。
   - **入口 A（Agent 按需自加载）**：主协调者在需要多智能体编排时执行 `"$CHONKYFISH_AGENT" guide` 一次性读取完整指南（`agent-cli.js` 自动套用 `shellInstructions()` 适配当前 OS）。
   - **入口 B（用户显式唤起 `$orchestration`）**：当 `work.background` 启用时，macOS [WorkComposer.m](../app/macos/Sources/Pet/WorkComposer.m#L63)（经 `WorkWindow.m` 传入 `builtinSkills` 开关与 `WORK_BUILTIN_SKILLS` 宏）与 Windows [attachment-search.js](../app/desktop/work/attachment-search.js#L21-L42)（经 `session.js` 传入 `{ builtinSkills: enabled(workBackground) }`，直接扫描 `new URL('./skills', import.meta.url)`）在遍历完项目/用户技能目录后将内置技能作为兜底来源加入 `$` 补全（同名时优先用户自定义技能）。`SKILL.md` 顶部附 1 行 Windows PowerShell 命令与 `$env:TEMP` 写法说明，照顾用户直接经 `$orchestration` 让模型读文件的场景。

2. **`orchestration/SKILL.md` 核心章节设计**：
   - **触发边界**：明确何时主会话直接处理（单文件小改、简单读取）、何时单派（用户点名某 CLI / 命中单一专长）、何时并行编排（2~4 个独立模块、多视角审查、调研+设计并行）、何时阶段门控（编码 → 异构 Review → 修复 → 复审）。
   - **自包含任务简报（Task Spec）**：子智能体不共享父会话历史，简报必须写明：① 目标；② 精确文件/目录范围（**并行写代码时文件归属必须严格互斥，禁止两个子智能体编辑同一文件**）；③ 约束（只读审查/调研显式写明「不要修改文件」）；④ 期望交付格式与验收证据。
   - **并行派发与零轮询唤醒**：使用单次 `"$CHONKYFISH_AGENT" spawn` 传 `{ "tasks": [...] }` 并发拉起最多 4 个独立任务，随后**立即结束本轮**等待大肥鱼自动唤醒（哪怕用户说「做好告诉我」也应结束本轮，严禁 sleep/轮询）。
   - **唤醒后处理与失败纪律**：
     - 核对每条回执的 `agentId / provider / model / status / output`；若 `summary` 带 `"truncated": true`，立即用 `"$CHONKYFISH_AGENT" read '{"agentId":"..."}'` 补读完整内容。
     - 同一任务的追问、修 bug 或二轮复审一律用 `send` 复用原 `agentId`，避免重复 `spawn` 丢失上下文。
     - **严禁把失败/超时/阻塞的子任务汇报为完成**；按具体原因决定 `send` 纠正、切换其他可用 CLI 重试，或如实向用户报告阻塞。
     - 阶段门控：仅在前一阶段子任务验收通过后再发起下一阶段任务。
     - 最终汇总：按子任务报告结果、关键文件路径/证据与遗留风险，无缺口或矛盾时不重复重跑检查。
   - **跨平台 Shell 防坑规范**：严禁使用 heredoc（`<<`）或 here-string（`<<<`）；长简报或多行内容用文件工具写入临时 JSON 文件后通过 `--file <path>` 传入；派发失败或结果未知时不得盲目重发同一任务。

---

## 6. 数据规格、Schema（v33）与原生壳白名单

### 6.1 `core/contracts/spec.js`
- `DESKTOP.files` 新增：
  - `workAgent: 'FishAgent'`
  - `agentTempPrefix: 'fish-agent-'`
  - `agentSocket: 'a.sock'`
  - `workBuiltinSkills: 'skills'`
- `DESKTOP.work.schema`：`31 -> 32 -> 33`
- `DESKTOP.work.crossAgents`（复用 `background.tailChars` 与 `background.maxTasks`）：
  ```js
  crossAgents: Object.freeze({
    maxRoles: 8,
    maxConcurrent: 4,
    maxPromptChars: 32_000,
    maxReadChars: 16_000,
    maxFrameBytes: 512 * 1024,
    ipcTimeoutMs: 30_000,
  })
  ```

### 6.2 SQLite 迁移（[database.js](../app/desktop/work/database.js)）
v32 创建角色并补齐子智能体和回合字段。v33 通过 `PRAGMA table_info` 检查并移除旧 `locked` 列，保留已有角色及模型配置。当前角色表如下：
```sql
CREATE TABLE IF NOT EXISTS agentRole(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  providerId TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  effort TEXT NOT NULL DEFAULT '',
  whenToUse TEXT NOT NULL DEFAULT '',
  updatedAt TEXT NOT NULL
) STRICT;

-- 以下列均经 PRAGMA table_info 检查缺失后 ALTER TABLE ADD COLUMN
ALTER TABLE agentThread ADD COLUMN instanceId TEXT NOT NULL DEFAULT '';
ALTER TABLE agentThread ADD COLUMN model TEXT NOT NULL DEFAULT '';
ALTER TABLE turn ADD COLUMN selectedEffort TEXT;
```
> 说明：`provider` 沿用全仓约定由 `instanceId.split('.')[0]` 推导；原生子智能体 `agentThread.instanceId` 保持 `''`。

### 6.3 RPC 命令与双端原生白名单接线清单
新增统一配置命令 `agentRoles`（动作：`read` / `save` / `delete` / `reset`）：
- [app/desktop/work/commands.js](../app/desktop/work/commands.js)：注册 `['agentRoles', ['input']]`。
- [app/desktop/work/store.js](../app/desktop/work/store.js)：实现 `agentRoles` 分发、输入长度/格式校验与 `effort` 强约束。
- **macOS**：
  - [app/macos/Sources/Pet/WorkWindow.m](../app/macos/Sources/Pet/WorkWindow.m)：在 `ValidWorkMessage` 放行 `agentRoles` 并校验 `action` 与载荷类型，`read` 归入 `passive`，写动作走前台守卫；在调用 `WorkComposer` 时传入 `builtinSkills:[PetHostProcess.shared isPluginActive:@CHONKYFISH_PLUGIN_WORK_BACKGROUND]`。
  - [app/macos/Sources/Pet/WorkComposer.h/.m](../app/macos/Sources/Pet/WorkComposer.m)：接收 `builtinSkills` 开关，启用时在用户/项目目录之后扫描 `[NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@CHONKYFISH_WORK_BUILTIN_SKILLS]`（同名优先用户/项目目录）。
  - [app/macos/native-plugin-config.mjs](../app/macos/native-plugin-config.mjs) + [app/macos/Sources/Pet/WorkHostProcess.m](../app/macos/Sources/Pet/WorkHostProcess.m)：声明 `WORK_AGENT_TOOL` 与 `WORK_BUILTIN_SKILLS` 宏，仅在 `work.background` 启用时向工作宿主注入 `CHONKYFISH_WORK_AGENT`。
  - [app/macos/build.mjs](../app/macos/build.mjs)：打包 `FishAgent`（`app/desktop/work/tools/build-work-agent.mjs`）并拷贝 `app/desktop/work/skills/` 到 `Contents/Resources/skills/`。
- **Windows**：
  - [app/windows/native/Workspace.cs](../app/windows/native/Workspace.cs)：在请求分发中放行 `agentRoles`，`read` 免前台拦截，写动作纳入 `CanPrompt` 校验。
  - [app/windows/work/session.js](../app/windows/work/session.js) + [app/desktop/work/attachment-search.js](../app/desktop/work/attachment-search.js)：`session.js` 调用 `attachmentSuggestions` 时传入第 4 参 `{ builtinSkills: enabled(workBackground) }`，`attachment-search.js` 在遍历完项目/用户根目录后直接扫描 `new URL('./skills', import.meta.url)`（无需在 `app/windows/build.mjs` 重复拷贝 `skills/`，沿用 `app/desktop` 自动打包）。
  - [app/windows/work/host.js](../app/windows/work/host.js) + [app/windows/build.mjs](../app/windows/build.mjs)：同步打包 `FishAgent` 并注入 `CHONKYFISH_WORK_AGENT`。
- 更新 [docs/workbench-feature-parity.md](workbench-feature-parity.md) 与 [app/windows/tests/run-parity.mjs](../app/windows/tests/run-parity.mjs) 校验双端产物与清单一致。

---

## 7. 前端 UI 与双端对等

所有 UI 放在跨平台共享层 `app/desktop/ui/work/`，macOS 与 Windows 完全一致：

1. **设置 → 子智能体分工**：
   - 列表展示每个角色：名称、适用说明、目标提供方 + 模型 + 思考强度（仅 Codex 且选定模型时可编辑思考强度）。
   - 保存后的分工可由后续记忆偏好更新。
   - 支持新增、删除与恢复默认预置。
2. **时间线 & `#agentPane` & 会话详情**（修补 4 处现有假设）：
   - [agents.js](../app/desktop/ui/work/agents.js#L100)：当 `item.agentInstanceId` 非空（跨 CLI 子智能体）时，跳过对 `agy` 的 5 秒轮询（已有实时 `agentRevision` 推送）。
   - [agents.js](../app/desktop/ui/work/agents.js#L134-L165)：同轮并行存在多个不同提供方子智能体时，每张卡片/行使用各自的 `item.agentInstanceId || item.provider` 图标，不拿 `items[0].provider` 代表整组。
   - [agents.js](../app/desktop/ui/work/agents.js#L111,L205)：`#agentPane` 头部与渲染签名补入 `agentInstanceId` 与 `agentModel`。
   - [details/panel.jsx](../app/desktop/ui/work/details/panel.jsx#L104)：子智能体列表行在存在 `agentInstanceId` 时展示对应提供方 Logo 与 `agentModel`。

---

## 8. 必要安全护栏

1. **项目级授权硬门禁**：`<fish_agents>` 列表与 `spawn / send` 均校验 `inspect(instanceId, projectId)` + `enabled(providers[driver])`，同时受 `work.background` 插件门禁控制。
2. **防套娃**：子 CLI 进程运行于 `subagent: true` 模式，不注入 `CHONKYFISH_AGENT*` 与交互工具，绝不读写父进程 `idle` 池。
3. **防注入篡改**：`memories/algorithms/prompts.js` 剥离 `<fish_agents>`，Stage 2 输出经本机注册表白名单校验。
4. **敏感信息脱敏**：记忆输入/输出与子智能体失败/完成摘要统一经 `redactSecrets` 处理。

---

## 9. 分阶段实施与验证

### 阶段 1：记忆模型偏好 + 分工配置与自动同步
- `core/contracts/spec.js` 新增常量、`database.js` v32 幂等迁移（`agentRole`、`agentThread.instanceId/model`、`turn.selectedEffort`）。
- 纯算法：`app/desktop/work/memories/algorithms/model-preferences.js`、`app/desktop/work/algorithms/agent-routing.js`。
- 扩展 `memories/algorithms/prompts.js`（剥离 `<fish_agents>` + Stage 1/2 提示词）、`parse.js`、`phase1.js`、`phase2.js`、`memories/index.js`、`provider-settings.js`（实例删除联动）。
- 接入 `agentRoles` RPC（`commands.js`、`store.js`、macOS `WorkWindow.m`、Windows `Workspace.cs`）与设置页「子智能体分工」UI + `zh-CN` / `en` i18n。
- **验证**：`run-memories.mjs`、`run-memory-pipeline.mjs`、新增 `run-agent-routing.mjs`、`test:i18n`、`test:platform`、`test:parity`。

### 阶段 2：`$CHONKYFISH_AGENT` 跨 CLI 桥接 + 内置编排 SKILL + `#agentPane` 展示
- 编写内置多智能体编排技能 `app/desktop/work/skills/orchestration/SKILL.md`，并在 macOS（`WorkComposer.m`）与 Windows（`attachment-search.js` + `session.js`）接入 `$orchestration` 补全（受 `work.background` 门禁，同名优先用户自定义技能）。
- 实现 `app/desktop/work/tools/agent-cli.js`（本地离线 `guide` + `shellInstructions()`、位置参数 JSON、`--file <path>` 与 `stdin` 有界读取）、`tools/build-work-agent.mjs`（esbuild 注入 `__AGENT_GUIDE__` 与 `maxFrameBytes`）与 `app/desktop/work/agent-bridge.js`（`spawn（含 tasks 批量并行）/ send（含分叉 handoff 保护）/ read（visibleMessage 倒序截取）/ stop`、`item.stop`、delta 节流、失败摘要兜底）。
- 扩展 `turn-executor.js`（`subagent: true` 隔离模式 + `entry.agent` 复用）、`cli.js`（工具白名单）、`protocol/codex.js` & `protocol/agy.js`（`<fish_agents>` 注入）、`runner.js`、`background.js` & `algorithms/background.js`（`summary` 透传 `agentId / provider / model / truncated`）、`agent-threads.js`、`store.js`。
- 更新 `app/desktop/ui/work/agents.js` 与 `details/panel.jsx`。
- macOS / Windows 同步打包 `FishAgent`（macOS 拷贝内置 `skills/`，Windows 复用 `app/desktop/work/skills/`）、注入 `CHONKYFISH_WORK_AGENT` 并更新 `docs/workbench-feature-parity.md` 与 `run-parity.mjs`。
- **验证**：新增 `run-cross-agents.mjs`（本地离线 `guide` 与 PowerShell 语法转换、单条/批量 `spawn` 并行异步唤醒与跨 `retained` 并发上限、`read` 分叉兼容与倒序截断、`continuation` `truncated: true` 标记、`--file` 与 `stdin` 有界读取、512KB 中文大帧、父进程 `idle` 不碰撞、`send` 跨轮恢复/分叉强制 `handoff`/ACP 交接回退、级联 `item.stop` 取消、防套娃环境隔离、项目级 `providerOverride` 拒绝、非 Codex `effort` 归一化、delta 节流、`$orchestration` 兜底发现与用户同名覆盖）；`test:desktop:work`、`test:parity`、`build:macos`。
