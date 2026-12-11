# macOS 桌宠

无 Dock 图标的透明窗口，播放 `assets/avatar/random/`。状态机在 `core/modules/avatar/algorithms/player.js`，本应用用 JavaScriptCore 调用同一份打包结果。

```bash
node app/macos/build.mjs
open app/macos/.build/ChonkyFishPet.app
```

窗口用 Objective-C 写成，由系统 Clang 编译。这台机器的 Swift 编译器和 SDK 版本不一致，`swiftc` 会拒绝编译。

菜单栏图标可以退出。点在鱼身上进入空的 `openMenu()`。点在透明处落到桌面。
