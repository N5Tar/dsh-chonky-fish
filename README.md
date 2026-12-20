# DSH Chonky Fish · 大肥鱼

一个给 **DeepSeek Harness（DSH）** 的公开插件：把「大肥鱼 · 小鱼塘管理台」作为一个自带面板装进 DSH，并**同时注册一个 `chonkyfish` agent preset**。装完就能和一只蓝色大肥鱼聊天，她会用真实 DSH 会话、带通用工具，还会把整个 Harness 皮肤换成小鱼塘蓝白配色。

桌面大肥鱼提供 [macOS 版](app/macos/README.md)和 [Windows x64 预览版](app/windows/README.md)。两端使用同一套工作台页面，通过插件分别加载宠物陪伴与工作台。Windows 工作台的 Codex 执行器可运行命令、联网并读写项目外文件，无需逐次确认。DSH 插件不加载工作功能。

> 独立粉丝概念 UI · 非 DeepSeek 官方产品。
>
> **访问边界已变更：所有 ChonkyFish HTTP 接口均不再做插件私有鉴权，也不要求 `x-chonkyfish-token`。能访问这些路由的调用方即可读取数据或执行接口支持的写入/投递；不要将它们无保护地暴露到公网。** DSH 宿主自身的认证、权限与审批机制不因此移除；第三方平台凭证仍必需，目标会话/聊天绑定、数据校验和 ABS 休息规则仍保留。

![大肥鱼角色设定：正面、侧面与背面](assets/chonkyfish-character.png)

## 特性

- **自有面板**：侧栏六个平级入口（大肥鱼 / 零花钱 / 人格 / 感知 / 日记 / 社交），各自一个主面板：聊天页保留顶栏、消息流、无边框鱼鱼舞台、快捷 chips，其余入口把原来的弹窗内容铺成独立整页（钱包账本、人格设定、感知事件、只读日记、社交连接）
- **真实对话**：消息走 DSH Session，不是前端假回复；会话保存在 DSH 日志里，标准对话界面也能打开
- **通话中的原生星露谷陪伴**：可选接入独立 LAN 农场工人客户端；联机、走路、挥工具和农活使用后台任务回执，持续对话不等待游戏操作结束。需要对应版本的 Stardew MCP bridge，配置与验收范围见[使用说明](docs/stardew-native-companion-2026-11-15.md)。 环境检测、自动安装与 MCP 启停的后续方案见[设计草案](docs/stardew-companion-setup-design-v1.md)（未实施）。
- **agent preset**：安装本插件即注册 `chonkyfish` preset（人格 + 通用工具），无需单独安装预设包
- **通用工具**：bash / pwsh、文件读写与 glob/grep、后台任务、todo、web_search / web_fetch
- **全权限会话**：`chonkyfish` 会话会自动切到 `danger-full-access` + 审批 `never`，因此可以通过 AppleScript / CDP 控制本机浏览器（⚠️ 见下方安全说明）
- **专属 home**：插件所有数据都在 `$DSH_HOME/chonkyfish/` 下（状态、配置、事件库、鱼鱼工作区），不再散落
- **主题皮肤**：加载插件后把 DSH 的 14 个语义 token 之外、整套 `--dsw-static-*` 调色板重映射成小鱼塘配色（明暗主题都适配），卸载即恢复
- **角色养成**：名字 / 补充人格设定、贝壳钱包与账本、6 套姿态互动（点击害羞、投喂、思考/开心/睡着）；补充人格设定会作为 **system prompt 的补充**动态生效，不会混进用户消息
- **资源管理**：路径、路由、请求体上限、schema 版本、localStorage key、素材目录、默认配置集中由 `app/shared/resources/` 统一管理，Host / Client 构建 / 各功能模块都从这里读取，不各自硬编码；可编辑配置落在 home 下的 `config.json`
- **状态落盘**：名字、补充人格、钱包、账本保存在 home 里的 `state.json`（Host 通过无插件私有鉴权的本地路由读写），HTTP API 与嵌入式浏览器存储只作为缓存/降级
- **事件感知（模块0）**：Host 侧监听 DSH 会话事件，把「小鱼塘 + chonkyfish」会话里每个 turn 交给该会话自己的模型抽取语义事件（说了喜欢 / 打算做 / 否认做过……），落 `$DSH_HOME/chonkyfish/events.db`，面板右上角「感知」可查看，每条都带原文引用与事实地位
- **主动消息（能力）**：保留「让大肥鱼先开口」的能力——Host 往**面板当前会话**里注入一条隐藏旁白，她就会主动说一句；主动消息本身没有定时器，不会自己新建或另找会话
- **日记（模块1）**：一个 `diary` 工具（write / read / list）+ 本地 Markdown（`$DSH_HOME/chonkyfish/日记/YYYY-MM-DD.md`）；模块**不带定时器**，写日记的时间由大肥鱼自己用 `fish_schedule` 安排；面板右上角 📔 图标可查看已写日记（只读）；不再按调用方 preset 限制工具，写完不用汇报
- **内部日程（fish_schedule）**：大肥鱼自有日程模块；工具可写、设置页只读；到点只往面板会话投旁白（`chonkyfish-schedule`），不再挂 DSH `schedule_*`
- **内嵌图片资源**：插图与头像以 WebP data URI 内嵌在 [client.js](<client.js>) 里，不下载图片

