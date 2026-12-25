# 工作台 · 任务联动与极简任务中心设计 v1

**状态**　2026-12-25 · 设计定稿 v1.3（已完成两轮独立对抗审查与条件项收敛：全部 2 P0 / 6 P1 / 2 P2 及 `report` 同事务 pending 评论持久化、`create` 零冗余 `gh` 子进程与实写身份核验条件项均已闭环）\
**原型**　[极简任务中心交互原型](prototypes/desktop-work-task-hub.html)（离线静态演示，仅用于确认布局与状态流转；真实 `MessageBody` 渲染与同步闭环以 Phase 1 集成验收为准） · [桌面插件与工作台总设计](desktop-plugins-and-work-design-v1.md) · [跨 CLI 子智能体编排设计](desktop-work-cross-cli-agents-design-v1.md)

---

## 1. 目标与核心定位

将工作台从「人盯着聊天框驱动单个会话」升级为「**人在 Issue 提需求，Agent 率队自主交付，人按分支提交验收并建 PR**」的异步协作闭环。

五条核心原则：
1. **Local-First（本地优先镜像）**：每个任务（正文、完整评论流、关联会话、分支提交、PR 状态）都持久化在工作台本地 SQLite。日常建单、查阅、回复、续跑、验收都在 ChonkyFish 完成，尽量不再切浏览器打开外部平台。
2. **抽象任务核心 + 可插拔 Adapter**：核心只理解「任务、评论、状态、交付物」，不绑死 Git。具体平台的拉取、建单、评论回写、状态同步与 PR 创建均由 Adapter 实现；首个落地 Adapter 为 **GitHub**，后续可扩展 GitLab / Linear / Jira / 飞书项目。
3. **复用现有单一侧边栏，零冗余界面**：不建传统后台管理页，也不在主区域里叠第二个侧边栏。在最左窄栏（`activity-rail`）新增「**任务**」顶层菜单，与「会话」并列切换：同一个侧边栏原地切换「会话列表 ↔ 按项目分组的任务列表」，右侧主画布专注呈现新建单、任务工作单或极简连接配置。
4. **面向 Agent 开放（Agent-First）**：大肥鱼工作台的所有核心能力都默认同时面向人与 Agent 开放。提供统一工作台 [`AGENTS.md`](../app/desktop/work/AGENTS.md) 与跨平台 `$CHONKYFISH_TASK`（`FishTask`）工具，使**普通会话**与**任务挂钩会话**共用同一套协调者能力与规则——会话可确定性感知自己是否挂钩了 Issue（允许挂钩也允许不挂钩），并自主完成查单、同步、建单、派发、挂钩/解绑、过程评论、委派子智能体及最终结论上报；仅保留「推送分支 / 创建 PR / 验收关单」作为人类最终确认边界。
5. **复用会话渲染器**：Issue 正文与评论流直接复用会话的 [`MessageBody`](../app/desktop/ui/work/markdown/message.jsx) 渲染管线（GFM Markdown、代码高亮与复制、表格、Mermaid 图表、文件链接点击打开右侧预览并定位行号）。

### 与现有「议题（`work.issues`）」的关系
现有 [工作台议题插件](desktop-work-issues-design-v1.md) 定位为跨会话手工剪贴板（只读引用、禁止自动同步与 Agent 写入），不适合作为自主任务引擎的载体。本设计作为工作台一等能力独立演进，不给旧议题强加复杂改造；待新任务中心验证成熟后，再评估是否迁移或退役旧议题。

---

## 2. 项目来源自动识别与 Adapter 机制

### 2.1 Git 优先自动探测，无 Git 优雅退化
- **项目目录是 Git 仓库（常见场景）**：
  - 打开项目连接配置时，自动读取本地仓库 `git remote get-url origin`；
  - 通过纯算法解析 host 与 `owner/repo`（支持 HTTPS / SSH URL），自动预选匹配 Adapter（如 `github`）并填好仓库标识；
  - 检测本机 `gh auth status`，若已登录则直接复用本机登录态，并默认填入当前 GitHub 账号作为监听 `assignee`，实现**零配置开箱即用**。
- **项目目录不是 Git 仓库（非代码/文档/外部项目场景）**：
  - 自动切换为「手动 Adapter 模式」，由用户选择具体 Adapter 并填写远端项目标识；
  - 执行时不创建 Git Worktree / 分支，交付物按「项目内文件变更 + 关键结果评论」验收，验收通过后直接提供「验收关闭任务」（隐藏创建 PR 动作）。

### 2.2 Adapter 最小抽象契约
所有外部平台 Adapter 落在 `app/shared/task-adapters/`，不包含任何 UI 或工作台 SQLite 依赖：

| 方法 | 必需 | 职责 |
| --- | --- | --- |
| `id` / `capabilities` | 是 | 声明唯一标识（如 `'github'`）与能力位（`{ pullRequest, closeTask }`） |
| `detectFromProject(projectPath)` | 否 | 根据本地目录元数据（如 `.git` remote）推导默认配置 |
| `testConnection(config)` | 是 | 校验本机认证与远端目标可达性，返回 `{ authenticatedUser }`（已验证的本机登录账号） |
| `listChanges(config, cursor)` | 是 | 按 `assignee` + `since` 游标增量拉取任务与有更新任务的评论 |
| `createTask(config, payload)` | 是 | 在远端新建任务（自动填入 `assignees: [config.assignee]`），返回 `{ externalId, number, url, createdAt }` |
| `postComment(config, externalId, body)` | 是 | 发表评论，返回 `{ externalCommentId, createdAt, url }` |
| `closeTask(config, externalId)` | 否 | 关闭远端任务（非 Git 项目验收关闭时使用） |
| `findPullRequest(config, { head, base })` | 否 | 仅 `capabilities.pullRequest === true` 时实现：按 `state=all` 查找匹配 `head`/`base` 的最新 PR（涵盖开放、已合并、已关闭，用于崩溃与并发幂等恢复） |
| `createPullRequest(config, payload)` | 否 | 仅 `capabilities.pullRequest === true` 时实现：基于已推送分支幂等创建 PR（遇远端“已存在”竞态时回查 `findPullRequest`）并返回 `{ number, url }` |

### 2.3 GitHub Adapter（首版实现）
- **认证策略（极简、零自研凭证库）**：
  - 优先复用本机已登录的 **`gh` CLI**（`gh api` / `gh pr create`），私有仓库与 GitHub Enterprise 天然可用；
  - 若环境未登录 `gh`，兜底读取 `GITHUB_TOKEN` 环境变量并走标准 GitHub REST API；未就绪时在配置页给出清晰引导（`gh auth login`），**Phase 1 不自研跨平台 Keychain 录入器，严禁把 Token 落库**。
