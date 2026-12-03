# ABS 自主实验进度

试验场：本机 DeepSeek Harness（desktop）。协议见 [protocol.md](./protocol.md)。手册见 [MONITOR_RUNBOOK.md](./MONITOR_RUNBOOK.md)。

## 当前实验（R05 · 独立计时，60× 只加快唤醒）

| 项 | 值 |
|---|---|
| 轮次 | **2026-12-01-R05** |
| 代码 | 已重启 DSH。学习、逛网站、代办回看各自按距自己上次派发计时。学习最短 40 分钟（min≈0.0278），代办和逛网站最短 2 小时（min≈0.0833）。库已是 v6，只剩社交满足度 |
| 旋钮 | 只把 `timeScale` 调到 **60**，让唤醒大约每 10 分钟一次。三个行动的计时仍是真实时间，60 倍不会把 40 分钟变成 40 秒 |
| 窗起点 (UTC) | 2026-12-01T02:15Z（CST 10:15） |
| 窗终点 (UTC) | 2026-12-01T03:00Z（CST 11:00）；`timeScale` 已改回 **1** |
| 起点 | 三个时间信号都是 1 且已就绪；社交缺口也是 1。同分时优先级更高的先选，登记顺序是代办、学习、逛网站，都高于与主人交流 |
| 收束 | cycle [`cycles/2026-12-01-R05.md`](./cycles/2026-12-01-R05.md) |
| 状态 | **closed** |

**禁止**：巡检不得改配置。只有收束任务可以把 `timeScale` 改回 1。

### 巡检记录（R05，只读；CST）

| 时刻 | 倍速 | 回看 value/ready | 学习 value/ready | 逛网站 value/ready | 赢家 | 窗内计数 |
|---|---|---|---|---|---|---|
| 10:32 | 60 | 0.010 / 未达门槛 | 0.003 / 未达门槛 | 1 / ready | 10:17 `review_pending`（1），10:27 `study`（1） | review_pending 1，study 1，browse 0 |
| 10:47 | 60 | 0.021 / 未达门槛 | 0.014 / 未达门槛 | 0.007 / 未达门槛 | 10:37 `browse`（1），10:47 `chat_owner`（1） | review 1，study 1，browse 1，chat_owner 1 |

样本：`4cd03bcf` turn 513 代办回看，只跑了 bash（未验证），社交满足度仍是 0。摘录：「盘点完了，情况挺干净：日程有 3 个每日任务，另加一件今天下午要做的…」。`fcca5c5c` turn 514 学习，只跑了 bash（未验证），社交满足度没上升。摘录：「学习线现在有四条在练，一条还没动：git 的历史整理、说话方式…」。两次间隔约 10 分钟，且都是各自很久没做过之后的第一次，没有短于 40 分钟或 2 小时的连发。下次唤醒约 10:37，按分数应轮到逛网站。

10:37 `08951dca` turn 515 逛网站，分数 1，completed，result=verified。证据：web_search 已验证，两次 web_fetch 未验证，一次 write 已验证。社交满足度仍是 0，这轮没有给社交加分。摘录：「逛到三样，都跟我的记忆难题有关：一个叫 SoMem 的，让 agent 自己整理记忆…」。距上一次学习 10 分钟，学习没有被再次选中。下次唤醒约 10:57。

### R05 收束对比

| 时刻 (CST) | intent | 分数 |
|---|---|---|
| 10:17 | review_pending | 1 |
| 10:27 | study | 1 |
| 10:37 | browse | 1 |
| 10:47 | chat_owner | 1 |
| 10:57 | chat_owner | 0.973 |

学习没有在 40 分钟内再次出现。代办回看、逛网站都只出现一次，距各自上一次都远超 2 小时。没有间隔违规。`timeScale` 已回到 1；mode=active，休息 23:00–08:00，pacing 120 / 10 / 0.65，没有 `explorationScoreFactor`。

## 上一轮（R04 · 60× 看学习/逛网站）

| 项 | 值 |
|---|---|
| 轮次 | **2026-11-30-R04** |
| 旋钮 | 只改 `timeScale` 1→**60**。pacing 仍 120 / 10 / 0.65，休息仍 23:00–08:00 |
| 窗起点 (UTC) | 2026-11-30T06:21Z（CST 14:21） |
| 窗终点 (UTC) | 2026-11-30T08:25Z（CST 16:25），到点必须把 `timeScale` 改回 1 |
| 起点快照 | `snapshots/2026-11-30-R04-start.json` |
| 起点状态 | 社交缺口 0.850；好奇满足度 0.689、缺口 0.016，学习/逛网站未达 0.65 门槛。回看 0.175：上次派发是今天 10:06（CST），约 4 小时前，低于社交 |
| 预期 | 60× 下每次唤醒大约结算 10 个虚拟小时。好奇要从 0.689 掉到约 0.245 才过门槛，大约 11 次唤醒、**约 110 分钟**。过门槛后学习/逛网站分数约 0.52，社交缺口会先到 1，**仍然选 `chat_owner`**。本轮验证的是「加速后仍被压住」，不是指望它们被选中 |
| 收束 | 2026-11-30T08:25Z；`timeScale` 已改回 **1**；cycle [`cycles/2026-11-30-R04.md`](./cycles/2026-11-30-R04.md) |
| 状态 | **closed** |

