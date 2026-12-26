# 大肥鱼桌面端 · 插件化与工作台设计 v1

**状态**　2026-12-14 · 桌面功能已插件化，macOS 工作台、五种本机执行器和状态提醒已实现。真实账号的云端往返待验收\
**目标**　先让所有现有桌面功能通过插件加载，再让主人在同一面板的工作台直接使用 Codex 或 agy。鱼鱼只接收有限的工作状态。\
**已确认**　仅桌面端，macOS 先行。DSH 不支持工作模块。禁止 Claude Code。存量插件化验收通过之前，不接工作执行。\
**本次范围**　第一阶段迁移现有桌面能力。第二阶段接入工作流和本机执行器，附[离线交互原型](prototypes/desktop-work.html)。工作记忆只预留方向。暂不做 Windows、远程调度、第三方可执行插件市场或全仓重写。

## 当前实现

[macOS 使用说明](../app/macos/README.md)记录构建、启用和登录方式。[工作插件清单](../app/desktop/work/manifest.js)声明各项权限、依赖和启用关系。[内置目录](../app/desktop/modules/index.js)与原生构建共用插件标识和工厂键。新安装默认开启工作台、文件预览、内嵌浏览器和网页自动化。五种本机执行器默认开启，保留用户已有的开关设置。鱼鱼工作提醒和 Pi 兼容驱动仍需单独启用。用户更改开关后重启应用生效。

[原生工作页](../app/macos/Sources/Pet/WorkWindow.m)通过私有管道连接[工作进程](../app/desktop/work/host.js)。[工作库](../app/desktop/work/database.js)在首次打开时升级旧草稿。每条线程绑定一个项目，每轮使用一种执行器，同一执行器的线程共用本机已有的登录状态。任务只使用本轮激活且已授权的执行器。已完成的记录和本机草稿可以离线查看。

[启动器](../app/desktop/work/cli.js)检查默认安装位置或用户指定的可执行文件，验证官方签名标识和发布者，在所选项目目录直接启动本机 CLI。认证由 CLI 自己管理。发送消息时无需预读账号。显式检查账号和授权用量查询可读取对应提供方的本机凭据。工作台默认使用当前用户的全权限。CLI 可以直接执行命令、联网、读写项目外的文件并向服务端发送内容，无需逐次确认。请只打开可信项目。

## 1. 主人看到什么

平时点鱼身回到上次打开的页面，快捷对话始终直达鱼鱼。首次升级后，原有功能、资料和开关原样保留。在「插件」里可以看到每项功能的来源、权限、依赖、可用状态及停用影响。**第一阶段即使从未安装工作台，也能独立交付。**

从菜单栏或桌面主页打开工作台，在插件目录按需启用执行器。第一次选择本地文件夹，可以是代码库，也可以是放周报、合同草稿或调研材料的普通目录。工作不要求先给鱼鱼配模型、开麦克风、开感知或登录社交账号。

### 单窗口与页面恢复

[交互原型](prototypes/desktop-work.html)默认展示工作插件已启用时的双入口主页。macOS 面板只创建一个窗口，按需加载陪伴和工作两个独立的 WKWebView。窗口每次只显示一个页面，切换和重新打开时复用页面，保留各自的输入、会话和阅读位置。切到陪伴后工作进程继续运行，隐藏的工作页不能发起任务或批准操作。

原生偏好只记录上次显示的页面标识和工作项目、会话的 UUID。重启后，陪伴页按当次启用的插件和宿主端口重建地址，工作页按首份快照核对选中项。插件停用或会话删除时回退到可用页面或会话。恢复不会自动发送消息或重放操作。

| 页面 | 主人看见什么 | 信息边界 |
| --- | --- | --- |
| 主页 | 鱼鱼立绘与文件夹插图并列，提醒频率在工作台中设置 | 只提供入口与提醒偏好，不列项目名、对话摘要或最近文件。工作插件未启用时不展示工作入口与提醒设置 |
| 宠物陪伴 | 悄悄话、可触摸和投喂的鱼鱼、贝壳余额与日记。全权限说明属于陪伴会话 | 输入始终发给鱼鱼。工作状态显示在临时气泡中，不插入聊天记录，点击只能打开工作台 |
| 工作台 | 项目列表、线程、执行器、文件变更与待决请求 | 输入只发给当前线程的 CLI。工作页不展示个人对话、日记、贝壳或陪伴工具 |

两边使用现有桌宠的[颜色与排版](../app/desktop/ui/tokens.css)和[组件库](../app/desktop/ui/components.css)。浅蓝画布、半透明侧栏、白色选中项、分段控件、主按钮与弹窗保持一致。陪伴页让立绘和对话占据中心，工作页把空间留给线程和审阅。窄窗口折叠侧栏，始终保留两个页面的切换入口。原型仅展示部分陪伴插件，完整范围见第 3.2 节。

### 一次工作如何与陪伴衔接

| 时刻 | 工作台 | 鱼鱼 |
| --- | --- | --- |
| 主人选中项目，在新线程输入“把本周访谈整理成一页评审摘要，保留原始记录” | 显示目录、执行器、权限，提交给所选 CLI | 不知道项目、输入或文件 |
| CLI 整理材料，主人切回悄悄话 | 线程继续运行，面板可关闭后重开 | 照常陪伴，没有工具播报 |
| CLI 仍要求人工确认时 | 原线程显示具体改动、范围及原生选项 | 允许提醒时显示“有一步在等你点头。”只能打开工作台或关闭提醒 |
| 主人明确批准，CLI 返回结果 | 对照原文与改动、查看验证结果，继续追问 | 确认结束后可说“这一轮忙完啦，要不要歇一会儿？” |
| 主人对着鱼说“帮我同意吧” | 待决状态不变 | 没有批准、代发、续跑或取消能力 |

### 业务架构

```mermaid
flowchart LR
  U[主人] -->|管理功能| P[桌面插件管理]
  P -->|装配| F[陪伴插件组]
  P -->|第二阶段装配| W[工作台插件]
  U <-->|悄悄话与日常互动| F
  U <-->|项目、线程、审批、验收| W
  W <-->|每轮选择一个执行器| C[Codex 或 agy]
  C <-->|当前用户权限| D[本机文件]
  W -->|提交后的状态| B[状态筛选插件]
  B -->|有限枚举| N[桌宠气泡]
  N -->|提醒| U
```

主人决定做什么、是否授权和是否满意。插件管理负责加载，工作台负责调度，CLI 执行，项目目录保存实际成果。筛选器只能输出状态，气泡没有回到 CLI 的控制通道。图中未画出的停用、静默、掉线均不触发代办。未来记忆不在这条链路上。

## 2. 当前证据与方案选择

以仓库 `40eb685` 为基线。近期 `66923c8` 至 `40eb685` 已有 macOS 桌宠、桌面基座及快速对话。沿用[架构约定](architecture-refactoring-design-v1.md)的依赖方向和 第 6.4 节的登记与算法规则。桌面现状以代码和[功能清单](feature-module-inventory.md)交叉核对。

| 观察到的事实 | 设计影响 |
| --- | --- |
| [模块装配](../app/desktop/modules/index.js)既有 `OPTIONAL_MODULES`、`install/close`，也有日记、日程、技能、感知和迁移的直接安装。模块可拿到完整上下文 | 在原入口演进为唯一插件目录。只给可选模块加清单会漏掉直接安装 |
| [页面宿主](../app/desktop/page-server.js)创建聊天、Pi 兜底、事件库、社交、ABS、模型和 MCP，先匹配模块路由再走内联分支。[导航](../app/desktop/nav.js)与[页面路由](../app/desktop/modules/pages.js)另有静态列表 | 入口、页面资源、工具、后台进程和持久化副作用都要有同一个插件所有者。只隐藏菜单无法停用 |
| [原生入口](../app/macos/Sources/Pet/PetApp.m)、[窗口](../app/macos/Sources/Pet/PetMenu.m)、[气泡](../app/macos/Sources/Pet/PetBubbleController.m)及[构建](../app/macos/build.mjs)直接绑定桌宠、对话、偏好与宿主进程 | 插件清单必须覆盖原生能力。仅改 Node 模块会留下独立启动的气泡和快捷入口 |
| [陪伴运行时](../app/desktop/fish-runtime.js)拥有持久会话、工具和消息事件。[现有任务](../app/desktop/modules/tasks.js)会将结果经 `runtime.deliver` 投给鱼鱼。[记忆](../app/desktop/modules/memory.js)与[事件](../app/desktop/modules/events.js)订阅消息 | 隐藏旁白仍进入上下文。工作不用这条消息链，也不注册成鱼鱼工具 |
| [共享宿主检测](../app/desktop/host-lock.js)在启动时判断只读。[根包](../package.json)发布 `core/**` 和 `app/shared/**`，不含 `app/desktop/**` | 保留只读语义。桌面插件清单、可执行适配器与工作 UI 留在桌面发布边界。发布时检查 DSH 不携带工作专用实现 |
| [内置工具](../app/desktop/modules/builtin-tools.js)有文件和命令能力，[Pi 权限说明](../app/desktop/pi-host.js)明确全权限 | 插件间的 API 限制不能阻止同一系统用户的任意读写。必须区分产品数据流和真实进程权限 |