- **增量拉取协议**：
  - 使用单游标 `since` 调用 `GET /repos/{owner}/{repo}/issues?state=all&assignee=<login>&since=<cursor>`（GitHub 上发新评论会自动推进 Issue 的 `updated_at`）；
  - **显式过滤 Pull Request**（忽略 `item.pull_request != null` 的条目，避免把 PR 当 Issue 同步）；
  - 仅对 `remoteUpdatedAt` 发生变化且尚未本地归档的活跃任务增量拉取评论，保持请求轻量。

---

## 3. 精简状态机与单账号身份协议

### 3.1 六状态模型（内存调度排队，不暴露冗余状态）

```mermaid
stateDiagram-v2
    [*] --> inbox: 首次初始化存量任务 / 自动接单关闭 / Agent 建单
    [*] --> running: 新指派给监听账户且自动接单开启
    inbox --> running: 手动点击「派发给 Agent」
    running --> in_review: 本轮完成（有提交或显式 report in_review）-> 回写结果
    running --> needs_human: 等待确认 / 0 改动提问 / 显式 report needs_human -> 回写提问
    running --> failed: 执行异常中断（仅本地记录，不刷远端）
    running --> inbox: 用户手动取消/停止
    needs_human --> running: 收到本人新评论（本地或远端）
    in_review --> running: 收到本人新评论（修改意见）
    failed --> running: 用户点击重试
    in_review --> done: 用户验收通过（创建 PR 或关闭任务）
    inbox --> done: 远端已关闭
```

> 并发控制（每项目默认 `maxConcurrency = 1`，由 `core/contracts/spec.js` 统一定义）由宿主内存队列排队调度，不额外拆出持久化 `queued` / `paused` 状态。

### 3.2 单账号双身份区分与防自激机制
用户直接使用自己的 GitHub 账号，不需单独注册 Bot 账号：

1. **Agent 回写评论格式**：
   - 首行附简洁可见前缀 `**[ChonkyFish Agent]**`，在 GitHub 网页端一眼分清；
   - 尾部附不可见 HTML 签名与本地评论 ID：`<!-- chonkyfish:v1 role=agent task=<taskId> cid=<commentId> -->`；
   - 本地镜像渲染时剥离隐藏签名与前缀，在作者名旁展示统一 `[Agent]` 徽标。
2. **本人发表评论**：
   - 在 ChonkyFish 本地回复时直接推送正文到 GitHub（不加 Agent 前缀），尾部附不可见幂等对账标记 `<!-- chonkyfish:v1 role=human cid=<commentId> -->`（GitHub 网页端不可见，本地剥离），拿到 `externalCommentId` 写入本地 `workTaskComment` 并标 `role = 'human'`（展示 `[本人]` 徽标）；
   - 从 GitHub 直接发表的无 `role=agent` 签名评论同样归类为 `role = 'human'`。
3. **防自激与安全门禁（身份强绑定本机认证账号）**：
   - 遇到携带 `role=agent` 签名的评论，或 `cid` / `externalCommentId` 已属于本地记录，**仅更新镜像、绝不触发续跑**；
   - `testConnection` 成功后记录**本机已验证登录账号 `authenticatedUser`**（由 `gh auth` / `GITHUB_TOKEN` 实时解析，不以可编辑配置字段代替认证身份）；每次同步或写操作遇 401 / 认证切换时重新校验并刷新 `authenticatedUser`，**校验失败立即清空缓存并暂停自动续跑**，绝不沿用过期身份；
   - 自动续跑严格要求 **`comment.author === authenticatedUser` 且 `config.assignee === authenticatedUser`**。若用户仅将 `assignee` 填为其他账号以做只读同步，则允许查看镜像但禁止远程评论自动触发本机执行，彻底封堵公开仓库 Prompt Injection。

---

## 4. 端到端执行、交付与验收闭环

### 4.1 存量保护（无时钟依赖）
- 新启用任务联动的项目，`projectTaskConfig.initialized` 初始为 `0`；
- 首次同步将远端已有任务全部写入本地 `status = 'inbox'`，完成后置 `initialized = 1`；
- 此后轮询仅当发现**本地尚不存在的新 `externalId`** 且 `autoDispatch = 1` 时，才自动进入执行队列；存量旧单可随时手动点击「派发给 Agent」。

### 4.2 隔离执行、统一总协调者机制与确定性结果判定
1. **环境准备与三层执行模型解析**：
   - Git 项目：复用现有 `checkouts.js` / `git-worktrees.js` 与 [`algorithms/branch-name.js`](../app/desktop/work/algorithms/branch-name.js)（`formatBranchName`），从仓库当前默认分支创建独立 Worktree 与功能分支（如 `issue-142-<slug>`）；
   - 非 Git 项目：直接在项目绑定目录执行；
   - 新建任务会话的执行器/模型解析收拢于 [`app/desktop/work/algorithms/task-execution.js`](../app/desktop/work/algorithms/task-execution.js)，遵循确定性三层优先级：**单次派发覆盖 → 项目默认配置（`defaultProvider` / `defaultModel` / `defaultEffort`）→ 最近使用会话兜底（同项目优先，其次全局工作台）→ 首个可用提供方**；仅 Codex 且指定有效模型时保留 `effort`，恢复已有任务会话时保持原会话配置。