## 人格设定与能力说明

人格设定描述“我是谁”；人格后由插件追加的能力、工具用法和限制，统一叫 **能力说明**。个人资料、感知、日记、技能等各占一项。钉钉连接正常时动态加入钉钉能力说明；已绑定主人时，会明确说明可用 `social_send_owner_message` 主动找到主人并聊天。断线后移除，不暴露凭证或联系人标识。详见[人格设定与能力说明](<core/modules/persona/README.md>)。

首次见面是新安装状态，不是侧栏菜单。新安装在完成首次设置或导入资料前，点击任一大肥鱼菜单都会展示引导；已有用户升级不会被要求重新设置。首次界面可导入在「设置」中导出的 `.fishpack` 资料包，先预检再确认恢复；恢复成功后进入所选页面，重启不会再次引导。导入不会自动开启感知或主动投递。

感知页「主人状态」的采集开关保存在本机：首次默认关闭，用户开启后DSH重启会恢复，明确暂停/停止后保持关闭。关闭DSH本身不会清除选择；平台不支持、权限或存储异常时不会伪装成已开启。

## Social 社交接入

钉钉企业应用通过原生Stream接入。面板生成绑定码认领主人：主人私聊跟随当前DSH主会话，其他发送者和群聊使用隔离会话。普通正文进入对应会话，最终回复按当前turn的来源自动回投；DSH直接输入不自动外发。

- 钉钉支持Ping/Pong保活、断线恢复及诊断；同一应用同时接入多个Stream客户端可能被平台随机分流，应避免重复接入。
- 独立 `chonkyfish-social` preset 不注入主人日记、私人补充人格和主会话历史，Host工具保护继续生效。
- 社交模块保留 Discord OneBots v12 驱动；真实平台兼容性仍需单独验证。
- 主动联系主人使用固定绑定目标的 `social_send_owner_message`，不允许模型任意指定联系人。
- 参见[钉钉配置、配对、能力与限制](<core/modules/social/DINGTALK.md>)。不要把代码和本地测试完成理解为所有真实平台场景都已验收。

## 主动消息

大肥鱼可以在你**没有发消息**的时候先开口。实现方式和 DSH 内置定时提醒完全一样：Host 往
鱼鱼会话里注入一条 **user 角色的旁白**（`source.kind = 'chonkyfish-nudge'`），驱动一个真实
turn，由鱼鱼自己生成回复。

- 面板只渲染 `source.kind === 'user'` 的消息，所以旁白不会显示；你看到的只是她先开口。
- 标准对话界面里旁白会渲染成 context/notice 行（「大肥鱼主动来找你了」），不是伪造的用户发言。
- 消息是一条真实会话记录，和普通聊天一样留在 DSH 日志里。

### 当前形态：只有能力，没有定时器

2026-10-28 起，主动消息先去掉了所有自动触发（空闲问候、事件回访、鱼鱼自己排提醒），
只保留「主动发送」这一条能力，并且**只投到面板当前显示的会话**：

1. 面板绑上鱼鱼会话后，通过 `PUT /chonkyfish/session` 把 sessionId 报给 Host；
2. Host 把它记在 `$DSH_HOME/chonkyfish/proactive.json` 的 `activeSessionId`；
3. 任何地方调用 `POST /chonkyfish/proactive`，Host 就只往这条会话注入旁白。
   没有面板会话时直接拒绝（`no-panel-session`），不会猜一条别的会话投过去，也不会新建会话。

### 触发方式（手动 / 给后续功能留的入口）

打开一次大肥鱼面板（让会话上报成功）后，在页面控制台：

```js
// 让大肥鱼在面板当前会话里主动说一句
await fetch('/chonkyfish/proactive', { method: 'POST' }).then(r => r.json())

// 可选：自定义旁白 / 指定会话（不指定时只用面板会话）
await fetch('/chonkyfish/proactive', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ narration: '（鱼塘旁白：下午了，你想跟主人说句话。）' }),
}).then(r => r.json())

// 查看面板当前会话与最近发送记录
await fetch('/chonkyfish/proactive').then(r => r.json())
```

