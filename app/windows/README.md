# 大肥鱼 Windows 桌面版

Windows 11 x64 预览版。程序自带 .NET 和 Node.js，不需要安装 DSH。托盘菜单中的「退出大肥鱼」会关闭整个应用。关掉面板会保留桌宠与当前聊天。

## 第一次使用

1. 运行 `ChonkyFish-0.4.10-win-x64-Setup.exe`，或完整解压便携版并启动同目录的 `ChonkyFish.exe`。只复制一个 EXE 无法运行。安装器为当前用户在桌面和开始菜单创建「大肥鱼」快捷方式，桌面已有同名入口时保留原文件。缺少 WebView2 时会调用微软 Evergreen 引导程序，需联网。便携版需已安装 WebView2 Runtime，不创建快捷方式。当前应用和安装包尚未签名。
2. 单击桌宠或托盘图标打开面板。前往「模型厂商」配置模型并保存，在「悄悄话」发消息。右键桌宠可打开快速对话，它和主面板共用一段聊天。
3. 从面板或托盘进入「工作台」，选择「添加项目」或「无项目开始」。用左上角的「宠物陪伴」返回原页面。切换时保留会话和输入，草稿会自动保存。按 `Ctrl+N` 新建会话，`Ctrl+Shift+N` 在当前项目新建，`Ctrl+Alt+N` 无项目开始。右侧文件树预览绑定项目内支持的文本、图片和音视频，内嵌浏览器使用独立的隐私环境，支持手动浏览和授权后的自动操作，网页不能直接访问工作台或下载文件。
4. 新建资料默认启用「Codex 执行器（全权限）」「内嵌浏览器」和「网页自动化」。旧版只读授权不会自动升级，原来关闭的执行器也会保持关闭。升级时请在「插件管理」确认启用并重启。如需会话详情与项目操作、桌面操控或工作提醒，在「插件管理」中分别启用，核对原生确认框后完整退出并重开。工作提醒还需在工作台设置中选择提醒等级，默认关闭。关掉面板会保留工作进程，退出大肥鱼时会尝试保存草稿并停止工作进程。

**提供方与登录**　在工作台打开「设置 → 智能体提供方」，点击「检查状态」查看版本和登录结果。点击「登录」后在浏览器完成授权。切换账号或退出登录会影响共用本机 Codex 的其他应用。各实例可分别设置模型、环境变量与项目范围，Codex 还可设置独立主目录。可在高级设置中调整后台检查间隔。用量访问默认关闭，单独开启后会读取本机用量历史和查询额度。后台任务插件支持 Codex 原生命令、子任务、停止与自动续跑。

**工作台页面**　Windows 和 macOS 从同一份工作台源码生成页面，项目搜索、会话列表、草稿、议题、模型选择、设置、文件和浏览器侧栏沿用同一布局。Windows 专用桥接负责本机路径、快捷键和权限。文件可用资源管理器定位，网页可交给系统浏览器。执行器包含 Codex、Antigravity、DSH、Grok 和 Cursor。完整差异见[工作台功能清单](../../docs/workbench-feature-parity.md)。通过侧栏的「新建标签页」打开 PowerShell，关闭终端会结束该标签页启动的进程。工作台支持系统选择器、拖放、粘贴附件，并可在设置中调整外观和管理工作台 MCP。已有安装沿用保存的插件授权，缺少入口时可在插件管理中检查启用状态。

**数据隔离**　Windows 主目录为 `%LOCALAPPDATA%\ChonkyFish`，陪伴资料与桌面私有记录分开。不会自动导入 DSH 数据。不要把它链接到 DSH 目录。卸载默认保留资料。Windows 版没有开放 Pi 和通用全权限工具。

**执行器权限**　Codex 识别在 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` 安装并通过发布者和路径校验的官方独立版。使用已有登录，发送任务可能消耗额度并将项目内容交给模型。用 `#` 引用议题时，仅发送编号与查询方式，执行器在本轮按需读取已共享的内容。工作台与 macOS 使用同一套 Codex 启动、会话恢复和审批流程，向 CLI 请求 `danger-full-access`。执行器可执行命令、联网、修改或删除项目内外的文件，无需逐次确认。请只打开可信项目。启用终端后，可用当前用户身份执行命令和改写项目外文件。发送附件及使用 MCP 工具可能将文件或服务数据交给模型。工作台管理的 MCP 连接按作用域传给执行器，本机 Codex 已配置的 MCP 服务由 CLI 加载，工具需要确认时在工作台中处理。程序不会修改原有 CLI 配置。

**项目操作**　「会话详情与项目操作」支持分支、工作树、差异、提交、拉取、推送、PR、PowerShell 脚本及会话服务。旧版只读授权需重新确认。Git 需通过本版 Git for Windows 二进制摘要校验，PR 需安装并登录对应平台的 CLI。仅运行已经审阅的脚本。

