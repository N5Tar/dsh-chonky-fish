# macOS 桌宠形象

日期：2026-12-03（Asia/Shanghai）
状态：2026-12-04 已确认。实现前不创建 `app/macos/`。点在鱼身上指当前帧里不透明的像素。
范围：把现有桌宠形象接到一个独立的 macOS 窗口。可以按住鱼身拖动。不接 ABS、聊天，也不做安装签名。

## 1. 这一期是什么

macOS 游戏的第一块是桌宠本身：一块透明窗口，停在主屏幕右下角，播放现在 DSH 右下角那条小蓝鲸。DeepSeek Harness 不用开着。

接进来的是 `assets/avatar/random/`。41 张 192×208 的透明 PNG，动作是 idle、running、waiting、review、waving、jumping、failed。播放规则已经写在 [player.js](/Users/jinyan/workspace/chonkyFish/app/dsh/ui/avatar/player.js) 和 [README](/Users/jinyan/workspace/chonkyFish/app/dsh/ui/avatar/README.md)：待机第 0 帧，停 2～5 秒，按权重选一个和上次不同的动作，循环到登记的次数，半速播放（`playbackRate` 0.5），再回到停顿。失落只是随机表情。

`core/contracts/spec.js` 里的 `ASSETS.poses`（idle、eat、think、happy、blush、sleep）是小鱼塘立绘，不是这套桌宠。这一期不读那六张图。

## 2. 播放器是状态机

登记是 `assets/avatar/random/manifest.json`：动作名、帧序号、循环次数、权重、每帧时长。算法是 `core/modules/avatar/algorithms/player.js`。它不引用 React、DSH、AppKit 或 SQLite。调用方给它清单、时钟和随机源，再推进事件。它只回答当前状态和当前帧序号。

现在的 [player.js](/Users/jinyan/workspace/chonkyFish/app/dsh/ui/avatar/player.js) 把「停顿、抽动作、逐帧」写成互相调用的定时器。抽成模块时改成显式状态，播放由状态决定：

| 状态 | 画面 | 时间到了之后 |
|---|---|---|
| `paused` | 待机帧 | 保持 |
| `resting` | 待机帧 | 停满 2～5 秒后，按权重抽一个和上次不同的动作，进入 `playing` |
| `playing` | 该动作的当前帧 | 按半速走完这一帧；一圈结束就减一次循环；循环用尽回到 `resting` |
| `holding` | 指定动作的当前帧 | 循环这个动作，直到指定被取消，再回 `resting` |

事件是 `resume`、`pause`、`tick`、`hold(动作名)`、`release`。时间都用调用方传入的毫秒 `now`。`tick` 还没到点就保持当前帧；晚到了只前进一步。`resume` 从 `resting` 重新等待，丢掉暂停前没播完的动作。`hold` 这一期没有调用方：DSH 和桌宠窗口都只走 `resting` 到 `playing` 的随机循环，和现在的七个动作、循环次数、半速一致。状态机先把「指定动作」留成入口，不把 running、review、failed 绑到工作或失败。

```mermaid
flowchart LR
  paused["paused"]
  resting["resting"]
  playing["playing"]
  holding["holding"]
  paused -->|"resume"| resting
  resting -->|"pause"| paused
  playing -->|"pause"| paused
  holding -->|"pause"| paused
  resting -->|"抽中动作"| playing
  playing -->|"循环用尽"| resting
  resting -->|"hold"| holding
  playing -->|"hold"| holding
  holding -->|"release"| resting
```

DSH 的 `build.mjs` 把这个模块包进客户端。播放测试放在 `core/modules/avatar/tests/`，只测状态和帧。挂件是否监听可见性、是否挂上 overlay，留在 `app/dsh/ui/avatar/tests/`。

## 3. 窗口