**禁止**：巡检不得改配置、改代码、提交。只有收束任务可以把 `timeScale` 改回 1。

### 巡检记录（R04，只读；CST）

| 时刻 | 倍速 | 回看 value/ready | 学习·逛网站 value/ready | 社交缺口 | 本段赢家 | 窗内计数 |
|---|---|---|---|---|---|---|
| 14:37 | 60 | 0.188 / ready | 0.085 / 未达门槛 | 0.978 | 06:23Z、06:33Z 两条 `chat_owner`（0.870、0.977） | chat_owner 2，其余 0 |
| 14:52 | 60 | 0.199 / ready | 0.141 / 未达门槛 | 1.000 | 06:43Z 新增 `chat_owner`（1.000） | chat_owner 3，其余 0 |
| 15:08 | 60 | 0.210 / ready | 0.256 / 未达门槛 | 1.000 | 06:53Z、07:03Z 又两条 `chat_owner`（均为 1） | chat_owner 5，其余 0 |
| 15:22 | 60 | 0.220 / ready | 0.313 / 未达门槛 | 1.000 | 07:13Z 新增 `chat_owner`（1） | chat_owner 6，其余 0 |
| 15:37 | 60 | 0.230 / ready | 0.213 / 未达门槛 | 1.000 | 07:23Z、07:33Z 两条 `chat_owner`（均为 1）；07:23 那轮里一次本地写入给好奇 +0.15，缺口从 0.313 退回 0.213 | chat_owner 8，其余 0 |
| 15:52 | 60 | 0.240 / ready | 0.271 / 未达门槛 | 1.000 | 07:43Z 新增 `chat_owner`（1）；本段好奇没有再加分，缺口从 0.213 回到 0.271 | chat_owner 9，其余 0 |
| 16:07 | 60 | 0.251 / ready | 0.385 / 未达门槛 | 1.000 | 07:53Z、08:03Z 两条 `chat_owner`（均为 1）；好奇没有加分，缺口升到 0.385 | chat_owner 11，其余 0 |
| 16:22 | 60 | 0.261 / ready | 0.448 / 未达门槛 | 0.933 | 08:13Z 新增 `chat_owner`（1）；社交满足度回到 0.05，缺口从 1 降到 0.933。端口换为 62988 | chat_owner 12，其余 0 |
| 16:25 | 1（已还原） | 0.263 / ready | 0.511 / 未达门槛 | 1.000 | 08:23Z 又一条 `chat_owner`（1）后收束 | chat_owner 13，其余 0 |

### R04 收束对比

| 行动 | 窗内 enqueued |
|---|---|
| chat_owner | 13 |
| review_pending | 0 |
| study | 0 |
| browse | 0 |

学习/逛网站好奇缺口最高到 0.511，全程没过 0.65，所以还没进入和 `chat_owner` 的比较。15:23 一次 `chat_owner` 轮次里的本地写入给好奇 +0.15，把缺口从 0.313 拉回 0.213。社交缺口全程 0.85–1。`timeScale` 已回到 1；其余配置未改。还原后下一次唤醒被排到次日 08:00（CST）。

## 上一轮（R03 · review_pending 真实场景）

| 项 | 值 |
|---|---|
| 轮次 | **2026-11-27-R03**（`review_pending` 代办回看） |
| 方式 | **真实场景观察窗：不改任何配置**（默认 pacing 120 / 10 / 0.65，timeScale 1，rest 23:00–08:00），看它是否被自然选中 |
| 窗起点 (UTC) | 2026-11-27T06:15Z（CST 14:15） |
| 窗终点 (UTC) | 2026-11-28T02:30Z（CST 10:30，覆盖今晚 22:25 首个可选 wake 与明早 08:00 后各 wake；回看信号 24h 封顶在 10:15） |
| HTTP | 起点 `http://127.0.0.1:63576`；15:10 DSH 重启后为 `59009`（每次重启会变，按手册重新探测） |
| 起点快照 | `snapshots/2026-11-27-R03-natural-start.json` |
| 已有样本 A（人为触发，非自然） | 2026-11-27T02:15:41Z：`minimumGap` 临时调 1 + 手动 wake；回看被选中（score 0.687），鱼查日程/删一次性日程/改今日计划，满足度 +0；10 分钟后再 wake 为 `no_candidate`；config 已还原 |
| 预期（可证伪） | 回看 12h 门槛要到 22:15 CST 才开；此后分数≈(距上次小时)/24，而 chat_owner≈社交缺口（≈0.8）、study/browse≈0.53，**预计回看长期落选**，最早 CST 次日 10:15 前后分数才接近 1 |
| 巡检 | `scheduled-task:fd740100-…`（收束时 **enabled=false**） |
| 收束 | 2026-11-28T02:44Z（预定 02:30Z）；cycle [`cycles/2026-11-27-R03.md`](./cycles/2026-11-27-R03.md) |
| 状态 | **closed** |

