# ChonkyFish（大肥鱼）功能回归测试文档

本文档规定每次修改代码后的**自动化回归入口**与**人工/实机回归检查项**，与 [feature-module-inventory.md](feature-module-inventory.md) 一一对应。

---

## 一、回归原则与环境边界

1. **绝不污染真实数据**：所有自动化测试必须使用临时目录（`mkdtempSync(join(tmpdir(), ...))`）和本地假 HTTP/SSE 服务；严禁在测试中修改 `~/.dsh/chonkyfish/` 或 `~/.chonkyfish/`。
2. **先单测、再联调、后实机**（遵循 `AGENTS.md`）：
   - 单测只证明逻辑和本地契约通过，**不能替代**真实 DSH 插件重载或 macOS 桌宠窗口实机验收。
   - 改动 DSH Client UI（`app/dsh/ui/**` 或 `app/dsh/build.mjs`）后，必须执行 `npm run build` 重新生成 `client.js`。
   - 改动 DSH Host / 核心模块后，必须重启 DeepSeek Harness；改动桌面端或 macOS 原生壳后，必须重启 `ChonkyFishPet.app`（改动 `.m` 原生源码时需先 `node app/macos/build.mjs`）。
3. **单宿主互斥必测**：共用 `~/.dsh/chonkyfish/` 目录时，若 DSH 正在运行，桌面端必须进入只读观察模式且禁止一切写入。

---

## 二、快速回归矩阵（按改动范围选跑）

| 改动区域 | 必跑命令 | 说明 |
| --- | --- | --- |
| 桌面端全部模块（对话 / 工具 / ABS / 主动 / 日程 / 页面） | `npm run test:desktop` | 覆盖 `run-pi-host`、`run-runtime`、`run-tools`、`run-abs-proactive`、`run-memory-events`、`run-settings-voice-tasks`、`run-pages`、`run-page`（含前端挂载检查） |
| 模型厂商 / 外部 MCP / Google OAuth | `npm run test:connections` | 校验流式解析、模型目录拉取、密钥脱敏保留、MCP JSON-RPC 与 OAuth PKCE |
| 路径 / 路由 / 配置常量 (`core/contracts/spec.js`) | `npm run test:resources` | 校验资源规格投影与配置消毒 |
| 内部日程 (`core/modules/schedule` / `adapters/schedule`) | `npm run test:schedule` | `next-fire`、退避算法、服务持久化、定时器投递 |
| 日记 (`core/modules/diary`) | `npm run test:diary` | 每日 Markdown 读写与字数上限 |
| 主动消息 (`core/modules/proactive`) | `npm run test:proactive` | Revisit 规划 + 活跃会话投递与未读计数边界 |
| ABS 行为引擎 (`core/modules/abs`) | `npm run test:abs` | 休息/时钟/免疫曲线/行动选择/活动库/HTTP/Client 全套 |
| 事件引擎 / 记忆 / 技能 / 感知 / 社交 / 迁移 | `npm run test:event-engine:all` / `test:memory` / `test:skills` / `test:perception` / `test:social` / `test:migration` | 按改动模块对应执行 |
| 语音 / 后台任务 / 首次设置 / 人格 / 头像 | `npm run test:voice` / `test:tasks` / `test:hello` / `test:persona` / `test:avatar` | 注：`test:hello` 与 `test:voice` 各有 1 个 DSH 仓内既有基线失败项，见第六节 |
| 跨多模块重大改动 | `npm test && npm run test:desktop` | 全量回归（耗时较长，按需执行） |

---

## 三、分模块回归检查项（自动化 + 实机）

按 [feature-module-inventory.md](feature-module-inventory.md) 模块编号逐项核对。各模块独立回归用例与实测记录目录位于 `docs/regression/<模块目录>/`（已率先完成 [MOD-01-chat](regression/MOD-01-chat/README.md) 的 Computer-Use 实操回归）。

### 1. 模型接入、外部 MCP 与基础设施（`INF-01` ~ `INF-06`）

