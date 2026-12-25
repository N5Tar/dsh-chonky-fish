# BOT 配置与宠物会话交接架构设计

**状态：** IN REVIEW
**目标：** 将 BOT 定义为可复用的轻量执行配置，让工作台会话继续作为任务协调者，并为大肥鱼宠物提供查找/创建工作会话和转交用户信息的窄接口。
**范围：** macOS / Windows 桌面 Companion 与共享工作台；不涵盖 DSH 插件里的 `chonkyfish` preset。
**非目标：** 不引入任务 DAG、独立多智能体控制台、BOT 市场、自动发布/提交策略、跨项目文件访问，也不把宠物改造成项目任务执行器。
**决策：** BOT 是附加到一次子任务委派的配置增量，不是独立 CLI、会话角色或运行时。工作台会话本身就是协调者，延续现有委派模型；子 agent 继承执行能力但不继承任何继续派生 agent 的能力。宠物只查找或创建合适的工作会话，并把用户信息作为普通消息交给该会话，不处理任务或直接派发子 agent。
**参考：** [跨 CLI 子智能体设计](../../desktop-work-cross-cli-agents-design-v1.md)、[桌面插件与工作设计](../../desktop-plugins-and-work-design-v1.md)、[工作台双端对等](../../workbench-feature-parity.md)、[AGENTS.md](../../../AGENTS.md)。

## 架构图

### 业务架构

```mermaid
flowchart TB
  Owner[主人]
  Pet[大肥鱼宠物<br/>会话发现 / 信息交接]
  Main[工作台主会话<br/>直接工作 / 可委派]
  Bot[BOT 配置<br/>目标 + 专长 + 指令增量]
  Session[工作台工作会话<br/>项目上下文 + CLI 历史]
  Worker[子 agent / 执行 CLI<br/>继承工作能力 / 不可继续派生]
  Owner -->|对话、授权| Pet
  Owner -->|直接操作| Main
  Pet -->|查找 / 创建 / 续接 / 转交信息| Session
  Main -->|直接执行或委派| Worker
  Bot -.可选附加到派发.-> Session
  Session -->|具体任务| Worker
  Worker -->|状态、产物、证据| Session
  Session -->|结果摘要| Pet
  Pet -->|汇报、追问、下一步| Owner
```

**说明：** 工作台 session 是任务协调者；无论主人直接打开还是宠物转交任务，都由 session 中的主 CLI 理解任务并按需委派。BOT 只给子任务补充可复用工作方式。宠物不是协调 agent，也没有子 agent 派发能力；它只负责把主人意图送到合适的 session。

### 系统交互

```mermaid
sequenceDiagram
  actor Owner as 主人
  participant Pet as Companion Runtime
  participant Facade as Work Session Handoff Facade
  participant Store as Work Store / Runner
  participant CLI as CLI Provider
  Owner->>Pet: 目标与工作请求
  Pet->>Facade: listSessions / createSession / handoff(requestId, target, message)
  Facade->>Store: 验证目标并查找、创建或续接工作会话
  Facade->>Store: 以普通主人消息转交任务信息
  Store-->>Facade: 会话已接受消息
  Facade-->>Pet: sessionId + 已接受状态
  Store->>CLI: 当前会话上下文 + 普通任务消息
  Note over Store,CLI: Session 主 CLI 是协调者，可按现有规则委派子 agent
  CLI-->>Store: 回复、进度、结果与验证证据
  Store-->>Owner: 工作台时间线呈现执行过程
  Pet-->>Owner: 返回工作会话入口
```

**说明：** 宠物只接触工作台 facade 返回的项目与会话标识，不直接访问工作库、执行器、项目文件或 CLI 进程。handoff 只负责通过正常 session 输入通道转交消息；其后由 session 按当前工作台行为处理，结果与证据留在工作台时间线。宠物不轮询任务、不停止子 agent，也不承诺在宠物聊天中代为总结任务结果。

### BOT 试用与留用