### R03 收束对比

| 段 | 时间 (UTC) | chat_owner | review_pending | study | browse |
|---|---|---|---|---|---|
| 旧版（12 小时门槛） | 06:15Z–07:10Z | 1 | 0（信号约 0.2，未到 0.5 门槛） | 0 | 0 |
| 新版（2 小时间隔） | 07:10Z–收束 | 5 | **1**（10:04 CST，0.992，自然） | 0 | 0 |
| 合计（不含 02:15Z 人为样本） | | 6 | 1 | 0 | 0 |

学习/逛网站整窗被社交缺口（0.77–0.97）压在 0.54–0.58，07:01 后跌破 0.65，样本不足。回看分数从 0.21 升到 0.95 后于 10:04 胜出一次，间隔约 24 小时，无刷屏。配置未改。内容标签待主人。

**R03 扩展（2026-11-27 15:1x CST，三个新行动一并观察）**：范围 = `review_pending` / `study` / `browse`；`chat_owner`、`remind_rest` 只作竞争对手计数。三者提示词都是固定的一句话，不加任何限制（回看不限只读、逛网站不限只读）。
- **现状（15:08 CST，旧版代码）**：study/browse 已就绪（好奇缺口 0.678 ≥ 0.65，分数≈0.54），回看 value 0.203 < 门槛；但 `chat_owner` 分数≈0.82 一直更高，06:25Z 的 wake 选了它。**预计在社交缺口降到约 0.54 以下之前（需要主人在鱼会话里多聊几句），study/browse 不会被自然选中**；若整窗 0 条，结论只能是「被压住，无样本」，不下内容结论。
- **每条自然样本的核对项**（取证方法同回看：activities API + 会话日志，摘录 ≤80 字）：
  - `study`：证据应是工作区或记忆目录内的 read/read_image/write/edit（按路径+内容摘要去重）；有证据→好奇满足度 +0.15（`explorationGain`）；无证据→unverified、+0。
  - `browse`：证据应是 `python3 <cdp.py> <loopback ws> eval "<表达式>"` 且输出非空，`goto` 单独不算；有证据→好奇 +0.15、`lastExploration.activity=browse`，6 小时内会进入 `chat_owner` 由头；无证据→+0。
  - `review_pending`：证据只记录，满足度 +0、不写由头（见上）。
- **过关线**（scorecard）：study / browse 各 ≥3 条才下内容结论，回看只查刷屏；本窗样本不足时写「样本不足」，不外推。

**禁止**：巡检与收束任务不得修改任何配置、不得改代码、不得 git 提交。

**版本说明（2026-11-27 14:4x CST）**：仓库已把回看的 12 小时门槛（`reviewMinGap`）改为「两次派发至少间隔 2 小时」（含 1 分钟时钟余量），其后分数仍为距上次派发小时数/24（封顶 1），较低，通常只在没有更高分行动时占位。该代码需 DSH 重启后才加载。观测窗按版本分段：**旧版（12 小时门槛）**到重启为止，**新版（2 小时间隔）**从重启起；巡检记录里每行标版本。判断方法：`state.config.actionPolicy` 里有 `reviewMinGap`=旧版；没有且 `actionSignals` 里 review_pending 的 `min`≈0.083（2/24）=新版。上面「预期」只对旧版成立；新版的预期是静默区外、无更高分行动的 wake（约每 120 分钟一次）会由回看占位，应检查派发间隔不短于 2 小时、有更高分行动时不被选中。

### 巡检记录（R03，只读；CST）

