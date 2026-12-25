# 工作台 · 任务联动与极简任务中心设计 v1

**状态**　2026-12-24 · 设计定稿（已完成两轮独立对抗式 Review 并补齐全部 P0/P1 边界）\
**原型**　[极简任务中心交互原型](prototypes/desktop-work-task-hub.html)（离线静态演示，仅用于确认布局与状态流转；真实 `MessageBody` 渲染与同步闭环以 Phase 1 集成验收为准） · [桌面插件与工作台总设计](desktop-plugins-and-work-design-v1.md) · [跨 CLI 子智能体编排设计](desktop-work-cross-cli-agents-design-v1.md)

---

## 1. 目标与核心定位

将工作台从「人盯着聊天框驱动单个会话」升级为「**人在 Issue 提需求，Agent 率队自主交付，人按分支提交验收并建 PR**」的异步协作闭环。

五条核心原则：
1. **Local-First（本地优先镜像）**：每个任务（正文、完整评论流、关联会话、分支提交、PR 状态）都持久化在工作台本地 SQLite。日常建单、查阅、回复、续跑、验收都在 ChonkyFish 完成，尽量不再切浏览器打开外部平台。
2. **抽象任务核心 + 可插拔 Adapter**：核心只理解「任务、评论、状态、交付物」，不绑死 Git。具体平台的拉取、建单、评论回写、状态同步与 PR 创建均由 Adapter 实现；首个落地 Adapter 为 **GitHub**，后续可扩展 GitLab / Linear / Jira / 飞书项目。
3. **复用现有单一侧边栏，零冗余界面**：不建传统后台管理页，也不在主区域里叠第二个侧边栏。在最左窄栏（`activity-rail`）新增「**任务**」顶层菜单，与「会话」并列切换：同一个侧边栏原地切换「会话列表 ↔ 按项目分组的任务列表」，右侧主画布专注呈现新建单、任务工作单或极简连接配置。
4. **面向 Agent 开放**：提供 `$CHONKYFISH_TASK`（`FishTask`）工具，让任意项目会话里的 Agent 也能自主创建、查询、评论与上报任务状态。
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

### 4.2 隔离执行与确定性结果判定
1. **环境准备**：
   - Git 项目：复用现有 `checkouts.js` / `git-worktrees.js` 与 [branch-name.js](../app/desktop/work/branch-name.js)（`formatBranchName`），从仓库当前默认分支创建独立 Worktree 与功能分支（如 `issue-142-<slug>`）；
   - 非 Git 项目：直接在项目绑定目录执行。
2. **首轮上下文与约束**：
   - 自动创建关联会话（沿用工作台默认主 CLI / 模型，或项目可选 `defaultProvider`）；
   - 注入 Issue 编号、标题、正文、已有评论与执行约束：
     - 复杂任务按需通过 `$CHONKYFISH_AGENT` 率领子智能体并行编码与独立 Review；
     - **只在本任务功能分支 commit，严禁自行 push、创建 PR 或改动主干分支**；
     - 完成后优先通过 `$CHONKYFISH_TASK report` 上报结论（`in_review` 或 `needs_human`）。
3. **确定性出口判定（避免脆弱的文本正则猜测）**：
   - **显式优先**：若 Agent 在本轮调用了 `"$CHONKYFISH_TASK" report '{"status":"in_review"|"needs_human","summary":"..."}'`，直接使用其状态与摘要回写远端评论；
   - **客观兜底**：若未显式调用：
     - turn 处于 `waiting`（等待审批/提问）或本轮 `completed` 但 **0 新增 commit（非 Git 项目为 0 文件改动）** → 切 `needs_human` 并把本轮最终回答回写为提问评论；
     - 本轮 `completed` 且 **产生了新增 commit（或非 Git 项目有文件改动）** → 切 `in_review` 并把本轮最终回答作为验收报告回写远端评论；
     - turn `failed` / `cancelled` → 仅本地切 `failed` / `inbox`，**绝不把错误堆栈刷到 GitHub**。

### 4.3 评论并发、手动插话与验收创建 PR
- **`running` 期间到达新评论不丢失**：
  - `workTask.lastHandledCommentId` **只在评论真正送入一次执行轮次后才推进**，不在轮询入库时提前推进；
  - 任务执行期间收到的新本人评论正常写入 `workTaskComment`；本轮结束后若检测到仍有未处理的本人评论，立即自动再跑一轮将其消化。