- **自动化**：`npm run test:connections && npm run test:resources && npm run test:platform`
- **实机回归（桌面端 & DSH）**：
  1. 打开「模型厂商」页：选中 DeepSeek 卡片，按 `⌘V` 粘贴真实 `sk-...` 密钥，确认实时出现「已输入新密钥 …（N 位）」指纹提示，点「隐藏/显示」核对无误。
  2. 点击「拉取模型」能拉出可用模型列表；点「保存配置」后再点「试一句」，返回成功回复且无卡片横向溢出。
  3. 修改「API 根地址」或切换模型名且密钥框留空保存时，仍沿用已保存密钥。
  4. 顶部「当前对话模型」和悄悄话页顶栏下拉切换默认模型后，下一轮对话使用新模型。
  5. 打开「外部 MCP」页：保存 Google OAuth 客户端后点击某服务右侧「连接」，完成授权回跳，点「工具」能列出远程工具；自定义 HTTP / stdio 服务增删与探测正常。

### 2. 悄悄话、持久化与工具循环（`MOD-01`、`MOD-16`）

- **自动化**：`npm run test:desktop` 中的 [run-runtime.mjs](../app/desktop/tests/run-runtime.mjs)、[run-tools.mjs](../app/desktop/tests/run-tools.mjs)、[run-page.mjs](../app/desktop/tests/run-page.mjs)
- **实机回归（桌面端重点）**：
  1. 进入 `/page?view=chat`：顶部头像、右侧鱼鱼立绘、贝壳余额正常显示，控制台无 JS 异常。
  2. 发送消息：发送后**停留在悄悄话页**（不发生 `<form>` 原生提交跳回 `/page`），流式回复正常显示，发送按钮禁用/恢复正确。
  3. 离开悄悄话去「日记」或关闭窗口，再重新点开悄悄话，或重启桌宠后再打开：**历史消息仍在**，不是新对话；继续发消息模型记得上文。
  4. 点击「新对话」确认后，当前会话归档，对话清空。
  5. 让鱼鱼在工作区读写文件或运行简单命令（如「看看小鱼塘里有什么」），能真实调用 `bash`/`read`/`write`/`web_search`/`mcp__*` 并给出真实结果。

### 3. 零花钱、人格设定与首次引导（`MOD-02`、`MOD-14`）

- **自动化**：`npm run test:persona`、`npm run test:hello`（前 7 项）
- **实机回归**：
  1. 「零花钱」小卖部投喂后贝壳余额扣减，刷新页面/重启后仍生效；账本记录完整。
  2. 「人格设定」修改鱼鱼名称、补充人格或个人档案目录保存后，下一轮对话生效。

### 4. 内部日程与日记（`MOD-03`、`MOD-04`）

- **自动化**：`npm run test:schedule && npm run test:diary`、`npm run test:desktop`
- **实机回归**：
  1. 在悄悄话让鱼鱼用 `fish_schedule` 创建一条 1 分钟后的 `once` 测试提醒。
  2. 打开「日程」独立页（`/desktop/schedule`），能看到刚才创建的日程（标题、规则、`nextFireAt`）。
  3. 到点后，主会话悄悄话页面自动收到鱼鱼发来的回应（隐藏旁白触发），且不会把系统旁白本身当成主人气泡显示。
  4. 触发/让鱼鱼写一篇今日日记后，「日记」页能立即读到对应日期 Markdown 内容。

### 5. ABS 与主动搭话（`MOD-05`、`MOD-06`）

- **自动化**：`npm run test:abs && npm run test:proactive && node app/desktop/tests/run-abs-proactive.mjs`
- **实机回归**：
  1. 打开「ABS 实验台」（`/page?view=abs`），查看驱动力、免疫曲线、活动记录加载正常。
  2. 发送唤醒动作（`wake`）触发一次社交/探索行动：若当前未在忙碌对话，鱼鱼在悄悄话回复且动作记录落地；确认内部行动提示未冒充主人气泡。
  3. 触发 `POST /chonkyfish/proactive` 主动搭话：悄悄话页聚焦时未读不自增；离开主聊天或后台聚焦变化符合预期；无活跃会话时返回拒绝。