| 时刻 | 版本 | 回看 value/score | 学习·逛网站 value/score | 赢家 | 窗内计数 | 备注 |
|---|---|---|---|---|---|---|
| 15:16 | **新版（2 小时间隔 + 「日程和待办」提示）** | 0.209 / 0.209（ready，min 0.083） | 0.678 / 0.542（ready） | 窗内仅 06:25Z 的 `chat_owner`（0.816） | chat_owner 1，其余 0 | **版本切换**：DSH 于 15:10:19 重启（进程启动时刻），HTTP 端口 63576 → **59009**；`actionPolicy` 已无 `reviewMinGap`，回看 min≈0.083。配置其余为默认（minimumGap 0.65、间隔 120/10、rest 23:00–08:00、timeScale 1）。社交缺口 0.816 > 学习/逛网站分数 0.542 > 回看 0.209，故 study/browse/回看均未被选；nextWake 08:25:57Z（16:25 CST）。无新样本、无异常。 |
| 16:16 | 新版 | 0.250 / 0.250（ready，min 0.083） | 0.678 / 0.542（ready） | 仍是 06:25Z 的 `chat_owner`（0.816） | chat_owner 1，其余 0 | 端口 59009；配置默认未变；社交缺口 0.816 > 学习/逛网站 0.542 > 回看 0.250，故三者均未选。nextWake 08:25:57Z（16:25 CST，约 9 分钟后）。无新样本、无异常。 |
| 17:16 | 新版 | 0.292 / 0.292（ready，min 0.083） | 0.689 / 0.551（ready） | 08:25:57Z 新增 `chat_owner`（0.837），窗内 2 条 | chat_owner 2，其余 0 | 端口 59009；配置默认未变。社交缺口现 0.771（16:25 那轮后从 0.816 降到 0.771）仍高于学习/逛网站 0.551 和回看 0.292，故三者均未选。nextWake 10:25:57Z（18:25 CST）。无新的三个行动样本、无异常。 |
| 18:16 | 新版 | 0.334 / 0.334（ready，min 0.083） | 0.689 / 0.551（ready） | 仍是 08:25:57Z 的 `chat_owner`（0.837） | chat_owner 2，其余 0 | 端口 59009；配置默认未变。社交缺口 0.771 > 学习/逛网站 0.551 > 回看 0.334，故三者均未选。nextWake 10:25:57Z（18:25 CST，约 9 分钟后）。无新样本、无异常。 |
| 19:16 | 新版 | 0.376 / 0.376（ready，min 0.083） | 0.700 / 0.560（ready） | 10:25:57Z 新增 `chat_owner`（0.792），窗内 3 条 | chat_owner 3，其余 0 | 端口 59009；配置默认未变。社交缺口现 0.792 仍高于学习/逛网站 0.560 和回看 0.376，故三者均未选。nextWake 12:25:58Z（20:25 CST）。无新的三个行动样本、无异常。 |
| 20:28 | 新版 | 0.426 / 0.426（ready，min 0.083） | 0.712 / 0.570（ready） | 12:28:06Z 新增 `chat_owner`（0.814，比预定 12:25:58Z 晚约 2 分钟），窗内 4 条 | chat_owner 4，其余 0 | 端口 59009；配置默认未变。社交缺口现 0.814 仍高于学习/逛网站 0.570 和回看 0.426，故三者均未选。nextWake 14:28:06Z（22:28 CST，静默区 23:00 前最后一次）。无新的三个行动样本、无异常。 |
| 21:28 | 新版 | 0.467 / 0.467（ready，min 0.083） | 0.716 / 0.573（ready） | 仍是 12:28:06Z 的 `chat_owner`（0.814） | chat_owner 4，其余 0 | 端口 59009；配置默认未变。社交缺口 0.821 > 学习/逛网站 0.573 > 回看 0.467，故三者均未选。nextWake 仍是 14:28:06Z（22:28 CST）。无新样本、无异常。 |
| 22:34 | 新版 | 0.513 / 0.513（ready，min 0.083） | 0.724 / 0.579（ready） | 14:33:44Z 新增 `chat_owner`（0.836，比预定 14:28:06Z 晚约 5 分钟），窗内 5 条 | chat_owner 5，其余 0 | 端口 59009；配置默认未变。社交缺口现 0.836 仍高于学习/逛网站 0.579 和回看 0.513，故三者均未选。nextWake 2026-11-28T00:00:00Z（明早 08:00 CST，静默区结束后）。当前未进静默（resting=false）。无新的三个行动样本、无异常。 |
| 23:36 | 新版 | 0.556 / 0.556（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。**已进静默**（resting=true，resume 明早 08:00），本小时无唤醒，符合静默区。社交缺口 0.836 > 学习/逛网站 0.579 > 回看 0.556。无新样本、无异常。 |
| 00:52 | 新版 | 0.609 / 0.609（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默（resting=true，resume 08:00），本段无唤醒。社交缺口 0.836 仍最高；**回看 0.609 已超过学习/逛网站 0.579**，但三者都低于社交。无新样本、无异常。 |
| 01:52 | 新版 | 0.651 / 0.651（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默（resting=true，resume 08:00），本段无唤醒。社交缺口 0.836 > 回看 0.651 > 学习/逛网站 0.579。无新样本、无异常。 |
| 02:54 | 新版 | 0.694 / 0.694（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默（resting=true，resume 08:00），本段无唤醒。社交缺口 0.836 > 回看 0.694 > 学习/逛网站 0.579。无新样本、无异常。 |
| 04:00 | 新版 | 0.739 / 0.739（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默（resting=true，resume 08:00），本段无唤醒。社交缺口 0.836 > 回看 0.739（已高于学习缺口 0.724）> 学习/逛网站分数 0.579。无新样本、无异常。 |
| 05:00 | 新版 | 0.781 / 0.781（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默（resting=true，resume 08:00），本段无唤醒。社交缺口 0.836 > 回看 0.781 > 学习/逛网站分数 0.579。无新样本、无异常。 |
| 06:01 | 新版 | 0.823 / 0.823（ready，min 0.083） | 0.724 / 0.579（ready） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默（resting=true，resume 08:00），本段无唤醒。社交缺口 0.836 仅高出回看 0.823 约 0.013；学习/逛网站分数 0.579。无新样本、无异常。 |
| 07:02 | 新版 | 0.866 / 0.866（ready，min 0.083） | 0.558 / 未达门槛（ready=false） | 仍是 14:33:44Z 的 `chat_owner`（0.836） | chat_owner 5，其余 0 | 端口 59009；配置默认未变。仍在静默，无新选择。07:01 CST 账本：静默期间累积衰减一次结清（社交 −0.068、好奇 −0.034），随后一次非 ABS 的 `local_content_found`（write）给好奇 +0.15，再一条 `unverified_activity` +0。故社交缺口升到 0.926，仍高于回看 0.866；学习/逛网站跌破 0.65 门槛。无新的三个行动样本、无异常。 |
| 08:03 | 新版 | 0.908 / 0.908（ready，min 0.083） | 0.564 / 未达门槛（ready=false） | 00:02:44Z 静默结束后新增 `chat_owner`（0.937），窗内 6 条 | chat_owner 6，其余 0 | 端口 59009；配置默认未变；resting=false。回看 0.908 已就绪但低于社交缺口 0.937，故未选；学习/逛网站仍低于 0.65。nextWake 02:02:44Z（10:02 CST）。无新的三个行动样本、无异常。 |
| 09:04 | 新版 | 0.950 / 0.950（ready，min 0.083） | 0.564 / 未达门槛（ready=false） | 仍是 00:02:44Z 的 `chat_owner`（0.937） | chat_owner 6，其余 0 | 端口 59009；配置默认未变。本小时无唤醒。**回看 0.950 已高于社交缺口 0.937**，学习/逛网站仍低于 0.65；下次唤醒 10:02 若分数不变应选回看。无新样本、无异常。 |
| 10:05 | 新版 | 0.000 / 未达门槛（刚派发） | 0.575 / 未达门槛（ready=false） | **02:04:46Z 自然选中 `review_pending`（0.992）** | chat_owner 6，review_pending 1（不计 02:15 人为样本） | 端口 59009；配置默认。距上一条回看（11-27 02:15Z 人为）约 24 小时，不短于 2 小时；选中时分数高于社交，学习/逛网站未达门槛，不是「有更高分仍被选」。episode `c9e8d19c` turn 459 completed、result=unknown、visibleAt 02:04:51Z。证据 1 条 bash unverified，无 write/edit/删日程。账本仅 natural_decay（社交 −0.016、好奇 −0.008），lastExploration 仍是 11-27 23:01 的 write，满足度 +0。回复摘录（≤80）：「查完了，没有堆积：日程是 3 个每日任务和今天两项一次性任务，计划里两件都排在今天，待办只剩一条：“把常驻速览挂进常驻位置”，要你配合」。nextWake 04:04:46Z（12:04 CST）。 |

