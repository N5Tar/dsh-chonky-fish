# 大肥鱼 Windows 桌面端适配计划 v1

**状态**　已生成 Windows x64 本地预览版，基于 `c15e490` 的桌面代码。首个目标平台为 Windows 11 x64，普通用户权限。使用和构建方法见 [Windows 使用说明](../app/windows/README.md)。Windows 10 和 ARM64 尚未验证。

### 2026-12-20 实施记录

| 范围 | 已验证 | 尚未完成 |
| --- | --- | --- |
| 原有桌面端 | [默认配置对照](../app/windows/tests/check-defaults.mjs)与独立基线的 54 项插件登记、授权、新装、升级、损坏恢复和原生构建配置一致。macOS 从桌面公共目录构建工作台、设置和外观。DSH 干跑清单未包含桌面应用 | Mac 原生编译、实际窗口及双宿主实机回归仍待 Mac 环境。此项通过前不合入主干或正式发布 |
| 阶段 1–2 | Windows 独立资料目录、ACL、插件授权、WPF 桌宠与托盘、WebView2 页面、快捷对话和本地模拟模型。启动、动画和退出通过成品测试 | 多显示器拖拽、真实语音、用户模型与外部服务尚未人工验收 |
| 阶段 3–4 | [同源工作台](../app/windows/build-work.mjs)、绑定项目、会话搜索、文件侧栏、草稿、议题、模型设置、历史、工作树、Git、脚本和会话服务。真实签名 Codex CLI 在临时账号目录中连接本机模拟服务完成流式对话和历史回读 | 未验证真实云端。已接入五种执行器，除 Codex 外的真实安装与登录待验证。新建资料默认启用全权限 Codex，旧版只读授权须重新确认。可执行命令、联网和读写项目外文件，无需逐次确认。新建资料默认开启网页自动化，旧版 Git 权限需重新确认，工作提醒须单独启用 |
| 阶段 5 | 内嵌浏览器已验证私有端口隔离、网页自动化、浮窗和人工接管。已接入防休眠、工作提醒、Codex 后台续跑、附件、离线看板、外观、ConPTY 终端与工作台 MCP 管理面板 | 系统通知和电源行为待实机验收。听写与 Cua 已接入，真实设备和驱动待验收。系统活动采集不属于工作台 |
| 阶段 6 | 已生成自包含目录和 NSIS 安装包。已从安装包解压到仓外中文路径，移除开发工具搜索路径后验证 14 个面板、5 项静态资源、6 项语音资源、桌宠 41 帧、项目文本预览和隐私浏览器 | 安装包未签名。干净机器首次安装、系统卸载登记、升级与回退未验收 |

Windows 专项入口为 `npm run test:windows`。安装包验证使用 `node app/windows/tests/run-package.mjs --installer --codex`。原有跨平台测试另有 Pi 临时目录清理、全权限工具超时和 Mac 专属 FishIssue 助手在 Windows 不通过，相关功能未纳入 Windows 发布清单。以下勾选框按整项验收记录，部分完成的工作以上表为准。

**首个可交付版本**　用户从独立安装目录启动大肥鱼，能拖动桌宠、从托盘打开面板、配置模型、完成一轮陪伴对话，关窗后可重新打开，退出再启动仍保留会话。工作台分批交付。首版使用 Windows 独立资料目录，已有 DSH 资料不会自动出现在新应用里。

**macOS 兼容目标**　原有用户沿用同一构建命令、插件授权、资料和工作台。Windows 可以独立停止发布或卸载，Mac 无需回迁数据、重装依赖或修改启动参数。

## 1. 已确认的改造范围

当前桌面实现以 [macOS 使用说明](../app/macos/README.md)、[桌面插件设计](desktop-plugins-and-work-design-v1.md) 和代码为准。继续遵守[目录与依赖边界](architecture-refactoring-design-v1.md)，尤其是各应用自有 UI、核心不依赖应用和规格统一登记。