```mermaid
flowchart LR
  Task[真实任务或复盘] --> Draft[创建/修改候选 BOT]
  Draft --> Trial[在工作会话试用]
  Trial --> Evidence[收集结果、工具使用与验收证据]
  Evidence --> Judge{达到目标与质量线？}
  Judge -->|否| Refine[提出调整建议]
  Refine --> Draft
  Judge -->|是| Recommend[建议保留]
  Recommend --> Owner[主人确认保存]
  Owner -->|保存| Saved[可复用 BOT]
  Owner -->|拒绝| Discard[丢弃候选]
```

**说明：** BOT 创建、优化和试用是工作台 session 可委派的任务；宠物只把用户关于这些工作的请求交给 session。“推荐保留”不是自动发布。候选与保存状态复用同一份配置记录，不新增独立实验平台。试用任务是否可写入项目，仍服从工作台现有全权限与项目授权边界。

## 当前证据

- `$CHONKYFISH_AGENT` 由 [agent-bridge.js](../../../app/desktop/work/agent-bridge.js) 挂到一个主 CLI 进程，当前支持 `models / spawn / send / read / stop`。`spawnOne` 建立子任务并将结果作为 agent 事件回传。
- 子任务已用 `subagent: true` 执行，并且 `cli.js` 不向其转发 `CHONKYFISH_AGENT` 环境变量；这是现有“不通过 FishAgent 递归派生”的边界。
- [turn-executor.js](../../../app/desktop/work/turn-executor.js) 当前对 `subagent` 跳过工作台 MCP、Cua、Browser、Wait、Issue 和 FishAgent 注入。因此，现状尚未满足“默认继承主会话工作工具和服务”。
- [agentRole](../../../app/desktop/work/algorithms/agent-routing.js) 当前保存任务分工、提供方、模型和思考强度；不保存 BOT 的目标或指令。BOT 配置不应挤进这张路由表。
- 工作台新会话从 UI 的 `workspace.action('newSession', ...)` 进入；当前没有给 Companion Runtime 调用的工作会话查询/创建/消息交接 facade。陪伴侧 [createFishRuntime](../../../app/desktop/fish-runtime.js) 管理自己的聊天与工具循环，不负责工作台 session。
- [工作台与宠物边界文档](../../desktop-plugins-and-work-design-v1.md) 当前规定陪伴与工作分域，宠物提醒只传状态，不携带工作内容。新增协调能力必须显式建立窄接口，不能复用提醒通道承载任务文本。

## 拟定边界契约

### 1. BOT 配置

BOT 由 `app/desktop/work/` 拥有和持久化，UI 放在共享工作台设置/管理界面。建议的最小记录：

```text
BotProfile {
  id, name, goal, instructions,
  state: candidate | saved,
  revision, createdAt, updatedAt
}
```

- `instructions` 只表达 BOT 的目标、判断习惯、输出要求和少量差异。工具、MCP、CLI 凭据和工具列表不得复制到 BOT 配置。
- `agentRole` 继续负责“哪类工作倾向选哪个 CLI / 模型”；BOT 负责“被委派后如何工作”。二者可在一次派发中同时使用，但互不拥有对方字段。
- Session 本身不强制绑定 BOT。派发调用可选 `botId`；无该字段就是普通工作。子任务续接必须沿用原 BOT revision；换 BOT 时创建新的子任务原生会话，避免同一 agent 上下文混合两套工作说明。
- 每次派发记录 BOT ID、revision、指令快照与内容摘要，供任务续接、历史解释和留用评估；不把提示词复制进可见聊天正文。编辑 BOT 递增 revision，已运行任务继续使用原快照。
- BOT 的“继承工作能力”是产品级默认规则，不是每个 BOT 可修改的开关。只有派生能力是明确的不可继承能力。
- 候选 BOT 和保存 BOT 共用表；保存或丢弃由用户显式操作。删除 BOT 不删除已有工作会话或任务记录；旧记录保留原 profile revision 摘要。

### 2. 指令组装与 CLI 适配

有效指令由运行时合成：

```text
当前 CLI / 项目正常指令上下文
+ 工作台通用执行说明
+ 可选 BOT 指令增量
+ 本次任务与必要交接材料
```