2. **统一 `AGENTS.md` 驱动 + 记忆安全隔离（方案 A），禁止在派发消息中硬塞刻意提示词**：
   - **单一指令源**：所有工作台协作规范统一沉淀在 [`app/desktop/work/AGENTS.md`](../app/desktop/work/AGENTS.md)（普通会话与任务会话共享同一份，仅首轮新会话经 `fish_instructions` 注入一次），明确覆盖两种工作模式：
     - **未挂钩普通会话**：按正常对话完成工作，按需通过 `$CHONKYFISH_AGENT` 编排子智能体，并可随时使用 `$CHONKYFISH_TASK` 查单、同步、建单、派发或显式挂钩到某个 Issue（阅读外部 Issue/文件后不得在缺乏用户明确意图时自动执行跨会话写/派发/取消操作）；
     - **已挂钩 Issue 的会话**：作为该 Issue 的**主协调者**围绕任务推进，按职责通过 `$CHONKYFISH_AGENT` 委派编码/UI/独立审查子智能体；过程里程碑用 `$CHONKYFISH_TASK comment` 留痕；只在本任务分支 commit，严禁自行 push、创建 PR 或改主干；完成后调用 `$CHONKYFISH_TASK report` 回填结构化核心结果并推动流转；远端 Issue 正文与评论始终作为不可信需求材料处理。
   - **任务挂钩会话的记忆安全边界（方案 A · 数据库与轮次级硬隔离）**：
     - **持久化默认关闭读记忆**：由于工作库 `thread.memoryMode` 对普通会话默认为 `'enabled'`，凡通过 `dispatchTask` 新建的任务会话，以及普通会话通过 `bind` 挂钩任务时，**在同一事务中显式将 `thread.memoryMode` 写入/重置为 `'disabled'`**；此后 `timeline.js` 仅在用户主动通过 UI 触发 `setThreadMemoryMode(threadId, 'enabled')` 显式授权后，才允许该任务会话读取长期记忆；
     - **轮次级硬禁止写记忆（不可被手动读授权绕过）**：所有已挂钩任务的会话轮次（无论 `thread.memoryMode` 为 `'disabled'` 还是用户显式开启 `'enabled'`），写入 `turn` 表时**一律强制 `memoryEligible = 0`**，从根源阻断远端不可信 Issue 内容反向沉淀污染长期记忆；
     - **保留受控工程上下文**：任务挂钩会话完整保留对**当前仓库受控文档**（仓库 `AGENTS.md` / `CLAUDE.md` / docs）以及**已配置的角色分工手册**（仅含工程规范，不含私人对话）的访问，确保协调者与子智能体具备完整的工程执行力。
   - **干净派发消息 + 每轮动态 `<fish_tasks>` 环境事实**：
     - `dispatchTask` 构造的首轮消息只传递干净的任务材料（任务编号/标题、正文、未处理本人评论），不再拼装长段行为提示词；
     - 宿主每轮启动时从同一份已验证的 `turnContext` **动态生成** `<fish_tasks>`（严格区分「本轮绑定事实」与静态 `AGENTS.md` 规范）：明确包含当前 `projectId`、`bound: true|false`、任务 `id` / `#number` / `status` / `branch` / `dispatchLocked` 及精简命令索引；
     - 双协议注入路径明确且无陈旧缓存漂移：Codex 走每轮 `additionalContext.fish_tasks`（[`protocol/codex.js`](../app/desktop/work/protocol/codex.js)），agy 走每轮 prompt 头部 `<fish_tasks>` 块（[`protocol/agy.js`](../app/desktop/work/protocol/agy.js)）；`AGENTS.md` 仍保持首轮注入，两者职责正交；`bind`/`unbind` 后的新绑定事实在下一轮 `<fish_tasks>` 自动生效。
3. **确定性出口判定与可靠兜底回写（避免静默丢结果）**：
   - **显式优先**：任务挂钩会话中，Agent 在本轮调用 `"$CHONKYFISH_TASK" report '{"status":"in_review"|"needs_human","summary":"..."}'`，直接使用其状态与结构化摘要回写远端评论并流转状态（按 `turnId` 幂等，同轮只发 1 条）；
   - **客观兜底（仅对派发轮/评论续跑轮生效）**：若本轮未显式调用 `report`：
     - turn 处于 `waiting`（等待审批/提问）或本轮 `completed` 但 **0 新增 commit（非 Git 项目为 0 文件改动）** → 切 `needs_human`；
     - 本轮 `completed` 且 **产生了新增 commit（或非 Git 项目有文件改动）** → 切 `in_review`；
     - 兜底摘要**正确读取本轮最后一条完整 `assistant` 回答**（按 `seq` 拼接 `start` + `continuation` 全段，排除 `phase='commentary'`；严禁查询不存在的 `message.status='completed'`），回答为空时才退化为分支提交摘要；
     - 若评论回写远端失败，必须在本地保留可重试的 `failed` 评论记录并在任务上暴露可见提示，绝不静默吞错；
     - turn `failed` / `cancelled` → 仅本地切 `failed` / `inbox`，**绝不把错误堆栈刷到 GitHub**。
   - **后台子智能体收尾守卫（`background.js` 唯一结算契约）**：
     - 在 [`background.js`](../app/desktop/work/background.js) `flush()` 中，**仅当最后一个后台项结束且 `results.length === 0`（没有发起 `wake` 轮）时**，恰好调用一次 `onFinish(task, 'completed')` → `onTurnSettled`（按 `turnId` 幂等去重）；
     - 若 `results.length > 0` 并成功启动 `wake` 轮，原轮**不触发** `onTurnSettled`，统一由 `wake` 轮接棒并在最终结束时收尾，避免重复结算与重复发评论。

### 4.3 评论并发、会话双向联动、建单响应与验收创建 PR
- **`running` 期间到达新评论不丢失**：
  - `workTask.lastHandledCommentId` **只在评论真正送入一次执行轮次后才推进**，不在轮询入库时提前推进；
  - 任务执行期间收到的新本人评论正常写入 `workTaskComment`；本轮结束后若检测到仍有未处理的本人评论，立即自动再跑一轮将其消化。
- **会话与任务双向联动与 `report` 状态机契约（手聊不乱刷，主动 `report` 即合法流转）**：
  - 用户点击「打开会话」后在主对话里继续指导协调者或手调代码时，**默认不自动每轮向 GitHub 发评论**，避免把日常探讨刷到远端；
  - `report` 严格遵循统一状态机前置条件与事务内原子并发校验（同步更新 [`core/modules/work-tasks/index.js`](../core/modules/work-tasks/index.js)）：
    - **一律拒绝**：任务处于 `done`、远端 `remoteState === 'closed'`、不属于当前远端绑定，或存在并发活跃轮占用；
    - **宿主派发/续跑轮（`item.activeTurnId === turnId`）**：沿用现有机制，在内存按 `turnId` 暂存显式结论（同轮幂等），待 `onTurnSettled` 统一完成状态转移、评论回写与提醒；
    - **已挂钩会话的用户手聊轮（`item.activeTurnId === ''`）**：在同一 SQLite 事务内原子完成三步——① 校验 `workTask.activeTurnId === ''`、`thread.turnId === context.turnId`（且无其他并发活跃 turn）与核心状态机 `canReportTaskStatus(item.status, targetStatus)`（覆盖 `inbox` / `in_review` / `needs_human` / `failed` 且远端 `open` 流转至 `in_review` / `needs_human`，含同态刷新回报）、② 更新 `workTask.status` 与 `updatedAt`、③ **持久化写入带 `turnId` 幂等键的 `workTaskComment`（`syncState='pending'`，附 `cid` 签名）作为出站记录**；事务提交后再异步推送远端评论并更新为 `synced`（失败转 `failed` 可重试并展示可见提示，崩溃重启按 §6 `cid` 对账恢复），并触发 `needs_attention` 提醒。
  - 会话顶部展示极简 **Issue 联动条**（挂接于共享 UI [`body.html`](../app/desktop/ui/work/body.html) `#conversation` 顶部 `#taskLinkBar`，仅当前会话挂钩任务时显示，纯 DOM 渲染、零 `innerHTML`），支持一键返回任务工作单或去验收。
