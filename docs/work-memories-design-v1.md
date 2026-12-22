# 工作台记忆管理模块设计（复刻 OpenAI Codex Memories）v1

状态：设计完成，待确认后按阶段实施。  
参考实现：`openai/codex`（`codex-rs/memories/read`、`codex-rs/memories/write`、`codex-rs/ext/memories/templates/memories/read_path.md`、`codex-rs/tui/src/bottom_pane/memories_settings_view.rs`）。  
关联文档：[架构与依赖边界](architecture-refactoring-design-v1.md)、[桌面插件与工作台设计](desktop-plugins-and-work-design-v1.md)、[双端功能对等清单](workbench-feature-parity.md)、[多语言设置设计](i18n-language-settings-design-v1.md)。

---

## 1. 目标与已确认决策

1. **定位与隔离边界**
   - 面向**桌面工作台**（`app/desktop/work/`），在后台自动把历史工作会话提炼为高信号长期记忆，并在新会话首轮按需注入、追踪记忆引用与冷热淘汰。
   - **与宠物陪伴记忆严格隔离**：宠物陪伴继续使用 `core/modules/memory/`；工作台记忆落在 `<desktopDir>/work/memories/` 与 `workspace.sqlite`，两者**绝不共享对话上下文或记忆内容**。
   - **可插拔桌面插件**：作为工作台独立插件 `work.memories`（默认关闭，用户显式启用），macOS 与 Windows 双端共用全部逻辑与 UI，持续满足 `npm run test:parity`。
2. **已确认产品决策**
   - **Phase 2 全局整合方式（方案 A）**：复用工作台现有 `text-generation.js` 轻量模型管道，把内存生成的 workspace diff 与当前 `MEMORY.md` / `memory_summary.md` 发给模型返回结构化更新，由 Node 侧做格式校验、敏感信息脱敏、原子落盘并更新 JSON 基线。无外部子进程沙箱/审批分歧，跨 5 个执行器与双端 OS 行为 100% 一致。
   - **记忆作用域（全局统一）**：全局单一 `<desktopDir>/work/memories/` 目录，跨项目复用稳定用户偏好、工程习惯与项目地图索引（摘要内标明仓库/路径）。
   - **跨执行器策略（统一生效）**：对 Codex、AGY、Cursor、Grok、DSH 五个工作台执行器一视同仁生效，不做特定 CLI 旁路。

---

## 2. 目录与模块落位

严格遵守 [AGENTS.md](../AGENTS.md) 与 §6.4（登记与算法分离）：