- **进入会话手动聊天不刷远端评论**：
  - 用户点击「会话」后在主对话里直接跟 Agent 聊几轮或手调代码，属于本地交互，**不自动每轮向 GitHub 发评论**；任务工作单实时读取分支最新 commits，需要同步结论时由用户或 Agent 主动调用评论即可。
- **验收通过 · 创建 PR（串行幂等交付 + 与远端 `open` 解耦）**：
  - Git 项目在 `in_review` 态点击「验收通过 · 创建 PR」，原地展开一行确认输入（预填标题与 base 分支）；
  - 确认后按 `taskId` 加进程内互斥锁串行执行（防止双击或并发请求重复建 PR）：`git push -u origin <branch>` → 先调用 `findPullRequest({ head, base })`（按 `state=all` 覆盖开放/已合并/已关闭 PR）→ 无则调用 `createPullRequest`（正文自动引用 `Closes #<number>`）；若远端返回“已存在”竞态响应，再次回查 `findPullRequest` 取回结果 → 本地记录 `prNumber` / `prUrl` 并切为 **`done`**；
  - 刚创建的 PR 尚未 merge 时远端 Issue 仍为 `open`：**已记录 `prUrl` 或本地已 `done` 的任务不会被后续轮询拉回 `inbox`/`running`**，仅在远端关闭时静默同步 `remoteState = 'closed'`。
  - 非 Git 项目在 `in_review` 态点击「验收关闭」→ 调用 `closeTask` 并切为 `done`。

### 4.4 面向 Agent 开放的任务工具（`$CHONKYFISH_TASK`）

沿用工作台既有工具体系（`FishWait` / `FishVisual` / `FishBrowser` / `FishAgent`），新增跨平台独立 CLI **`FishTask`**（`$CHONKYFISH_TASK`），经 `tool-socket.js` 逐轮建立本机受控 Socket 桥接，**认证状态与凭据留在宿主进程侧，绝不透传给子进程**。

| 命令 | 参数示例 | 行为与边界 |
| --- | --- | --- |
| `list` | `'{"status":"open"}'` | 列出当前项目本地镜像任务（编号、标题、状态、分支） |
| `read` | `'{"id":"142"}'` 或 `'{"number":"#142"}'` | 分页读取指定任务正文、分支提交摘要与评论流 |
| `create` | `'{"title":"...","body":"...","dispatch":false}'` | 在当前项目远端 Adapter 新建 Issue 并写入本地镜像（自动 assign 给监听账户） |
| `comment` | `'{"id":"142","body":"..."}'` | 向指定任务追加一条关键进展/结果评论，自动附加 `[Agent]` 标识与隐藏签名并同步远端 |
| `report` | `'{"status":"in_review"\|"needs_human","summary":"..."}'` | 任务执行会话内显式上报本轮结论并触发关键结果回写（与自动兜底互斥，同轮只发 1 条） |

**唯一且确定的防递归守卫**：
- Agent 调用 `create` 时默认 `dispatch = false`（仅创建进 `inbox` 待接单）；
- **由任务自动派发启动的会话中，强制锁定 `dispatch = false`**（允许拆子 Issue 或提遗留 Bug，但绝不递归派生自动执行链）；仅在用户发起的普通会话里显式传 `dispatch: true` 才立即派发。

---

## 5. 架构落点、原生桥接与依赖边界

严格遵循 [架构重构设计 v1](architecture-refactoring-design-v1.md)（含 §6.4 登记与算法规则）与 [双端工作台对等规范](workbench-feature-parity.md)：