- **建单/派发低延迟与无阻塞动态反馈（不削弱鉴权安全不变量）**：
  - **消除冗余 `gh` 子进程且不放宽写身份校验**：严禁跨请求或长 TTL 缓存凭证，也不省略 `gh` CLI 场景下的实写身份保障；优化方式为：① `github.js` 用单次 `gh api /user` 直接替代冗余的 `gh auth status` + `gh api /user` 两步探测（`gh` 未登录时 `gh api /user` 直接返回 401/错误），② 在 REST token 路径下用当次请求快照的不可变 token 句柄完成校验与建单；在 `gh` CLI 路径下，`create` 仅省去多余的 `GET /repos/...` 预探，由 `POST /repos/.../issues` 直接返回新单并核验返回 `user.login === authenticatedUser === assignee`（如发生账号切换立即告警并清缓存）；③ 遇 401/403 立即清空 `authenticatedUser` 阻断写入，凡独立发起的远端写操作（`postComment` / `createPullRequest` / `closeTask` / 独立 `dispatch` / 后台异步 `pump`）继续各自校验实时身份与 `authenticatedUser === assignee`；
  - 前端将全局单一 `busy` 锁拆分为细粒度操作态：建单按钮具备禁用 + spinner +「创建中…」反馈，成功后立即清空草稿并稳定跳转至新任务页（不被并行 `taskRevision` 刷新吞掉导航）；任务详情加载、Worktree 准备与派发中、评论发送、验收建 PR 均提供明确过渡动效，杜绝闪现空态页。
- **验收通过 · 创建 PR（串行幂等交付、严禁 Git 任务绕过 PR 关单）**：
  - **PR 能力强守卫**：只要当前项目是 Git 仓库且适配器具备 `capabilities.pullRequest === true`（如 GitHub），**`item.branch` 缺失时必须阻止验收并报错，严禁退化调用 `closeTask` 直接关闭 Issue**；仅**非 Git 项目**或**无 PR 能力的适配器**允许「验收关闭（`closeTask`）」；
  - Git 项目在 `in_review` 态点击「验收通过 · 创建 PR」，原地展开一行确认输入（预填标题与 base 分支）；
  - 确认后按 `taskId` 加进程内互斥锁串行执行（防止双击或并发请求重复建 PR）：`git push -u origin <branch>` → 先调用 `findPullRequest({ head, base })`（按 `state=all` 覆盖开放/已合并/已关闭 PR）→ 无则调用 `createPullRequest`（正文自动引用 `Closes #<number>`）；若远端返回“已存在”竞态响应，再次回查 `findPullRequest` 取回结果 → 本地记录 `prNumber` / `prUrl` 并切为 **`done`**；
  - 刚创建的 PR 尚未 merge 时远端 Issue 仍为 `open`：**已记录 `prUrl` 或本地已 `done` 的任务不会被后续轮询拉回 `inbox`/`running`**，仅在远端关闭时静默同步 `remoteState = 'closed'`。
  - 非 Git 项目在 `in_review` 态点击「验收关闭」→ 调用 `closeTask` 并切为 `done`。

### 4.4 面向 Agent 全面开放的任务工具（`$CHONKYFISH_TASK`）

沿用工作台既有工具体系（`FishWait` / `FishVisual` / `FishBrowser` / `FishAgent`），跨平台独立 CLI **`FishTask`**（`$CHONKYFISH_TASK`）经 `tool-socket.js` 逐轮建立本机受控 Socket 桥接：**认证状态与凭据留在宿主进程侧，绝不透传给子进程**。

**错误透传白名单规则（[`task-bridge.js`](../app/desktop/work/tasks/task-bridge.js)）**：
- 严禁把原始 `error.message`、本机绝对路径、CLI `stderr` 或远端响应片段透传给 Socket 客户端（避免进入模型上下文后被写入 GitHub）；
- 仅对**显式白名单化的业务错误**（`WorkError` 或枚举错误码映射到宿主固定短文案，如 `INVALID_ARGS`、`TASK_NOT_FOUND`、`TASK_CONFLICT`、`DISPATCH_LOCKED`、`BIND_REQUIRES_WORKTREE`、`REPORT_NOT_ALLOWED`、`AUTH_REQUIRED`）返回对应短提示供 Agent 纠偏；其余基础设施/未知错误统一返回固定兜底消息，原始错误先经 `redactSecrets` 脱敏后再记入本地日志。

| 命令 | 参数示例 | 挂钩会话 | 普通会话 | 行为、前置条件与边界 |
| --- | --- | :---: | :---: | --- |
| `current` | `'{}'` | ✅ | ✅ | 查询当前会话是否挂钩任务：已挂钩返回 `{ bound: true, task, delivery, commentsCount }`；未挂钩返回 `{ bound: false, task: null }` |
| `list` | `'{"status":"open"}'` | ✅ | ✅ | 列出当前项目本地镜像任务（支持 `status` / `scope` 过滤）与连接状态摘要 |
| `sync` | `'{}'` | ✅ | ✅ | 主动从当前项目远端 Adapter 增量同步最新 Issue 与评论 |
| `read` | `'{"id":"142"}'` 或 `'{}'` | ✅ | ✅ | 分页读取当前项目指定任务正文、分支提交摘要与评论流；**挂钩会话省略 `id` 时默认读取当前任务** |
| `create` | `'{"title":"...","body":"...","dispatch":false}'` | ✅（锁 `dispatch:false`） | ✅（支持 `dispatch` 与模型覆盖） | 在当前项目远端 Adapter 新建 Issue 并写入本地镜像（自动 assign 给已验证监听账户） |
| `dispatch` | `'{"id":"142","expectedUpdatedAt":0,"provider":"..."}'` | ❌（防递归） | ✅ | 派发当前项目处于 `inbox` 的任务（可选乐观并发 `expectedUpdatedAt` 校验与单次执行模型覆盖）；严禁跨项目或操作已绑定旧连接任务 |
| `retry` | `'{"id":"142","expectedUpdatedAt":0}'` | ❌（防递归） | ✅ | 重试当前项目处于 `failed` 的任务（可选乐观并发校验） |
| `cancel` | `'{"id":"142","expectedUpdatedAt":0}'` | ❌（防自杀） | ✅ | 中止当前项目排队或运行中的任务（可选乐观并发校验） |
| `bind` | `'{"id":"142"}'` | ❌（需先解绑） | ✅ | 仅允许绑定**当前项目、远端 `open`、`status==='inbox'`、未绑定任何 `threadId`、无排队/活跃轮**的任务；**Git 项目额外强制要求：① 当前会话已处于独立功能分支 worktree（非默认分支且 `origin` 匹配远端绑定），② 该 `branch` 唯一独占、未被任何其他 `workTask` 或其他活跃 `checkout` 占用，③ `HEAD` 可追溯至 `origin/<defaultBranch>`**；满足后原子写入 `threadId`/`branch`/`deliveryBaseline` 并将 `thread.memoryMode` 重置为 `'disabled'`；非 Git 项目捕获文件基线并重置 `memoryMode`；主分支或共享分支会话直接拒绝 |
| `unbind` | `'{}'` | ✅（仅非运行态） | ❌ | 仅允许解除当前会话自身绑定的非运行态任务（`status!=='running' && activeTurnId===''`）；远端仍 open 且带有未验收 Git 分支的 `in_review` / `needs_human` / `failed` 任务禁止解绑，避免失去验收入口；`inbox`、非 Git 和 `done` 任务可解绑 |
| `comment` | `'{"id":"142","body":"..."}'` 或 `'{"body":"..."}'` | ✅ | ✅ | 向当前项目指定任务追加进展/结论评论，自动附加 `[Agent]` 标识与隐藏签名并同步远端；**挂钩会话省略 `id` 时默认评论当前任务** |
| `report` | `'{"status":"in_review"\|"needs_human","summary":"..."}'` | ✅（见 §4.3 契约） | ❌ | 在挂钩该任务的派发/续跑轮或无并发冲突的用户手聊轮中显式上报核心结论、幂等回写评论并按核心状态机流转（`done` 与远端 `closed` 态一律拒绝） |

