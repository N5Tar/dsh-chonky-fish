# 大肥鱼 Windows 桌面版

Windows 11 x64 预览版。程序自带 .NET 和 Node.js，不需要安装 DSH。托盘菜单中的「退出大肥鱼」会关闭整个应用。关掉面板会保留桌宠与当前聊天。

## 第一次使用

1. 运行 `ChonkyFish-0.4.10-win-x64-Setup.exe`，或完整解压便携版并启动同目录的 `ChonkyFish.exe`。只复制一个 EXE 无法运行。安装器为当前用户安装，缺少 WebView2 时会调用微软 Evergreen 引导程序，需联网。便携版需已安装 WebView2 Runtime。当前应用和安装包尚未签名。
2. 单击桌宠或托盘图标打开面板。前往「模型厂商」配置模型并保存，在「悄悄话」发消息。右键桌宠可打开快速对话，它和主面板共用一段聊天。
3. 从面板或托盘进入「工作台」，选择「添加项目」或「无项目开始」。用左上角的「宠物陪伴」返回原页面。切换时保留会话和输入，草稿会自动保存。按 `Ctrl+N` 新建会话，`Ctrl+Shift+N` 在当前项目新建，`Ctrl+Alt+N` 无项目开始。右侧文件树只预览绑定项目内支持的 UTF-8 文本，内嵌浏览器使用独立的隐私环境，不开放下载、上传和网页自动化。
4. 如需只读 Codex、只读 Git 或工作提醒，在「插件管理」中分别启用，核对原生确认框后完整退出并重开。工作提醒还需在工作台设置中选择提醒等级，默认关闭。关掉面板会保留工作进程，退出大肥鱼时会尝试保存草稿并停止工作进程。

**工作台页面**　Windows 和 macOS 从同一份工作台源码生成页面，项目搜索、会话列表、草稿、议题、模型选择、设置、文件和浏览器侧栏沿用同一布局。Windows 专用桥接负责本机路径、快捷键和权限。文件和网页工具栏的外部打开操作改为复制路径或网址。执行器目前仅支持只读 Codex，终端、工作树写入、项目脚本、工作台附件和语音输入尚未开放。已有安装沿用保存的插件授权，缺少入口时可在插件管理中检查启用状态。

**数据隔离**　Windows 主目录为 `%LOCALAPPDATA%\ChonkyFish`，陪伴资料与桌面私有记录分开。不会自动导入 DSH 数据。不要把它链接到 DSH 目录。卸载默认保留资料。Windows 版没有开放 Pi 和通用全权限工具。

**执行器权限**　目前只识别在 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` 安装并通过发布者和路径校验的官方独立版。使用已有登录，发送任务可能消耗额度并将项目内容交给模型。用 `#` 引用议题时，该议题已共享的文字会随指令发送。只读限制写入，不能保证只能读到项目文件。若 CLI 未确认只读策略、要求额外权限或启用了 MCP，工作台会拒绝相应操作。程序不会修改原有 CLI 配置。

**Git 预览**　只支持经本版摘要校验的 Git for Windows 2.49.0.windows.1 和普通本地独立仓库。预览已跟踪文件的暂存与未暂存差异。其他版本、链接工作树、大型索引、共享对象库或不能确认身份的路径会显示不可用。无需为了预览降级现有 Git。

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

`--installer` 在临时目录用 `/PORTABLE` 模式解包，不注册卸载项或创建快捷方式。测试从中文路径启动打包程序，隔离用户资料，检查全部可用面板、语音资源、WebView2、桌宠、项目文本预览、草稿和隐私浏览器。追加 `--codex` 会运行已安装的可信 CLI，使用临时配置和本机模拟响应，不需要真实账号或云端调用。

## 回归与发布边界

- `node app/windows/tests/check-defaults.mjs <独立基线目录>` 对照原桌面插件登记、授权、升级、损坏恢复及 Mac 构建配置。基线目录需有自己的依赖。
- Mac 图形会话仍需单独执行 `npm run test:desktop`、`npm run test:macos:plugins`、`node app/macos/build.mjs` 及原生窗口验收。详见[适配计划](../../docs/windows-desktop-adaptation-plan-v1.md)。
- 当前不支持工作树修改、项目脚本、内嵌终端、浏览器自动化、其他执行器、工作台听写、系统活动采集、MCP 和桌面操控。未接入的能力不会出现在 Windows 插件授权清单中。
- 发版前在干净机器验证安装、升级、重装和卸载。验证普通用户、多屏缩放、中文输入、真实语音、锁屏与唤醒。安装前关闭旧版，回退前保留原数据备份。