| 位置 | 现状与风险 | 对实施顺序的影响 |
| --- | --- | --- |
| [原生构建](../app/macos/build.mjs) 与 [工厂映射](../app/macos/native-plugin-config.mjs) | Clang 编译 Objective-C，链接 Cocoa、WebKit、IOKit 等。开发构建写入本机 Node 和仓库路径 | Windows 单独实现窗口、原生桥和发布流程。保留 Mac 源文件与构建产物布局 |
| [数据根与宿主检测](../app/desktop/host-lock.js) | 默认回落到 DSH 根。Win32 探测直接返回 false，共用判断只比较路径字符串。桌面 SQLite 锁只约束桌面实例 | 首次启动前先做目录隔离。不能据此断言 DSH 未运行 |
| [桌面插件目录](../app/desktop/modules/index.js) 与 [插件宿主](../app/desktop/plugin-host.js) | 默认标记 `platforms: ['macos']`，宿主按传入定义计划和授权，未用该字段自动过滤 | Windows 要在加载、授权和注册路由前选出可用插件，隐藏按钮无法阻止后台执行 |
| [项目绑定](../app/desktop/work/project.js) 与 [工作库](../app/desktop/work/database.js) | 祖先遍历只在 `/` 停止。Windows 盘根的父目录仍是自身。工作库依赖 POSIX UID 和权限位 | 打开工作台前先解决路径终止、文件身份与权限检查 |
| [执行器](../app/desktop/work/cli.js)、[Git](../app/desktop/work/git-worktrees.js)、[文件助手](../app/desktop/work/files.js) | 存在 Darwin 限制、Apple 签名、绝对工具路径及对 Mac 应用包的依赖 | 先验证离线工作台，再接入经过 Windows 身份校验的单个执行器 |

本轮在 Windows x64、Node v24.10.0 上，`npm run test:platform` 通过 9 项。单独在限时子进程调用 `bindProject`，普通目录在 1.6 秒后仍未返回。临时目录调用 `openDatabase` 报 `process.getuid is not a function`。这两项作为后续回归用例的起点。尚未构建或验收任何桌面窗口。

## 2. 架构与 Mac 保护边界

建议 Windows 使用 **C# / WPF + WebView2**。透明桌宠与普通面板各用一个窗口，先验证多屏缩放、焦点、中文输入和遮挡，再决定是否使用 [WebView2 合成控件](https://learn.microsoft.com/en-us/microsoft-edge/webview2/platforms/wpf)。现有 macOS 继续用 Cocoa / WKWebView。

| 位置 | 允许的改动 | 保持不变的部分 |
| --- | --- | --- |
| `app/windows/` | 实施时新建。自有入口、WPF 窗口、托盘、页面、桥接、插件能力清单、测试、构建和安装器 | Windows 发布物不加载 Mac 源码、框架或 `.app` 内工具 |
| `app/desktop/` | 复用现有陪伴与工作进程。只在必要的装配点增加可选参数，按功能逐个提交 | 未传 Windows 参数时沿用现有行为。保留 Mac 插件顺序、默认值、依赖、权限指纹、升级规则和协议 |
| `app/shared/platform/` | 补充无 UI 的 Windows 路径、权限、进程等实现，按平台选择。仅在有调用方时新增 | 原 POSIX 逻辑及 Mac 采集器保持原样，避免顶层加载 Windows 专用库 |
| `core/` 与 `assets/` | 复用业务逻辑、头像播放算法和素材。新增文件名、路径、限额、版本或路由统一进 [spec.js](../core/contracts/spec.js)，由资源层或构建配置投影 | 不放窗口、WebView、进程或系统判断。不改既有默认值及存储格式 |
| `app/macos/` 与 `app/dsh/` | macOS 保留 WKWebView 和系统接口，工作台、外观和设置页面放在 `app/desktop/ui/` | DSH 单独构建，不将页面放进 `app/shared/`。根 `npm run build` 仍只生成 DSH 的 `client.js` |

**两个宿主继续分开。** Windows 壳先启动[陪伴进程](../app/desktop/page-server.js)，通过标准输入输出交换插件目录、端口、偏好和退出消息。面板只访问本次启动的 `127.0.0.1` 随机端口。工作台启用后按需启动[工作进程](../app/desktop/work/host.js)，通过独立的标准输入输出交换逐行 JSON。工作请求和插件授权变更不增加 HTTP 入口。