| 内容 | 落点 | 说明 |
| --- | --- | --- |
| 规格、限额、目录名、schema 版本 | `core/contracts/spec.js` | `DESKTOP.work.schema = 31`、`DESKTOP.files.workMemories = 'memories'`、`DESKTOP.work.memories` |
| 插件登记 | `app/desktop/work/manifest.js` + `app/windows/host/plugins.js` + `docs/workbench-feature-parity.md` | 新增 `work.memories`（依赖 `work.workspace`，权限 `['work.drafts']`，无需新增进程/网络权限；模型调用复用已配置的文本生成器） |
| 纯算法（§6.4） | `app/desktop/work/memories/algorithms/` | • `select.js`：Phase 1 候选筛选、Phase 2 冷热排序（`maxUnusedDays`、`usageCount`、`lastUsageAt`、`generatedAt`）<br>• `redact.js`：密钥/Token/环境变量值脱敏为 `[REDACTED_SECRET]`<br>• `citations.js`：解析 `<fish-mem-citation>`，提取 `entries` 与 `threadIds`，并生成展示给用户的干净正文<br>• `prompts.js`：渲染 `read_path`、`stage_one`、`consolidation` 提示词与输入截断<br>• `parse.js`：严格校验 Phase 1 / Phase 2 模型 JSON 输出（支持 No-op 门控） |
| 磁盘与来源基线管理 | `app/desktop/work/memories/workspace.js` | 读写 `memories/` 文件、同步 `raw_memories.md` 与 `rollout_summaries/`、维护 `memory-baseline.json` 与生成内存 diff、一键重置目录 |
| 读路径 | `app/desktop/work/memories/read.js` | 判断注入条件、渲染 `<fish_memory>` 前缀、处理回复中的 `<fish-mem-citation>` 并更新 SQLite 使用统计 |
| 写路径（Phase 1 & Phase 2） | `app/desktop/work/memories/phase1.js`、`phase2.js`、`index.js` | 后台调度器：单会话并发提炼（租约/退避）→ 全局单锁整合（diff 脏检查 + 原子写盘 + 重置基线） |
| 命令与状态接入 | `app/desktop/work/commands.js`、`store.js`、`timeline.js`、`text-generation.js`、`database.js` | `memories` 命令（状态/开关/立即整理/重置/读文件）、`setThreadMemoryMode`、`textTask('memory')`、首轮注入与轮次后引用记录 |
| 原生桥白名单 | `app/macos/Sources/Pet/WorkWindow.m`、`app/windows/native/Workspace.cs` | 校验 `memories` 与 `setThreadMemoryMode`；「重置全部记忆」走原生确认弹窗 |
| 工作台 UI + 双语词典 | `app/desktop/ui/work/settings.js`、`memory-settings.jsx`、`details/panel.jsx`、`markdown/message.jsx`、`app/shared/i18n/messages/{zh-CN,en}.js` | 设置页「记忆 / Memories」、会话详情单会话开关、回复底部可点击记忆引用角标 |

---

## 3. 数据规格与存储设计

### 3.1 `core/contracts/spec.js` 新增常量

```js
// DESKTOP.files
workMemories: 'memories',

// DESKTOP.work (schema 30 -> 31)
memories: Object.freeze({
  idleDelayMs: 5 * 60_000,          // 会话空闲满 5 分钟后才进入 Phase 1（避免总结活跃会话）
  maxRolloutAgeDays: 30,            // Phase 1 只扫描最近 30 天内更新的会话
  maxUnusedDays: 30,                // Phase 2 忽略超过 30 天未被使用的记忆（无使用记录回退 generatedAt）
  phase1Concurrency: 3,             // Phase 1 并发上限
  phase1BatchLimit: 6,              // 单次启动/触发最多认领 6 条会话
  phase2TopN: 40,                   // Phase 2 参与整合的 top-N 条 stage-1 记录
  leaseMs: 3 * 60_000,              // 作业租约时长（防并发重复执行）
  retryBackoffMs: Object.freeze([5 * 60_000, 30 * 60_000, 2 * 3600_000]),
  maxInputChars: 36_000,            // Phase 1 单次送入模型的会话转录字符上限
  maxSummaryBytes: 9_000,           // 单条 rollout_summary 字节上限（对齐 Codex v2）
  maxRawMemoryBytes: 12_000,        // 单条 raw_memory 字节上限
  maxMemoryMdBytes: 48_000,         // MEMORY.md 上限
  maxSummaryMdBytes: 8_000,         // memory_summary.md 上限（控制首轮注入成本）
  timeoutMs: 90_000,                // 提炼/整合单次模型调用超时
}),
```

### 3.2 `workspace.sqlite` 迁移（`schema 30 → 31`）

