# ABS 行动免疫曲线

日期：2026-12-01（Asia/Shanghai）
状态：已实现。`npm run test:abs` 通过。真实唤醒要等 DeepSeek Harness 重启后才加载这份 Host 代码。
范围：`core/modules/abs/actions.js`（登记）、`core/modules/abs/algorithms/`（公式）、`core/modules/abs/service.js`、`core/modules/abs/selector.js` 的输入、`app/shared/storage/abs/sqlite.js` 的最近派发读取、`core/modules/abs/README.md`，以及 `core/modules/abs/tests/`。不改面板组件，不改 `client.js`，不改本机 ABS 配置。

登记与算法是全项目结构规则，定义在 [architecture-refactoring-design-v1.md](../../architecture-refactoring-design-v1.md) 的 6.4，并由 [AGENTS.md](../../../AGENTS.md) 引用。本规格记录这条规则在 ABS 行动中的应用。

## 1. 目标

代办回看、学习、逛网站、与主人交流在各自被派发一次之后进入免疫期。免疫期内欲望从 0 沿一条抬头曲线上升：刚做完几乎不涨，越接近期末涨得越快。触发那一次的缺口越大，曲线越久贴着地面，期末高度越低。

免疫期按真实时间计算。`timeScale` 只影响唤醒节奏和社交满足度的衰减，不加快这条曲线。

曲线是 ABS 行动登记下面的一个算法，也是项目规则 6.4 的第一次落地。登记决定哪个意图用它、免疫期多长、结束后分数停在曲线上还是回到社交缺口。换一条公式时替换算法实现，选择器、存储和面板继续只看信号结果。其他模块以后的计算按同一规则落在各自目录，不引用这份 ABS 规格来定义自己的边界。

## 2. 模块边界

行动登记回答「这是什么」。算法回答「缺口怎么算」。选择器只排序，不认识公式。

```mermaid
flowchart LR
  registry["actions.js 登记"]
  curve["algorithms/immunity-curve.js"]
  streak["algorithms/work-streak.js"]
  selector["selector.js"]
  store["活动库最近一次 enqueued"]
  registry -->|"绑定算法和参数"| curve
  registry -->|"绑定算法和参数"| streak
  store -->|"at 与 score"| registry
  registry -->|"ready score value"| selector
```

这张图决定依赖方向。登记可以引用算法。算法不引用登记、选择器、SQLite 或 Host。选择器只从登记拿到已经算好的信号。

```mermaid
sequenceDiagram
  participant Service
  participant Store
  participant Registry as actions.js
  participant Curve as immunity-curve.js
  participant Selector
  Service->>Store: 读取该意图最近一条 enqueued
  Store-->>Service: at, score
  Service->>Registry: now, lastEnqueued, socialGap
  Registry->>Curve: 上述输入加上本意图的参数
  Curve-->>Registry: ready, score, value, min, blockedReason
  Registry-->>Selector: 各意图的信号
  Selector-->>Service: 一个 intent
```

服务负责把真实时间和对好的历史行送进登记。曲线文件不读时钟，也不自己挑「哪一行才算最近」。

```mermaid
flowchart TD
  start["收到一次审查"]
  gate{"主人互动是否满足该意图的前提"}
  immune{"免疫期是否已结束"}
  social{"社交缺口是否达到 minimumGap"}
  rank["按分数、优先级、登记顺序选一个"]
  start --> gate
  gate -->|前提不满足| blocked["不入选"]
  gate -->|时间信号或前提已通过| immune
  immune -->|未结束| blocked
  immune -->|已结束且 ceiling 为 elapsed| rank
  immune -->|已结束且 ceiling 为 social| social
  social -->|未达到| blocked
  social -->|达到| rank
```

前提检查可以留在登记的薄封装里，里面不做乘除。休息提醒不走免疫曲线，走工时算法。`core/modules/abs/rest.js` 仍是静默时段，和 `algorithms/work-streak.js` 不是同一个东西。

### 2.1 谁拥有什么

| 位置 | 拥有 | 不做 |
|---|---|---|
| `actions.js` | intent、中文名、优先级、提示、`basis`、是否要历史、是否计满足度、算法绑定、每条意图的参数 | 曲线公式、SQL、读时钟 |
| `algorithms/immunity-curve.js` | 第 4 节的公式，以及 `ceiling` 两种结局 | 知道自己在为哪个 intent 服务，排序，读库 |
| `algorithms/work-streak.js` | 现有休息提醒的连续工时判断 | 免疫曲线 |
| `selector.js` | 在 `ready` 的信号里按分数和优先级选一个 | 导入 `algorithms/` |
| `service.js` | 用 `clock.realNow()` 组输入，把同一行的 `at` 和 `score` 放进 `lastEnqueued` | 公式 |
| `sqlite.js` | 最近一条 `enqueued` 的时间和分数 | 公式 |