**工作台页面一致性**　Windows 在构建时调用 [桌面公共工作台页面构建器](../app/desktop/ui/work/build.mjs)，通过独立入口为生成页面加入 [WebView2 桥](../app/windows/ui/bridge.js) 和检查器样式。原页面、主脚本和原样式逐字节对照，内联内容各自使用 CSP 哈希，见[一致性测试](../app/windows/tests/run-parity.mjs)。两端沿用同一会话控制器和页面布局。Windows 只在工作台顶层文档提供已实现的消息接口，适配快捷键、路径和执行器权限提示。陪伴面板与工作台在同一窗口切换，仍使用各自的 WebView2 和进程。外部网页只能在独立的隐私 WebView2 中加载，不能调用工作台接口。

## 3. 分阶段实施

每个阶段按下面的勾选项拆分变更。Windows 专属代码与共享文件改动分别评审，后者带上改动前后的 Mac 对照结果。阶段 0–2 形成陪伴版，阶段 3–4 形成工作台基础版，阶段 5 按能力独立交付。两个版本发布前都执行阶段 6。

**首批改动顺序**　第一批只新增隔离测试和 Windows 窗口验证程序。第二批单独提交宿主可选参数和默认行为对照测试。第三批接入 Windows 独立目录、插件清单和面板。工作台路径与权限改造另开变更，不阻塞陪伴版，也不随第一批修改公共工作台代码。

### 阶段 0　固定基线，先验证技术路线

- [ ] 在干净检出记录提交号、Node / npm、系统和构建工具版本。保存 Mac 新装与旧版升级两套测试目录的插件清单、原生工厂映射、授权状态和启动消息，比较时排除端口、临时路径和随机修订号。包含用户手动停用和授权损坏样本。
- [x] Windows 在隔离目录准备 .NET 10 SDK 和锁文件对应的 Node 依赖，使用本机 WebView2 Runtime。应用随包提供固定的 Node 24.24.0 运行时。
- [ ] 用临时目录、假模型和限时子进程固定盘根遍历、工作库权限和 DSH 同目录三组用例。验证 WPF 透明窗口与 WebView2 面板并存，能接收中文输入，关闭后无残留测试进程。

**通过条件**　能区分现有失败和引入的回归。Mac 基线未取得前，可以先做 Windows 独立验证，共享改动暂不合入。

### 阶段 1　建立安全的 Windows 启动路径

- [x] Windows 入口从当前用户的本地应用数据目录解析独立根，显式传给两个进程。启动前同时检查默认及配置的 DSH 根、实际业务子目录、桌面私有目录。比较真实路径、文件身份、大小写、目录联接点和缺失路径最近的已存在祖先。与受保护目录相等、重叠或无法确认归属时，在加锁、恢复迁移和创建布局前停止。禁用自动迁移与共用写入。
- [x] 给 `startPageServer` 增加可选的插件定义输入，默认继续使用原 `desktopPlugins`。Windows 从源码登记的支持清单生成独立定义，验证 `requires`、`follows`、`defaultWith` 与原生工厂版本。先开放插件管理、主页、桌宠、资料及首次引导、人格、模型和聊天。未实现项不得注册工具、路由、计时器或子进程。
- [x] Windows 与 Mac 各自持有授权记录。保留 `id / version / api / permissions` 指纹规则。启用或停用由可信管理页发起、原生确认、宿主校验修订号，重启生效。损坏后只进入恢复界面。内置全权限工具、Pi、自动化等在 Windows 验收前不开放。

**通过条件**　第二个实例不能重复写入。模拟 DSH 先启动、后启动、路径别名及探测失败，DSH 测试目录无新增文件、无内容变化。Windows 精简清单不改 Mac 新装默认值或已有授权。若将来需要共享资料，先单独验证只读观察和双向互斥。

### 阶段 2　交付桌宠与陪伴面板