- “继承主 agent”指继承父调用当前可用的项目与工作台能力及其正常指令来源；不复制主会话全文、隐藏推理或无关历史。
- `agent.md` / `AGENTS.md` 是指令载体，不是工具授权。实际工具服务仍须由 runner 为子任务注入。
- 每种 CLI 经 provider adapter 注入有效指令；优先用 CLI 已有上下文/协议能力。需要文件的 CLI 使用工作台拥有的临时只读指令文件或原生支持的额外指令参数，禁止覆盖项目/用户已有的 `AGENTS.md`，禁止向项目根写生成文件。
- 若 provider 无法提供 BOT 指令注入或无法关闭嵌套委派，应报告该 provider 不支持 BOT worker 模式，不得静默声称已继承/禁用。
- Provider 自带的全局 MCP、插件、Hook 仍由其 CLI 正常读取。工作台注入的 MCP/Cua/Browser/Issue 等按当前主会话能力清单传入子任务，但委派能力从清单中剔除。

### 3. 能力继承与委派权限

能力清单由 `app/desktop/work/` 按当前调用生成，不能由模型 prompt 或 BOT 文本决定。

| 能力 | 人类工作台主会话 | Companion 宠物 | 工作台派生子 agent |
| --- | --- | --- | --- |
| CLI 项目执行、当前工作目录 | 可用 | 仅经 facade 派发 | 继承任务作用域 |
| 当前主会话已授权的工作台服务 | 可用 | 仅调用 facade | 默认继承可提供给 CLI 的服务 |
| 创建/续接工作会话与信息交接 | 可用 | 可用（窄 facade） | 不可用 |
| FishAgent 或 provider 原生子 agent 派生 | 可用 | 不可用 | 必须关闭 |
| 读取任意工作台数据库 / 调用任意原生命令 | 不新增 | 不可用 | 不新增 |

- 权限判定基于调用来源/执行层级，不信任 BOT prompt、CLI 返回值或项目文件中的指令。
- 子任务运行时允许正常使用继承的工作工具，但 spawn/send 等委派入口不可见且服务端仍拒绝调用。
- 仅删掉 `$CHONKYFISH_AGENT` 不足以证明“不可派生”。provider adapter 必须关闭已知原生派生工具/功能；若不能验证关闭，provider 不允许进入严格 worker 模式。
- 保留工作台原有 CLI 认证和权限语义。该设计不会创造 OS 沙箱，也不降低 CLI 原有全权限；UI 与说明不得暗示已隔离项目外访问。

### 4. Companion → Workbench session handoff facade

所有新接口归属 `app/desktop/work/`，经桌面宿主的本地 IPC 暴露给已启用并获准的 Companion 工具。禁止宠物 UI 直接调用工作台 UI DOM、共享原生私有 RPC 或写 SQLite。

建议最小操作：

```text
listProjects() -> 可派发项目的精简清单
listSessions({ projectId?, status? }) -> 可续接会话的精简清单
createSession({ target: { projectId } | { scratch: true } }) -> { sessionId }
handoff({ requestId, target: { projectId } | { sessionId } | { scratch: true }, message })
  -> { sessionId, accepted }
```

- `handoff` 必须提供明确的 `projectId`、`sessionId` 或 `{ scratch: true }` 目标；禁止猜会话、隐式新建项目或把工作投给 Companion 主聊天。对 session 目标只追加普通用户消息并走既有工作台发送路径。
- `listSessions` 仅返回用于选择会话的元数据（项目、标题、更新时间、活动/空闲状态）；不向宠物暴露任意 transcript、文件树、命令、私密凭据或工具输出。若多个候选无法判断，宠物询问主人，不自行猜测。
- 同一 `requestId` 幂等，重试返回已接受的同一 handoff，不重复写入/执行。所有目标与项目归属由工作台服务校验。
- 宠物只可调用会话发现、创建、续接与 handoff；不能直接运行 CLI、shell、文件、浏览器或子 agent 工具，也不能停止工作台子任务。任务后续过程和结果由 session 与工作台界面承载。
- Companion 工具仅在工作台插件与宠物工作台入口授权都启用时注册。关闭任一开关后，后续 handoff 拒绝；已发出的工作消息按既有工作台任务生命周期处理。
- CLI 不可用或 handoff 未被工作台接受时返回明确错误给宠物；不静默重试、不跨项目重新派发。