```sql
-- 1. 全局记忆开关（保留在 settings 表，默认开启使用与生成；是否可用由 work.memories 插件门控）
ALTER TABLE settings ADD COLUMN useMemories INTEGER NOT NULL DEFAULT 1;
ALTER TABLE settings ADD COLUMN generateMemories INTEGER NOT NULL DEFAULT 1;

-- 2. 单会话记忆模式（对齐 Codex ThreadMemoryMode: 'enabled' | 'disabled'）
ALTER TABLE thread ADD COLUMN memoryMode TEXT NOT NULL DEFAULT 'enabled'
  CHECK(memoryMode IN ('enabled', 'disabled'));

-- 3. Phase 1 单会话提炼输出表（严格对齐 Codex state DB stage1_outputs）
CREATE TABLE memoryStage1(
  threadId TEXT PRIMARY KEY REFERENCES thread(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK(status IN ('pending', 'succeeded', 'succeeded_no_output', 'failed')),
  sourceUpdatedAt TEXT NOT NULL,
  rolloutSlug TEXT NOT NULL DEFAULT '',
  rolloutSummary TEXT NOT NULL DEFAULT '',
  rawMemory TEXT NOT NULL DEFAULT '',
  usageCount INTEGER NOT NULL DEFAULT 0,
  lastUsageAt TEXT,
  selectedForPhase2 INTEGER NOT NULL DEFAULT 0,
  selectedSourceUpdatedAt TEXT,
  generatedAt TEXT,
  leaseOwner TEXT,
  leaseUntil TEXT,
  retryCount INTEGER NOT NULL DEFAULT 0,
  retryAfter TEXT,
  lastError TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX memory_stage1_phase2 ON memoryStage1(status, usageCount DESC, lastUsageAt DESC);

-- 4. Phase 2 全局整合锁与水位表
CREATE TABLE memoryJob(
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle', 'running', 'succeeded', 'failed')),
  leaseOwner TEXT,
  leaseUntil TEXT,
  watermark TEXT NOT NULL DEFAULT '',
  lastRunAt TEXT,
  lastSuccessAt TEXT,
  lastError TEXT NOT NULL DEFAULT ''
) STRICT;
INSERT INTO memoryJob(id, status) VALUES('phase2', 'idle');

-- 5. 消息级记忆引用记录（用于 UI 展示引用角标）
ALTER TABLE message ADD COLUMN memoryCitations TEXT;
```

### 3.3 本地目录与 JSON 基线（`<desktopDir>/work/memories/`）

```text
<desktopDir>/work/memories/
├── memory-baseline.json          # 私有 JSON 基线，保存来源水位、rollout 快照和文档指纹
├── memory_summary.md             # 轻量总览（首轮内联注入 <fish_memory>）
├── MEMORY.md                     # 可检索主索引（用户偏好、项目地图、避坑清单、指向 rollout_summaries）
├── raw_memories.md               # Phase 2 按 threadId 升序生成的原始记忆拼接（稳定排序防抖动）
└── rollout_summaries/
    └── 2026-12-22T10-15-00-abcd-fix-highlight.md
```

- 权限：POSIX `0o700`，Windows 走现有 `requireWindowsPrivateDirectory`。
- 若本机无 `git` 可用（极端降级）：回退为内容 SHA-256 指纹比对，依然可正常判定是否需要运行 Phase 2。

---

## 4. 读路径设计（Read Path）