macOS 窗口直接画状态机给出的帧，不用网页视图。网页视图是嵌在窗口里的一块浏览器。系统只把它看成一个矩形：点在鱼身上和点在透明处，都会先被这块矩形接住，到不了后面的桌面。页面里的「不接收点击」改变不了这件事。所以点击放在窗口上做。

窗口无边框、透明，浮在所有空间上，贴在主屏幕可见区域的右下角，避开 Dock 和菜单栏，边长 144 点，边距 16 点。鱼身接收点击。透明像素穿透，点击落到桌面。隐藏和恢复是窗口上单独的按钮。没有 Dock 图标，菜单栏提供退出。

点在鱼身上调用 `openMenu()`。这个函数这一期是空的，不弹出菜单，也不打开聊天。以后菜单从这里接。右键同样留 `openMenu()`，这一期也是空的。

减少动态效果、窗口被挡住或用户隐藏时，向状态机发送 `pause`。恢复后发送 `resume`，从 `resting` 重新等待。隐藏状态只记在这个 APP 的内存里，退出后回到显示。不写进 DSH，也不写进鱼的 home。

按仓库约定，实现这一步才创建 `app/macos/`。

### 3.1 目录

```text
assets/avatar/random/                 素材和 manifest.json，仍是唯一来源
core/modules/avatar/
  algorithms/player.js                状态机
  tests/run-player.mjs                状态、帧、循环、半速
app/dsh/ui/avatar/
  widget.js                           DSH 挂件
  tests/run-widget.mjs                可见性、隐藏、overlay
  import-random.py
  README.md
app/dsh/build.mjs                     把 algorithms/player.js 包进客户端
app/macos/
  README.md                           怎么构建和打开
  Sources/Pet/
    PetApp.m                          无 Dock 图标，菜单栏退出
    PetWindow.m                       透明窗口、位置和按钮
    PetView.m                         按当前帧画 PNG，鱼身接收点击
    PetActions.m                      openMenu()，这一期为空
```

构建把 `assets/avatar/random/`、`assets/avatar/portrait.png` 和生成的图标复制进应用包。源码树里不复制动作 PNG。`app/shared/platform/perception/` 里的 macOS 采集留在原地。不建 `app/windows/`、`desktop-runtime/`，也不在 `app/shared/` 或 `core/` 放页面。`npm run test:avatar` 跑上述两份测试。

## 4. 不做的事

- 不把 running、review、failed 绑到工作、思考或任务失败。
- 不跟着鼠标，也不在屏幕上自己走路。按住鱼身可以拖动窗口；移动不到 3 点再松开仍算点击，进入空的 `openMenu()`，不弹出菜单，也不打开聊天。
- 不接 ABS、主动消息、感知或钉钉。
- 不签名、公证、自动更新，也不做安装器。菜单栏只放退出。
- 不创建 `app/windows/`。
- 不把 macOS 页面放进 `app/shared/` 或 `app/dsh/ui/`。

## 5. 验收

- `npm run test:avatar` 通过。随机循环下，七个动作、循环次数、半速、暂停后停在待机帧，都和现在一致。`hold` 会一直循环指定动作，`release` 回到 `resting`。
- macOS 窗口在不启动 DeepSeek Harness 时能出现小蓝鲸，待机后会换动作，隐藏后只剩恢复按钮，菜单栏可以退出。
- 点在鱼身上会调用 `openMenu()`，界面没有变化，点击不到后面的桌面。点在透明处落到桌面。点在隐藏按钮上会隐藏。

## 6. 技术方案

播放器只有一份 JavaScript。macOS 不移植第二套状态机，用系统自带的 JavaScriptCore 调用同一份打包结果。

### 6.1 播放器模块

`core/modules/avatar/algorithms/player.js` 是 ESM，导出 `createAvatarPlayer({ asset, random })`。它不调用 `setTimeout`。调用方传入自己的毫秒时钟 `now`，模块返回当前帧和下一次该推进的绝对时间 `dueAt`。`dueAt` 和 `now` 用同一套毫秒，不是一段时长。