| 层级 | 目录 / 文件 | 职责 |
| --- | --- | --- |
| 规格常量 | `core/contracts/spec.js` | `DESKTOP.work.schema`（升级至 34）、`DESKTOP.plugins.preTasksSchema`、`DESKTOP.files.{workTask,taskTempPrefix,taskSocket}`、`DESKTOP.work.tasks`（状态枚举、默认并发 1、轮询间隔 60s、签名版本、长度限额） |
| 插件登记 | `app/desktop/work/manifest.js`、`app/desktop/modules/index.js`、`app/macos/native-plugin-config.mjs` | 登记独立内置插件 `workTasks`（纳入 `workPlugins` 与 `windowsWorkPlugins`） |
| 领域规则 | `core/modules/work-tasks/index.js` | 状态转移校验、触发与存量基线决策、认证账号强绑定校验与防回环判定（不碰 `fs`/`http`/`sqlite`） |
| 可替换算法 | `core/modules/work-tasks/algorithms/` | `remote-url.js`（解析 Git remote host 与 `owner/repo`）、`comment-signature.js`（生成/解析/剥离 Agent 签名） |
| 平台适配 | `app/shared/task-adapters/` | `registry.js`（Adapter 登记）、`github.js`（`gh` CLI 优先 + `GITHUB_TOKEN` REST 兜底） |
| 工作台编排 | `app/desktop/work/tasks/` | `store.js`（SQLite v34 读写）、`sync.js`（`since` 增量轮询）、`dispatcher.js`（内存并发队列、自动建 Worktree & 开会话、出口判定与回写、评论续跑）、`delivery.js`（读取分支 commits/diff、推送分支并幂等建 PR）、`task-bridge.js`（per-turn `$CHONKYFISH_TASK` socket 桥接） |
| Agent 工具 | `app/desktop/work/tools/` | `task-cli.js` + `build-work-task.mjs` → 原生辅助命令 `FishTask` |
| 命令与桥接 | `app/desktop/work/commands.js`、`app/desktop/work/host.js`、`app/macos/Sources/Pet/WorkWindow.m`、`app/windows/native/Workspace.cs`、`app/macos/build.mjs`、`app/windows/build.mjs` | 登记 `tasks` 请求白名单与三层权限门禁、打包 `FishTask` 并通过 `npm run test:parity` 双端对等验证 |
| 桌面 UI | `app/desktop/ui/work/project/` | `activity-rail`「任务」菜单、任务侧栏、主画布（新建 Issue / 任务工作单 / 连接配置）；正文与评论复用 `app/desktop/ui/work/markdown/message.jsx` |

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

## 6. 本地数据模型（工作库 Schema v34）

在 [database.js](../app/desktop/work/database.js) 升级至 `user_version = 34`，新增 3 张精简 `STRICT` 表（随 `project` 级联删除）：

```sql
CREATE TABLE IF NOT EXISTS projectTaskConfig(
  projectId TEXT PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  adapter TEXT NOT NULL DEFAULT '',           -- '' | 'github' | ...
  remoteRef TEXT NOT NULL DEFAULT '',         -- 如 'owner/repo'
  assignee TEXT NOT NULL DEFAULT '',          -- 监听账户登录名
  authenticatedUser TEXT NOT NULL DEFAULT '', -- 本机已验证登录账号（自动续跑唯一信任身份）
  autoDispatch INTEGER NOT NULL DEFAULT 0 CHECK(autoDispatch IN (0,1)),
  initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0,1)),
  defaultProvider TEXT NOT NULL DEFAULT '',   -- 空表示跟随工作台默认执行器
  syncCursor TEXT NOT NULL DEFAULT '',        -- since ISO 时间游标
  lastSyncAt TEXT,
  lastSyncError TEXT NOT NULL DEFAULT '',
  updatedAt TEXT NOT NULL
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
  - **新建任务（点 `+` 进入）**：项目、标题、Markdown 描述，底部默认勾选「创建并同步至远端，立即派发给 Agent」。
  - **任务工作单**：
    - 一行顶栏：`项目名 / #编号 状态徽标` + 右侧唯一核心动作（待验收为 `会话` + `验收通过 · 创建 PR`；进行中为 `进入会话`；待接单为 `派发给 Agent`），任务与会话一键互跳；
    - 分支交付条：一行展示分支名、commit 统计、测试结论与「提交」展开按钮；点「验收通过 · 创建 PR」原地展开一行确认条；
    - 本地镜像评论流与回复框：**Issue 正文与评论完整复用会话的 [`MessageBody`](../app/desktop/ui/work/markdown/message.jsx)**（代码高亮、表格、Mermaid、文件行号跳转右侧预览，优先按任务 Worktree 解析路径）；同账号下清晰标出 `[Agent]` 与 `[本人]`，底部回复同步远端并唤醒原会话续跑。
  - **项目连接配置（点项目名/滑块进入）**：自动 Git 识别 / 无 Git 手动 Adapter、监听账户、自动接单开关。