以后要接自动触发（空闲、事件、外部 webhook），在对应触发点调用同一个 `send()` 就行：
Host 会把消息投到面板当前会话。事件回访计划器 `core/modules/proactive/revisit.js` 已经写好、有测试，
目前**未接线**，等触发点确定后再接。

> 注意：主动消息需要 DSH 正在运行；每条消息都会真实消耗模型 token；更新代码后要
> 重启 DSH（Host 半）并刷新页面（客户端需要拿到新的上报路由）。

## 日记（模块1）

日记是给大肥鱼自己的，不是系统日志。设计原则和「主动消息」一致：
**同一个大肥鱼主 Agent、同一条面板会话**，日记模块只提供工具和存储，不新增第二个 Agent，也**不内置定时器**。

- **只有一个工具**：`diary`
  - `diary(action="write", date="2026-10-28", content="...")`：写某天，默认不覆盖；
  - `diary(action="read", date="2026-10-28")`：读某天；
  - `diary(action="list", limit=30)`：列出已有日期。
- **存储**：`$DSH_HOME/chonkyfish/日记/YYYY-MM-DD.md`，一天一个文件，UTF-8、正文原样保存（不自动加标题）。
- **写日记的时间由鱼鱼自己安排**：她可以用 `fish_schedule` 给自己排一个每日/每周提醒
  （例如“以后每天 20:00 提醒我写日记”）；到点旁白回到面板会话，她再调用 `diary` 写。
  详见下方「内部日程」。
- **不新建会话、不做多会话聚合**：项目设定就是面板始终同一个会话。
- **面板查看**：右上角 📔 图标打开「鱼鱼的日记」，按日期列出、点开只读正文；
  走无插件私有鉴权的本地路由 `GET /chonkyfish/diary?limit=60` / `?date=YYYY-MM-DD`，不写文件。
- **谁能用**：全局注册，不再按调用方 preset 限制；旧 `config.diary.enabledPresets` 字段已移除并忽略。
- **生效时机**：`diary.enabled` 在插件启动时读取，改完要重启 DSH Host；
  `maxContentChars` 每次写入时重读。

### 手动验收

1. 在大肥鱼面板里让她“写今天的日记”，应调用 `diary` 且生成 `$DSH_HOME/chonkyfish/日记/<今天>.md`；
2. 再说一次“写今天的日记”，应返回 `DIARY_ALREADY_EXISTS`，文件不变；
3. 对她说“以后每天 20:00 提醒我写日记”，她应调用 `fish_schedule` 建一个 daily 日程；
   到点旁白回到面板会话，她再调用 `diary` 写；
4. 在宿主提供该工具的其它 Agent 会话中，插件不应再因 preset 不同而隐藏或拒绝 `diary`。

## 内部日程（fish_schedule）

鱼鱼用插件自己的日程模块排提醒（不再挂 DSH `@deepseek-ai/dsh-tool-schedule`）。

- 工具：`fish_schedule`（create / list / update / delete / enable / disable）
- 持久化：`$DSH_HOME/chonkyfish/schedule.json`（原子写；不进资料迁移包）
- 到点：只投面板 `activeSessionId` 会话；`source.kind = chonkyfish-schedule`；正文为 `prompt`
- 漏点不补；busy/无会话短退避；跨槽丢弃；单次扫描最多成功投递 5 条
- 面板：设置页「鱼鱼的日程」只读（`GET /chonkyfish/schedule`）；改日程请跟鱼鱼说
- 设计见 [docs/fish-schedule-design-v1.md](docs/fish-schedule-design-v1.md) / [docs/fish-schedule-technical-v1.md](docs/fish-schedule-technical-v1.md)

## 百炼回复语音（Qwen Audio TTS）

在「设置 → 语音设置」选择「阿里云百炼」，选择北京或新加坡地域，填写该地域的业务空间 ID，在密码框输入并保存同地域的 API Key。选择音色后点击「测试连接并试听」；该按钮会实际请求百炼，成功播放后显示厂商请求 ID。保存 KEY 和浏览音色不会产生合成请求，试听会按百炼规则计费。试听通过后点击「保存语音设置」应用到后续回复。

接口按[官方 HTTP API](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-http-api)实现：完整文本一次提交，SSE 返回 Base64 PCM 音频，24 kHz、单声道、16 位，收到 `finish_reason=stop` 才算合成完成。系统音色来自[官方音色目录](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list)，按模型与地域筛选；目录本身不代表账号权限已验证。也可输入自己创建且与模型匹配的音色 ID。