```text
resume(now) -> { phase: 'resting', frame: idleFrame, dueAt }
tick(now)   -> { phase, frame, dueAt }
pause(now)  -> { phase: 'paused', frame: idleFrame, dueAt: null }
hold(name, now) -> { phase: 'holding', frame, dueAt }
release(now) -> 回到 resting
```

`tick` 在 `now < dueAt` 时不改状态，原样返回当前帧。`now` 已经超过 `dueAt` 时只前进一步，再给出下一个 `dueAt`，不在一次调用里追完中间所有帧。`paused` 时 `tick` 保持待机帧。`resume` 总是进入 `resting`，暂停前没播完的 `playing` 或 `holding` 丢掉。

帧时长是 `manifest.frames[index].durationMs / playbackRate`。`playbackRate` 为 0.5 时，显示时间是原始时长的两倍。`hold` 的动作名不在清单里时抛 `TypeError`。`release` 在本来就处于 `resting` 或 `paused` 时不改变状态。`random` 缺省为 `Math.random`，测试注入固定序列。

`app/dsh/build.mjs` 用已有的 esbuild 把这个文件打成 IIFE，全局名 `ChonkyFishAvatar`，再拼进 `client.js`。挂件按返回的 `dueAt` 定时，到点用同一个时钟调用 `tick`。

### 6.2 macOS 窗口

语言是 Objective-C，框架是 AppKit 和 JavaScriptCore，由系统 Clang 编译。这台机器的 Swift 编译器和 SDK 版本不一致，`swiftc` 会拒绝编译。目标是 arm64、macOS 14。不做 SwiftUI，也不做网页视图。

`node app/macos/build.mjs` 做这几件事：把播放器打成同一份 IIFE；复制 `assets/avatar/random/` 和 [assets/avatar/portrait.png](/Users/jinyan/workspace/chonkyFish/assets/avatar/portrait.png)；用圆形遮罩从这张头像做出应用图标和一张边长 18 点的菜单栏图，白头巾留在圆内，不按白色抠图；用 `clang -fobjc-arc -arch arm64 -mmacosx-version-min=14.0` 编出可执行文件并组装 `app/macos/.build/ChonkyFishPet.app`。这个目录不提交。`Info.plist` 里 `LSUIElement` 为真，所以没有 Dock 图标。菜单栏只放这张 18 点的图和「退出」。

窗口是无边框透明、不激活的 `NSPanel`（`.nonactivatingPanel`）。点鱼不会把前台应用切走。层级浮动，加入所有空间，不随应用隐藏。位置用主屏幕的 `visibleFrame` 右下角，边长 144 点，边距 16 点。41 张动作 PNG 启动时读入内存。视图按比例把当前帧放进这块正方形，左右或上下留空。

JavaScriptCore 只创建一次播放器。Swift 用一个计时器在 `dueAt` 调用 `tick`，然后换图。减少动态效果、窗口被挡住、用户隐藏时调用 `pause`。恢复时调用 `resume`。

静态头像也用 `portrait.png`。这张图不替换 `assets/avatar/random/` 的动作帧，也不改 `assets/assets.json` 里已经嵌好的小鱼塘头像。

### 6.3 点击

点击判断用和绘制相同的缩放：先把窗口坐标映射到当前帧的像素，落在留白上视为透明。只有映射进画面且 alpha 大于 16 的像素算鱼身。这条规则只用在动作帧上。

窗口默认 `ignoresMouseEvents = true`，点击落到桌面。一个 30Hz 的计时器读鼠标位置。光标在鱼身上或在隐藏按钮上时改为 `false`，窗口才能收到点击。离开后改回 `true`。鼠标刚移到鱼身上的那一下，点击仍可能在标志翻过来之前落到桌面。先停在鱼身上再点是稳的。

左键和右键都调用 `PetActions.openMenu()`。函数体这一期为空。隐藏按钮不走这个函数。