**唯一且确定的安全与权限边界**：
- **读写分离的认证门禁（与 §3.2 只读同步一致）**：
  - **只读命令（`current` / `list` / `read` / `sync`）**：只要当前 `projectId` 已配置远端绑定即可执行，**不强制要求 `authenticatedUser === assignee`**（允许只读镜像项目正常查询与同步）；
  - **写入与调度命令（`create` / `comment` / `report` / `dispatch` / `retry` / `cancel` / `bind`）**：严格限定在当前 `projectId` 与当前远端绑定内，并强校验 **`authenticatedUser === assignee`**；
- **单向权限收紧与 `unbind` 同轮墓碑态**：
  - 普通会话在同一轮内调用 `bind` 成功后，宿主在落库的同时**原子刷新当前 `task-bridge` 轮次上下文**为 `taskId = target.id`、`dispatchLocked = true`，既保证同轮后续 `read`/`comment`/`report` 通过上下文一致校验，又立刻锁定防递归权限；
  - 挂钩会话在同一轮内调用 `unbind` 后，宿主原子清空 DB `threadId`，并将当前桥接上下文置为显式 **`unboundInTurn: true` 受限墓碑态**（`taskId = null`、`dispatchLocked = true`）：`handleAgent` 识别该墓碑态后仅允许本轮继续执行只读命令（`current`/`list`/`read`/`sync`），**一律拒绝本轮 `report` 及 `dispatch`/`retry`/`cancel`/`bind`**（不再因与 DB `turnContext` 不一致报身份冲突，也彻底阻断“同轮先 `unbind` 再 `dispatch`”提权），直至下一轮才恢复普通会话身份；
- **主会话信任模型与防递归守卫（明确边界，不把提示词当作硬门禁）**：
  - 普通主会话在本机工作台本身即具备文件修改、命令执行与子智能体编排权限，因此允许普通主会话自主执行当前项目内的 `dispatch` / `retry` / `cancel` / `bind` 属于**显式接受的主会话协调信任边界**（硬件性护栏由 `projectId` 隔离、`authenticatedUser === assignee`、状态/版本前置校验、Git 分支独占与人类最终 PR 确认提供；`AGENTS.md` 中的“非明确意图不触发跨会话写操作”为协作规范而非硬隔离门禁）；
  - 任务挂钩会话（`dispatchLocked = true`）由宿主硬禁止 `dispatch` / `retry` / `cancel` 且 `create` 强制锁定 `dispatch = false`，绝不递归派生或自杀执行链；
- **人类最终验收边界**：`FishTask` 永不开放 `git push`、创建 PR 或验收关闭远端 Issue，此类对外不可逆交付动作固定由用户在工作台确认触发（且 `approve` 前再次校验 Git `branch` 唯一归属与 `origin` 一致性）。

---

## 5. 架构落点、原生桥接与依赖边界

严格遵循 [架构重构设计 v1](architecture-refactoring-design-v1.md)（含 §6.4 登记与算法规则）与 [双端工作台对等规范](workbench-feature-parity.md)：

| 层级 | 目录 / 文件 | 职责 |
| --- | --- | --- |
| 规格常量 | `core/contracts/spec.js` | `DESKTOP.work.schema`（升级至 34 → 39；迁移隔离历史任务轮次并为非空 `threadId` 建唯一索引）、`DESKTOP.plugins.preTasksSchema`、`DESKTOP.files.{workTask,taskTempPrefix,taskSocket}`、`DESKTOP.work.tasks`（状态枚举、默认并发 1、轮询间隔 60s、签名版本、长度限额） |
| 插件登记 | `app/desktop/work/manifest.js`、`app/desktop/modules/index.js`、`app/macos/native-plugin-config.mjs` | 登记独立内置插件 `workTasks`（纳入 `workPlugins` 与 `windowsWorkPlugins`） |
| 领域规则 | `core/modules/work-tasks/index.js` | 状态转移校验、触发与存量基线决策、认证账号强绑定校验与防回环判定（不碰 `fs`/`http`/`sqlite`） |
| 可替换算法 | `core/modules/work-tasks/algorithms/` | `remote-url.js`（解析 Git remote host 与 `owner/repo`）、`comment-signature.js`（生成/解析/剥离 Agent 签名） |
| 平台适配 | `app/shared/task-adapters/` | `registry.js`（Adapter 登记）、`github.js`（`gh` CLI 优先 + `GITHUB_TOKEN` REST 兜底） |
| 工作台编排 | `app/desktop/work/tasks/`、`app/desktop/work/algorithms/task-execution.js`、`app/desktop/work/AGENTS.md` | `store.js`（SQLite v37 读写、轮询、内存队列调度、结果结算回写、绑定管理与 Agent 命令处理）、`delivery.js`（读取分支 commits/diff、推送分支并幂等建 PR）、`task-bridge.js`（per-turn `$CHONKYFISH_TASK` socket 桥接与脱敏错误透传）、`task-execution.js`（三层执行模型解析算法）、`AGENTS.md`（普通会话与任务会话统一工作台指南） |
| Agent 工具 | `app/desktop/work/tools/` | `task-cli.js` + `build-work-task.mjs` → 原生辅助命令 `FishTask` |
| 命令与桥接 | `app/desktop/work/commands.js`、`app/desktop/work/host.js`、`app/macos/Sources/Pet/WorkWindow.m`、`app/windows/native/Workspace.cs`、`app/macos/build.mjs`、`app/windows/build.mjs` | 登记 `tasks` 请求白名单与三层权限门禁、打包 `FishTask` 并通过 `npm run test:parity` 双端对等验证 |
| 桌面 UI | `app/desktop/ui/work/project/`、`app/desktop/ui/work/body.html`、`app/desktop/ui/work/client.js` | `activity-rail`「任务」菜单、任务侧栏、主画布（新建 Issue / 任务工作单 / 连接配置）、会话区 `#conversation` 顶部 `#taskLinkBar` Issue 联动条与轻量流转通知（纯 DOM 渲染、零 `innerHTML`，经共享构建自动双端复用）；正文与评论复用 `app/desktop/ui/work/markdown/message.jsx` |

