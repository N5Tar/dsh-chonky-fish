# 多宿主：桌面用 Pi，DSH 用自己的 agent

日期：2026-12-08（Asia/Shanghai）
状态：方案待确认。确认前不给 DSH 插件加 Pi 依赖，也不改现有宿主行为。
范围：同一套业务核心。除了对话所需要的核心驱动，其它模块都复用。DSH 插件的对话驱动仍是 DeepSeek Harness 的 agent。桌面版（macOS，以及以后的 Windows）只把这一层换成 Pi。

## 1. 要达成的事

用户在 DSH 里打开大肥鱼时，对话、工具和权限都走 Harness，进程里不出现 Pi。

用户打开桌面应用时，不要求安装或启动 DeepSeek Harness。对话交给本机的 [Pi](https://pi.dev/)。窗口仍只负责各自平台的界面。

这不是把 DSH 换成 Pi。`app/dsh/` 保持现在的插件，`package.json` 不依赖 `@earendil-works/pi-coding-agent`。

## 2. 边界

换成 Pi 的只有对话驱动：把主人的一句话送进模型、拿回回复、带着工具权限和这一轮会话。DSH 里这是 `app/dsh/build.mjs` 的 `createFishChat`，背后是 Harness 的鱼鱼会话。桌面版换成 `app/desktop/` 里的 Pi。页面仍通过现在的 `chat` 接口使用它（`send`、`getMessages`、`isRunning`、`onChange`、`reset`），不另写一套聊天逻辑。

其余模块原样复用，不重写，也不搬进 Pi。这包括人格、零花钱、感知、日记、社交、日程、记忆、ABS、主动消息、技能，以及 `mountChonkyFishPage` 这份页面。`core/` 不知道宿主是谁，也不发起模型调用。

```mermaid
flowchart LR
  core["core 业务"]
  dsh["app/dsh"]
  desktop["app/desktop Pi 基座"]
  mac["app/macos 窗口"]
  win["app/windows 窗口"]
  dshAgent["DSH agent"]
  pi["Pi RPC 进程"]
  core --> dsh
  core --> desktop
  desktop --> mac
  desktop --> win
  dsh --> dshAgent
  desktop --> pi
```

DSH 侧的接法已经在 [app/dsh/host/index.js](/Users/jinyan/workspace/chonkyFish/app/dsh/host/index.js)：鱼鱼会话是 preset `chonkyfish`，权限是 `danger-full-access`。这条路径不动。

Pi 是桌面版共用的对话驱动，放在 `app/desktop/`。macOS 和以后的 Windows 只负责自己的窗口，都调用这一层，不各自再包一份 Pi。`app/desktop/` 不放页面，也不复制其它业务模块。桌面要给这些复用模块提供它们今天已经在用的入口，调用的仍是原来的 `core` 模块。

不把 Pi 放进 `core/`，也不放进 `app/shared/`。DSH 插件的发布清单包含 `app/shared/**`，放进去会跟着插件一起装上。`app/dsh/` 不引用 `app/desktop/`。

## 3. 桌面怎么接 Pi

Pi 有交互、打印、RPC、SDK 四种跑法。窗口程序不是 Node，所以基座用 RPC：拉起 `pi`，用 stdin/stdout 的 JSON 协议收发一轮对话。TypeScript SDK 留给以后基座里另有 Node 进程时再用。

Pi 的工作目录用桌面自己的数据目录，不写 `$DSH_HOME/chonkyfish/`。两套宿主的会话文件互不覆盖。DSH 的会话仍是 Harness 的 session。

人格文本从 `core` 已有的人格模块读出，作为这一轮的系统提示交给 Pi。不在某个桌面窗口工程里再抄一份人设。

会话上下文和压缩由 Pi 自己管。它会在上下文快满时自动摘要旧消息，会话也按它自己的树存在会话文件里。`app/desktop/` 只负责把这一轮的输入交给 Pi、把回复拿回来，不记录上下文窗口，也不实现压缩。DSH 里的上下文仍由 Harness 管，两边各用自己的。

鱼的日记、记忆、ABS 不是这层上下文。它们仍是 `core` 里的业务记录。第一期不把这些记录自动塞进 Pi 的上下文。

### 3.1 权限

桌面基座启动 Pi 时默认全权限，对齐 DSH 里鱼鱼会话的 `danger-full-access`。

含义是：Pi 的读文件、改文件、执行命令按启动它的用户权限直接跑，不弹确认，也不先收成只读工具集。Pi 官方没有沙箱。界面上要写明这一点，不把「全权限」说成普通对话。

第一期不另做权限弹窗，也不默认把 Pi 放进容器。

## 4. 第一期：对话驱动换成 Pi，其它照旧打开

点鱼身打开主页面，不再是空函数，也不按菜单项各开一页。主页面只放入口：悄悄话、零花钱、人格设定、感知、日记、社交。点进去才打开现有页面。悄悄话是 `mountChonkyFishPage` 的 `view: 'chat'`，其余五项是对应的 `view`。这些页面不新做。

鱼身所在的窗口仍只画鱼。主页面在旁边的窗口里打开同一份界面，不在 Objective-C 里再画一套标题、表单或空状态。

悄悄话仍用现有输入框。桌面传给页面的 `chat` 对象由 `app/desktop/` 的 Pi 实现，不再走 DSH 的 `createFishChat`。零花钱、人格设定、感知、日记、社交继续用现在的模块和现在的路由契约；桌面自己接上这些模块，不要求 DeepSeek Harness 在跑，也不改 DSH 插件里这些路由的实现，不改页面版面。

播放、拖动、隐藏、菜单栏「显示大肥鱼」保持现状。Windows 窗口还没做，但 Pi 的启动、会话目录和全权限不写在 `app/macos/` 里。

这一期不把 ABS、主动消息、钉钉、感知采集、技能搬到 Pi 上，它们仍是原来的模块。技能页、ABS 实验台不进这第一份菜单。

也不在 DSH 插件里探测 Pi 是否安装。插件启动路径不调用 `pi`。

## 5. 不做的事

- 不卸载、不替换 DSH 插件的 agent。
- 不把 Pi 的 SDK 或 CLI 写进 `core/`、`app/shared/` 或 `app/dsh/`。
- 不把 Pi 的启动逻辑只放在 `app/macos/`。
- 不把桌面会话写进 DSH 的 home。
- 不把现有页面嵌进鱼身所在的那个原生窗口。页面在单独窗口里复用现有界面，不另写一套。
- 不在这一期做计划模式、子代理或权限弹窗。
- 不在 `app/desktop/` 里实现上下文窗口管理或压缩。
- 不在第一份菜单里新做页面。技能页和 ABS 实验台稍后再接。
- 不把人格、零花钱、感知、日记、社交、日程、记忆、ABS 重写成第二份，也不把它们收成 Pi 的工具。这些模块复用。

## 6. 验收

- 只安装 DSH 插件、不安装 Pi 时，现有鱼鱼会话仍能对话，行为与现在一致。
- 只打开桌宠、不启动 DeepSeek Harness 时，悄悄话的一句话经 Pi 得到文字回复。同一份现有页面里，零花钱、人格设定、感知、日记、社交仍由原来的模块提供数据，不依赖 DSH 在跑。
- 桌面基座默认以全权限启动 Pi，窗口上能看到这句话的含义。
- DSH 插件的 `package.json` 和发布文件清单里没有 Pi，也没有 `app/desktop/`。