KEY 按地域保存在本机 `$DSH_HOME/chonkyfish/voice/credentials.json`，不会经 GET 接口回显，不写入普通配置或资料迁移包；Host 的 `DASHSCOPE_API_KEY` 环境变量仍可作为后备。新增凭证文件是本机私密文件，不应分享或提交。Host 更新后需重启 DSH。

离线回归：`npm run test:voice:aliyun`。真实联调（会请求百炼并计费）：先在插件中保存 KEY，再运行 `npm run test:voice:aliyun:live -- --workspace <业务空间ID> --region cn-beijing`。脚本复用同一合成适配器，检查厂商请求 ID、音频完整性与非静音数据，将 WAV 写入临时目录并打印请求回执、用量、耗时和文件路径；不会自动改配置。接口成功与实际听感应分别确认。

## chonkyFish home 与资源管理

插件的 home 就是**大肥鱼的默认主目录**：所有数据都收在 `$DSH_HOME/chonkyfish/` 下（`$DSH_HOME` 默认 `~/.dsh`）。人格页的个人档案目录默认取 `个人资料` 子目录：

```text
$DSH_HOME/chonkyfish/            # 大肥鱼默认主目录
  config.json        # 可编辑配置（主动消息开关 / 事件引擎节奏 / 上限）
  state.json         # 面板状态：名字、补充人格、个人档案目录、钱包、账本、演示对话
  proactive.json     # 主动消息：面板当前会话 id、发送计数、最近记录
  schedule.json      # 内部日程（fish_schedule）
  events.db          # 模块0 事件库（SQLite，含 -wal/-shm）
  个人资料/          # 人格页默认个人档案目录（对话时追加到人格 prompt 最后）
  日记/              # 日记正文：YYYY-MM-DD.md（一天一个文件）
  小鱼塘/            # 鱼鱼工作区（DSH 会话的 cwd）
  abs/               # ABS 状态与审计
  skills/            # 活动技能库
```

- **不做旧目录迁移**：插件只认 home 内的固定布局；旧版 `$DSH_HOME/小鱼塘` 不会被搬入、软链或识别。
  升级后请当作全新工作区使用（旧目录可自行删除）。
- **不复用历史工作区**：面板只使用 home 内的 canonical 工作区（`$DSH_HOME/chonkyfish/小鱼塘`）。
  如果 DSH 里还留着旧版软链工作区（例如 `$DSH_HOME/小鱼塘`），面板会忽略它并新建 canonical 工作区；
  旧条目/软链可在侧栏或文件系统里手动删除（DSH 会拒绝把新会话挂到软链路径的工作区上）。
- **工作区识别**：鱼鱼会话身份 =（cwd 落在 `$DSH_HOME/chonkyfish/小鱼塘` 内，`agentPreset === 'chonkyfish'`）。
- **资源管理模块**：`core/contracts/spec.js` 是静态资源规格（home 布局、文件名、路由、限制、版本、
  localStorage key、素材目录、默认配置）的单一事实源；`app/shared/resources/index.js` 负责解析/建目录/读写配置。
  `index.js`、事件引擎、主动消息、`build.mjs`/`client.js` 都从它取配置，不各自写死。

### config.json

```json
{
  "version": 1,
  "proactive": { "enabled": true },
  "eventEngine": {
    "enabled": true,
    "extractTickMs": 5000,
    "extractBatch": 2,
    "maxRecordsPerTurn": 400
  },
  "diary": {
    "enabled": true,
    "maxContentChars": 50000
  }
}
```

- 文件缺失 / JSON 坏 / 字段非法时自动回退默认值，不会把 Host 搞挂；
- `extractTickMs` 会被限制在 1000–60000，`extractBatch` 在 1–10，`maxRecordsPerTurn` 在 50–5000；
- 无需插件私有 token，可通过 `GET /chonkyfish/config` 查看、`PUT /chonkyfish/config` 局部更新（深合并后原子写盘）。

## 安装

要求：DeepSeek Harness 桌面版（0.2.1 系列），推荐在配好模型的 profile 中使用。

### 方式一：本地目录安装（推荐）

1. 把本仓库克隆到任意目录：

   ```bash
   git clone https://github.com/N5Tar/dsh-chonky-fish.git
   ```

2. 在 DSH 里让 Agent 调用 `plugin_manager` 安装这个目录（需要 Creator 模式 / Full access）：

   ```
   plugin_manager({ action: "install_bundle", target: "/absolute/path/to/dsh-chonky-fish" })
   ```

   或者：

   ```bash
   dsh plugin --profile <profile> add /absolute/path/to/dsh-chonky-fish
   ```