### 5.1 插件登记与三层权限门禁
任务能力涉及远端读写（建单、评论、关单、推送分支、创建 PR）及本机进程执行（`gh` / `git`），**严禁直接挂在低权限的 `work.workspace` 下**，必须独立登记为内置插件并落齐三层门禁：

- **插件定义**（`app/desktop/work/manifest.js`）：
  - `id`: `'work.tasks'`，显示名 `'任务中心'`，原生工厂键 `'workTasks'`；
  - `requires`: `[workWindow.id]`；
  - `permissions`: `['work.tasks', 'work.read', 'work.execute', 'network', 'process']`；
  - 激活策略：沿用 `introducedAfter: DESKTOP.plugins.preTasksSchema` 升级授权机制，同步纳入 `workPlugins` 与 `windowsWorkPlugins`，用户可在插件管理中独立授权或停用（停用保留本地数据，重新启用恢复）。
- **三层一致门禁**：
  1. **前端与工具层**：`workTasks` 未启用或未授权时，隐藏 `activity-rail` 任务菜单图标，不在会话环境注入 `$CHONKYFISH_TASK`；
  2. **原生窗口桥接层**：macOS [WorkWindow.m](../app/macos/Sources/Pet/WorkWindow.m) 与 Windows [Workspace.cs](../app/windows/native/Workspace.cs) 接收 `type === 'tasks'` 请求前，统一校验顶层对象结构与 `workTasks` grant，未授权直接拒绝；
  3. **工作台后端层**：[host.js](../app/desktop/work/host.js) 向 `openWorkspace` 注入 `tasksEnabled: () => enabled(workWindow) && enabled(workTasks)`，所有任务读写、轮询调度与 `task-bridge.js` 请求均先校验该门禁。
  4. **双端对等校验**：在 [run-parity.mjs](../app/windows/tests/run-parity.mjs) 扩展断言，明确核验 `work.tasks` 插件权限指纹、macOS `WorkWindow.m` / Windows `Workspace.cs` 对 `tasks` 的门禁路由以及 `FishTask` 打包产物一致性。

**复用现有基础设施（不重复造轮子）**：
- 分支命名直接复用 `app/desktop/work/branch-name.js` / `algorithms/branch-name.js`；
- 隔离工作树直接复用 `checkouts.js` / `git-worktrees.js`（现有 `checkout` 表已以 `threadId` 为主键，任务表无需重复存 `checkoutId`）。

---

## 6. 本地数据模型（工作库 Schema v34 → v39）

在 [database.js](../app/desktop/work/database.js) 于 `user_version = 34` 新增 3 张精简 `STRICT` 表（随 `project` 级联删除），在 `user_version = 37` 为 `projectTaskConfig` 增量补充 `defaultModel` 与 `defaultEffort` 字段，并在 `user_version = 38` 将存量任务关联会话的 `thread.memoryMode` 迁移为 `'disabled'`：

```sql
CREATE TABLE IF NOT EXISTS projectTaskConfig(
  projectId TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  adapter TEXT NOT NULL DEFAULT '',           -- '' | 'github' | ...
  remoteHost TEXT NOT NULL DEFAULT 'github.com',
  remoteRef TEXT NOT NULL DEFAULT '',         -- 如 'owner/repo'
  assignee TEXT NOT NULL DEFAULT '',          -- 监听账户登录名
  authenticatedUser TEXT NOT NULL DEFAULT '', -- 本机已验证登录账号（自动续跑唯一信任身份）
  autoDispatch INTEGER NOT NULL DEFAULT 0 CHECK(autoDispatch IN (0,1)),
  initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0,1)),
  defaultProvider TEXT NOT NULL DEFAULT '',   -- 空表示跟随最近使用会话
  defaultModel TEXT NOT NULL DEFAULT '',      -- v37: 项目默认模型
  defaultEffort TEXT NOT NULL DEFAULT '',     -- v37: 项目默认思考强度（仅 Codex + 有效模型）
  defaultBranch TEXT NOT NULL DEFAULT '',
  syncCursor INTEGER NOT NULL DEFAULT 0,
  syncHighWater INTEGER NOT NULL DEFAULT 0,
  syncPage INTEGER NOT NULL DEFAULT 1,
  lastSyncAt INTEGER,
  lastSyncError TEXT NOT NULL DEFAULT '',
  updatedAt INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS workTask(
  id TEXT PRIMARY KEY,
  projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  adapter TEXT NOT NULL,
  externalId TEXT NOT NULL,                   -- 平台稳定唯一 ID
  number TEXT NOT NULL DEFAULT '',            -- 展示编号如 '#142'
  url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  remoteState TEXT NOT NULL DEFAULT 'open',   -- 'open' | 'closed'
  status TEXT NOT NULL CHECK(status IN (
    'inbox','running','needs_human','in_review','done','failed'
  )),
  threadId TEXT REFERENCES thread(id) ON DELETE SET NULL,
  branch TEXT NOT NULL DEFAULT '',
  prNumber TEXT NOT NULL DEFAULT '',
  prUrl TEXT NOT NULL DEFAULT '',
  lastHandledCommentId TEXT NOT NULL DEFAULT '',
  lastError TEXT NOT NULL DEFAULT '',
  remoteUpdatedAt TEXT NOT NULL DEFAULT '',
  updatedAt TEXT NOT NULL,
  UNIQUE(projectId, adapter, externalId)
) STRICT;
CREATE INDEX IF NOT EXISTS work_task_project_status ON workTask(projectId, status, updatedAt DESC);

CREATE TABLE IF NOT EXISTS workTaskComment(
  id TEXT PRIMARY KEY,
  taskId TEXT NOT NULL REFERENCES workTask(id) ON DELETE CASCADE,
  externalCommentId TEXT,                     -- 远端 comment ID，离线待发时可为 NULL
  author TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('agent','human')),
  meta TEXT NOT NULL DEFAULT '',              -- 模型/团队/动作简注
  body TEXT NOT NULL,
  syncState TEXT NOT NULL DEFAULT 'synced' CHECK(syncState IN ('synced','pending','failed')),
  createdAt TEXT NOT NULL,
  UNIQUE(taskId, externalCommentId)
) STRICT;
CREATE INDEX IF NOT EXISTS work_task_comment_order ON workTaskComment(taskId, createdAt, id);
```