## 上一轮（R02）

| 项 | 值 |
|---|---|
| 轮次 | **2026-11-26-R02**（已收束并验收） |
| 旋钮 | 2 · `chat_owner` 由头注入（`review.js` `buildChatHook`） |
| 内容窗 | 已结束；`timeScale` **1**；pacing 默认 120 / 10 / 0.65 |
| 窗起点 (UTC) | 2026-11-26T02:12:41Z（CST 10:12） |
| 收束 (UTC) | 2026-11-26T03:28:20Z（CST 11:28） |
| HTTP | `http://127.0.0.1:55985` |
| 巡检 | `scheduled-task:33ca7bcf-…`（**enabled=false**） |
| cycle | [`cycles/2026-11-26-R02.md`](./cycles/2026-11-26-R02.md) |
| 状态 | **closed**（主人验收：前 5 项符合预期、第 6 项可接受；内容窗按主人口径通过） |

### R02 时间线

| 时刻 (CST) | 事件 |
|---|---|
| 10:10–10:13 | 实现 `buildChatHook`（探索结果 → 时段+间隔）；`npm run test:abs` 通过；重启 DSH 加载；R02-start 快照；timeScale→60；巡检 + 收束已排 |
| 10:34–11:24 | 6 条 `chat_owner`，严格 10 分钟间隔；钉钉 1 次（10:34）；hook 6/6 为兜底层 |
| 11:28 | **R02 收束**：snapshot `2026-11-26-R02-end`；`timeScale→1`；配置核对无误；巡检禁用 |
| 11:33 | 主人验收；钉钉回复计入 owner 交流（`host.js` + `run-host.mjs` + README）；`npm run test:abs` 通过；DSH 未重启 |
| 11:36 | 主人要求重启：DSH 已重启加载新 Host（ABS HTTP `62693`；timeScale=1、pacing 120/10/0.65、rest 开）；约 3 分钟后鱼会话仍 `session-not-live`，待面板/会话在 DSH 里打开后恢复 |
| 11:57 | **钉钉修复现场验证通过**：主人发钉钉后，会话 seq 7568（`social-` id，`source.kind=user`）→ `lastOwnerMessage.realAt=03:56:42Z`、社交满足度随之 +0.05；鱼会话已 live |

