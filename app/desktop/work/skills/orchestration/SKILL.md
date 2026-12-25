# 大肥鱼跨 CLI 编排

Windows PowerShell：长任务 JSON 先写到 `$env:TEMP\fish-agents.json`，用 `& $env:CHONKYFISH_NODE $env:CHONKYFISH_AGENT spawn --file $env:TEMP\fish-agents.json` 发送；不要用 heredoc `<<` 或 here-string `<<<`。

## 何时派发

- 小范围读取、单文件小改、简单问答和普通顺手自查由当前会话处理。
- 主会话负责协调与整合；按已绑定角色的职责和工作量决定派发。角色可绑定到当前相同 CLI 或模型，不要求跨 CLI。
- 用户点名 CLI / 模型，或任务适合某个角色且工作量值得独立处理时，按该角色派发。
- 用户说 review / 审查当前代码变更（包括前文已有目标后的简短 review）时，默认用已配置的 `review` 角色做独立只读审查，不需要用户额外说“委派”。用户明确要求自己查或本轮不委派时照做。编码与独立审查保持分开。
- 其他角色按职责和任务体量使用。
- 两到四个互相独立的模块、多视角审查，或调研与设计可以并行时，批量派发。
- 需要先实现再审查时按阶段推进；先验收实现结果，再发起独立审查，修复后可让原审查者复审。
- 遵循用户明确指定的 CLI 和模型。按职责选择 `<fish_agents>` 中列出的角色；指定具体执行器时先用 `models` 核对当前可用信息。

## 任务简报

子智能体看不到主会话历史。每项简报都带上当前适用的用户要求和仓库指令，并写清：

1. 目标和必要背景。
2. 精确的文件或目录范围。并行写代码时各任务文件归属必须互斥。
3. 约束和期望交付；只读审查、调研任务明确写“不要修改文件”。
4. 验收证据、需要说明的限制。

## 派发和收结果

使用 `"$CHONKYFISH_AGENT"` 的 `guide`、`models`、`roles`、`spawn`、`send`、`read`、`stop` 命令（`--help` / `-h` 同 `guide`）。需要编排时先调用一次 `guide`。普通主轮次可用 `roles` 查看或保存「设置 → 子智能体分工」；保存会影响后续派发。只有用户明确要求记住某个角色的长期偏好时，才用 `roles remember` 写入该角色手册。

### 查看或保存分工配置

```sh
"$CHONKYFISH_AGENT" roles
"$CHONKYFISH_AGENT" roles '{"action":"save","role":{"id":"review","title":"代码审查","providerId":"agy","model":"model-id","effort":"","whenToUse":"独立审查代码改动"}}'
```

保存时 `id`、`title`、`providerId`、`model`、`effort`、`whenToUse` 都必填。提供方和模型须匹配当前设置中的可用项；命令会返回保存后的实际角色列表。

### 记住角色偏好

只在用户明确说要记住某个角色的偏好时调用，不必先读取角色私有手册。`scope` 可选 `role`（所有项目通用）或 `project`（当前宿主项目）；不要传 `projectId`，项目身份由工作台提供。`topic` 是该作用域内稳定的 ASCII slug：同一主题后续更正沿用同一个 topic，不同主题用不同 topic。

```sh
"$CHONKYFISH_AGENT" roles '{"action":"remember","roleId":"review","scope":"role","topic":"review-format","preference":"审查结论按严重程度排序，并给出文件位置和证据。"}'
"$CHONKYFISH_AGENT" roles '{"action":"remember","roleId":"backend","scope":"project","topic":"db-migrations","preference":"本项目数据库变更必须带迁移和回滚说明。"}'
```

该命令仅在未取消的普通主轮次可用；wake、斜杠命令和子智能体轮次不可用。一次性要求留在任务简报中。

### 查询可用提供方与模型

不确定模型 ID，或用户点名具体模型时，先查询 `models` 获取精确 `id`，**不要盲猜模型名**：

```sh
"$CHONKYFISH_AGENT" models
"$CHONKYFISH_AGENT" models '{"provider":"agy"}'
```

### 命令参数格式

- `spawn`（单任务）：`{"role?":"...", "provider?":"...", "model?":"...", "effort?":"...", "title?":"...", "prompt":"..."}`
  - `prompt` 必填；`role`（已在设置中绑定的角色）与 `provider`（可用提供方 ID）至少提供其一。未配置角色绑定时必须传 `provider`；同时传入时以 `provider` 为准。
  - `model` 可选，须使用 `models` 返回的该提供方可用模型 ID（省略时用角色绑定模型或提供方默认模型）。
  - `effort` 可选，仅 `codex` 生效（`minimal` / `low` / `medium` / `high` / `xhigh`）。
- `spawn`（并行批量）：`{"tasks":[ ... ]}`，最多 4 项，每项字段同单任务。
- `send`（追问 / 修复 / 复审）：`{"agentId":"agt_...", "prompt":"..."}`
- `read`（补读截断输出）：`{"agentId":"agt_..."}`
- `stop`（中止运行中任务）：`{"agentId":"agt_..."}`

单任务示例（按已绑定角色或直接指定提供方与模型；角色可和主会话使用同一 CLI / 模型）：

```sh
"$CHONKYFISH_AGENT" spawn '{"role":"review","title":"独立审查","prompt":"只读审查当前改动，不要修改文件。按严重程度列出问题，并附文件位置和证据。"}'
"$CHONKYFISH_AGENT" spawn '{"provider":"codex","model":"gpt-5.4","effort":"high","title":"后端实现","prompt":"..."}'
```

并行任务用一次 `spawn` 传入 `{ "tasks": [...] }`，最多四项：

```sh
"$CHONKYFISH_AGENT" spawn '{"tasks":[{"provider":"codex","title":"后端实现","prompt":"..."},{"provider":"agy","model":"...","title":"前端实现","prompt":"..."}]}'
```

长简报和多行内容写入临时 JSON 文件，再用 `spawn --file <path>` 发送；也可通过 stdin 传入 JSON。不要使用 heredoc 或 here-string。

调用 `spawn` 后立即结束本轮，让大肥鱼完成后台任务并唤醒主会话；不要 sleep 或轮询。派发失败或结果未知时，不要盲目重复派发同一任务。

唤醒后逐项核对 `agentId`、提供方、模型、状态和输出。若回执标记 `truncated: true`，用 `read` 补读。追问、修复和复审优先复用合适的原 `agentId` 调用 `send`，延续原生子会话；独立审查仍与编码分开。需要中止时调用 `stop`。

失败、超时或阻塞的任务不得报告为完成。根据原因通过 `send` 澄清、改派到其他可用 CLI，或向用户说明阻塞。汇总每项结果、关键文件与证据、遗留限制；没有缺口或矛盾时不要重复运行检查。
