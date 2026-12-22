# AGENTS.md · ChonkyFish（大肥鱼）

给在本仓库工作的 Agent 用的操作约定。产品文档见 [README.md](README.md)；个人协作偏好见 [docs/preferences.md](docs/preferences.md)；代码审查规范见 [docs/code-review-guide.md](docs/code-review-guide.md)；目录与依赖边界见 [docs/architecture-refactoring-design-v1.md](docs/architecture-refactoring-design-v1.md)。

## 这是什么

- **当前形态**：同一套业务核心同时支持 **DeepSeek Harness（DSH）插件**（侧栏「大肥鱼」面板 + `chonkyfish` agent preset）和 **macOS / Windows 桌面端**（桌宠陪伴 + 独立工作台，共用 `app/desktop/`）。
- **数据根**：
  - DSH 插件：`$DSH_HOME/chonkyfish/`（默认 `~/.dsh/chonkyfish/`）。
  - 桌面端：见 [docs/desktop-plugins-and-work-design-v1.md](docs/desktop-plugins-and-work-design-v1.md) 与 [docs/workbench-feature-parity.md](docs/workbench-feature-parity.md)。

## 怎么跑

1. **DSH 插件**：
   - 改 DSH Client 后必须构建（生成根目录 `client.js`）：`npm run build`（等价 `node app/dsh/build.mjs`）。
   - 安装/更新插件（在 DSH 里，Creator / Full access）：`plugin_manager({ action: "install_bundle", target: "/absolute/path/to/chonkyFish" })`。Electron 托管的 `desktop` profile **不要**用 `dsh plugin add`。
   - Host 代码变更（`app/dsh/host/**`、`core/modules/**`、adapters 等）需重启 DeepSeek Harness。
   - 原生感知采集器：`npm run build:perception`。
2. **桌面端**：
   - macOS 构建：`npm run build:macos`（`node app/macos/build.mjs`）。
   - Windows 构建/打包：`npm run build:windows` / `npm run package:windows`（Windows x64 环境）。
   - 不要另起替代 HTTP 服务冒充插件或桌面宿主。

## 怎么测

改了哪块就跑对应脚本；提交前至少跑**行为相关**的那一组。全量很重，不要默认 `npm test`，除非用户要求或跨多模块改动。

| 区域 | 命令 |
| --- | --- |
| 主动消息 / revisit | `npm run test:proactive` |
| 内部日程 | `npm run test:schedule` |
| 日记 | `npm run test:diary` |
| 人格补充 | `npm run test:persona` |
| 事件引擎 | `npm run test:event-engine:all` |
| 资源规格 | `npm run test:resources` |
| 平台路径与静态边界守卫 | `npm run test:platform` |
| 社交 | `npm run test:social` |
| ABS | `npm run test:abs` |
| 技能 | `npm run test:skills` |
| 感知 | `npm run test:perception` |
| Hello / 首次设置 | `npm run test:hello` |
| 迁移 | `npm run test:migration` |
| 记忆 | `npm run test:memory` |
| 语音 | `npm run test:voice` |
| 任务 / companion | `npm run test:tasks` |
| 头像播放 | `npm run test:avatar` |
| 模型与 MCP 连接 | `npm run test:connections` |
| Cua 桌面操控 | `npm run test:cua` |
| 桌面端（陪伴 + 插件 + 工作台） | `npm run test:desktop` / `test:desktop:plugins` / `test:desktop:work` |
| JEV 本地快速决策 | `npm run test:jev` |
| macOS / Windows 工作台对等检查 | `npm run test:parity` |
| macOS 原生窗口 / WKWebView | `npm run test:macos:plugins` |
| Windows 套件（需 Win x64） | `npm run test:windows` |
| Core + DSH 汇总 | `npm test` |

DSH Client 相关改动：跑完对应测试后还要 `npm run build`，确认 `client.js` 已更新。

**不要**把「单测通过」说成「真实 DSH / 钉钉 / 感知 GUI / 桌面端已验收」。现场验收需要对应宿主重载或桌面构建后再看。

