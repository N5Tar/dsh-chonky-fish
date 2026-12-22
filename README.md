# ChonkyFish · 大肥鱼

一个集**桌面宠物陪伴**与**多 Agent 本地工作台**于一体的个人桌面应用（支持 macOS 与 Windows x64，同时保留早期 DeepSeek Harness 插件形态）。

![大肥鱼角色设定：正面、侧面与背面](assets/chonkyfish-character.png)

## 项目演进

- **起初**：只是自己做一只蓝色大肥鱼桌面小宠物玩，陪聊天、记日记、做些轻量互动。
- **现在**：日常工作重度使用各种 Agent IDE，但市面上的工具在交互习惯、多模型切换和扩展方式上总有不少不顺手的地方，于是从多个开源项目里提取了自己真正需要的功能，拼出了一套贴合个人习惯的本地工作台，和宠物放进了同一个桌面应用里。
- **当前边界**：宠物陪伴与工作台目前**还没有通信**，各自独立运行、数据隔离。
- **未来方向**：会逐步打通宠物与工作台的上下文与协作能力，演进成真正的个人助手。

## 这个项目做什么

### 1. 桌面宠物陪伴
- 桌面立绘与姿态互动、日常对话、语音通话与播报
- 人格设定、记忆、日记、内部日程、主动消息与外部社交连接（如钉钉）
- 同时兼容 DeepSeek Harness（DSH）侧栏插件形态

### 2. 多 Agent 本地工作台
- 直接复用本机已登录的多种 CLI 执行器（Codex、Antigravity、DeepSeek Harness、Grok、Cursor 等），支持同一会话内切换执行器、模型与思考强度
- 多项目与无项目会话管理、Git 分支与工作树、文件改动审阅、会话分叉、用户消息纠错、片段引用与议题沉淀
- 子智能体过程查看、后台任务与自动续跑、对话内交互式 HTML 看板
- 右侧可折叠工具栏：文件树与多格式预览、内嵌终端、内嵌浏览器及网页自动化（含本地快速决策辅助与手动接管）

## 使用与构建

各平台的安装、权限说明与完整用法见对应文档：

- **macOS 桌面端**：见 [app/macos/README.md](app/macos/README.md)
  ```bash
  npm run build:macos
  open app/macos/.build/ChonkyFishPet.app
  ```
- **Windows x64 桌面端**：见 [app/windows/README.md](app/windows/README.md)
  ```powershell
  npm run build:windows
  ```
- **DeepSeek Harness 插件**：运行 `npm run build` 生成根目录 `client.js`，再在 DSH 中按本地目录安装。

## 目录概览

```text
core/          业务核心（纯规则与契约，不依赖具体宿主或 UI）
assets/        立绘、头像等共享素材
app/shared/    跨应用复用的技术层（存储、平台适配、渠道、音频、模型连接）
app/desktop/   macOS / Windows 共用的桌面宿主、工作台核心与共享 UI
app/macos/     macOS 原生壳、构建脚本与系统桥接
app/windows/   Windows 原生壳、构建脚本与系统桥接
app/dsh/       DeepSeek Harness 插件 Host、Client 与打包配置
docs/          架构边界、功能设计与开发规范
```

## 安全与使用提示

- 本项目面向**个人本机可信环境**使用，非任何模型或 IDE 厂商官方产品。
- 工作台执行器、内嵌终端以及 DSH `chonkyfish` 会话均以当前本机用户权限运行（默认全权限、不逐次确认），可执行命令、联网及读写工作区外文件；请仅在可信项目中启用。
- DSH 插件本地 HTTP 接口不设插件私有鉴权，依靠宿主边界保护，请勿暴露至公网。

## License

本项目采用 **MIT + NO CLAUDE License (`MITNC-1.0`)**，完整条款见 [LICENSE](LICENSE)。仓库中引用的第三方开源组件与适配代码保留其各自原许可证。