信号结果保持现在的形状：`{ ready, score, value, min, blockedReason, extra }`。替换算法时这个形状不变。

登记在源码里绑定算法，例如时间信号调用 `immunityCurve(input, { immunityMs, ceiling: 'elapsed' })`。不把算法名放进可热更新配置，也不做运行时加载器。替换实现时，新函数接受同样的 `(input, parameters)`，然后只改 `actions.js` 里的绑定。

同一条免疫曲线服务四个意图。差异只在参数：

| intent | immunityMs | ceiling |
|---|---|---|
| `study` | 40 分钟 | `elapsed` |
| `review_pending` | 2 小时 | `elapsed` |
| `browse` | 2 小时 | `elapsed` |
| `chat_owner` | 2 小时 | `social` |

指数 `3`、饱和 `24` 小时、余量 `60000` 毫秒是这条算法的默认常数，写在 `immunity-curve.js`。另一条算法可以有自己的常数。行动登记不复制这些常数，只传入上表的参数。

现有的连续工时判断从 `actions.js` 移到 `algorithms/work-streak.js`，让登记文件里不再留下公式。这是同一次结构落地，不改变休息提醒的数值。

### 2.2 曾考虑的两种落法

公式继续写在 `actions.js` 里：选择器已经不认识意图名，但换曲线仍要改登记文件本体，参数和公式缠在一起。

把算法名做成配置项，启动时按名字加载：现在没有第二套公式，会变成一套没有调用者的加载器。

采用源码绑定。换公式只换算法文件和登记上的那一行调用。

## 3. 免疫期

`remind_rest` 没有免疫期。到点允许 1 分钟余量：`已过毫秒 + 60000 >= T` 即视为免疫期结束。余量只提前「可以入选」这个判断。`ceiling: 'elapsed'` 的选择分仍是实际已过时间上的曲线值，不跳到期末。`ceiling: 'social'` 一旦因此提前入选，选择分用当前社交缺口。曲线公式本身始终用实际已过时间。

## 4. 曲线

记触发时缺口为 G0，限制在 0 到 1。指数 `p = 1 + 3 × G0`。免疫进度 `u = 已过小时 / T`，计算中限制在 0 到 1。正常速率是每真实小时 `1/24`，24 小时封顶为 1。

已过时间小于 T：

```text
累计小时 = T × u^(p+1) / (p+1)
缺口 = min(1, 累计小时 / 24)
```

已过时间大于或等于 T：

```text
累计小时 = T / (p+1) + (已过小时 - T)
缺口 = min(1, 累计小时 / 24)
```

两段在 T 处相等，斜率都是每小时 1/24。T 之后少掉的小时数是 `T × p / (p+1)`，不补回。

G0 为 1、T 为 2 小时时：过 1 小时缺口为 0.0005208333333333333，满 2 小时为 1/60（0.016666666666666666），再过 1 小时为 0.05833333333333333。G0 为 0.08、满 2 小时为 0.03720238095238095。G0 为 1、学习满 40 分钟为 1/180（0.005555555555555556）。测试用绝对误差 `1e-12` 比较这些值。

未来时间戳把已过时间当 0：缺口为 0，免疫期未结束。

`ceiling: 'elapsed'` 的信号值就是这个缺口。`ceiling: 'social'` 在免疫期内的信号值是 `当前社交缺口 × u^(p+1)`；免疫期结束后的选择分等于当前社交缺口，不再乘这条曲线。

参数不是有限的正数时，算法抛 `TypeError`。这是登记写错，选择器不把它当成「缺口为 0」或「缺口为 1」。

## 5. 触发缺口从哪来

G0 是该意图最近一条 `dispatch_status = 'enqueued'` 的 `score`。同一行同时提供派发时间，时间取 `COALESCE(resolved_at, selected_at)`。多行时间相同则取 `rowid` 较大的一行。`reserved`、`unknown` 和其他状态不开启免疫期。

`score` 为 `null`、或不是有限数字时，G0 取 1。分数 0 是有效的 G0，实现时不能把 0 当成缺失。超出 0 到 1 的分数先夹紧再使用。

从没出现过 `enqueued` 记录时，没有免疫期：

- `ceiling: 'elapsed'` 的缺口为 1，可以入选。
- `ceiling: 'social'` 沿用现在的规则，只看当前社交缺口。