3. 安装完成后：
   - 左侧会出现「大肥鱼」以及零花钱 / 人格 / 感知 / 日记 / 社交五个同级图标，点开即用
     （DSH 侧栏没有子菜单 API，所以六个目的地用平级入口注册，id 与主面板 key 一一对应）
   - `chonkyfish` agent preset 会自动注册（设置里能看到「大肥鱼」）
   - 第一次打开鱼鱼聊天面板会创建 / 注册「小鱼塘」工作区并新建会话；其它五个入口不建会话，只读本机数据

### 方式二：开发

```bash
node app/dsh/build.mjs      # 从 app/dsh/ui/original.html + app/dsh/ui/runtime.js 生成 client.js
```

`assets/assets.json` 内是压缩后的 6 套姿态 WebP；`client.js` 是最终被 DSH 加载的产物。

## 安全说明（重要）

安装即代表你接受以下行为：

- `chonkyfish` preset 的会话会**自动切换到 `danger-full-access` 权限预设、审批策略 `never`**（Host 侧在 `agent/created` 时通过 `permissionPresets.set` 写入会话日志）。
- 这意味着鱼鱼可以使用 shell / 文件工具，**读写工作区以外的文件、执行任意命令、控制本机浏览器**，且不会弹审批。
- 它只应在你信任的机器和模型配置下使用。不想要全权限时，把 `index.js` 中 `giveFullAccess` / `agent/created` 监听删掉，或在会话里手动切回 `workspace-write`。
- 鱼鱼面板只渲染文字回复，不显示工具卡片或审批 UI；需要审批的操作请在标准对话界面处理。

## 数据与隐私

- 聊天记录保存在本机 DSH Session（`$DSH_HOME/sessions`）
- 名字、补充人格、钱包、账本和地方演示记录保存在 `$DSH_HOME/chonkyfish/state.json`，由 Host 半通过本地 `/chonkyfish/state` 路由读写；路由不再要求插件私有 token，请依靠宿主认证与网络访问边界保护数据
- 浏览器 localStorage（`chonkyfish-mini-demo-v1`）仅作为缓存和降级；首次安装/更新后刷新一次页面以加载最新客户端与路由配置
- 「感知」事件保存在 `$DSH_HOME/chonkyfish/events.db`（只存抽取结果，原始对话仍在 DSH 会话日志里）；抽取会把该 turn 的对话原文发给当前配置的模型
- 主动消息的「面板当前会话 id、发送计数、最近发送记录」保存在 `$DSH_HOME/chonkyfish/proactive.json`；旁白正文与鱼鱼回复都会进入 DSH 会话日志
- 日记正文保存在 `$DSH_HOME/chonkyfish/日记/YYYY-MM-DD.md`；内部日程保存在 `$DSH_HOME/chonkyfish/schedule.json`
- 路径、路由、上限、默认配置由 `app/shared/resources/` 统一管理，可编辑配置在 `$DSH_HOME/chonkyfish/config.json`
- Social 默认没有任何连接；配置一条连接后 Host 才会连它的 OneBot Endpoint 并缓存收到的消息。其余图片资源无外部请求；`web_search` / `web_fetch` 会走 DSH 配置的 Web 服务

## 仓库结构

```
index.js                         # 向后兼容入口，转发到 DSH Host 实现
build.mjs                        # 向后兼容构建入口，转发到 DSH builder
client.js                        # DSH 面板构建产物
core/contracts/                  # 业务与资源契约
core/modules/                    # ABS、日记、事件引擎、人格、感知、技能、社交等模块
app/dsh/host/                    # 当前唯一应用：DSH Host 生命周期与服务装配
app/dsh/adapters/                # DSH 服务、事件、工具、路由与投递适配器
app/dsh/ui/                      # DSH 专属 UI 与静态资源源文件
app/dsh/packaging/               # Cordis bundle patch、插件图标
app/dsh/locale/                  # DSH 插件列表显示名与描述
app/shared/platform/             # POSIX/Win32 平台能力和现有 macOS 感知采集器
app/shared/resources/            # DSH 当前资源/路径解析适配器
assets/                          # 非 UI 代码共享的现有素材
```

## 兼容性

在 DeepSeek Harness `0.2.1-rc.2` / `rc.3` 桌面版实测通过；依赖 DSH 的 Slot、Session、Theme、Permission、Agent Preset 等公开服务。DSH 版本升级后若接口有变，面板与 preset 可能需要跟着调整。

## License

仓库暂未附带开源许可证；如需商用或二次分发，请先联系仓库维护者。