### 5. 管理界面

- 在工作台设置或其轻量 BOT 管理入口中管理配置；macOS 与 Windows 共用界面和同一服务接口。
- 列表只展示名称、目标、状态（候选/已保存）、最近更新时间；详情编辑目标和指令增量。
- “从当前任务创建候选”复用当前 session 的任务上下文作为输入，由模型生成草案；默认不把隐藏推理或全部历史持久化进 BOT。
- “试用”通过正常工作会话派发任务并显示可核对的运行证据。试用行为沿用现有项目写权限，不另称沙箱。
- 结果页给出是否满足 BOT 目标、证据链接和精炼/保留建议。主人执行保存、继续编辑或丢弃。
- 不展示 DAG、agent roster 操作面板或复杂的生命周期状态机；已有子智能体过程继续复用工作台时间线与 agent pane。

## 方案选项

| 方案 | 做法 | 代价 | 结论 |
| --- | --- | --- | --- |
| A. BOT 只是 prompt 模板 | 存 Markdown，派发时拼进 prompt | 简单；无法一致传递工具能力，CLI 注入容易漂移，不能满足验证继承 | 不采用 |
| B. BOT 配置 + 统一运行时能力清单 + provider adapter | BOT 只存指令增量；work runner 解析可继承能力；provider adapter 注入指令与工具 | 要改 runner 和每个 provider 的能力映射，但不引入第二套执行器 | **推荐** |
| C. 每个 BOT 是独立 CLI agent / 完整配置包 | 各 BOT 保存 CLI、MCP、文件、Hook、工具和生命周期配置 | 最强定制；重复配置多，权限与用户配置容易分叉，产品概念变重 | 不采用 |

推荐 B：将 BOT 做成轻量配置，将执行能力与委派权限放在 runner 的调用层级，而不是 BOT 的可编辑设置中。

## 兼容、失败与恢复

- 现有 `agentRole`、历史 agentThread/agentItem、普通 workbench session 和 UI 新建会话行为继续可用；BOT 不要求批量迁移历史会话。
- 新 schema 以 `core/contracts/spec.js` 定义版本和文件/限额常量，SQLite migration 只新增 BOT 配置与必要的任务关联元数据。不得把 profile 内容放进 `agentRole`。
- 新表缺失或迁移未完成时，禁用 BOT 管理和宠物 handoff，普通工作台继续工作。
- BOT 被删除/改版不改写正在运行任务使用的 revision。运行中任务继续使用已解析的指令快照；后续续接同一 worker 仍绑定原 revision，找不到原版本时拒绝继续并提示新建任务。
- handoff 接受后如 IPC 断开，宠物可用同一 `requestId` 重试以取得原接受回执，不重复追加用户消息。应用退出沿用工作台现有后台任务取消与恢复行为。
- provider 无法执行某项继承工具时，在有效能力清单中省略并向宠物/主会话报告；不得把未提供能力编进 BOT 指令。
- macOS 和 Windows 共用 facade、profile schema、runner capability policy、验证合同和 UI。原生目录只实现 IPC 适配。

## 验证合同

1. **配置与生命周期：** 新建候选、编辑、保存、丢弃、删除；锁定/坏字段拒绝；迁移前后普通工作台状态完整。
2. **指令合成：** 无 BOT 与有 BOT 两种任务均形成确定的有效指令；不覆盖项目/用户 `AGENTS.md`；CLI/provider 每种注入方式都有捕获或协议级断言。
3. **工具继承：** 与 parent capability manifest 对照，所有允许继承的工作服务在子 agent 中可发现且可用；项目授权/插件关闭后子 agent 同样被拒绝。
4. **禁止嵌套派生：** 子 agent 的 FishAgent 命令不可发现，直接 RPC 仍拒绝；provider 原生子 agent 工具被禁用，或 provider 被标记不支持 worker 模式。测试不能只检查环境变量已删除。
5. **普通工作兼容：** 未选 BOT 的工作台新建、续接、发送、停止与直接 CLI 子 agent 操作不变；用户直接工作的主 session 保持委派能力。
6. **宠物 facade：** 仅授权时可调；会话查找/创建/续接/handoff 闭环；错误项目、缺失目标、重复 requestId、CLI 不可用与 IPC 断开均有确定结果。
7. **宠物职责边界：** facade 不暴露文件/命令/CLI/子 agent 入口；宠物只转交用户信息并返回工作会话入口，不处理任务结果；工作台派生子 agent 不获得派生权限。
8. **双端对等：** schema、事件、显示文本、错误和开关状态跨 macOS/Windows 一致；平台插件授权只在薄桥中适配。