### R02 收束对比

| 指标 | 值 |
|---|---|
| chat_owner enqueued / visibleReply | **6 / 6** |
| result | no_action 1，unknown 5 |
| hook（时段+小时） / 探索层 | 6 / 0 |
| 钉钉 `social_send_owner_message` | **1**（10:34） |
| 面板 🍚 | 6/6 收尾；1 条仅 🍚；无短间隔连发 |
| 由头机械预填均分 | ≈≤1.0（弱由头），**待主人标注** |
| BUG（已修） | 钉钉渠道回复原不算 owner 交流 → 提示写「13–14 小时前」；主人确认应算，已修（需重启 DSH 生效） |
| 主人验收 | 前 5 项符合预期；第 6 项可接受 |
| 10:19 | 首次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:24:36Z`；ownerSession live（available，idle）；相对 R02-start **+0** chat_owner（enqueued 0 / visibleReply 0 / result 无）；无 <5 分钟 chat_owner 连发、无「🍚」。观察：窗内新增 1 条 `continue_interest`（`5d74ec91`，02:14:36Z，result=unknown）；距上一条 02:08:04Z 约 6.5 分钟，低于 10 分钟现实下限，紧接 timeScale 1→60，未改配置 |
| 10:24 | 第二次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:34:36Z`；ownerSession live（available，idle）；相对 R02-start 仍 **+0** chat_owner（enqueued 0 / visibleReply 0 / result 无）。本段新唤醒 1 条 `continue_interest`（`ddf866c0`，02:24:36Z，visibleAt 有，result=unknown），距 `5d74ec91` 正好 10 分钟。无 <5 分钟 chat_owner 连发、无「🍚」；未改配置 |
| 10:29 | 第三次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:34:36.813Z`；ownerSession live（available，idle）；相对 R02-start 仍 **+0** chat_owner（enqueued 0 / visibleReply 0 / result 无）。本段无新唤醒（最近仍是 `ddf866c0`，02:24:36Z，result=unknown）。无 <5 分钟 chat_owner 连发、无「🍚」；未改配置 |
| 10:35 | 第四次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:44:36.936Z`；ownerSession live（available，idle）；相对 R02-start **+1** chat_owner（enqueued 1 / visibleReply 1 / result unknown×1）。本段新唤醒 `e3e4bd8d`（02:34:36Z，chat_owner，visibleAt 有，result=unknown；evidence 1 次 `social_send_owner_message` unverified）。距上一条 `ddf866c0` 正好 10 分钟。无 <5 分钟 chat_owner 连发、无「🍚」；未改配置 |
| 10:40 | 第五次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:44:36.936Z`；ownerSession live（available，idle）；相对 R02-start 仍 **+1** chat_owner（enqueued 1 / visibleReply 1 / result unknown×1）。本段无新唤醒（仍是 `e3e4bd8d`，02:34:36Z，result=unknown）。无 <5 分钟 chat_owner 连发；窗内面板回复带「🍚」但都是整句，没有连续只回「🍚」；未改配置 |
| 10:44 | 第六次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:44:36.936Z`；ownerSession live（available，idle）；相对 R02-start 仍 **+1** chat_owner（enqueued 1 / visibleReply 1 / result unknown×1）。本段无新唤醒（仍是 `e3e4bd8d`，02:34:36Z，result=unknown，evidence 为 1 次 `social_send_owner_message` unverified）。无 <5 分钟 chat_owner 连发、无连续只回「🍚」；未改配置 |
| 10:49 | 第七次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T02:54:37.111Z`；ownerSession live（available，idle）；相对 R02-start **+2** chat_owner（enqueued 2 / visibleReply 2 / result unknown×2）。本段新唤醒 `54bded9d`（02:44:36Z，chat_owner，visibleAt 02:44:44Z，result=unknown；evidence 为 1 次 `write` unverified，无 social 发送证据）。距上一条 `e3e4bd8d` 正好 10 分钟。无 <5 分钟 chat_owner 连发；API 不含回复正文，未发现连续只回「🍚」迹象；未改配置 |
| 10:56 | 第八次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:04:37.729Z`；ownerSession live（available，idle）；social sat=0 / demand=1（timeScale 60 下自起点约 0.33 衰减，符合 decay）；相对 R02-start **+3** chat_owner（enqueued 3 / visibleReply 3 / result unknown×3）。本段新唤醒 `ae36d1c7`（02:54:37Z，chat_owner，visibleAt 02:54:53Z，result=unknown；evidence 为 2 次 `bash` unverified，无 social 发送证据）。距上一条 `54bded9d` 正好 10 分钟。无 <5 分钟 chat_owner 连发；窗内近期面板回复为整句（部分句末带「🍚」），无连续只回「🍚」；未改配置 |
| 11:01 | 第九次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:04:37.729Z`；ownerSession live（available，idle）；相对 R02-start 仍 **+3** chat_owner（enqueued 3 / visibleReply 3 / result unknown×3）。本段无新唤醒（仍是 `ae36d1c7`，02:54:37Z，result=unknown）。无 <5 分钟 chat_owner 连发；窗内面板回复为整句（部分句末带「🍚」），无连续只回「🍚」；未改配置 |
| 11:04 | 第十次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:04:37.729Z`（约 30 秒后到点）；ownerSession live（available，idle）；social sat=0 / demand=1；相对 R02-start 仍 **+3** chat_owner（enqueued 3 / visibleReply 3 / result unknown×3）。本段无新唤醒（最近仍是 `ae36d1c7`，02:54:37Z）。无 <5 分钟 chat_owner 连发、无连续只回「🍚」；未改配置 |
| 11:09 | 第十一次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:14:37.954Z`；ownerSession live（available，idle）；social sat=0 / demand=1；相对 R02-start **+4** chat_owner（enqueued 4 / visibleReply 4 / result unknown×4）。本段新唤醒 `05122343`（03:04:37Z，chat_owner，visibleAt 03:04:43Z，result=unknown），距上一条 `ae36d1c7` 正好 10 分钟。无 <5 分钟 chat_owner 连发；ABS activities 不含回复正文，未能核对是否连续只回「🍚」（无迹象）；未改配置 |
| 11:14 | 第十二次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:14:37.954Z`（约 34 秒后到点）；ownerSession live（available，idle）；social sat=0 / demand=1；相对 R02-start 仍 **+4** chat_owner（enqueued 4 / visibleReply 4 / result unknown×4）。本段无新唤醒（最近仍是 `05122343`，03:04:37Z）。无 <5 分钟 chat_owner 连发、无连续只回「🍚」；未改配置 |
| 11:19 | 第十三次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:24:38.004Z`；ownerSession live（available，idle）；social sat≈0 / demand=1；相对 R02-start **+5** chat_owner（enqueued 5 / visibleReply 5 / result unknown×5，均无 no_action；另 continue_interest×2）：`e3e4bd8d`(02:34)、`54bded9d`(02:44)、`ae36d1c7`(02:54)、`05122343`(03:04)、`3fe01295`(03:14)；evidence 里仅 `e3e4bd8d` 有 `social_send_owner_message`（unverified），其余为 bash/write unverified。间隔均为 10 分钟，无 <5 分钟连发；API 无面板文本，未见「🍚」连续刷屏证据；未改配置 |
| 11:25 | 第十四次 5min 巡检：HTTP `55985` OK；timeScale=60；pacing 120/10/0.65；nextWake `2026-11-26T03:34:38.133Z`；ownerSession live（available，idle）；social sat=0 / demand=1；相对 R02-start **+6** chat_owner（enqueued 6 / visibleReply 6 / result unknown×5 + no_action×1）。本段新唤醒 `25f20584`（03:24:38Z，chat_owner，visibleAt 03:24:40Z，result=no_action，evidence 空）。距上一条 `3fe01295` 正好 10 分钟。无 <5 分钟连发。面板最近一条（turn 431）正文仅为「🍚」，此前仍是整句（句末可带「🍚」），尚未连续只回「🍚」；未改配置 |

## 上一轮（R01）

| 项 | 值 |
|---|---|
| 轮次 | **2026-11-25-R01**（已收束） |
| 旋钮 | 1 · `chat_owner` 提示语气（`review.js`）；窗中含 R01b 工具描述对齐 |
| 内容窗 | 已结束；`timeScale` **1**；pacing 已还原默认 |
| 窗起点 (UTC) | 2026-11-25T07:28:58Z（CST 15:28） |
| 收束 (UTC) | **2026-11-25T09:32:39Z（CST 17:32）** |
| HTTP（收束时） | `http://127.0.0.1:58185` |
| 实验 pacing（已还原） | 曾用 gap=0.3 / 现实间隔=2 / ABS 间隔=30 → 现 **10 / 120 / 0.65** |
| 巡检任务 | `scheduled-task:33ca7bcf-3e4b-491f-a554-7f65624c665e`（**enabled=false**） |
| 收束任务 | `scheduled-task:b170cfda-8569-4f6a-b94a-072472f5b779`（once，已跑） |
| 状态 | **closed** |
| 下一建议 | **R02 · 旋钮 2 由头注入**（保留 R01/R01b 模板） |