## 目录架构

目标布局与依赖规则以 [architecture-refactoring-design-v1.md](docs/architecture-refactoring-design-v1.md) 和 [workbench-feature-parity.md](docs/workbench-feature-parity.md) 为准。摘要：

```text
core/                      业务核心：contracts / modules
                           · 不 import app/；不直接碰 DSH ctx、HTTP、ws、fs、UI
assets/                    共享立绘 / 头像等素材（各 APP 自行选用）
app/shared/                非 UI 技术实现：storage、platform、channels、adapters、audio、connections(API)…
                           · 不放页面 / 组件 / 交互 ViewModel；不 import 具体 APP 目录
app/dsh/                   DSH 插件 APP：Host、Client、UI、adapters、packaging
app/desktop/               跨平台桌面公共层：陪伴插件宿主、工作台核心（work/）、共享桌面 UI（ui/、pages/）
                           · 不 import app/macos/ 或 app/windows/
app/macos/                 macOS 原生壳、构建脚本与系统适配桥接
app/windows/               Windows 原生壳、构建脚本与系统适配桥接
```

落点约定：

| 内容 | 放哪里 |
| --- | --- |
| 路径 / 路由 / 限额 / 文件名等纯数据 | `core/contracts/spec.js`（单一事实源） |
| 业务规则 | `core/modules/<name>/` |
| 登记（身份、绑定、参数） | 拥有该能力的登记文件。业务在 `core/modules/<name>/`，应用自己的计算留在对应的 `app/` 目录 |
| 可替换的计算公式 | 同一目录下的 `algorithms/`。全项目适用，登记只绑定算法和参数 |
| 宿主无关的存储 / OS / 渠道 / HTTP 协议实现 | `app/shared/`（严禁放 HTML/DOM 页面） |
| DSH 插件 UI / Slot / 构建 | `app/dsh/ui/**`、`app/dsh/build.mjs` → `client.js` |
| DSH Host 装配与适配 | `app/dsh/host/**`、`app/dsh/adapters/**` |
| 跨平台桌面服务与共享工作台 UI | `app/desktop/**`（macOS / Windows 共用，通过平台桥注入原生差异） |
| 单平台原生壳、进程入口与系统适配 | `app/macos/**` 或 `app/windows/**`（不放跨平台编排） |

新增 home 文件名、HTTP 路由、限额、schema 版本、preset 名：**只改** `core/contracts/spec.js`（再经 `app/shared/resources` 消费），禁止在各 APP 里再硬编码一套。

DSH 插件与桌面端各自拥有 UI；macOS 与 Windows 桌面端共享 `app/desktop/ui/` 并通过原生桥保持双端对等。不在 `core/` 或 `app/shared/` 放页面或前端组件。

## 登记与算法（全项目）

这条规则覆盖整个仓库，不归 ABS 或任何一个模块所有。完整约定在 [architecture-refactoring-design-v1.md](docs/architecture-refactoring-design-v1.md) 的 6.4。日程、日记、社交、技能、感知、主动消息、记忆、迁移、ABS，以及 `app/shared` 和 `app/dsh` 里的计算，都按这两层落位。

- **登记**回答「这是什么、怎么被用」：名字、使用条件、绑定哪一个算法、参数。登记文件是该能力的入口。
- **算法**回答「数值怎么来」：只接收登记声明过的输入，返回约定的结果。公式写在该能力自己的 `algorithms/` 里。业务算法在 `core/modules/<name>/algorithms/`；应用自己的计算留在对应的 `app/` 目录下，不搬进 `core/`。

替换算法时，新实现遵守同一份输入输出，只改登记上的绑定。编排、存储、Host、UI 不搬公式。输入输出本身要变时，才一起改调用方和测试。绑定写在源码里，不做运行时加载器或配置开关。新写的计算直接分开。改到旧公式时把该公式拆出去，不为此扫描全仓库，也不建空的 `algorithms/`。