---

## 8. 分阶段落地路线与验收清单

### Phase 1：最小完整闭环（含多轮评论续跑）
- [ ] `core/contracts/spec.js` + `core/modules/work-tasks/`（6 状态机、Git remote 解析、含 `cid` 的单账号签名与防回环、认证账号强绑定校验）+ 单元测试；
- [ ] 插件登记与三层门禁：`app/desktop/work/manifest.js`（`workTasks`）、`app/desktop/modules/index.js`、`app/macos/native-plugin-config.mjs`、`commands.js`、`host.js`、`WorkWindow.m`、`Workspace.cs`、`app/macos/build.mjs`、`app/windows/build.mjs` + 扩展 `run-parity.mjs` 双端断言；
- [ ] `app/shared/task-adapters/github.js`（`gh` CLI 优先 + `GITHUB_TOKEN` 兜底、`since` 增量拉取并过滤 PR、新建 Issue、发评论与 `cid` 对账、关单、`state=all` `findPullRequest` + 幂等 `createPullRequest`）+ 单元测试；
- [ ] `app/desktop/work/tasks/`（SQLite v34 镜像、轮询、内存并发调度、自动建 Worktree & 开会话、确定性出口回写、含 `in_review`/`needs_human` 及 `running` 结束后消费未处理本人评论的自动续跑、按 `taskId` 串行幂等建 PR、`task-bridge.js`）+ `app/desktop/work/tools/task-cli.js`（`FishTask`）+ 单元测试；
- [ ] `app/desktop/ui/work/project/`（复用 `MessageBody`），通过 `npm run test:platform`、`npm run test:resources`、`npm run test:parity`、`npm run test:desktop:plugins`、`npm run test:desktop:work`。

### Phase 2：体验增强
- [ ] 在从工作台发出的评论旁显示「待同步」「已同步」「同步失败」，直接使用现有 `syncState`。远端确认成功后标记「已同步」，失败时可在原评论处重试，并沿用 §6 的 `cid` 对账。
- [ ] 任务进入「待验收」或「需澄清」时，由大肥鱼通过现有的工作提醒（`work.notice`）通知。侧栏角标沿用 §7 的任务入口提示。

### Phase 3：抽象泛化与生态扩展
- [ ] 接入第二个具体 Adapter（如 GitLab 或 Linear），验证核心层与 UI 零 Git 泄漏；
- [ ] 评估旧 `work.issues` 迁移或退役，以及按需扩展交互看板快照。

### 关键验收标准
1. 绑定本地 Git 项目后，本机 `gh` 已登录时无需填仓库和 Token 即可自动识别并同步指定 `assignee` 的 Issue（自动过滤 PR）。
2. 首次开启「自动接单」时，存量历史 Issue 仅进入 `inbox` 不自动派发；新指派 Issue 自动建独立 Worktree 与分支执行，完成后自动发表带 `[Agent]` 标识的关键结果评论，且绝不自激二次触发。
3. Agent 全程只在任务分支 commit；用户核对提交后点击「验收通过 · 创建 PR」一键推送分支并幂等建 PR（若上次建 PR 后本机崩溃，重试能自动找到已有 PR 并补齐 `done` 状态），且后续轮询不会把已建 PR 的 `done` 任务重新拉回待处理。
4. 自动续跑的评论作者严格绑定到本机已验证的 `authenticatedUser`（而非可编辑配置字段）；用户在本地或 GitHub 回复（包括 `running` 期间补充的评论）不会丢失，能唤醒原会话在原分支继续修改；在聊天会话内手动插话不刷远端评论。
5. 非 Git 目录可手动选择 Adapter 正常同步与新建 Issue，并按文件变更与评论验收关闭。
6. 项目会话中 Agent 可通过 `"$CHONKYFISH_TASK" list/read/create/comment/report` 自主操作任务，且任务派发出的会话无法递归自动派发新任务。
7. Issue 正文与评论复用 `MessageBody`，代码块、表格、Mermaid 与文件行号跳转预览均与主会话一致。
8. 停用或未授权 `work.tasks` 插件时，前端入口、`$CHONKYFISH_TASK` 注入、macOS/Windows 原生桥与后端服务三层门禁全部生效；重新启用后数据完整恢复。