### 6. 技能、事件引擎与记忆（`MOD-07`、`MOD-08`、`MOD-09`）

- **自动化**：`npm run test:skills && npm run test:event-engine:all && npm run test:memory && node app/desktop/tests/run-memory-events.mjs`
- **实机回归**：
  1. 打开「技能」独立页（`/desktop/skills`），能查看含 `memory` 在内的技能列表、正文与历史版本，并测试导出/导入 JSON。
  2. 进行几轮包含生活事件的对话并等待提取周期后，打开「感知」页（`/page?view=sense`），能看到新抽取的事件记忆。

### 7. 社交、桌面活动感知与后台任务（`MOD-10`、`MOD-11`、`MOD-15`）

- **自动化**：`npm run test:social && npm run test:perception && npm run test:tasks`、`run-tools.mjs`、`run-settings-voice-tasks.mjs`
- **实机回归**：
  1. 打开「社交」页（`/page?view=social`）：收件箱、已绑定主人身份、桥接状态正常展示；已绑定主人私聊可投递进桌面会话并自动回投。
  2. 让鱼鱼使用 `fish_task_start` 启动后台任务，主会话不卡死，任务结束后结果通过旁白汇报到悄悄话。

### 8. 设置、迁移导入导出与语音（`MOD-12`、`MOD-13`）

- **自动化**：`npm run test:migration && npm run test:voice`（排除既有基线问题）、`node app/desktop/tests/run-pages.mjs`、`node app/desktop/tests/run-settings-voice-tasks.mjs`
- **实机回归**：
  1. 打开「设置」独立页（`/desktop/settings`）：
     - 通用开关可切换并持久化。
     - 语音 Tab 可保存配置；如配置了阿里云 `aliyun-qwen-tts`，试听按钮可发声。
     - 导入导出 Tab 可导出 `.fishpack` 并可校验/取消导入。

### 9. macOS 桌宠壳与双宿主互斥（`MOD-17`、数据隔离）

- **自动化**：`npm run test:avatar`、`node app/desktop/tests/run-page.mjs`
- **实机回归**：
  1. 桌面悬浮立绘拖拽、点击打开主页、菜单栏「显示大肥鱼 / 退出」与头像动画切换流畅。
  2. **共用 DSH 只读验证**：在 DSH 打开时启动桌面宠，主页徽章显示「共用 DSH · 只读观察」，状态/ABS/设置/日程/技能页均可看不可改（写接口返回 409）。关闭 DSH 后重启桌宠，恢复「共用 DSH · 桌面托管」。

---

## 四、DSH 仓内既有基线差异说明

以下两项为本仓库在接入桌面版之前即存在的既有基线失败，回归判断时需知悉：

1. `app/dsh/ui/hello/tests/run-gate.mjs`（`npm run test:hello` 最后一步）：`app/dsh/build.mjs` 当前已注册 10 个面板，该旧测试断言数量为 8。
2. `app/dsh/client/voice/tests/run-client-startup.mjs`（`npm run test:voice` 中途项）：在 Node 环境加载 `client.js` 报 `ReferenceError: setInterval is not defined`。

---

## 五、标准发版前一键执行命令

```bash
# 1. 如改过 DSH UI：重新构建 client.js
npm run build

# 2. 桌面版 + 连接 + 核心基础回归
npm run test:desktop && npm run test:connections && npm run test:resources && npm run test:schedule && npm run test:diary && npm run test:proactive && npm run test:abs

# 3. 仅改过 app/macos/Sources 时：重新编译安装桌面端
node app/macos/build.mjs && rm -rf "$HOME/Applications/ChonkyFishPet.app" && cp -R app/macos/.build/ChonkyFishPet.app "$HOME/Applications/ChonkyFishPet.app"
```