## 时间线

| 时刻 (CST) | 事件 |
|---|---|
| 15:27–15:29 | R01 改模板；`npm run test:abs` 通过；重启 DSH；timeScale→60；R01-start 快照；创建 5min 巡检 + 收束 once |
| 15:34 | 首次 5min 巡检：HTTP 51700 OK；timeScale=60；窗内 +1 chat_owner（enqueued+visible，result=no_action） |
| 15:40 | 第二次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start 仍 +1 chat_owner（本 5 分钟无新增）；无异常 |
| 15:45 | 第三次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start **+2** chat_owner（本段 +1：`f8afef9f`）；均 no_action；无异常 |
| 15:50 | 第四次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start 仍 +2 chat_owner（本 5 分钟无新增；nextWake 约 07:50:41Z）；无异常 |
| 15:55 | 第五次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start **+3** chat_owner（本段 +1：`34cd9439`，result 暂 `unknown`）；无异常 |
| 16:00 | 第六次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start **+4** chat_owner（本段 +1：`f13f9e6c`，刚入队，result/`visibleAt` 暂未结算）；无异常 |
| 16:05 | 第七次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start 仍 +4 chat_owner（本 5 分钟无新增；`f13f9e6c` 已结算 no_action）；无异常 |
| 16:11 | 第八次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start **+5** chat_owner（本段 +1：`6308f37d`，刚入队，result/`visibleAt` 暂未结算；ownerSession busy）；无异常 |
| 16:15 | 第九次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start 仍 +5 chat_owner（本 5 分钟无新增；`6308f37d` 已有 visibleAt，result 仍 unknown；ownerSession 空闲）；无异常 |
| 16:20 | 第十次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start **+6** chat_owner（本段 +1：`a9a30b65`，刚入队，result/`visibleAt` 暂未结算；ownerSession busy）；无异常 |
| 16:25 | 第十一次 5min 巡检：HTTP 51700 OK；timeScale=60；相对 R01-start 仍 +6 chat_owner（本 5 分钟无新增；`a9a30b65` 仍无 visibleAt / result unknown；ownerSession 空闲）；无异常 |
| 16:29 | **Pacing 可调 + 下调**：新增 `actionPolicy.minimumGap` 配置与 `POST pacing`；实验设 gap=0.3、现实最小间隔=2、ABS 间隔=30；重启 DSH；手动 wake → `chat_owner` 立即 enqueued；nextWake≈2 分钟；收束改到 CST 17:29 |
| 16:33 | **R01b no_action 诊断**：多为面板自语或 bash unverified，零 social_send。已改提示与 `social_send_owner_message` 描述；DSH 重载；wake 已派发新提示 |
| 16:30–17:29 | 第十二～二十三次 5min 巡检：增量爬升至相对 R01-start **+36**；仍以 no_action 为主；偶见 social_send unverified |
| 17:32 | **R01 收束**：snapshot `2026-11-25-R01-end`；窗内 **+38** chat_owner（29×no_action + 9×unknown）；`timeScale→1`；pacing 还原默认；禁用 5min 巡检；状态 **closed**；建议进 **R02 由头注入** |
| 17:37 | **滞留 5min 巡检误触发**（任务本应 enabled=false）：HTTP `58185` OK；`timeScale=1`（收束后正确，未改回 60）；相对 R01-start **+39** chat_owner（收束后又 +1：`cff73612`，no_action）；已再次 `enabled=false`；无旋钮改动 |
| 19:00 前后 | 会话排查：面板短时间 🍚 刷屏 = 2min pacing 强制开轮 + 最小输出；钉钉 `social_send_owner_message` **仅 2 次**（16:35、16:57） |
| 19:13 | **主人判定**：上述钉钉 **2 次调用符合预期**（记录验收；与 ABS episode `verified=0` / unverified 记分脱钩） |
## 窗起点快照摘要

