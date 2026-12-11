# MOD-01 对话与人格（悄悄话）功能回归测试

- 对应模块清单：[feature-module-inventory.md](../../feature-module-inventory.md)（`MOD-01`）
- 回归总纲：[regression-testing-guide.md](../../regression-testing-guide.md)
- 核心代码：[app/desktop/page-server.js](../../../app/desktop/page-server.js)、[app/desktop/fish-runtime.js](../../../app/desktop/fish-runtime.js)、[app/desktop/chat-http.js](../../../app/desktop/chat-http.js)、[app/shared/models/agent-loop.js](../../../app/shared/models/agent-loop.js)
- 自动化回归：`node app/desktop/tests/run-runtime.mjs && node app/desktop/tests/run-page.mjs`

---

## 一、Computer-Use 实操回归用例清单

| 用例编号 | 检查项 | 操作步骤（真实浏览器点击 / 输入） | 预期结果 | 最近实测结果（2026-12-11） |
| --- | --- | --- | --- | --- |
| `CHAT-CU-01` | 入口与页面挂载 | 从 `/page` 主页点击「悄悄话」卡片进入 `/page?view=chat` | 顶栏头像、右侧鱼鱼二次元立绘、贝壳余额、顶部模型下拉正常显示；浏览器 `consoleEntries` 无错误；`/desktop/voice-bundle.js` 与 `/runtime.js` 均 200 | ✅ 通过 |
| `CHAT-CU-02` | 发送消息不跳出页面 | 在输入框输入「你好呀，记住密码是小鱼干888」后点击「发送」 | URL 保持 `/page?view=chat`，不触发 `<form>` 原生提交跳回 `/page`；`/desktop/chat/send` 返回 202，经 SSE 实时渲染用户气泡与鱼鱼流式回复 | ✅ 通过 |
| `CHAT-CU-03` | 模型真实连通与工具调用 | 发出包含记忆诉求的消息后等待模型流式结束 | 成功连上当前激活 DeepSeek 模型，鱼鱼先读 `memory` 技能、写文件并回读校验后回复，无 `fetch failed`；状态栏无报错 | ✅ 通过 |
| `CHAT-CU-04` | 页面切换与持久记忆 | 点击顶部「日记」离开悄悄话，再点击「悄悄话」返回 | 原对话气泡与上下文仍完整展示，不会重置成空对话 | ✅ 通过 |
| `CHAT-CU-05` | 新对话归档确认与清空 | 点击右上角「新对话」按钮 | 弹出 `#dfy-confirm` 二次确认框；确认后当前会话归档，对话清空并切换新 `epoch` | ⚠️ 实测发现缺 `#dfy-confirm` 直接重置；已补齐 `#dfy-confirm` DOM 与 `run-page.mjs` 断言 |
| `CHAT-CU-06` | 网络异常可读诊断 | 当 `fetch` 失败或断连时 | 错误气泡携带 `error.cause`（如 `UND_ERR_CONNECT_TIMEOUT` / 原因描述），不再仅显示 `fetch failed` | ✅ 已补充 `agent-loop.js` 与 `fish-runtime.js` 单测覆盖 |

---

## 二、最近一次 Computer-Use 实测记录（2026-12-11 23:19）

- **测试方式**：启动独立临时目录隔离的 `startPageServer`（端口 `56383`，读取已配置的 DeepSeek 模型，不污染 `~/.dsh` 与 `~/.chonkyfish` 真实数据），通过 `preview_open` / `preview_act` / `preview_wait_for` / `preview_snapshot` / `preview_evaluate` 全流程真实点击与输入操作，测试完成后关闭预览标签与临时服务。
- **关键观测**：
  1. 页面挂载：`brand-avatar`、`pet-avatar`（`530x452` 立绘）、`128 贝壳`、「DeepSeek · deepseek-flash」顶栏模型下拉均正常渲染，`consoleEntries` 为空数组 `[]`。
  2. 发送对话与工具闭环：点击发送后停留在 `/page?view=chat`，模型在约 9 秒内完成多轮工具调用（先 `fish_skill` 查记忆规范，再 `write` 写入 `memory/facts.md` 并 `read` 回读校验）并输出完整流式回复。
  3. 切换页面持久化：切往 `/page?view=diary` 再点击「悄悄话」返回，刚才的 1 条用户消息与 2 段鱼鱼回复仍在，未发生重置。
  4. **实测揪出的问题与即时修复**：
     - 点「新对话」时因 `pageHtml` 未包含 `build.mjs` 中的 `#dfy-confirm` 弹窗 DOM，导致未弹出确认框就直接重置会话；已在 [page-server.js](../../../app/desktop/page-server.js) 补回 `#dfy-confirm`，并在 [run-page.mjs](../../../app/desktop/tests/run-page.mjs) 加入断言。
     - 对早先出现过的 `（没连上大脑：fetch failed）` 报错，已在 [agent-loop.js](../../../app/shared/models/agent-loop.js) 与 [fish-runtime.js](../../../app/desktop/fish-runtime.js) 透出底层 `error.cause`（连接超时、TLS/DNS 等具体原因）。
