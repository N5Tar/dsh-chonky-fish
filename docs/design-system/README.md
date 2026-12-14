# ChonkyFish Desktop · 前端 UI 设计规范

本目录存放大肥鱼桌面软件（macOS `ChonkyFishPet` + 本地页面宿主）的统一前端 UI 设计规范，基于 Apple *Designing Fluid Interfaces*（WWDC 2018）、*The Details of UI Typography*（WWDC 2020）、*Principles of Great Design* 与设计工程细节沉淀，并映射为可复用的 CSS Token 与自定义组件库。

## 目录索引

| 文档 | 内容 | 对应代码 |
| --- | --- | --- |
| [tokens.md](tokens.md) | 色彩语义、毛玻璃材质层级、光学排版字阶、圆角与阴影体系 | [app/desktop/ui/tokens.css](../../app/desktop/ui/tokens.css) |
| [components.md](components.md) | 桌面窗口壳、侧边导航、分组卡片、按钮、分段控件、抽屉 Sheet、Toast 规范 | [app/desktop/ui/components.css](../../app/desktop/ui/components.css)、[components.js](../../app/desktop/ui/components.js) |
| [motion-and-accessibility.md](motion-and-accessibility.md) | 弹簧物理、可打断交互、指针捕获、源锚点动画与无障碍降级约定 | [app/desktop/ui/components.js](../../app/desktop/ui/components.js) |

## 桌面软件设计核心准则

1. **窗口即工作台，而不是网页集合**
   - 桌面宽度（`>= 960px`）采用 macOS 经典 **Translucent Source List 侧边导航 + 悬浮透明工具栏 + 内容画布** 结构；窄屏自适应折叠顶栏，保证 720px 最小窗口下不拥挤、不横向溢出。
2. **即时响应与连续可打断**
   - 所有可点击控件在 `:active`（pointer-down）瞬间缩放至 `scale(0.97)`（`100ms ease-out`），绝不等到松手才反馈；
   - 可拖拽抽屉 Sheet 实时 1:1 跟随指针（`setPointerCapture` + 保留抓点偏移），松手按速度投影落点（`project(v, 0.998)`）并携带松手速度用弹簧收尾，边界采用渐进橡皮筋阻尼。
3. **克制的材质与层级编码**
   - 结构区（侧栏 / 顶栏）使用较厚重的半透明材质（`blur(24px) saturate(190%)`）搭配卷动边缘柔和遮罩，**绝不在浅半透明层之上再叠浅半透明层**，确保文字在滚动经过时始终清晰可读。
4. **可交互的组件预览菜单**
   - 规范落地到统一组件库，并在桌面菜单「组件库」（`/desktop/ui-kit`）中提供全量交互式预览与手感调试台。
