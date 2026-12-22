# ChonkyFish（大肥鱼）Code Review 说明

本文档约定本仓库的 **Code Review 流程、严重级别标准与必查架构清单**，配合 [preferences.md](preferences.md)、[architecture-refactoring-design-v1.md](architecture-refactoring-design-v1.md) 和 [workbench-feature-parity.md](workbench-feature-parity.md) 使用。

---

## 一、审查原则与工作方式

1. **只读先审，独立对抗**：
   - Review 阶段**不修改代码**，以独立、挑刺的视角逐文件核查 `git status`、`git diff` 与新增文件，尽量避免作者视角的确认偏差。
   - 涉及跨多模块或全仓改动时，按「分层边界 / 插件化门禁 / 冗余与双端对等 / 热点与可维护性」拆分并行审查，再统一收口。
2. **零猜想，全证据**：
   - 每条问题必须附带**精确文件路径、行号、触发路径与实际后果**，并给出最小可行修法。
   - 不凭感觉猜测「可能没问题」；对本机无法直接编译运行的平台代码（如在 macOS 上审 Windows C# / WebView2 代码），必须人工逐行核对相对路径深度、语法、空值安全、打包清单与桥接契约。
3. **结论先行**：
   - 给出明确分级结论（是否存在 P0/P1 阻断项、是否可提交/合并），同时简明列出已核验无问题的关键区域，便于快速决策。

---

## 二、问题严重级别（P0 / P1 / P2）

| 级别 | 判定标准 | 处理要求 |
| --- | --- | --- |
| **P0（阻断）** | 正确性 Bug、主流程断裂、权限/插件门禁绕过或误拒（如 `switch` 穿透、未校验 grant 放行写操作）、数据损坏/丢失、越界文件操作或安全漏洞 | **必须修复并补回归测试**后方可提交或安装 |
| **P1（高优先）** | 特定平台崩溃风险（如 ObjC/C# 未校验类型的下标或空引用）、单端测试/构建路径断裂、跨层反向依赖（`core/` → `app/`、`app/desktop/` → `app/{macos,windows}/`、`app/shared/` 含 UI）、双端门禁/行为明显分叉 | **原则上当轮修复**；若暂缓必须明确记录原因与跟踪项 |
| **P2（改进）** | 边界交互缺陷（如快捷键冲突、禁用态仍展示不可用按钮）、死代码/残留分支/重复实现、硬编码路由未走 `spec.js`、孤儿测试未接入脚本、文档与现实脱节 | 低成本项随手清理；较大项登记优先级择机推进 |

---

## 三、核心必查清单

### 1. 架构分层与依赖方向
- **`core/` 纯度**：不反向 import `app/` 或已删除遗留目录；不直接触碰 DSH `ctx`、HTTP 服务器、`ws` / 网络传输、`node:fs`、`process.platform` 或 DOM。
- **`app/shared/` 边界**：只放宿主无关的存储、平台、渠道、协议与 API 实现；**严禁**放 HTML/CSS/DOM 页面或反向 import 具体应用目录（`app/dsh`、`app/desktop`、`app/macos`、`app/windows`）。
- **`app/desktop/` 跨端纯度**：不反向 import `app/macos/` 或 `app/windows/`；不在 `app/desktop/` 中用 `process.platform === 'win32' / 'darwin'` 门控共享功能；平台差异经启动入口或桥接注入。
- **单一事实源**：新增文件名、HTTP 路由、限额、schema 版本、preset 名统一写入 [core/contracts/spec.js](../core/contracts/spec.js)，不在各应用层硬编码 `/chonkyfish/*` 或重复常量。
- **登记与算法分离（§6.4）**：新写或改动的计算公式放入该能力自己的 `algorithms/`，登记文件只保留身份、条件、绑定与参数。

### 2. 插件化架构与权限门禁
- **三层门禁一致**：插件禁用或未获授权时，**前端入口/桥接注册**（`bridge.js` / `WorkWindow.m`）、**原生消息分发**（`WorkWindow.m` / `Workspace.cs`）与**后端服务层**（`store.js` / `session.js` / `plugin-host.js`）三处门禁必须对齐，不能前端藏了后端漏放，或后端拒了前端仍弹窗。
- **最小权限注入**：陪伴插件通过 `scopedPorts` 获取受限能力与已声明的 `peer(id)`，禁止向插件透传裸 `host`、`registry` 或未声明依赖。
- **模块独立性**：检查条件开关之间是否存在误耦合（例如关闭 A 模块导致 B 模块路由/服务被一并跳过）。
- **原生类型与输入校验**：ObjC / C# / Node 边界接收渲染层 JSON 时，必须先校验类型（如 `isKindOfClass:NSDictionary.class`）、字段集合与长度上限，防止畸形载荷导致原生进程崩溃。

### 3. macOS / Windows 双端对等与交互细节
- **插件清单与页面对等**：核对 [manifest.js](../app/desktop/work/manifest.js)、[workbench-feature-parity.md](workbench-feature-parity.md) 与 [run-parity.mjs](../app/windows/tests/run-parity.mjs)，确保两端插件 ID、权限指纹与共享 `work.html` 主脚本一致。
- **快捷键与文案**：共享 UI 不硬编码单平台文案或快捷键（使用 [shortcut.js](../app/desktop/ui/work/algorithms/shortcut.js)）；Windows 侧 `bridge.js` 改写快捷键时，必须确认不劫持内嵌终端（`.terminal-panel`）或输入框原生编辑行为。
- **打包与路径深度**：新增/移动文件后，核对 [package.json](../package.json) 的 `files`、[app/windows/build.mjs](../app/windows/build.mjs) 的 `copyRuntime()` 与 [app/macos/build.mjs](../app/macos/build.mjs) 的资源拷贝及相对 `URL` 层级。

### 4. 冗余、死代码与测试收口
- **清理伴随残留**：删除或替换功能后，检查是否残留旧参数分支、一行转发壳、无调用文件、CSS 重复覆写或悬空文档链接。
- **测试接线与守卫**：新增测试文件必须接入 `package.json`（及适用时的 [app/windows/tests/run.mjs](../app/windows/tests/run.mjs)），不留孤儿测试。
- **禁止手改生成物**：不手改根目录 `client.js`；改动 DSH Client 源码后执行 `npm run build` 验证生成。

---

## 四、Review 后的标准验证门槛

根据改动面至少跑完对应门禁再放行（详见 [regression-testing-guide.md](regression-testing-guide.md)）：

```bash
# 1. 静态架构边界守卫与资源规格（涉及分层/路径/常量必跑）
npm run test:platform && npm run test:resources

# 2. 双端工作台对等与 JEV（涉及桌面工作台/UI/桥接/JEV 必跑）
npm run test:parity && npm run test:jev

# 3. 按改动模块跑对应单测（如 test:desktop:plugins / test:desktop:work / test:connections / test:social / test:diary）
# 4. 涉及 macOS 原生 .m 或工作台页面交互时（macOS 环境）
node app/macos/tests/run-work-window.mjs && node app/macos/work/tests/run-work-page.mjs
```