部署后的第一次免疫直接使用库里已有的分数，不迁移、不重写历史行。那些分数是旧的直线缺口。

读取落在活动库的一个方法上，返回 `{ at, score }`。`core/` 不直接读 SQLite。`service.js` 把四个意图的结果放进选择器输入 `lastEnqueued`。`chat_owner` 因此计入需要历史的意图；它的满足度规则不变，主人消息仍给社交满足度 +0.05。

## 6. 四个意图怎么用这条曲线

代办回看、学习、逛网站使用 `ceiling: 'elapsed'`：

- 信号值就是第 4 节的缺口。
- 免疫期结束前不入选，选择分为空，阻塞原因沿用 `gap_below_threshold`。
- 免疫期结束后可以入选，选择分等于当时的信号值。
- 不再使用「值必须达到 T/24」这道固定门槛。结束时的高度由 G0 决定，可以低于旧的 0.0833 或 0.0278。

与主人交流使用 `ceiling: 'social'`。主人互动检查留在登记的薄封装里，通过之后才调用算法：

- 会话或时间不可用时，阻塞原因仍是 `owner_interaction_unknown`，不调用曲线。
- 社交缺口不是有限数字时不入选，阻塞原因仍是 `gap_below_threshold`。
- 有免疫期且尚未结束：不入选。信号值是 `当前社交缺口 × u^(p+1)`，选择分为空。这个信号值不进面板。
- 免疫期结束，或从来没派发过：选择分等于当前社交缺口，并且仍然要 `>= actionPolicy.minimumGap`（默认 0.65）才入选。社交缺口先限制在 0 到 1。
- 结束后的选择分不乘 G0，也不停在曲线末端。G0 只影响这两小时内的信号值形状。

同一次审查仍只选一个意图。排序仍是分数，然后优先级，然后登记顺序。休息提醒的优先级 3 不变，数值仍由工时算法决定。

## 7. 面板

三条时间信号继续由 Host 下发。`basis` 改为：

- 代办回看：`距上次回看的免疫曲线`
- 学习：`距上次学习的免疫曲线`
- 逛网站：`距上次逛网站的免疫曲线`

`min` 改为 `null`。免疫期内 `ready` 为假，现有面板显示「未达门槛」；结束后显示选择分的百分比。不改 `app/dsh/ui/abs/lab.js`，因此不需要 `npm run build`。与主人交流不新增卡片。

## 8. 测试

曲线的数值测试直接导入 `algorithms/immunity-curve.js`，不导入选择器或登记。登记测试只检查四个意图绑的是这个函数，以及 `immunityMs` 和 `ceiling` 与第 2.1 节的表一致。选择器测试继续只看信号结果，不导入 `algorithms/`。

数值用例：

- 三个时间信号都没有派发记录时，值都是 1，且可以入选。
- G0 为 1、T 为 2 小时：第 4 节的三个数值；满 2 小时减 90 秒不入选；减 30 秒可以入选，数值仍按实际已过时间，不跳到期末值。
- G0 为 0.08、满 2 小时的数值。
- 学习、G0 为 1、满 40 分钟的数值，并且可以入选。
- 与主人交流、G0 为 1、社交缺口为 1、派发后 1 小时：信号值为 0.03125，选择分为空。满 2 小时减 30 秒时，选择分等于当时的社交缺口。社交缺口 0.5 时到点也不入选。
- 未来时间戳的时间信号值为 0，且不入选。
- `immunityMs` 不是有限正数时抛 `TypeError`。
- 分数 0 按 G0 为 0 计算，不按缺失处理。

`run-service.mjs` 确认传给信号的 `now` 是 `clock.realNow()`，最近派发的时间和分数来自同一行。`run-activity.mjs` 确认只认 `enqueued`，并列时间取较新的 `rowid`。工时算法移文件之后，休息提醒的原有测试仍然通过，数值不变。

`npm run test:abs` 是这一改动的验证。Host 代码要重启 DeepSeek Harness 后才在真实唤醒里生效。本规格不包含新的真实观察窗。

## 9. 不做的事

- 不改休息提醒的数值、提示词、社交衰减、主人消息 +0.05、证据计分。
- 不把免疫期、指数或算法名放进可热更新配置，也不做算法加载器。
- 不新增阻塞原因，不改面板组件。
- 不改历史周期记录里的旧直线描述。
- 一次行动不让另外三个意图进入免疫期。
- 不把这条 ABS 内部算法升到 `core/contracts/` 或 `core/ports/`。
- 不给其他业务模块预先拆出空的 `algorithms/` 目录。