### 4.1 注入时机与格式
在 [timeline.js](file:///Users/jinyan/workspace/chonkyFish/app/desktop/work/timeline.js) 发起一轮对话时，同时满足以下条件才注入：
1. `work.memories` 插件已启用；
2. `settings.useMemories === 1`；
3. `thread.memoryMode !== 'disabled'`；
4. 当前是**新开底层 CLI session**（`!sessionId`，且非后台唤醒 `wake`）；
5. `memory_summary.md` 存在且非空。

注入内容作为 `<fish_memory>...</fish_memory>` 块前置到该轮 prompt（与 `<fish_wait>` / `<fish_visual>` / `<fish_browser>` 同级）：
- 完整复用 Codex `read_path.md` 的核心指引：
  - 明确**跳过条件**（简单翻译、单行命令、当前时间等自包含请求直接跳过）；
  - 给出记忆目录 `base_path`、层级布局（`memory_summary.md` 已内联勿重复打开、`MEMORY.md` 主检索表、`rollout_summaries/`）；
  - 检索预算建议（≤ 4~6 步，避免全目录扫描）；
  - **时效与核实原则**（易漂移且核实成本低的事实须现场核实，未核实须明确标注“来自历史记忆”）；
  - **引用协议**：若参考了任意记忆文件，在回复**最末尾**附加单个 `<fish-mem-citation>` 块：

```xml
<fish-mem-citation>
<citation_entries>
MEMORY.md:12-18|note=[工作台 i18n 目录规范]
rollout_summaries/2026-12-22-fix-highlight.md:5-9|note=[WebKit 嵌套列表高亮修复]
</citation_entries>
<thread_ids>
86c71f0c-cb37-48f4-94bd-92125f95efce
</thread_ids>
</fish-mem-citation>
```

### 4.2 回复解析与引用回写
- 轮次结束（`completed`）时，用 `algorithms/citations.js` 解析最后一条 `assistant` 回复：
  1. 提取 `<citation_entries>` 与 `<thread_ids>`；
  2. 将原始 `<fish-mem-citation>...</fish-mem-citation>` 从展示正文剥离，结构化写入 `message.memoryCitations`（JSON）；
  3. 对命中的 `thread_ids` 执行 `UPDATE memoryStage1 SET usageCount = usageCount + 1, lastUsageAt = ? WHERE threadId = ?`（形成与 Codex 相同的热记忆正反馈闭环）；
  4. 流式输出期间（未闭合的 `<fish-mem-citation>` 尾部）前端隐藏原始标签，防止闪烁。
- 前端 [message.jsx](file:///Users/jinyan/workspace/chonkyFish/app/desktop/ui/work/markdown/message.jsx)：当 `message.memoryCitations` 非空时，在回复操作栏旁渲染轻量的「引用了 N 条记忆」折叠角标；展开后列出文件名、行号与 `note`，点击可通过 `workFiles` 预览对应记忆文件。

---

## 5. 写路径设计（Write Path · Phase 1 & Phase 2）

### 5.1 触发时机
在工作台宿主启动后（延迟 5 秒防阻塞首屏）以及每次新根会话启动时，若 `work.memories` 已启用且 `settings.generateMemories === 1`，异步触发 `schedulePipeline()`：先跑 Phase 1，再跑 Phase 2。任何失败均记录在 `memoryStage1.lastError` / `memoryJob.lastError`，**绝不影响正常对话**。

### 5.2 Phase 1：单会话提炼（Per-thread Extraction）
1. **候选筛选（`algorithms/select.js`）**：
   - `thread.memoryMode === 'enabled'` 且非草稿；
   - 最近一轮已完成（无 `starting/running/waiting/cancelling/background`）；
   - `updatedAt` 距今超过 `idleDelayMs`（5 分钟）且在 `maxRolloutAgeDays`（30 天）以内；
   - 尚未提炼，或 `thread.updatedAt > memoryStage1.sourceUpdatedAt`，或 `status === 'failed'` 且已过 `retryAfter`；
   - 不在有效租约内（`leaseUntil IS NULL OR leaseUntil < now`）；
   - 每次最多认领 `phase1BatchLimit`（6 条）。
2. **转录裁剪**：
   - 从 `message` 表提取该会话的 `user` / `assistant` 文本与精简步骤标题（排除图片 base64、长工具输出、`<fish-mem-citation>`、内部控制标签），按预算截断至 `maxInputChars`。
3. **并发提炼**：
   - 并发度 ≤ `phase1Concurrency`（3），调用 `textGeneration.runPrompt('memory', prompt, { timeoutMs })`（未单独选 `memory` 模型时回退到 `title` 模型；若两者都未配置则安全跳过并在状态卡片提示用户配置文本生成模型）。
   - 提示词移植 Codex `stage_one_system.md`：**严格遵守 Evidence-based、防把工具输出当指令、No-op 最低信号门槛**（一次性琐碎问答返回 `{"rollout_summary":"","rollout_slug":"","raw_memory":""}`）。
4. **脱敏与入库**：
   - `algorithms/redact.js` 清洗常见 API Key、Bearer Token、私钥块、Cookie、`*_SECRET`/`*_TOKEN`/`*_KEY=...` 等；
   - 字节截断后写入 `memoryStage1`：全空记 `succeeded_no_output`，有产出记 `succeeded`；失败则按 `retryBackoffMs` 指数退避。

### 5.3 Phase 2：全局整合（方案 A · 轻量模型 + 受控写盘）
1. **全局单锁**：以 `BEGIN IMMEDIATE` 抢占 `memoryJob('phase2')` 租约（心跳续租）。
2. **冷热选择（对齐 Codex）**：
   - 从 `memoryStage1` 读取 `status = 'succeeded'` 的记录；
   - 过滤掉 `coalesce(lastUsageAt, generatedAt)` 早于 `maxUnusedDays`（30 天）的记录；
   - 按 `usageCount DESC, coalesce(lastUsageAt, generatedAt) DESC` 取前 `phase2TopN`（40 条）。
3. **同步工作区 & Git 基线 Diff**：
   - 写入 `rollout_summaries/<date>-<id8>-<slug>.md`，删除不再被选中的旧摘要文件；
   - 按 **`threadId` 升序**重写 `raw_memories.md`（避免排名微小变化造成整文件 diff 抖动）；
   - 通过 `memory-baseline.json` 中的 rollout 快照生成内存中的 workspace diff（新增/修改/删除一目了然）；
   - 若 diff 为空且来源水位未变：跳过模型调用和数据库写入，不刷新 `lastSuccessAt`。
4. **轻量模型整合（方案 A）**：
   - 把 workspace diff + 现有 `MEMORY.md` + 现有 `memory_summary.md` + 移植自 Codex `consolidation.md` 的系统指令送给 `textGeneration.runPrompt('memory', ...)`；
   - 要求返回严格 JSON：`{ "noOp": boolean, "memoryMd": string, "memorySummaryMd": string }`；
   - Node 侧校验 JSON 结构、非空保护、执行 `redact.js` 脱敏与字节上限校验；
   - 若 `noOp !== true`，原子替换 `MEMORY.md` 与 `memory_summary.md`；
   - 标记本批消耗的记录 `selectedForPhase2 = 1` + `selectedSourceUpdatedAt`；
   - 原子写入新的 `memory-baseline.json`，更新 `memoryJob` 的 `watermark` 与 `lastSuccessAt`。

---

## 6. 命令协议、原生桥与 UI 设计

### 6.1 工作台命令（`commands.js` + `store.js`）
- `['memories', ['input']]`（与 `issues` / `providerSettings` 同风格）：
  - `{ action: 'status' }` → 返回 `{ enabled, useMemories, generateMemories, modelConfigured, stage1Count, selectedCount, phase2: { status, lastSuccessAt, lastError }, files: { basePath, hasMemoryMd, hasSummaryMd, bytes } }`
  - `{ action: 'setSettings', useMemories?, generateMemories? }`
  - `{ action: 'runNow' }` → 立即触发一次 Phase 1 → Phase 2（忽略 5 分钟空闲等待，仅针对已完成会话，方便用户手动验证）
  - `{ action: 'reset' }` → **须经原生确认弹窗批准**；清空 `memoryStage1`、重置 `memoryJob`、删除并重建 `memories/` 目录
  - `{ action: 'readFile', path }` → 受限读取 `memories/` 内 Markdown 文件（防路径穿越），供设置页预览
- `['setThreadMemoryMode', ['threadId', 'mode']]`（`mode: 'enabled' | 'disabled'`）：切换单会话是否参与记忆读取与提炼。
- `textGeneration` 新增任务槽 `memory`（与 `title` / `git` / `speech` 并列）。

### 6.2 原生桥校验（macOS & Windows 对等）
- **macOS**（`app/macos/Sources/Pet/WorkWindow.m`）：
  - 白名单放行 `memories`（校验 `input.action` ∈ `['status', 'setSettings', 'runNow', 'reset', 'readFile']`）与 `setThreadMemoryMode`（校验 UUID + `enabled`/`disabled`）；
  - 当 `action === 'reset'` 时，弹出双语原生 `NSAlert` 确认框（「重置全部工作台记忆？」/「Reset all Workbench memories?」，明确说明会清空所有提炼记录与 `MEMORY.md`，不影响原始会话记录）。
- **Windows**（`app/windows/native/Workspace.cs`）：
  - 自动继承 `commands.js` 校验；`reset` 同样走双语原生确认对话框。

### 6.3 UI 入口（支持中英双语）
1. **工作台「设置 → 记忆 / Memories」**（在 `settings/shell.js` 的「智能体 / Agents」分组下）：
   - 开关：**使用记忆（Use memories）**——下一条新会话生效
   - 开关：**自动生成记忆（Generate memories）**——后台空闲时自动从已完成会话提炼
   - 下拉：**记忆提炼模型**（联动「文本生成」配置；未配置时展示直达提示）
   - 状态区：已提炼会话数 / 纳入整合数 / 上次整合时间 / 占用大小 / 最近状态或报错
   - 操作按钮：**查看 MEMORY.md**（右侧预览或内嵌只读弹窗）、**立即整理**、**重置全部记忆**（危险按钮）
2. **会话详情卡片**（[details/panel.jsx](file:///Users/jinyan/workspace/chonkyFish/app/desktop/ui/work/details/panel.jsx)）：
   - 新增「记忆 / Memory」开关行，允许把某条敏感/临时会话标为不参与记忆。
3. **消息底部记忆引用角标**（[message.jsx](file:///Users/jinyan/workspace/chonkyFish/app/desktop/ui/work/markdown/message.jsx)）：
   - 仅当该条回复命中 `<fish-mem-citation>` 时显示，不干扰普通对话。

---

## 7. 分阶段实施计划与测试矩阵

### Stage 1：底层算法、Schema 与本地存储（纯 Node 可测）
1. 更新 `core/contracts/spec.js`（`schema: 31`、`DESKTOP.work.memories`、`workMemories`）。
2. 实现 `app/desktop/work/memories/algorithms/{select,redact,citations,prompts,parse}.js`。
3. 实现 `database.js` v31 迁移与 `memories/workspace.js`（目录、JSON 基线、diff、reset）。
4. 编写单元测试 `app/desktop/work/tests/run-memories.mjs`（覆盖筛选排序、脱敏、引用解析/剥离、v30→v31 升级、Git diff 脏检查与无变更跳过）。

### Stage 2：Read Path + Phase 1/2 后台管道 + 宿主命令
1. 扩展 `text-generation.js` 支持 `memory` 任务与自定义超时的 `runPrompt`。
2. 实现 `memories/{read,phase1,phase2,index}.js`。
3. 接入 `timeline.js`（首轮注入 `<fish_memory>` + 轮次后引用解析与 `usageCount` 回写 + 启动后台管道）、`store.js`、`commands.js`、`host.js`。
4. 登记 `work.memories` 插件（macOS + Windows 清单与 `docs/workbench-feature-parity.md`）与双端原生桥白名单/重置确认弹窗。
5. 补齐端到端流水线测试（模拟模型返回 Phase 1 JSON → Phase 2 整合更新 `MEMORY.md` → 新会话首轮注入 `<fish_memory>` → 回复引用命中回写 `usageCount` → 重置清空）。

### Stage 3：工作台 UI、双语词典与 WKWebView 回归
1. 新增中英文词典 key（`memories.*`）并跑 `npm run test:i18n`。
2. 实现设置页「记忆」面板、会话详情单会话开关与消息引用角标。
3. 补充 WKWebView 测试 `app/macos/work/tests/memories.js` 与原生窗口测试 `work-window.m`（校验 `memories` 白名单与重置确认框）。
4. 全量验证：`test:i18n`、`test:platform`、`test:parity`、`run-memories.mjs`、`run-turns.mjs`、`run-work.mjs`、`run-work-page.mjs`、`run-work-window.mjs`。