- [x] 新增 Windows 独立构建入口 `node app/windows/build.mjs`。壳设置 `CHONKYFISH_DESKTOP_PARENT=1`，等待 `PLUGINS` 和有效 `PORT`，处理偏好、超时和管道断开。退出时先请求 `shutdown` 并等待 `SHUTDOWN=OK`。超时仅回收本实例创建的进程，可用 [Windows 作业对象](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 管理。
- [ ] 接入头像动画、拖拽、点击、托盘菜单、显隐、快捷对话和会话恢复。沿用已有聊天与模型接口，按功能补齐日程、日记、记忆、主动消息等。无活跃会话时拒绝主动投递，聚焦主聊天不增加未读。
- [x] 给[主页](../app/desktop/home-page.js)、[插件管理页](../app/desktop/plugins-page.js)、[对话运行时](../app/desktop/fish-runtime.js) 和设置页提供 Windows 资源、宿主名称和动作入口。Mac 默认仍用原图标、文案和 WebKit 消息。按 [WebView2 安全指引](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security) 逐条核对主文档来源、目标视图、消息类型、大小和权限。外部网页与预览不能调用本机桥。

**通过条件**　普通用户在多屏、不同 DPI 下能操作桌宠，中文输入不误发送。完成模型配置、流式回复、停止、关窗重开、退出重启和异常断开恢复。插件停用后不可从旧链接绕过，退出后无孤儿进程。

### 阶段 3　接入离线工作台

- [x] 在 [project.js](../app/desktop/work/project.js) 覆盖已有目录和待创建目录两条遍历路径，以父目录等于自身判断根。统一盘符、分隔符和目录归属判断。测试盘根、跨盘、UNC、中文空格、目录替换、联接点和受保护目录的父子路径。首版仅开放已验证的本地路径，不支持的路径应快速拒绝。
- [x] Windows 以当前用户 SID、访问控制列表和文件身份校验私有目录、数据库、密钥、缓存、草稿及预览文件。覆盖 `database.js`、`provider-settings.js`、`provider-credentials.js`、`model-cache.js`、`scratch.js`、`visuals.js` 和 `usage/cache.js`。保留 Mac 的 UID、权限位和链接检查。
- [x] 根据[工作清单](../app/desktop/work/manifest.js) 成组交付 `work.workspace`、`work.visual` 和 `work.inspector`。必需功能缺失时整组保持关闭。只传当前激活项，工作进程再次校验持久授权。工作库和陪伴资料分开，支持添加项目、草稿、历史、侧栏和隔离预览。

**通过条件**　未安装 CLI 时可离线使用。项目绑定限时返回，非法目录和权限异常明确拒绝。关闭再打开能恢复草稿与历史，撤销授权后旧请求失效，工作正文不进入陪伴进程。

### 阶段 4　接通首个可信执行器

- [x] 建议先验证 Codex。分别覆盖同步发现、异步检测和实际启动，校验受信安装位置、发布者或包身份、文件替换和参数传递。禁止直接执行项目内同名程序或任意 Shell 包装器。无法验证时保留离线功能。Mac 继续走原签名与包校验。
- [ ] 复用现有协议、流式事件、审批、取消和恢复。用假 CLI 验证单轮授权、错误退出、断线不重复发送、取消后进程树回收。真实登录和云端往返单独验收。agy、DSH、Grok、Cursor 分别验证后再开放，逐项说明命令执行权限。
- [ ] 适配受信 Git、SSH、工作树、文件助手和项目脚本。保留禁用 Git 钩子、工作树归属复核、文件访问限制与编辑确认。替换 `/usr/bin/git`、`/bin/zsh`、`lsof`、`ps` 和负 PID 信号依赖。CLI 自身权限须明确展示，不能把项目选择描述成系统沙箱。

**通过条件**　临时仓库内完成新建会话、批准或拒绝、查看差异、取消、恢复和工作树清理。无效签名、路径替换及未授权请求不能启动。退出不会结束用户另行启动的 CLI 或终端。

### 阶段 5　逐项补齐原生能力

| 功能 | Windows 实现与验收 |
| --- | --- |
| 陪伴扩展 | 按[回归指南](regression-testing-guide.md)逐项开放 ABS、事件、技能、社交、任务和导入导出。用假服务验证重启不重复投递、导入失败可恢复。全权限工具可按登录用户权限读写项目外文件、运行命令，且没有逐次确认。启用前明确告知权限，保留 Pi 单独授权 |
| 终端、浏览器、议题和后台续跑 | [ConPTY](https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session) 接入交互终端。网页在隔离的 WebView2 中运行。网页自动化复用[浏览器命令调度](../app/desktop/work/browser.js)与[页面操作脚本](../app/desktop/work/algorithms/browser-page.js)。Windows 经 Codex 动态工具和现有工作管道传递命令，macOS 保留原有 FishBrowser 本地套接字。需要本地 socket 的辅助程序改用[受限命名管道](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)，验证跨用户拒绝、会话隔离、轮次结束后失效 |
| 文件预览、附件、语音输入 | 原生选择器与预览按格式验证，超限或不支持时由用户选择外部打开。测试麦克风拒绝、录音取消、设备切换。复用现有 Windows x64 系统朗读，听写单独验收 |
| 通知、休眠、活动感知 | 验证锁屏、睡眠恢复不重复提醒，关掉防休眠后释放系统请求。感知仅在主动开启后采集应用身份与空闲时长，不读取标题、内容或按键。没有采集器时如实显示不可用 |
| MCP 与桌面操控 | Codex 原生 MCP 配置由 CLI 加载，Windows 与 macOS 复用同一执行器、会话和审批代码。共用桌面端 MCP 管理面板和作用域路由。Windows 桌面操控默认关闭，启用时使用 Cua 的驱动探测、授权与按工具控制，不沿用 Apple 应用标识或直接授予自动操作权限 |

### 阶段 6　独立打包、升级与回退

- [x] Windows 单独输出 `win-x64` 应用目录和安装包。随包提供 .NET 自包含发布物、支持 `node:sqlite` 的固定 Node 运行时、实际依赖和资源。按[微软分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) 检测并补齐 WebView2 Runtime。安装位置与用户数据分离。
- [x] 核对运行期读取的根 `package.json`、[既有嵌入页资源](../app/desktop/modules/desktop-services.js)、头像、技能、音频和模型文件。[语音前端](../app/desktop/voice-bundle.js) 目前会导入开发依赖 esbuild，Windows 预构建后还要移除运行时对它的静态依赖。保留 Mac 原打包路径。根锁文件引用 Mac 目录的本地依赖包，区分构建依赖和交付文件。
- [ ] 在无仓库、无全局 Node、无开发 SDK 的干净机器上，用含中文和空格的路径验证安装、启动、升级、卸载及回退。检查签名、文件清单和日志脱敏，排除本机凭证、测试资料与 Mac 产物。卸载默认保留数据。首版不引入共享格式升级。

## 4. 合入与回退检查表

| 改动范围 | 必须提供的证据 |
| --- | --- |
| 仅 Windows 壳或安装包 | 新增独立 Windows 自动化与安装烟测，建议入口为 `npm run test:windows`。检查变更清单，Mac、DSH 脚本及其产物不变。该命令及 Windows 构建入口均为拟新增 |
| 共享宿主、平台或规格 | 两端运行 `npm run test:platform`、`npm run test:resources` 及相关模块测试。新增同一组输入下的 Mac 默认行为对照和 Windows 隔离用例。按[回归指南](regression-testing-guide.md)选择其他脚本 |
| 涉及 Mac 可达的共享代码，或 Windows 版本发布前 | 在已登录图形会话的 Mac 上运行 `npm run test:desktop`、`npm run test:macos:plugins` 和 `node app/macos/build.mjs`。从构建目录启动应用，验证桌宠、菜单栏、面板、插件升级、DSH 共用只读、工作台、CLI 校验、终端、浏览器和退出。Mac 无需 .NET SDK |
| 涉及 DSH 可达的共享代码或打包清单 | 用临时资料运行对应脚本并用 `npm pack --dry-run` 核对原发布范围。只有改动 DSH Client 时才重新构建 `client.js`。真实宿主重载另行授权验收 |

现有 `test:desktop` 包含 Mac 页面断言和 POSIX 工具测试。Windows 测试单列，共用契约两端执行，保留原 Mac 套件与断言。记录系统、提交、实际执行、失败和跳过项，跳过不算通过。自动化用临时资料和假服务，不修改用户的 DSH 配置、凭证或正在运行的宿主。

**停止与回退**　若 Mac 构建失败、原授权失效、默认插件变化、共用目录出现双写或原有工作台无法使用，停止合入相关共享变更，按提交撤回对应装配点并重跑原基线。仅 Windows 功能异常时停用该能力或回退 Windows 包，保留独立资料，不修改 Mac 配置。未来如需不兼容的数据库升级，须先验证备份恢复和旧版拒绝写入。