免疫曲线只是这条规则的第一次落地，规格见 [2026-12-01-abs-immunity-curve-design.md](docs/superpowers/specs/2026-12-01-abs-immunity-curve-design.md)。它服从 6.4，不定义 6.4。

## 永远不要碰 / 不要做

- **不要手改** 根目录 `client.js`：它是 `app/dsh/build.mjs` 的生成物；改 DSH UI/Client 逻辑改源再 `npm run build`。
- **不要**让 `core/` 依赖 `app/`，或在核心里直接使用 DSH `ctx` / Agent / HTTP / DOM。
- **不要**把可替换的计算公式写进登记、编排、存储或 UI。这是全项目规则：公式放在拥有该能力的 `algorithms/`，登记只保留绑定和参数。
- **不要**在业务代码里硬编码 `$DSH_HOME`、路由路径、文件名；走 `spec.js` / resources。
- **不要**把 `/chonkyfish/*` 无保护暴露到公网；当前接口**没有**插件私有 token，靠宿主边界保护。
- **不要**恢复或新加 `x-chonkyfish-token` 一类私有鉴权，除非产品明确要求并改文档。
- **不要**主动消息乱投会话：无面板 `activeSessionId` 时拒绝，**禁止**猜其它会话或新建会话。
- **不要**把日程旁白、社交、ABS 等算进 proactive 侧栏未读（未读只统计成功的主动搭话，且主聊天聚焦时不加）。
- **不要**做旧目录迁移（例如把历史 `$DSH_HOME/小鱼塘` 搬进 home）；插件只认固定布局。
- **不要**提交 `.ai/`（评估草稿、chrome-profile、任务现场）、密钥、真实 `config`/凭证、本机 home 数据。
- **不要**把页面/组件塞进 `app/shared/` 或让 `core/` 直接引入 `ws` / HTTP 服务器 / `app/`。
- **不要**让 `app/desktop/` 反向 import `app/macos/` 或 `app/windows/`，也不要把跨平台桌面工作台的配置、编排或模型管理写进 `app/macos/` 或 `app/windows/`，不要在 `app/desktop/` 里用 `process.platform === 'win32'` / `'darwin'` 门控共享功能；通用规格放 `core/contracts/spec.js`（非单系统节点），共享编排放 `app/desktop/`，平台目录只放原生桥接与系统适配，并双向保持 macOS / Windows 对等（见 `docs/workbench-feature-parity.md`）。
- **不要**改用户本机 DSH 配置 / profile / 正在跑的宿主，除非用户明确要求「重载 / 安装 / 恢复插件」。
- **不要**对 `main`/`master` 强推或未经确认直推；上主干优先 PR。未要求时不要随意 `git commit` / `push`。
- **不要**扩大鱼鱼会话的 `danger-full-access` 行为范围，或在文档/能力说明里隐瞒全权限含义。

## 常用改动速查

| 想改… | 动这里 |
| --- | --- |
| DSH 侧栏 / 面板 UI | `app/dsh/ui/**`、`app/dsh/build.mjs` → `npm run build` |
| DSH Host 路由 / 装配 | `app/dsh/host/index.js`、`app/dsh/adapters/**` |
| 业务规则 | `core/modules/<module>/**` + 旁路测试 |
| 任何模块里的计算公式 | 该能力目录下的 `algorithms/`；登记文件只改绑定和参数。规则见架构文档 6.4 |
| 路径路由常量 | `core/contracts/spec.js` |
| 平台 / 存储适配 | `app/shared/**` |
| 目录与依赖边界 | `docs/architecture-refactoring-design-v1.md` |
| 个人协作偏好 | `docs/preferences.md` |
| Code Review 规范与清单 | `docs/code-review-guide.md` |
| 功能设计说明 | `docs/*-design-v1.md` / `*-technical-v1.md` |

## 沟通

遵循 [docs/preferences.md](docs/preferences.md)：默认中文、简洁直给、证据优先；Review 时遵守 [docs/code-review-guide.md](docs/code-review-guide.md) 先审后改。改动保持小而完整；不要顺手大重构或写无关文档。