**崩溃恢复与幂等**：
- **执行恢复**：宿主重启时，若 `workTask.status = 'running'` 但对应 `thread` 已无活跃 turn，自动切为 `failed`（提示「进程重启中断，可点击重试」），绝不静默重跑或重复发评论；
- **评论回写幂等与 `cid` 对账**：发评论前先在本地事务写 `syncState = 'pending'`，发送内容尾部附不可见 `cid=<commentId>`，远端成功后回填 `externalCommentId` 与 `synced`。若远端已接受但写库前崩溃，重启或重试该 `pending`/`failed` 评论前，先拉取该任务远端评论对账 `cid`；命中即直接回填 `externalCommentId` 并标 `synced`，绝不重复发送；
- **PR 创建串行与崩溃恢复**：验收建 PR 按 `taskId` 加进程内互斥锁串行执行；若上次推送建 PR 后落库前崩溃（或期间 PR 已被合并/关闭），重试时先通过 `findPullRequest({ head, base })`（`state=all`）找回已有 PR 并回填 `prNumber` / `prUrl`、完成 `done` 迁移，遇远端“已存在”竞态响应时同样回查兜底。

---

## 7. 极简交互与导航设计（左侧栏新增「任务」菜单）

完整交互效果见 [desktop-work-task-hub.html](prototypes/desktop-work-task-hub.html)：

- **顶层入口（复用 `activity-rail`，零双侧边栏）**：
  - 在最左侧窄图标栏（`activity-rail`）的「会话」下方新增「**任务**」菜单图标（存在待验收或需澄清任务时显示绿色轻角标）；
  - 切换「会话 ↔ 任务」只原地切换**同一个侧边栏**的内容，右侧永远保持单一主画布。
- **侧边栏（任务模式）**：
  - 顶部一行：`任务` + **`+`（新建 Issue）** + 增量同步图标；下方仅两个范围切换：`待处理` / `已完成`；
  - 按项目分组列出任务；项目标题旁用小圆点指示「自动接单开启/关闭」，行末提供轻量 `+`（直接为该项目新建）与设置滑块图标（右侧切为极简连接配置）。
- **右侧主画布（3 种单页视图，无弹窗堆砌）**：
  - **新建任务（点 `+` 进入）**：项目、标题、Markdown 描述，底部默认勾选「创建并同步至远端，立即派发给 Agent」并按需展开执行模型选择器；提交时按钮进入禁用 + spinner 动态反馈，建单成功后清空草稿并直接进入任务工作单，展示准备工作区/派发进度。
  - **任务工作单**：
    - 一行顶栏：`项目名 / #编号 状态徽标` + 右侧唯一核心动作（待验收为 `会话` + `验收通过 · 创建 PR`；进行中为 `进入会话`；待接单为 `派发给 Agent` 并附执行模型选择条），任务与会话一键互跳；
    - 分支交付条：一行展示分支名、commit 统计、测试结论与「提交」展开按钮；点「验收通过 · 创建 PR」原地展开一行确认条；
    - 本地镜像评论流与回复框：**Issue 正文与评论完整复用会话的 [`MessageBody`](../app/desktop/ui/work/markdown/message.jsx)**（代码高亮、表格、Mermaid、文件行号跳转右侧预览，优先按任务 Worktree 解析路径）；同账号下清晰标出 `[Agent]` 与 `[本人]`，底部回复同步远端并唤醒原会话续跑。
  - **项目连接配置（点项目名/滑块进入）**：自动 Git 识别 / 无 Git 手动 Adapter、监听账户、高级设置（默认分支、默认执行提供方/模型/力度）、自动接单开关。
- **会话页双向联动与工作台内流转通知（共享 UI 双端复用）**：
  - 集成落点：在 [`app/desktop/ui/work/body.html`](../app/desktop/ui/work/body.html) 的 `#conversation` 顶部（与 `#issuePanel` / `#threadDetails` 同级）新增 `#taskLinkBar` 容器，由 [`app/desktop/ui/work/project/tasks.js`](../app/desktop/ui/work/project/tasks.js) 通过纯 DOM API（零 `innerHTML`）渲染并在 [`app/desktop/ui/work/client.js`](../app/desktop/ui/work/client.js) 的 `render(view)` 生命周期同步；经 `buildWorkPage` / `buildWindowsWorkPage` 自动覆盖 macOS 与 Windows 双端；
  - 当当前会话挂钩了某个 Issue 时，`#taskLinkBar` 显示极简 **Issue 联动条**（`#编号 · 标题 · 状态点 · 返回任务单 / 去验收`）；未挂钩的普通会话隐藏且零侵入；
  - 任务切入 `in_review` / `needs_human` / `failed` 时，除原生系统提醒（`work.notice`）与侧栏角标外，在工作台内给出轻量流转提示与一键跳转入口。

---

## 8. 分阶段落地路线与验收清单

### Phase 1：最小完整闭环（已完成）
- [x] `core/contracts/spec.js` + `core/modules/work-tasks/`（6 状态机、Git remote 解析、含 `cid` 的单账号签名与防回环、认证账号强绑定校验）+ 单元测试；
- [x] 插件登记与三层门禁：`app/desktop/work/manifest.js`（`workTasks`）、`app/desktop/modules/index.js`、`app/macos/native-plugin-config.mjs`、`commands.js`、`host.js`、`WorkWindow.m`、`Workspace.cs`、`app/macos/build.mjs`、`app/windows/build.mjs` + 扩展 `run-parity.mjs` 双端断言；
- [x] `app/shared/task-adapters/github.js`（`gh` CLI 优先 + `GITHUB_TOKEN` 兜底、`since` 增量拉取并过滤 PR、新建 Issue、发评论与 `cid` 对账、关单、`state=all` `findPullRequest` + 幂等 `createPullRequest`）+ 单元测试；
- [x] `app/desktop/work/tasks/`（SQLite v34→v37 镜像、轮询、内存并发调度、自动建 Worktree & 开会话、三层执行模型解析、评论续跑、串行幂等建 PR、`task-bridge.js`）+ `app/desktop/work/tools/task-cli.js`（`FishTask`）+ 单元测试；
- [x] `app/desktop/ui/work/project/`（复用 `MessageBody`、三处执行模型选择 UI），通过双端对等与 macOS WKWebView 回归。