**本机依赖**　提供方设置可检查本机安装。Antigravity 和 Grok 使用通过签名与路径检查的本机程序。Cursor 使用版本目录中的运行时，DSH 使用全局安装的 Node 包。启用「桌面操控驱动」和「工作台桌面操控」后可在工作台设置中管理 Cua 的授权与工具。听写依赖 Windows 的语音识别语言包和麦克风权限，文本整理会调用所选生成器。

## 使用网页自动化

已有资料请在「插件管理」中确认「内嵌浏览器」「网页自动化」和「Codex 执行器（全权限）」已开启。变更插件后从托盘退出再启动，**新建会话**，请 Codex 打开指定网址并查看页面。启用前建立的 Codex 会话可能没有注册 `FishBrowser` 工具。关闭自动化后，仍可手动使用内嵌浏览器。

- 当前工作会话与轮次绑定目标标签页。浮窗可停靠到侧栏，切换显示方式保留表单和浏览位置。网页变化后需重新获取快照和元素引用。
- 点击「接管」会停止后续自动操作，点击「交还控制」可恢复。接管期间仍支持观察快照和等待页面变化。不要在自动化会话中输入不希望提供给模型的敏感信息。
- 网页内容和截图可能发送给模型。网页自动化可提交表单、执行网页脚本或更改在线数据。上传必须在前台对可见的文件输入框操作，并由用户在系统对话框里选择本地文件。取消选择或操作超时不会自动重试。
- Windows 通过 Codex 的动态工具调用现有工作进程，使用内嵌 WebView2。无需额外浏览器、JEV、MCP 或远程调试端口。

## 构建

在仓库根目录执行。开发机需要 Windows x64、Node 24、仓库锁文件对应的依赖、.NET 10 SDK 和 NuGet 还原环境。SDK 可通过 `DOTNET_EXE` 指定。`WINDOWS_NODE_DIR` 指向官方 `node-v24.24.0-win-x64.zip` 解压目录，发布脚本会核对 `node.exe` 的 SHA-256，并一起打包 LICENSE。若本机已使用该发行版，可直接用当前 Node。

```powershell
npm ci
npm run build:windows
npm run test:windows
node app/windows/tests/run-package.mjs
```

输出为 `app/windows/.build/win-x64/`。打包器读取 [spec.js](../../core/contracts/spec.js) 和 [Windows 插件登记](host/plugins.js)，生成 `shell.json`、WPF 程序、资源目录和预构建的语音脚本。[工作台构建入口](build-work.mjs) 调用现有的页面构建器，额外内联 Windows 适配层，补齐第三方许可。运行时无需 Mac 工程或全局 Node。运行 `node app/windows/tests/run-parity.mjs` 可核对两端原始文档、样式、主脚本以及 Windows 适配层的内容安全策略。若仓库所在磁盘限制运行未签名的程序，请在本地用户目录验证完整副本。

安装包需要 NSIS 3 Unicode，可通过 `MAKENSIS` 指向 `makensis.exe`。`WEBVIEW2_BOOTSTRAPPER` 指向微软签名的 [Evergreen Bootstrapper](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)，构建前会验证签名。构建脚本也能识别 `%LOCALAPPDATA%\ChonkyFishBuild` 下的 `dotnet\dotnet.exe`、固定版本的 Node 目录和 `MicrosoftEdgeWebview2Setup.exe`。

```powershell
npm run package:windows
node app/windows/tests/run-package.mjs --installer
```

`--installer` 在临时目录用 `/PORTABLE` 模式解包，不注册卸载项或创建快捷方式。测试从中文路径启动打包程序，隔离用户资料，检查全部可用面板、语音资源、WebView2、桌宠、项目文本预览、草稿、浏览器隔离、快照、中文输入、控制权交接和浮窗停靠。追加 `--codex` 会运行已安装的可信 CLI，使用临时配置和本机模拟响应，在临时项目内验证本地 MCP 服务、命令执行和文件写入，不需要真实账号或云端调用。

## 回归与发布边界

- `node app/windows/tests/check-defaults.mjs <独立基线目录>` 对照原桌面插件登记、授权、升级、损坏恢复及 Mac 构建配置。基线目录需有自己的依赖。
- Mac 图形会话仍需单独执行 `npm run test:desktop`、`npm run test:macos:plugins`、`node app/macos/build.mjs` 及原生窗口验收。详见[适配计划](../../docs/windows-desktop-adaptation-plan-v1.md)。
- 已接入全部 21 项工作台插件。真实第三方登录、远端 PR、Cua 驱动、麦克风听写与系统通知仍需对应环境验收。
- 发版前在干净机器验证安装、升级、重装和卸载。验证普通用户、多屏缩放、中文输入、真实语音、锁屏与唤醒。安装前关闭旧版，回退前保留原数据备份。