- mode=active, timeScale=60, social sat≈0.15, demand≈0.80
- 当日此前 chat_owner enqueued=9（均为窗前基线）；窗内增量从下一轮唤醒计
- nextWake 当时约 07:30:40Z（约 2 分钟内）

## 收束对比（start → end）

| 指标 | start | end | 窗内 Δ |
|---|---|---|---|
| chat_owner enqueued | 9 | 47 | **+38** |
| visibleReply | 9 | 46 | **+37** |
| no_action（窗内） | — | — | **29**（≈76%） |
| unknown（窗内） | — | — | **9**（≈24%） |
| 社交 verified 发送（ABS 记分） | — | — | **0**（episode 仍标 unverified） |
| 钉钉 `social_send`（会话证据） | — | — | **2**（16:35、16:57） |
| 主人对钉钉 2 次的验收 | — | — | **符合预期**（2026-11-25 19:13 口述） |

- end 快照：`docs/abs-iteration/snapshots/2026-11-25-R01-end.json`
- cycle：[`cycles/2026-11-25-R01.md`](./cycles/2026-11-25-R01.md) Decision：保留模板；下一旋钮 = **2 由头注入**；内容窗 **未过**（面板刷屏/由头仍弱；**钉钉频次已按主人口径过关**）

## 累计观察（内容窗 · 终态）

| 指标 | 值 |
|---|---|
| chat_owner enqueued（相对 R01-start 新增） | 38 |
| visibleReply 新增 | 37 |
| no_action | 29 |
| unknown | 9 |
| 钉钉 `social_send_owner_message` | **2**（主人：**符合预期**） |
| 异常 | 无（面板 🍚 刷屏属加速 pacing 副作用，非钉钉过量） |
| 配置还原 | timeScale=1；pacing 默认；restHours 23:00–08:00 |
| 巡检 | 已禁用 |