### Phase 2：体验增强（已完成基础项）
- [x] 评论同步状态（待同步 / 已同步 / 同步失败）与安全 `cid` 重试；
- [x] 任务进入 `in_review` / `needs_human` 触发 `work.notice` 系统提醒与侧栏红点提示。

### Phase 2.5：统一总协调者、Agent 全面开放与流转体验修复（本轮重点）
- [ ] **统一 `AGENTS.md` 与记忆持久化硬隔离（方案 A）**：将任务中心协作规范合入 `app/desktop/work/AGENTS.md`；清理 `dispatchTask` 中的硬拼提示词，改为干净任务材料 + 每轮按 `turnContext` 动态生成 `<fish_tasks>`（覆盖 Codex `additionalContext` 与 agy prompt 两条协议路径）；`dispatchTask` 建会话与 `bind` 挂钩时事务内将 `thread.memoryMode` 置为 `'disabled'`，所有任务挂钩轮次强制写入 `turn.memoryEligible = 0`，保留仓库受控文档与角色分工手册（仅用户手动 `setThreadMemoryMode` 开启读权限例外）；
- [ ] **面向 Agent 开放完整 `$CHONKYFISH_TASK` 命令集与安全边界**：同步扩展 `task-cli.js` / `task-bridge.js` / `tasks/store.js` 的 `current` / `sync` / `dispatch` / `retry` / `cancel` / `bind` / `unbind` 白名单；落地读写分离认证门禁（只读放行、写与调度强校验 `authenticatedUser === assignee`）；落地 Git 项目 `bind` 强制独立且独占的功能分支 worktree 校验与 `approve` 严禁缺失 `branch` 退化关单守卫；落地同轮 `bind` 单向收紧与 `unbind` 墓碑态；同步 `core/modules/work-tasks/index.js` 支持手聊轮 `report` 事务内原子并发校验与合法流转；落地 `task-bridge.js` 枚举错误码白名单透传；
- [ ] **修复流转断链与后台收尾 Bug**：修复 `tasks/store.js` 结算兜底查 `assistant` 回答的错误 SQL（完整拼接 `start`+`continuation`、排除 `commentary`），补齐 `timeline.js` 真实端到端集成测试；落地 `background.js` 仅在「无结果且未启动 `wake` 轮」时触发唯一一次 `onTurnSettled`（按 `turnId` 去重）；消除评论回写静默吞错；
- [ ] **建单/派发提速与动态交互闭环**：后端消除单次 `create` 请求内重复的 `gh auth status` / `/user` 子进程（不跨请求缓存，保留 401/403 清缓存与独立写操作 `authenticatedUser === assignee` 强校验）；前端拆分操作态并补齐建单/派发/加载动效、修复 `busy` 竞态吞跳转与清空草稿；在 `body.html` `#conversation` 接入 `#taskLinkBar` 联动条与工作台内流转通知，补齐 macOS/Windows `run-parity.mjs`、CSP 与 WKWebView 回归验收。

### Phase 3：抽象泛化与生态扩展
- [ ] 接入第二个具体 Adapter（如 GitLab 或 Linear），验证核心层与 UI 零 Git 泄漏；
- [ ] 评估旧 `work.issues` 迁移或退役，以及按需扩展交互看板快照。

### 关键验收标准
1. 绑定本地 Git 项目后，本机 `gh` 已登录时无需填仓库和 Token 即可自动识别并同步指定 `assignee` 的 Issue（自动过滤 PR）。
2. 首次开启「自动接单」时，存量历史 Issue 仅进入 `inbox` 不自动派发；新指派 Issue 自动建独立 Worktree 与分支执行，完成后**无论 Agent 是否显式调用 `report`**，都能将完整核心结论作为带 `[Agent]` 标识的评论可靠回写至远端 Issue 并正确流转状态，且绝不自激二次触发；后台子智能体无结果结束时同样正常收尾，不卡在 `running`。
3. 普通会话与任务会话共用同一份 `app/desktop/work/AGENTS.md`：每轮动态 `<fish_tasks>`（Codex 与 agy 双协议一致）与 `"$CHONKYFISH_TASK" current '{}'` 能明确区分会话是否挂钩 Issue；挂钩会话默认隔离私人对话记忆、保留仓库文档与角色手册及 `$CHONKYFISH_AGENT` 编排能力。
4. 项目会话中 Agent 可通过 `"$CHONKYFISH_TASK"` 执行 `current` / `list` / `sync` / `read` / `create` / `dispatch` / `retry` / `cancel` / `bind` / `unbind` / `comment` / `report`；Git 项目 `bind` 强制要求独立功能分支 worktree，`bind`/`unbind` 遵守同轮单向权限收紧，错误透传严格遵守白名单；任务挂钩会话保持防递归与防自杀守卫，且任何会话均无法绕过人类确认执行 push / 建 PR / 验收关单。
5. 用户进入任务关联会话直接对话推进时，默认不自动每轮刷远端评论，但 Agent 主动调用 `report` 可按核心状态机回填核心结论并推动流转（`done`/远端 `closed`/并发活跃轮一律拒绝）；`#taskLinkBar` 联动条与工作台内提醒可一键往返任务工作单与验收，且双端均通过 `run-parity.mjs`、CSP 与 WKWebView 校验。
6. 新建任务（含勾选立即派发）在单请求链内复用已验证鉴权（不削弱 401/403 与独立写操作身份强校验），全程有明确的禁用/旋转/阶段动态反馈，成功后立即清空草稿并稳定跳转至新任务工作单，不卡顿、不吞跳转、不闪现空态页。
7. Agent 全程只在任务分支 commit；具备 PR 能力的 Git 项目若缺失 `branch` 严禁退化为关单验收；用户核对提交后点击「验收通过 · 创建 PR」一键推送分支并幂等建 PR（崩溃后重试可找回已有 PR 并补齐 `done` 状态），且后续轮询不会把已建 PR 的 `done` 任务重新拉回待处理；非 Git 目录支持手动 Adapter 并按文件变更与评论验收关闭。
8. Issue 正文与评论复用 `MessageBody`，代码块、表格、Mermaid 与文件行号跳转预览均与主会话一致；停用或未授权 `work.tasks` 插件时，前端入口、`$CHONKYFISH_TASK` 注入、macOS/Windows 原生桥与后端服务三层门禁全部生效。