| 可选结构 | 优点 | 代价与结论 |
| --- | --- | --- |
| 每项功能做成独立进程，以 RPC 连接 | 进程故障范围小，便于差异化授权 | 每个定时器、页面和语音回调都要远程化，迁移风险高 |
| **内置插件统一登记，按权限分运行环境** | 复用现有模块接口，原生入口也由清单驱动。工作执行单独托管 | 同进程插件必须可信，需要验证跨进程约束。建议采用 |
| 直接嵌入完整 T3 Code 运行时，外包一层插件 | 工作 UI 覆盖广 | 多出一套插件、身份、执行器发现和数据管理路径，难以保证禁用策略。仅借鉴可分离部分 |

## 3. 第一阶段 · 所有桌面功能插件化

### 3.1 最小宿主和插件契约

宿主只负责应用生命周期、原生窗口容器、资源解析、进程通信、能力授权、插件发现和停用、故障诊断与恢复入口。**业务逻辑、业务菜单、模型选择、任务执行、定时器和鱼身行为全部由插件贡献。** 普通「插件」管理页也由内置管理插件提供。即使管理页损坏，宿主仍能进入最小恢复界面，重置启用项或退出。

借鉴 [Codex 插件打包](https://developers.openai.com/plugins/build/plugins)和[发现及使用流程](https://learn.chatgpt.com/docs/plugins)的清单、目录、依赖、安装与授权分离。大肥鱼插件有自己的桌面接口。现有鱼鱼技能、MCP 服务和 CLI 自己安装的扩展各有原所有者，均不会自动获得桌面插件权限。

- **目录**　以 `app/desktop/modules/index.js` 为组装入口，改由桌面内置清单生成唯一目录，替换可选数组和内联安装分支。每个插件有稳定 ID、版本、宿主 API 范围、适用平台、必需和可选依赖、权限、贡献及启动时机。内置目录随应用安装，首版不扫描项目目录，不执行外部清单里的脚本。
- **绑定**　构建时将声明的服务、页面和原生工厂键映射到源码中的受信实现。macOS 构建消费同一清单生成原生登记。清单无任意命令、算法名、路径或动态下载地址。路径、版本、限额、路由键对应值仍由 [spec.js](../core/contracts/spec.js) 定义，经 [resources](../app/shared/resources/index.js) 消费。可替换计算在能力自己的 `algorithms/`，插件只决定是否装配。
- **权限**　有效能力取声明、宿主策略、用户授权及当前模式的交集。清单声明不构成授权。按插件注入受限接口和注销函数，禁止传递整个 `runtime`、`ctx`、`installed`、凭证集合或数据库连接池。兼容包装器留在装配侧，按现有调用裁剪。只有随应用审查的代码可以进程内运行。
- **位置**　业务仍归 `core/modules/<能力>`，通用非 UI 技术适配归 `app/shared`。桌面装配和进程管理归 `app/desktop`，新 macOS 页面、原生行为和窗口归 `app/macos`。保留既有 DSH 页面兼容引用并限制可达入口，不增加跨端 UI 依赖。现有 DSH 发布与安装方式保持原样。

以日程为例，以下为**拟议清单**，键引用现有登记。只读时仍可查看，不装计时器或写工具。

```json
{
  "id": "companion.schedule",
  "version": "1.0.0",
  "hostApi": "^1",
  "platforms": ["macos"],
  "requires": [],
  "optional": ["companion.chat", "companion.proactive"],
  "activation": "startup",
  "permissions": ["schedule.read", "schedule.write", "companion.deliver", "timer"],
  "contributes": {
    "page": "schedule",
    "routeKeys": ["schedule", "schedulePage"],
    "tool": "fish_schedule",
    "service": "schedule"
  },
  "readOnly": { "page": "schedule", "routeKeys": ["schedule", "schedulePage"] }
}
```

清单只描述最大能力。`prepare(ports, scope)` 登记资源，`start()` 才允许产生副作用，`close(reason)` 可重复调用。`scope` 记录每个路由、事件订阅、计时器、视图、原生项与连接的清理函数。已有 `install` 经包装器接入，必须把立即启动的行为推迟到 `start`。保留现有工具、路由和消息事件实现，按用途从鱼鱼运行时拆出宿主通用登记部分，不保留两套匹配器。

### 3.2 全量迁移清单

下表按[现有回归编号](regression/)追踪。一个插件可以同时拥有服务、前端和原生贡献。每个贡献只能有一个所有者。

| 范围 | 拟议插件 | 迁移验收重点 |
| --- | --- | --- |
| 基座 INF-01～03 | 宿主提供路径、平台、存储工厂 | 不提前创建业务库、打开连接或启动业务循环。每个插件持有自己的存储生命周期 |
| INF-04～06 | `connections.models`、`connections.mcp` | 厂商、模型流、MCP 管理、探测和 OAuth。连接页面与处理器按所有者分派，停用一方不影响另一方 |
| MOD-01、02 | `companion.state`、`companion.persona`、`companion.chat`、`companion.pi`、`companion.wallet` | 共享状态单写者，保留姓名、档案、投喂和账本。人格只供陪伴。聊天拥有会话、SSE、停止、重置与模型循环。Pi 兼容驱动独立登记，明示其全权限 |
| MOD-03、04、07 | `companion.schedule`、`companion.diary`、`companion.skills` | 页面、工具与日程扫描环一同接管。日记无新定时器，技能内容不作插件代码加载 |
| MOD-05、06 | `companion.abs`、`companion.proactive` | 实验台、活动库、行为时钟、休息和未读规则。无有效面板会话拒投，禁止新建或猜测会话 |
| MOD-08、09、11 | `companion.events`、`companion.memory`、`companion.perception` | 事件抽取与查询、记忆索引及读取、前台采集独立开关。感知页通过可选区块组合，禁止重复监听 |
| MOD-10、12 | `companion.social`、`companion.voice` | 绑定、连接、收件箱与回投，音频资源、通话与任务播报。停止时释放麦克风、连接和重试 |
| MOD-13、14 | `desktop.config`、`desktop.migration`、`desktop.hello` | 配置、设置页、导入导出、首次设置。必需的首次设置和迁移互斥检查不能通过停用绕过 |
| MOD-15、16 | `companion.tasks`、`companion.tools`、`companion.mcp-tools` | 陪伴任务恢复、内置工具和动态 MCP 工具分别登记。全权限含义继续明示，不增加权限 |
| MOD-17、原生偏好 | `pet.avatar`、`pet.quick-chat`、`desktop.preferences` | 立绘、播放、拖动、隐藏、菜单动作、气泡、快捷输入、阻止休眠与偏好同步。停用释放订阅和电源断言 |
| 桌面特有 | `desktop.home`、`desktop.ui-kit`、`desktop.plugins` | 主页、导航、组件示例和插件管理。首页、快捷导航、独立页与深链共用一份有效贡献列表 |

**依赖方向**　箭头以“需要”为义。人格需要状态，聊天需要人格，快捷对话需要聊天和桌宠，MCP 工具需要连接与聊天。模型、记忆和工具作为可选服务挂入聊天，聊天不反向依赖其消费者。日程可以独立查看。只有聊天提供投递能力且主动搭话提供当前会话时，日程才启用定时投递。ABS、社交、语音、任务通过各自受限端口接入。Hello 和迁移通过生命周期回调协调已启用的采集器、ABS 和社交，不直接访问其它插件内部对象。缺少会破坏数据一致性的回调时拒绝导入。

**授权入口**　仅允许受信原生面板中的插件管理页通过专用桥变更启用项与权限，由宿主核实窗口、插件 ID、版本、权限集和用户确认。普通页面、陪伴工具、深链与本地 HTTP 不能批准。新权限需重新确认。Pi 兼容驱动仅在已明确允许、当前模式可写且策略匹配时沿用旧兜底。停用模型插件、撤权或只读时不得转用 Pi。

**用户控制**　插件页展示“内置、启用、按需待命、只读、依赖缺失、需重新授权、故障”及原因。开关控制插件加载，模块原有的业务开关仍由原模块负责。停用前列出连带影响，默认拒绝破坏必需依赖，可明确选择联动停用。必需安全检查随相应功能锁定。停用保留资料，删除数据必须单独确认。

### 3.3 系统交互与故障恢复

```mermaid
sequenceDiagram
  participant M as macOS 外壳
  participant H as 桌面宿主
  participant R as 插件目录
  participant P as 功能插件
  participant S as 原有业务存储
  M->>H: 启动，协商构建版本和平台
  H->>H: 判定只读与写入权，检查未完成迁移和安装状态
  H->>R: 合并内置清单、桌面启用偏好与授权
  R->>R: 校验依赖图、能力与贡献冲突
  loop 按依赖顺序准备
    R->>P: prepare(限定能力, scope)
    P->>S: 仅校验所需只读资源
    P-->>R: 返回可撤销贡献
  end
  R-->>M: 暂存同代菜单、页面与原生工厂键
  M-->>H: 确认可用，保持未激活
  H->>P: 按必需依赖逐层 start，按模式打开资源
  P-->>H: 返回就绪结果
  H-->>M: 发布成功项，解除对应请求及后台屏障
  M->>H: 停用或退出
  H->>P: 停止受理，逆序 close 并释放 scope
```

外壳只实例化获准的原生贡献。目录决定依赖，宿主决定权限，插件持有资源，原有存储仍是业务事实来源。启动屏障沿用现有 `ready` 语义，准备阶段不等待自己才能释放的屏障。必需依赖决定拓扑顺序，可选服务通过就绪通知绑定，撤销时降级，不能互等。图中省略按需插件的延迟实例化，它们在首次使用时走同样的准备和回收流程。

- **数据准备**　共享根的进程检测不能充当互斥锁。桌面实例先取得本地单写权，遵守 DSH 托管时的只读限制。发现未完成导入时，在业务开库前调用迁移插件不可跳过的恢复钩子，与是否启用导入页面无关。只读、缺少恢复能力或恢复失败则冻结相关业务，禁止绕过并继续写。
- **启动**　先静态校验重复 ID、版本、依赖环、路由重叠、工具和原生键冲突，冲突双方均不发布。只读模式按现有行为保留查看和拒写响应，不开启写库、连接、采集或投递。首次安装判定沿用 [Hello 检查](../app/desktop/modules/hello.js)，空目录、插件偏好与新建数据库不能把新用户误判成老用户。
- **失败**　准备异常立即逆序清理局部资源，阻断必需下游，移除其入口，其他分支可用。原生握手代号不一致时撤回相应贡献。启动后失败同样撤销并提供手动重试。管理或基础校验失败只进恢复界面。停用时先停止新请求，处理在途工作，再释放资源，旧代回调丢弃。
- **兼容**　启用选择及授权版本仅存桌面私有偏好，原子替换，保留最后可用版本。全新安装与升级在旧功能上沿用各自默认值和用户选择，不自动开启感知、投递或新增授权。原数据路径、schema、工具名、消息来源、只读返回及 `.fishpack` 范围不变。损坏配置进入恢复入口，不默认重开敏感功能。
- **渐进替换**　先以测试列出旧入口与行为基线，再按表中依赖逐组迁移。每组切换时同步删除对应旧装配和直通分支，禁止双注册或双写。原生和 Node 共用同一版本目录。回退只用能识别既有撤权记录的兼容版本，不兼容则进入恢复界面，不搬旧目录、不恢复第二个写入者。

### 3.4 存量切换顺序

| 批次 | 切换内容 | 可以独立验证的结果 |
| --- | --- | --- |
| A · 宿主 | 插件目录、生命周期、桌面偏好与恢复、导航和原生握手。用组件库页先验证完整的装载与卸载 | 移除组件库贡献后，菜单和直达地址一起失效，其余原有业务可用 |
| B · 数据与对话 | 状态、配置、迁移、首次设置、模型、人格、聊天与 Pi。再接钱包、工具、MCP、陪伴任务 | 同一份旧数据升级后可对话，撤销某项能力后不再注入对应提示或工具。不能因重置聊天丢失账本 |
| C · 陪伴与原生 | 日记、技能、日程、事件、记忆、感知、主动消息、ABS、社交、语音、桌宠、气泡、偏好。逐项收回旧启动代码 | 旧模式与新模式能对照相同输入。无重复连接、计时器、工具和通知，单个插件故障可以恢复 |
| D · 清空旧入口 | 删除静态菜单、宿主内联业务回退和无所有者的原生动作，扫描发布产物 | 所有业务贡献都能追溯到一条清单，禁用全部业务时通过空宿主检查 |

每批都从原有实现切换所有权，不复制业务数据。测试可以分别运行新旧版本对照，同一份真实数据始终只有一个写入者。

### 3.5 进入工作阶段前的验收门槛

| 检查 | 通过标准 |
| --- | --- |
| 全量对照 | INF-04～06、MOD-01～17 和桌面独有项均有清单、唯一工厂、停用路径和对应测试。空目录模式只剩恢复入口、通用窗口与退出，零业务进程。第一阶段没有工作插件注册、CLI 探测或工作数据目录 |
| 逐个停用 | 自动遍历插件并重启。路由、深链、工具、提示词、菜单、首页徽标、后台、缓存和原生项同时失效。重点测 [内联兜底](../app/desktop/page-server.js)、[嵌入页](../app/desktop/embedded-page.js)语音包、[人格能力说明](../core/modules/persona/modules.js)和记忆模块绕开技能插件写库。停用桌宠仍可由菜单栏管理插件 |
| 异常与升级 | 必需依赖缺失、重复 ID、动态 MCP 同名、激活半途抛错、重复启停和旧代回调均不覆盖已有贡献。升级旧存档不重走 Hello，空机仍可首次设置。只读演练覆盖 [模型与 MCP 写入口](../app/shared/connections/http.js)，当前它们没有统一接收 `hostMode`，需在桌面分派及存储端口两处拦截 |
| 生命周期 | 原生退出先请求宿主排空，再逆依赖逐层等待，最后关闭存储与进程。启动时写入运行标记，排空成功后清除，强退留下标记供下次恢复。气泡 SSE 不重连，电源断言已释放，无重复日程、社交投递和采集。停用模型或撤回授权后，用替身验证 Pi 零启动。旧 [PetHostProcess](../app/macos/Sources/Pet/PetHostProcess.m) 的端口与偏好输出不能充当退出确认 |
| 回归证据 | 在隔离临时目录执行 `npm run test:desktop`、`test:connections`、`test:resources`、`test:platform`、`test:avatar` 和各迁移能力对应的行为组，补插件契约测试。用 `node app/macos/build.mjs` 构建后实测窗口、气泡、只读、升级、退出。核对 DSH 打包清单和现有行为。单测、构建和实机记录分别留证 |

**放行条件**　以上全部通过，旧装配没有剩余业务入口，才能合入工作台和执行器。以下为通过这一关之后的设计，原型只用虚构数据，不启动任何 CLI。

## 4. 第二阶段 · 独立工作台

### 4.1 插件与交互

**独立插件**　[工作台议题](desktop-work-issues-design-v1.md)（`work.issues`）仅依赖 `work.workspace`。在会话左上角关联议题后，可将回答或选段发布到该议题。各会话按需用 `#` 引用共享内容。

| 插件 | 拥有 | 不可获得 |
| --- | --- | --- |
| `work.workspace` | 项目选择、线程、时间线、工作台、审批、产物审阅和工作记录 | 鱼鱼会话、人格、陪伴工具、个人资料与记忆 |
| `work.visual` | 随工作台加载的本机预览、发布和交互看板 | 页面不能访问工作台桥接接口、磁盘文件、网络或陪伴数据 |
| `work.inspector` | 随工作台加载的侧栏容器、会话标签和布局 | 直接读文件、联网或操作网页 |
| `work.files` | 项目文件树、只读预览、Quick Look 和本地缩略图 | 浏览器控制、写入文件 |
| `work.terminal` | Ghostty 交互终端、当前项目或工作树下的本机登录 Shell，具有当前用户的读写、执行和网络权限 | CLI 自动化控制、陪伴进程数据桥接 |
| `work.browser` | 手动浏览网页、标签页和独立 WebKit 实例 | CLI 网页操作、工作台脚本接口 |
| `work.browser.automation` | 当前轮次的网页操作、虚拟鼠标和浮动小窗，依赖内嵌浏览器 | 其他会话的网页控制权、已交给用户的输入控制权 |
| `work.codex`、`work.agy` | 各自的协议、会话句柄、能力协商与事件转换，按需启动 | 任意 CLI 入口、其它执行器的认证和历史、直接发气泡 |
| `work.notice` | 订阅受限的状态变更、提醒偏好与去重 | 内容、路径、命令、审批选项、控制接口 |
| `pet.avatar` 的提醒贡献 | 用本地文案展示状态，点击激活工作台 | 工作数据库、线程详情、回复与审批接口 |

工作台可在陪伴聊天、语音、通知插件全部停用时使用。没有可用执行器时仍可浏览本地历史。工作进程归工作插件托管，窗口关闭不终止任务。退出应用、停用执行器或移除项目时，若仍有活动轮次，提供“继续保留”和“请求停止后退出”，未知结果不显示为已停止。

[授权记录](../app/desktop/plugin-host.js)按插件标识、版本、API 和权限分别计算指纹。旧版已启用工作台且没有附属项记录时，桌面宿主在启动锁内一次性补齐默认项。停用的工作台、已保存的可选项、损坏记录和失效指纹不会被默认值覆盖。工作进程只读取已保存的授权。

工作台与两个必需附属项（`follows`）一起加载，任一指纹失效时，工作台需重新授权。文件、浏览器和自动化（`defaultWith`）各自保留授权和停用选择。单项权限变化只影响该项及其依赖方。原生端和工作进程都按清单核对依赖，浏览器不可用时不向 CLI 提供自动化工具。

[侧栏](../app/desktop/ui/work/inspector.jsx)按原生入口加载[文件](../app/desktop/ui/work/file-panel.jsx)、[浏览器](../app/desktop/ui/work/browser-panel.jsx)和[自动化](../app/desktop/ui/work/browser-automation.js)。两种面板都未启用时不注册侧栏交互。断开时释放标签、监听和读取任务。自动化停用时不向 CLI 注入 FishBrowser，不创建虚拟鼠标或小窗。小窗和侧栏以原生挂载成功为可见条件。弹窗遮挡或挂载失败时报告不可见，新的打开请求可在原标签上重试。

**新建会话**　按 T3 Code 的[添加项目](https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/web/src/components/CommandPalette.tsx#L715-L760)与[新建会话](https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/web/src/hooks/useHandleNewThread.ts#L277-L444)流程，添加新文件夹直接进入居中的草稿输入区并聚焦。重选已添加的项目时优先打开最近的正式会话。侧栏「新建会话」、文件夹菜单中的项目新建按钮与 ⌘N 共用同一逻辑。复用当前项目的空白草稿，已输入内容的草稿停放在会话列表顶部。标题里的项目选择器可将当前草稿移到已有或新添加的项目。首发前可切换 Codex 和 agy，各自复用本机登录。

**会话侧栏**　参照 T3 Code 的[三行布局](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/packages/client-runtime/src/state/threadRowLayout.ts#L80-L98)和[列表分组](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/packages/client-runtime/src/state/threadList.ts#L216-L286)。项目名与时间、标题、本机名称与 CLI 图标各占一行。无需先展开项目，项目筛选、新建和移除都在顶部文件夹菜单。正在执行的会话单独分组，待确认和执行结束的会话保留在主列表。工作库 v12 新增可空的 `thread.settledAt`，只有手动收尾的会话进入单行列表。恢复或新一轮受理时清空该标记。升级不会自动归档已有会话。

**工作对话渲染**　沿用 T3 Code 的 [ChatMarkdown](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/web/src/components/ChatMarkdown.tsx#L2026-L2112) 和 [Words 解析流程](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/web/src/markdown/wordsHast.ts)。[工作台渲染器](../app/desktop/ui/work/markdown/message.jsx)使用上游随仓分发的 Pierre Words 分支包（`7c04b7f1`），将解析结果转换为 HAST，过滤后交给 React。流式消息按完整块复用，完成后保留选区与代码块状态。Pierre Highlights 增量高亮，Pierre Trees 提供文件图标，Pele 绘制 Mermaid。主对话、只读子智能体与展开的分析共用同一套渲染组件。命令输出和文件差异保留原文。

工作台页面将脚本、WASM 和图标打包在本地。用户消息对 HTML 转义，助手正文仅保留许可的结构和属性，普通 HTML 代码片段按源码显示。原生窗口校验链接点击来源和本机文件范围。

**对话索引与进度**　参照 T3 Code 的 [TimelineMinimap](https://github.com/pingdotgg/t3code/blob/v0.1.13/apps/web/src/components/chat/TimelineMinimap.tsx) 和 [TimelineWorkGroupRows](https://github.com/pingdotgg/t3code/blob/v0.1.13/apps/web/src/components/chat/TimelineWorkGroupRows.tsx)。至少有两条提问时，对话左侧每条短线对应一条用户消息。悬停预览问题和该轮最后一条回复，点击跳转。历史索引只读取文本摘要，跳转时按需加载消息。执行时从本轮受理时间起按整秒计时，插话不重置。最近一组连续步骤优先显示仍在执行的操作，点击展开原始记录，完成后沿用工作过程折叠规则。

**右侧栏**　参照 T3 Code 的 [FileBrowserPanel](https://github.com/pingdotgg/t3code/blob/fdc395d273183b97767df56a567509480dec4ae0/apps/web/src/components/files/FileBrowserPanel.tsx)、[FilePreviewPanel](https://github.com/pingdotgg/t3code/blob/fdc395d273183b97767df56a567509480dec4ae0/apps/web/src/components/files/FilePreviewPanel.tsx) 和 [HostedBrowserWebview](https://github.com/pingdotgg/t3code/blob/fdc395d273183b97767df56a567509480dec4ae0/apps/web/src/browser/HostedBrowserWebview.tsx)。[侧栏](../app/desktop/ui/work/inspector.jsx)按会话保留文件和网页标签。对话、子智能体、文件操作和差异共用链接入口，默认在窗口内查看。相对路径从当前工作树或项目目录解析，[原生读取器](../app/macos/Sources/Pet/WorkPreviewFiles.m)在用户主动打开时遵循 macOS 账户的读取权限。项目外的绝对路径、隐藏文件和符号链接均可查看。超过 16 MiB 的文件通过内嵌 QLPreviewView 读取。对话内自动加载的缩略图仍校验工作目录，内置 HTML 文件预览沿用离线看板沙箱。

[浏览器](../app/macos/Sources/Pet/WorkBrowser.m)按标签创建独立的 WKWebView，使用临时网站数据存储，不注册工作台的脚本消息接口，阻止对陪伴宿主端口的请求。参考 T3 Code 的 [preview 操作](https://github.com/pingdotgg/t3code/blob/fdc395d273183b97767df56a567509480dec4ae0/apps/server/src/mcp/toolkits/preview/handlers.ts)、[会话与标签绑定](https://github.com/pingdotgg/t3code/blob/fdc395d273183b97767df56a567509480dec4ae0/apps/server/src/mcp/PreviewAutomationBroker.ts)和[设备尺寸](https://github.com/pingdotgg/t3code/blob/fdc395d273183b97767df56a567509480dec4ae0/packages/shared/src/previewViewport.ts)。工作台与网页分别持有独立的 WebKit 配置。网页没有工作台的本机文件读取、CLI 或控制通道。

工作宿主按轮次为 Codex、agy 提供 [FishBrowser](../app/desktop/work/tools/browser-cli.js) 的命令路径。macOS 通过临时 Unix 域套接字通信，Windows 通过带会话凭据的命名管道通信。Windows 版 Codex 还可直接使用动态工具。Codex 通过应用上下文、agy 通过 ACP 消息获取操作说明。[请求转发](../app/desktop/work/browser.js)复用原生宿主的标准输入输出，无需 MCP、TCP 服务或全局技能。浏览器指令以工作线程、当前轮次和标签 ID 定位。工作台只在当前会话显示网页，后台会话可以创建和操作自己的标签。切换会话、收起小窗或隐藏工作台只卸载显示区域。工作台页面重新加载时，原生端在内存中保留本轮控制的网页，收到新快照后按会话和轮次重新绑定。等待恢复的请求沿用原超时，已派发的操作不自动重放。退出应用或工作进程断开后释放网页。页面快照生成元素引用，换页、再次快照或接管后应重新定位。浏览器操作没有逐步确认，接管时保留状态查询、快照和等待，暂停写操作及脚本执行。临时截图和控制套接字在本轮结束或取消时清理，显式保存的截图保留。

浏览器小窗参照 T3 Code 的 [agentOpenedPreviews](https://github.com/pingdotgg/t3code/blob/cbbafdc59cb278ec7524739c5f649c1ef6f4c0f8/apps/web/src/components/preview/agentOpenedPreviews.ts)、[ThreadPreviewMiniPlayer](https://github.com/pingdotgg/t3code/blob/cbbafdc59cb278ec7524739c5f649c1ef6f4c0f8/apps/web/src/components/preview/ThreadPreviewMiniPlayer.tsx) 和 [previewMiniPlayerLayout](https://github.com/pingdotgg/t3code/blob/cbbafdc59cb278ec7524739c5f649c1ef6f4c0f8/apps/web/src/components/preview/previewMiniPlayerLayout.ts)。工作台按会话分别记录当前轮次的目标标签和用户选中的侧栏标签。两者 ID 一致且侧栏可见时，目标网页只在侧栏出现。其余情况下，[原生小窗](../app/macos/Sources/Pet/WorkMiniPlayer.m)复用同一个 WKWebView，默认锚定消息区右下角，避开输入框。切换侧栏、缩放和拖动均不重新加载网页。手动收起小窗后保留标签，重新打开该页可恢复预览。本轮结束时清除跟随目标。

小窗按 [browserViewportLayout](https://github.com/pingdotgg/t3code/blob/cbbafdc59cb278ec7524739c5f649c1ef6f4c0f8/apps/web/src/browser/browserViewportLayout.ts#L47-L72) 和 [HostedBrowserWebview](https://github.com/pingdotgg/t3code/blob/cbbafdc59cb278ec7524739c5f649c1ef6f4c0f8/apps/web/src/browser/HostedBrowserWebview.tsx#L461-L471) 分开处理网页布局和显示缩放。T3 Code 桌面版通过 Electron 渲染 Chromium 页面。大肥鱼保留 macOS 的 WebKit，用原生容器的 `bounds` 和 `frame` 等比映射完整视口，网页本身保持 100% 缩放。默认小窗采用 1280 × 800 的桌面视口，通常显示为 320 × 200。侧栏随可用空间布局，其宽高不覆盖小窗的桌面视口。显式指定的设备或自定义视口在两处都保留。

虚拟鼠标参照 [T3 Code 的 AgentBrowserCursor](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/preview/AgentBrowserCursor.tsx)。智能体接手标签时显示实心蓝色指针，两次操作之间保持可见，手动接管时淡化。WebKit 独立脚本环境将操作目标的 CSS 坐标交给标签的原生覆盖层。前台点击等指针到达后再派发，后台操作跳过指针动画。移动期间若用户接管或关闭标签，则取消点击。文件选择保留 WebKit 要求的同步触发。覆盖层跟随网页缩放和标签切换，忽略鼠标命中测试，不进入网页截图。

网页操作基于 WebKit DOM 事件，同源框架及开放的 Shadow DOM 可使用元素引用。跨域子框架、要求真实硬件输入的网站和浏览器原生弹窗可能需要人工处理。

**交互看板**　参考 T3 Code 的 [HtmlRenderFrame](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/web/src/components/chat/HtmlRenderFrame.tsx) 和 [htmlRender](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/packages/shared/src/htmlRender.ts)。工作台按轮次向 Codex 和 agy 提供使用说明和本地工具路径。CLI 通过现有命令行运行 `FishVisual preview` 查看截图、高度和脚本诊断，再用 `FishVisual render` 发布。无需新增 MCP、常驻服务或全局技能。发布的 HTML 作为独立的 `visual` 消息保存在当前工作线程，跨 CLI 交接不携带这类消息，临时截图随轮次清理。

历史助手回复中的完整 HTML 文档、含完整页面的 `html` 围栏和显式的 `fish-html` 围栏在 Markdown 解析前识别，原文不改写。工作台通过一次性本地地址在独立沙箱里加载页面，允许内嵌 CSS、脚本、SVG、Canvas 和数据图片，禁止访问网络、任意本地文件和宿主接口。每页最多 512,000 字节。用户可在原窗口内全屏、缩放、刷新、查看源码、复制和保存原始 HTML。

**智能体提供方**　在工作台左下角的设置中管理本机 Codex、Antigravity、DeepSeek Harness、Grok 和 Cursor。参考 T3 Code 的[实例编辑器](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/settings/ProviderInstanceCard.tsx)。各项目可以单独覆盖启用状态。名称、颜色、启动参数、环境、模型排序与可见性由本机上的同一实例共享。启用实例仍需对应执行器插件已获授权。工作库按实例区分原生会话与模型缓存。v23 移除了表结构中固定的执行器名单。新请求根据[执行器登记](../app/desktop/work/drivers.js)校验，缺失的插件不会影响历史会话和草稿读取。配置损坏时仅停用该实例，可以在设置中单独重置。修改启动环境会解除该实例的原生会话绑定，保留工作台历史。

默认沿用本机登录。切换账号、退出登录和更新 CLI 会影响使用同一安装或配置的其它应用。敏感变量在工作库中加密保存，密钥文件仅当前用户可读写。运行时会把变量交给选定的 CLI，拥有同一用户权限的进程也能访问这些数据。启动参数和普通变量按明文保存。后台检查和额外用量访问默认关闭。

**模型与思考强度**　参照 T3 Code 的[组合选择器](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ProviderModelPicker.tsx)和[强度列](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/ComposerModelEffort.tsx)。从输入框左下角打开，左侧切换 CLI 分组，中间选择型号，右侧列出该型号支持的思考强度。浏览分组不改变草稿，选择型号或强度立即生效。上下键移动，Enter 选中，左右键在列间切换，Esc 收起并回到输入框。草稿和已有会话都支持跨组搜索。工作进程先返回项目、草稿和本地模型列表，后台并行校验已启用的执行器。校验通过前只能写草稿和选择缓存中的模型。首次展开只对缺少缓存的分组调用 Codex `model/list` 或 `agy models`，不创建执行会话。模型缓存按实例保存在工作目录，缓存中不含账号或凭证。缓存不自动过期。手动刷新或后台检查失败、返回空列表、执行器暂时不可用时，继续展示上次成功获取的列表。

选择随草稿保存。运行中可以为下一轮调整 CLI、模型和强度。发送前核对项目、执行器、模型和强度。Codex 根据模型声明的可选档位和默认档位展示，明确选择的档位随每轮 `turn/start` 传入。agy 把同一型号的不同档位合并为一行，首次选择该型号时沿用列表中首个可用选项，保存完整调用 ID，通过 ACP 设置型号和思考强度。选「跟随 CLI 设置」时不指定模型或档位。模型列表仅供选择。工作库 v21 按会话和提供方实例记录上一次成功应用的本地选择。升级时沿用当前会话已保存的选择。仅在新建会话或用户换模型时指定模型。恢复会话跳过模型设置，CLI 回显不会修改选择或模型列表。工作库从 v4 升到 v5 时新增思考强度字段，保留会话、模型、草稿和历史。

**同一会话切换 CLI**　参照 T3 Code 的[原生会话复用](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/Orchestrator.ts#L9963-L9975)和[增量交接](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/orchestration-v2/Orchestrator.ts#L10193-L10278)。工作库 v6 逐轮记录实际执行器，按工作线程和 CLI 分开保存原生会话和已接收的消息位置。旧回复始终显示原执行器。选择模型只更改下一轮目标，输入区说明交接范围，发送时直接提交。两端均用独立文本块传递当前线程中目标 CLI 未见过的已完成提问和回复，使用与非原生分叉相同的[历史交接预算](https://github.com/pingdotgg/t3code/blob/bc0f04da94f64b5e487c598761a43b4cf06b2ac9/packages/provider-core/src/server/handoffBudget.ts)。先扣除原生上下文占用、本次正文、附件和工作预留，最多按 16,000 字节挑选完整问答。优先最近的提问、最近的回复及首个提问，再从近到远补足，按时间顺序交接并标记省略条数。原生命令推迟交接。不附加工具记录、差异、审批、旧版只读历史或陪伴数据。只有成功完成后才更新位置，交接内容不写回用户原文。

**工作台**　和陪伴页共用 macOS 窗口，使用独立的页面实例。Enter 发送，Shift + Enter 换行，中文输入法选词不触发发送。首发受理后，同一条草稿转为项目下的正式会话，输入框移到底部。保存失败或发送未受理时保留原稿。左侧跨项目展示会话、待确认、运行和失败状态。中间保留用户输入、CLI 流式回复、可折叠的文件与工具步骤、待决请求、结果与产物。底部输入区显示目录、执行器、可用模型和实际权限。每条会话独立保存后续草稿、滚动位置和审阅状态。结果查看支持普通文档与代码，不要求 Git。首版不提供任意终端、自动提交或自动回滚。

[打开原型](prototypes/desktop-work.html)，在主页把「鱼鱼的工作提醒」设为「待处理和结束」。进入工作台，点击「允许本次」，随即切到「宠物陪伴」。模拟完成后，鱼鱼只会提醒这一轮结束。点气泡里的「打开工作台」可回去查看结果。原型只在内存中保留示例，刷新即重置。

工作台工具栏使用桌宠的分段控件，按 `1 / 2 / 3` 也可切换审阅布局。对话内展开适合小改动，但会拉长时间线。并排适合边聊边审，需要较宽窗口。全宽适合长文档，追问时要返回对话。与[桌面规范](design-system/README.md)一致，窄窗通过折叠导航或单页审阅保留操作空间。模型菜单显示 CLI 默认全权限。插件管理页和启用确认框说明文件、命令及网络访问范围。

### 4.2 从开源代码复用哪些部分

以 T3 Code [固定版本 a04b3b4](https://github.com/pingdotgg/t3code/tree/a04b3b470ad11a74379435fb88bae9cb90701a6b) 为核对基线。

| 上游实现 | 在大肥鱼里的取舍 |
| --- | --- |
| [调度边界][t3arch]、[EventSink][sink] | 按线程串行决定操作，先持久化回执和执行意图，再发外部请求。区分受理、CLI 结束与产物就绪。工作库内单独实现受理、互斥和终态，不接入陪伴任务的模型循环 |
| [ProviderAdapter][adapter]、[执行器约定][providers]、[Antigravity 适配][agyadapter] | 应用 ID 为主键，原生会话 ID 绑定到所选执行器和工作台线程。按握手能力展示操作。只接两个明确登记的驱动，不接通用 ACP 发现、自动安装或任意代理 |
| [ChatView][chat]、[ThreadTimeline][timeline]、[待决请求][pending]、[右侧审阅][panel] | 以线程切换、按行流式更新、审批和 Diff 布局为行为基准。优先提取独立逻辑与测试样例，页面组件按大肥鱼桌面样式实现，不整包嵌入上游应用 |
| [MIT 许可][license]、[品牌政策][brand] | 实际移植前记录提交号、文件、改动与依赖许可，复制实质源码时随附原版权及许可。使用大肥鱼品牌，明确无官方关联。此原型独立编写 |

### 4.3 命令与状态

项目绑定用户明确选择并经规范化的目录。空白草稿只在窗口中预留 UUID。输入内容后通过 `saveSessionDraft` 存为本地草稿，`moveSessionDraft` 校验原项目和目标目录。保存草稿不会启动 CLI。每次发送时原生端绑定当前项目、执行器、模型和思考强度，工作宿主在受理事务中核对这些选择及草稿内容。受理后线程固定项目，本轮固定执行器。每次发送生成不可变的 `inputId`，同一线程一次只跑一轮。不同线程的保存和发送独立排队。同一目录和嵌套目录均可并行工作。重新选择已被替换的项目目录后保留历史并清空旧 CLI 绑定。

- **界面到工作宿主**　原生选择文件夹后提交 `openProject`。页面可新建线程、保存草稿、发送、答复、取消、分页和设置提醒。审批绑定当前连接、线程、轮次、待决标识和允许选项。主进程只在匹配成功后向执行器返回原始选项一次。
- **任务与时间线**　沿用[托管任务契约](../core/modules/tasks/CONTRACT.md)对外部任务的终态要求。工作台在同一个 SQLite 写事务中保存消息、更新草稿并记录受理回执。[工作调度器](../app/desktop/work/timeline.js)独立跟踪执行、待决、取消和未知结果。CLI 会话引用不下发到页面。
- **投影**　同一数据库内为消息分配单调序号。状态变更提交后推送带修订号的快照，界面按消息标识更新行，旧消息按游标回读。历史不触发审批、执行或提醒。
- **恢复**　相同输入标识和相同正文返回原轮次。五种 CLI 在提交正文前遇到临时连接错误，按 100、200、400、800 毫秒的间隔重试启动或恢复。已取得新会话标识后，如果设置模型遇到临时错误，只恢复该会话。执行器不支持恢复时停止自动重试。认证要求和参数错误直接提示。正文提交后连接中断或无法确认停止时标记「结果未知」，旧审批作废。重连后可直接发新消息、收尾或删除会话。工作台不会自动重发。

### 核心流程

```mermaid
flowchart TD
  S[主人发送] --> G{插件、权限、目录、执行器合格吗}
  G -->|否| D[保留草稿并说明原因]
  G -->|是| T[工作库校验输入标识并记录回执]
  T -->|重复| R[返回原状态]
  T -->|首次提交| A[适配器启动或继续绑定会话]
  A --> E[更新工作时间线]
  E -->|待决| Q[主人在原线程选择]
  Q -->|校验通过，回答一次| E
  Q -->|过期或越权| X[拒绝并刷新]
  E -->|停止请求| C[记录取消意图并等待确认]
  C --> V{能确认最终结果吗}
  E -->|结束或断连| V
  V -->|否| H[记录结果未知，允许继续发送]
  V -->|是| F[持久化终态]
  F --> N[按偏好发送有限状态]
```

工作库负责去重，适配器转发 CLI 仍要求人工处理的请求，拒绝过期或无法核实来源的审批。主动停止和正常完成可能竞速，以确认的最终结果为准。图中略去待决提醒、取消前尚未发出请求以及多项目并行。等待后台结果期间，同目录的其他会话可继续发送。

工作库 v13 新增待发消息表与默认发送方式。参照 [T3 Code 的插话与排队](https://github.com/pingdotgg/t3code/blob/main/docs/user/composer.md#send-while-the-agent-is-working)，运行时 Enter 默认插话，⌘Enter 使用另一种方式。插话和排队都绑定当前工作线程、轮次和输入 ID。先持久化再投递，收到对应回执后分开前后两段回复。切换 CLI、模型或强度后，新增消息进入队列。当前轮正常结束后按新选择启动。停止、异常退出和恢复时保留未发或未确认的文字，避免重复执行。

### 4.4 两种执行器

| 环节 | [Codex App Server](https://developers.openai.com/codex/app-server/) | [Google Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp/) |
| --- | --- | --- |
| 通信 | `codex app-server`，stdio JSONL，`initialize → initialized` | `agy acp`，stdio [ACP v1](https://agentclientprotocol.com/protocol/v1/initialization)，校验协议与能力 |
| 建立与继续 | `thread/start`、`thread/resume`，记录返回的线程 ID | `session/new`。依[会话能力](https://agentclientprotocol.com/protocol/v1/session-setup)选择 `session/load` 回放或 `session/resume` 重连 |
| 输入与增量 | `turn/start`、item 增量、`turn/diff/updated` | [`session/prompt` 与 `session/update`](https://agentclientprotocol.com/protocol/v1/prompt-turn)，按工具调用关联内容与差异 |
| 默认权限 | 新建、恢复和分叉均传 `sandbox: "danger-full-access"`。使用 `granular` 仅开放 `mcp_elicitations` 确认请求 | 默认传 `--dangerously-skip-permissions`。输入框可按会话选择「按需确认」，下一轮启动 ACP 时省略此参数，遵循 AGY 自身审批策略 |
| 运行中插话 | `turn/steer` 绑定原生轮次，按 `userMessage.clientId` 确认接收 | agy 1.5.0 起在同一会话追加 `session/prompt`，按 `usage_update` 和后续输出分段，等待所有请求结束 |
| 待决与停止 | 转发当前轮及其子智能体的命令、文件、额外权限和 MCP 确认请求，`turn/interrupt` | `session/request_permission`，`session/cancel`。只在主动停止时取消会话 |
| 判定结果 | 校验匹配的 `turn/completed` 及其 status，区分失败、中断与完成 | 按 prompt 返回原因、错误与工具状态判定。截断、拒绝、后台仍运行分别显示，不以退出码推断成功 |

[Computer Use 适配](../app/desktop/work/algorithms/codex-computer.js)仅由 Codex 协议加载。可用性由本机 Codex 配置和系统权限决定。工作台不注入额外提示词、不覆盖插件开关，也不安装服务。全权限会话直接调用本机工具。工作台对当前轮次的 Computer Use 请求自动回复单次允许，不弹出选项，不设置会话或永久授权。仅支持持久授权、需输入数据或需访问 URL 的请求返回取消。屏幕内容可能发送给模型。主会话和子智能体的电脑操作步骤仅保留动作、应用与执行状态等展示信息，不将工具脚本、截图和原始输出写入步骤详情。工作库 v26 保存应用标识，图标由 macOS 查询。内嵌浏览器及其自动化仍由各自的工作台插件提供。

[执行器](../app/desktop/work/turn-executor.js)在成功完成后短暂保留本机 CLI 进程，最多保留四个空闲进程，空闲五分钟回收。同一工作线程、原生会话、执行器、目录身份和工具环境匹配且用户未换模型时才复用。复用时继续检查插件授权，单独创建每轮的浏览器连接、可视化目录、待决请求和停止信号。失败或取消后关闭进程。空闲进程退出后，下次发送按已有会话标识恢复。

认证、续期和退出由本机 CLI 管理。启动前只检查签名和插件授权。五种执行器都直接使用 CLI 的登录态。工作台握手后直接创建或恢复会话。Cursor 和 Grok 在 ACP 明确要求认证时调用原生认证。打开提供方设置和修改显示偏好均不检查账号。手动检查或主动开启定时检查后才会查询账号。额度查询还需要开启用量插件和对应提供方的用量授权。启动、握手及重试共用 180 秒，停止确认有 15 秒。登录失效时可在提供方设置中调用本机 CLI 登录，也可在终端完成。工作台不会自动重发或切换执行器。手动重试仅传递会话和待重试轮次的标识，由工作进程取出原始消息，以当前选择启动新一轮，保留草稿。工作库 v23 单独记录手动重试提示。agy 正常结束且只返回模型占位符警告时，保留原文和完成状态。升级不根据正文改写历史轮次。

工作库升级到 v4 时保留项目、消息和草稿。旧的原生会话 ID、账号指纹和模型绑定只对应旧版的独立目录，升级时解除这些绑定并提示主人。下一次主动发送才在本机 CLI 中建立新上下文，旧消息不会重放。旧目录中的文件不读取、不迁移、不删除。

工作库 v7 解除 v4 到 v6 的旧 CLI 会话绑定，避免恢复受限工具和禁止委派的历史指令。保留工作台消息与草稿。下次主动发送时建立新的原生上下文，按当前交接预算挑选已完成的问答。不会自动发送消息或删除原生会话。

工作库 v8 为步骤记录操作类型、对象、起始时间及 CLI 提供的退出码和耗时。保留 v7 的会话绑定。按工具调用标识更新同一条消息，按轮次替换 Codex 累计差异。工作页参照 T3 Code 的[操作分组](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/TimelineWorkGroupRows.tsx)和[单步详情](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/chat/TimelineWorkEntryRow.tsx)，让计划、失败和待确认事项单独显示。只使用 CLI 公开的摘要，跳过空的分析步骤。已结束的长日志不随快照反复传输，展开时用 `stepOutput` 核对线程与消息标识后读取。步骤正文不进入跨执行器交接或陪伴提醒。

工作库 v9 在主对话中为每轮的每个子智能体保存一个入口。独立的 `agentThread`、`agentItem` 按子会话和原始消息标识更新状态、委派消息、工具和公开回复。主对话的快照只传本地入口、名称、状态和修订号。侧栏通过 `agentThread` 读取已关联的子会话，不能提交原生会话 ID、发消息或审批。子会话不参与跨执行器交接和陪伴提醒。旧版联系、等待和完成事件合并为一个历史入口，忽略之前重复写入的回复。只有能验证归属的原生对话才可回看。

交互依据 T3 Code 的[子智能体事件行](https://github.com/pingdotgg/t3code/blob/3ab777e18369d36c761ad0c3182f537cd6f9d76a/apps/web/src/components/chat/TimelineV2EventRow.tsx#L23-L52)、[子会话入口](https://github.com/pingdotgg/t3code/blob/3ab777e18369d36c761ad0c3182f537cd6f9d76a/apps/web/src/components/chat/V2LifecycleRow.tsx#L454-L515)、[侧栏对话](https://github.com/pingdotgg/t3code/blob/3ab777e18369d36c761ad0c3182f537cd6f9d76a/apps/web/src/components/chat/SideThreadPane.tsx#L474-L485)和[只读状态栏](https://github.com/pingdotgg/t3code/blob/3ab777e18369d36c761ad0c3182f537cd6f9d76a/apps/web/src/components/chat/ProviderSubagentBar.tsx#L47-L89)。大肥鱼在同轮出现多个智能体时默认收起整组，单个直接打开。查看历史时按所选轮次截止。

### 4.5 Git 工作树

工作库 v10 新增 `checkout`，旧会话仍在原项目目录运行。对照 T3 Code 的[工作区和上一个工作树](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/web/src/components/BranchToolbar.logic.ts#L122-L207)、[首次发送](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/server/src/orchestration-v2/ThreadLaunchService.ts#L768-L828)和[删除确认](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/web/src/hooks/useThreadActions.ts#L677-L705)，在已有工作台插件内实现。普通文件夹仍可写草稿和发送任务。工作树入口面向单个 Git 仓库根目录。

- 草稿和空闲会话均可选择当前副本、新工作树或上一个工作树。起始分支优先默认分支，其次为当前分支。默认尝试获取远程提交，拉取失败则使用所选引用的本地版本。下一次发送受理后再检出。准备期间可以停止，不会在失败后改用主目录。
- Codex 在检出的同时，用首条消息请求一次分支名。只读的临时命名会话不运行工作任务，不影响正式会话的全权限。agy 使用临时分支名。参照[子模块初始化](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/server/src/vcs/GitVcsDriverCore.ts#L8815-L8879)，按目标提交的 `t3.json` 读取 `worktreeSubmodules`，默认为递归，也支持仅顶层和跳过。失败会在对话内提示。仅运行用户已保存并启用的初始化脚本。脚本报错会显示在对话中，随后正常启动 CLI。
- 项目归属始终不变。宿主从 Git 登记中取得工作树路径，核对目录身份和共享 Git 目录。按实际目录执行。普通发送、提交和推送可以并行。切换分支、拉取和删除工作树仅检查受影响的目录。切换到不同目录后重新建立 CLI 会话，交接近期已完成的问答。工作树不提供权限隔离。
- 删除最后一条关联会话才询问是否清理。确认后再次检查绑定、引用和目录状态。只移除干净且未锁定的工作树，保留分支。移除项目不会批量清理目录。

工作库 v11 在 `checkout` 中单独记录用户已确认清理的工作树。新目录使用 `fish-` 前缀，保留旧目录名和 Git 分支命名规则。工作台左侧栏底部的「设置」在打开或刷新时按已添加的项目查询 Git 登记，展示受管根目录下的关联工作树，包括已经没有会话的目录。不会扫描其他项目文件夹或自动删除目录。

按 [T3 Code 的清理前复核和会话恢复方式](https://github.com/pingdotgg/t3code/blob/18890592b7090a6e89a36efdc97f11cc642090bb/apps/server/src/storageCleanup.ts#L2203-L2267)，清理仅接受最近一次扫描返回的工作树标识。原生窗口列出目录供确认。工作进程逐项复查目录身份、分支、占用和文件状态。清理后保留空闲会话、分支和原路径，下次发送时才重新检出。原路径被替换、原分支不存在或已在别处检出时停止，不覆盖文件。外部移走或删除的工作树没有清理标记，不会自动重建。

## 5. 执行、通知与记忆

### 5.1 执行策略

**Claude Code 绝对禁用。** 不登记、不探测、不安装、不导入、不启动，也不能通过恢复、代理、包装脚本、MCP、Hook、子代理或工具命令间接委派。没有用户开关可以覆盖此限制。只允许经验证的 `codex` 和 `agy` 两种执行器。插件清单不能新增执行器授权。

1. **入口**　原生工作页只装载受信本地资源，通过限定到工作页主框架的原生消息桥和继承管道连接独立工作进程。校验窗口代次、来源、命令类型、作用域与大小。工作输出按不可信内容渲染，禁止脚本、远程自动加载和从内容生成授权按钮。不向现有 HTTP、通用工具或 DSH 路由添加工作控制或查询接口。
2. **启动**　在执行任何探测命令前核验发布来源、实际二进制身份和受信安装位置。固定参数数组、明确工作目录、最小环境，不经过 shell，不接受任意路径、别名、额外参数或通用 ACP 注册。拒绝项目与陪伴数据根、工作控制数据根交叠，处理符号链接和目录替换。转发本机 HOME、配置路径和系统提供的代理变量。
3. **执行期间**　工作台对 Codex 和 agy 默认请求全权限，不覆盖本机的子智能体、命令工具、MCP、插件或 Hook 配置，不额外注入文件工具或禁止委派的指令。CLI 自行执行命令和文件操作，工作台展示步骤与差异，不重复应用。系统和组织策略仍生效。Codex Computer Use 的单次应用访问由工作台直接允许。其他需要人工确认的请求只转交能核对来源和范围的选项。需要表单输入、浏览器或设备验证的 MCP 请求尚不支持。工作台只能控制自己的启动入口，无法强制约束用户在 CLI 中另外配置的脚本、工具与外部进程。
4. **反向边界**　现有陪伴全权限允许按系统用户身份读写文件和运行命令，分进程、分库不能防止同权限进程自行读文件。工作台不授予陪伴任何新增能力。若须对同用户全权限工具实施强隔离，需单独的系统身份或受保护的执行环境和目录，对工具可访问的项目副本也要做实测。不得把工作禁令宣传成已管控整台电脑的其他应用。

### 5.2 数据归属

| 数据 | 所有者、留存与删除 |
| --- | --- |
| 项目、线程、输入、CLI 回复、待决记录、回执、Diff 与产物索引 | 桌面工作插件私有存储。独立于 DSH home、陪伴 workspace、技能、日记和记忆，桌面单写锁独立于 DSH 进程检测。默认仅本机保留，删除线程时清理相应记录与缓存，活动线程先结束。日志只记错误码和不可逆关联标识 |
| 工作文件与 CLI 原生历史 | 文件仍归用户项目，原生历史和凭证由 CLI 管理。除非单独选择清理工作树，删除记录保留项目文件。删除不会撤销已执行操作，也不保证抹掉 CLI 端历史。使用云模型时输入和文件可能发给对应服务，启用执行器时明示 |
| 桌面启用选择、工作提醒偏好 | 桌面私有。停用保留，升级不得扩大权限。共享根只读时不得写陪伴目录，独立工作数据可用，跨域提醒关闭 |
| 现有迁移包及个人资料 | 沿用[迁移范围](../core/modules/migration/core.js)，不包含工作数据、候选、CLI 认证与控制设置。双向测试导出和恢复，不只检查文件后缀 |

### 5.3 鱼鱼实际收到什么

工作插件在内部用轮次和状态版本去重，**重新构造**一个闭合对象，例如 `{ "v": 1, "kind": "needs_attention" }`。仅允许 `needs_attention`、`completed`、`failed`。未知值、附加字段、超长数据直接丢弃。工作侧按提醒偏好和窗口前后台状态先筛选，陪伴侧只根据本机打扰偏好决定显示，不需要知道线程身份。项目名、线程 ID、CLI 名、路径、时间线、文本、报错、命令、模型输出与可执行链接均不出工作域。打开窗口的动作固定，待办定位由工作台自己处理。

- 提醒插件单独授权，可选「关闭」「仅待我处理」「待处理和结束」。默认关闭，启用时展示样例。工作台在前台、锁屏、系统已共享的专注状态、休息、通话、气泡忙或连续同类提醒时静默合并，工作台保留真实待办。失败提醒只说“这一步没走完，等你有空看看”。取消不报喜。
- 将待决和终态从工作库已提交的变更投影出来。按状态版本先记已消费，再尝试一次本地展示。崩溃可漏一条提醒，重启不回放过期提醒。通知插件失败不阻塞执行。提醒没有回复、停止或同意按钮，不覆盖聊天气泡与快捷输入的原会话。
- 不调用 `runtime.send/deliver`，不改变 `activeSessionId`，不增加主动消息未读，不进入语音、社交、日程、事件、模型上下文或自动记忆。保持[原活动感知边界](../core/modules/perception/README.md)，不采集工作台标题、命令或后台进程。

### 5.4 未来的记忆插件

首版无自动候选、无预埋全文索引。未来在工作域内由主人点「让鱼鱼记住」，先展示可编辑的生活事实，例如“周五下午通常在做一周复盘，晚些再来找我”。拒绝“客户 X 合同金额”“仓库地址”“访问凭证”等工作细节。预览说明用途、保存期限及是否随资料迁移。逐条确认后，仅把批准的文字和可撤销的随机授权标识交给现有记忆模块，不附原文引用或可回查工作库的键。不授权不写，支持在记忆页查看来源、撤回、清理索引和停止后续使用。无法保证同步清除已经导出的副本，确认前说明。鱼鱼可按生活习惯调整互动，不能凭记忆重开任务。

## 6. 第二阶段验收与待决事项

| 场景 | 必须验证的结果 |
| --- | --- |
| 两种真实 CLI，各用临时项目 | 各完成建线程、追问、文件变更、审批或拒绝、停止、重开与登录失效演练。用脱敏帧覆盖本机版本差异，无对应能力时明确禁用。非 Git 文件夹也可审阅 |
| 并发与故障 | 双击发送只执行一次。切线程不串流，过期审批和伪造来源被拒。断连、关窗、强退、取消竞速、重放、迟到的子任务结果均不重跑、不误报、不错放锁 |
| 禁用与执行边界 | 用无害替身模拟未知驱动、替换文件、伪装路径和包装器，确认在启动前拒绝。验证两种执行器默认全权限，保留原生工具与子智能体能力。不安装或调用被禁 CLI。现有 DSH 包无工作入口、注册、路由、菜单、进程和探测 |
| 陪伴隔离 | 把唯一测试串放进任务名、消息、路径、工具结果和错误，检查陪伴输入、气泡、记忆、事件、日记、社交、日志与导出包均无该串。反向检查工作请求不含陪伴上下文。关闭通知后无状态送达，关闭陪伴后工作仍继续 |
| 真实体验 | macOS 分别演练独立数据、共享只读、无 CLI、仅一种 CLI、两种 CLI、无陪伴模型。验证 720px 窄窗、键盘、中文输入法、长输出、滚动锚点、忙碌和锁屏。原型不能替代上述验收 |

### 验证记录与剩余边界

- `npm run test:desktop` 覆盖插件启停、数据边界、工作库升级、同目录并行、审批失效、停止竞速、崩溃恢复和历史分页。两种协议的联合测试使用内存中的 CLI 对端，走实际窗口状态机、管道与工作库，由对端在临时项目写入文件。独立文件助手单独测试。
- `npm run test:macos:plugins` 使用临时数据和隐藏的原生窗口、WKWebView，另验证签名拒绝、CLI 运行目录和本机登录环境的传递。锁屏和专注模式使用替身。
- `npm run test:macos:work-cli` 单独检查已安装的签名 CLI，使用本机登录环境验证两端的握手、模型列表、登录状态和 Codex 账号识别，不创建用户会话、不发送任务。
- 未使用真实账号提交云端任务。已登录后的模型请求、服务端版本差异、agy 的文件能力与过期认证恢复仍需现场验收。工作记录不会自动写入陪伴记忆。现有同用户全权限陪伴工具的系统访问范围见第 5.1 节。

### 修订记录

| 日期 | 变更 |
| --- | --- |
| 2026-12-14 | 初稿。根据主人确认限定 macOS 先行、DSH 不接入、全部存量桌面功能先插件化 |
| 2026-12-14 | 整体方向确认。增加双入口主页、陪伴窗口与跨窗口提醒路径，统一使用桌宠组件和蓝白配色 |

[t3arch]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/docs/internals/01_architecture.md
[sink]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/server/src/orchestration-v2/EventSink.ts
[adapter]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/packages/provider-core/src/server/ProviderAdapter.ts
[providers]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/docs/internals/03_providers.md
[agyadapter]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/server/src/orchestration-v2/Adapters/AntigravityAdapterV2.ts
[chat]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/web/src/components/ChatView.tsx
[timeline]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/web/src/components/chat/ThreadTimeline.tsx
[pending]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/web/src/components/chat/usePendingThreadRequests.ts
[panel]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/apps/web/src/components/chat/RightPanelSurfaceContent.tsx
[license]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/LICENSE
[brand]: https://github.com/pingdotgg/t3code/blob/a04b3b470ad11a74379435fb88bae9cb90701a6b/TRADEMARK.md
