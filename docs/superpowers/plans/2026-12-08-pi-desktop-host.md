# 桌面 Pi 基座与桌宠菜单 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 桌面版只把对话驱动换成 Pi。页面和其它业务模块都复用。DSH 插件的对话驱动仍是自己的 agent。

**Architecture:** `app/desktop/` 只提供 Pi 这一个对话驱动，并给复用模块接上它们现有的入口。`app/macos/` 只画鱼和菜单，打开现有的 `mountChonkyFishPage`。`core/` 不调用 Pi，也不做上下文压缩。DSH 的 `package.json` 不依赖 Pi。

**Tech Stack:** Node 测试里的假 Pi 进程；桌面用 Pi RPC（stdin/stdout JSON）；macOS 窗口仍是 Objective-C。

**Spec:** [2026-12-08-pi-desktop-host-design.md](../specs/2026-12-08-pi-desktop-host-design.md)

---

### Task 1: 桌面基座用假进程打通一轮对话

**Files:**
- Create: `app/desktop/pi-host.js`
- Create: `app/desktop/tests/run-pi-host.mjs`
- Test: `npm run test:desktop`（在 `package.json` 里加上这一条，只跑上面的测试）

- [x] 写失败测试：给一个假的 stdin/stdout，基座写入用户的一句话，并从这个假进程读回一段助手文字。
- [x] 跑测试，确认失败。
- [x] 实现 `pi-host.js`：拉起命令、写入一轮输入、收集文字回复。测试里注入假命令，不要求本机真的安装 Pi。
- [x] 再跑测试，确认通过。

约束：不读取、不摘要上下文。会话目录参数由调用方传入，默认不指向 `$DSH_HOME`。

### Task 2: 默认全权限，并且 DSH 插件碰不到 Pi

**Files:**
- Modify: `app/desktop/pi-host.js`
- Modify: `app/desktop/tests/run-pi-host.mjs`
- Modify: `package.json` 的 `files` 清单

- [x] 测试断言启动参数里没有只读开关，也没有确认弹窗开关。基座返回的说明文字包含「全权限」，并写明工具按启动用户的权限执行、没有沙箱。
- [x] 跑测试，确认失败后实现。
- [x] 确认 `package.json` 的 `dependencies` 没有 `@earendil-works/pi-coding-agent`。
- [x] 确认 `files` 含 `app/dsh/**` 和 `app/shared/**`，不含 `app/desktop/**`。
- [x] 用 `rg "app/desktop" app/dsh core app/shared` 确认这三处没有引用。

### Task 3: 人格文本从 core 读出，不在桌面里再写一份

**Files:**
- Modify: `app/desktop/pi-host.js`
- Modify: `app/desktop/tests/run-pi-host.mjs`

- [x] 测试传入一段来自人格模块的系统提示，断言它被交给 Pi，而 `app/desktop/` 里没有第二份人设常量。
- [x] 实现时调用 `core/modules/persona/` 已导出的文本，不复制提示词。
- [x] 跑 `npm run test:desktop` 和 `npm run test:persona`。

### Task 4: 点鱼身打开现有页面

**Files:**
- Modify: `app/macos/Sources/Pet/PetActions.m`
- Modify: `app/macos/Sources/Pet/PetView.m`
- Create: `app/macos/Sources/Pet/PetMenu.m`
- Reuse: `app/dsh/ui/original.html`
- Reuse: `app/dsh/ui/runtime.js` 的 `openModal`

菜单项只这些，顺序固定：悄悄话、零花钱、人格设定、感知、日记、社交。

页面不新做。菜单打开 `mountChonkyFishPage` 的 `chat`、`wallet`、`settings`、`sense`、`diary`、`social`。零花钱、人格设定、感知、日记、社交继续调用现在的模块；桌面给这些模块接上现有入口，不要求 DeepSeek Harness 在跑，也不在 `app/desktop/` 里重写这些模块。页面在鱼身窗口旁边的窗口里加载。鱼身窗口仍只画鱼。`PetMenu.m` 只负责弹出菜单和打开对应页面。

- [x] 点鱼身且移动不到 3 点时弹出这个菜单。拖动超过 3 点不弹出。
- [x] 右键同样弹出这个菜单。
- [x] 隐藏按钮仍然只隐藏，不打开菜单。
- [x] 选中一项就打开上面那个现有 `view`，版面与 DSH 里同一项一致。不启动 DSH 时，感知、日记、社交仍由原来的模块给出数据。
- [x] `node app/macos/build.mjs` 成功。页面内容由 `npm run test:desktop` 确认是现有 `mountChonkyFishPage`，不是新做的空窗口。真机逐项点开仍要在桌宠窗口里看一眼。

### Task 5: 只替换悄悄话的对话驱动

**Files:**
- Modify: `app/macos/Sources/Pet/PetMenu.m`
- Modify: `app/desktop/pi-host.js`
- Reuse: `app/dsh/ui/runtime.js` 的 `mountChonkyFishPage(wrap, chat, { view: 'chat' })`
- Reuse: `app/dsh/build.mjs` 里 `createFishChat` 对页面暴露的 `send`、`getMessages`、`isRunning`、`onChange`、`reset`

- [x] 不另做输入框，也不改页面里的发送函数。桌面传给 `mountChonkyFishPage` 的 `chat` 由 Pi 实现上述方法。macOS 不直接拼 Pi 命令。
- [x] 假 Pi 返回的文字经 `getMessages` / `onChange` 出现在现有悄悄话里。
- [x] 全权限说明加在这份现有页面上，不另开一块新界面。
- [x] 没装 Pi 时，页面显示 Pi 没找到，不崩溃。DSH 插件的悄悄话仍走原来的 `createFishChat`。本机真的装了 Pi 时，还要在桌宠里手发一句确认。

### Task 6: 确认 DSH 插件没有被带上

- [x] `npm run test:persona` 通过。
- [x] 不安装 Pi，现有 DSH 鱼鱼会话的启动代码路径不调用 `pi`。用 `rg "\\bpi\\b|pi-coding-agent|app/desktop" app/dsh core app/shared package.json` 检查。
- [x] 播放、拖动、隐藏、菜单栏「显示大肥鱼」的原有代码路径还在。重新打开桌宠后看一眼动画和拖动。