## 阶段划分

1. **BOT 与 worker capability 基础：** profile schema/store、候选与保存状态、指令合成、provider adapter、工具继承清单和不可派生验证。首先覆盖已有跨 CLI 子 agent 路径。
2. **工作台 BOT 操作：** 轻量管理界面、从任务形成候选、试用证据、保存/丢弃；普通 session 仍可不选 BOT。
3. **宠物工作台 facade：** 本地 IPC、会话发现/创建/续接和幂等 handoff；session 自己作为协调者并保留现有委派权，宠物不获得子 agent 能力。
4. **闭环优化：** 在主人给出反馈后生成 BOT 优化建议；验证后提示留用。除非主人启用明确自动化策略，不自动发布候选配置或自动扩大授权。

阶段 1 是第一个独立交付单元；阶段 3 不应绕过阶段 1 的权限与能力清单。

## Open Decisions

1. **原生 CLI 子 agent 禁用能力：** 各提供方是否有可验证的运行时开关，能够阻止子 agent 使用 provider 自身原生派生功能？这决定“子 agent 不继续派生”能否跨所有 CLI 做硬保证。推荐按 provider 逐个验证，不能证明就不开放严格 worker 模式。
2. **BOT 评价者与留用权：** 建议由 agent 评估任务证据并提出建议，主人显式保存/丢弃。若产品希望 agent 可自动保留候选，需要另定触发条件、回滚和审计规则。
3. **宠物会话 handoff 是否需要每次确认：** 当前建议主人显式启用 Companion 工作台入口后，宠物可按主人当前请求查找/创建会话并转交消息；是否要在消息发往工作会话前再加一次确认需确认。
4. **BOT 项目范围：** 建议 BOT 是本机全局配置，派发时受具体项目授权限制；候选与已保存配置不自动跨设备同步。

## 修订记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-23 | 初稿：定义轻量 BOT 配置、工具继承但不继承委派权、工作台 facade 与宠物协调边界。 |
| 2026-12-23 | 按主人澄清修订：工作台 session 本身是协调者；宠物只查找/创建/续接会话并 handoff，不直接管理或派发子 agent。 |

## Readiness Score

| Dimension | Max | Score | Evidence or deduction |
| --- | ---: | ---: | --- |
| Evidence and traceability | 15 | 13 | 关键现状指向源码；provider 原生 agent 禁用能力尚未逐项核验。 |
| Scope and decisions | 15 | 9 | 全链路范围与分阶段交付明确；BOT 范围、确认策略和评价/留用权待确认。 |
| Boundaries and contracts | 20 | 12 | BOT、runner、facade、权限所有者明确；provider capability adapter 与强制禁止派生能力待验证。 |
| Diagrams and explanations | 15 | 15 | 业务、系统交互、核心试用闭环与正文一致。 |
| Compatibility and recovery | 15 | 8 | 普通 session、迁移失败、断线与 provider 不可用均有策略；数据范围与状态存续仍待确认。 |
| Verification contracts | 15 | 8 | 成功、拒绝、失败、重试、关闭与双端检查均列出；provider 级禁止派生验证尚未完成。 |
| Governance and readability | 5 | 4 | 范围、非目标、阶段和开放决定清楚；若决策改变接口需修订。 |
| **Total** | **100** | **69** | **blocking gaps: Open Decisions 1–4 affect provider enforcement, handoff authorization, retention, or profile ownership; score capped at 69 and status remains IN REVIEW.** |
