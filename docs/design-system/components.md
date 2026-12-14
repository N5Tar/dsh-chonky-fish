# 自定义组件库规范（Components）

实现文件：[app/desktop/ui/components.css](../../app/desktop/ui/components.css) 与 [app/desktop/ui/components.js](../../app/desktop/ui/components.js)，全量交互预览页见 `/desktop/ui-kit`（侧边栏「组件库」）。

## 1. 桌面窗口布局组件

| 组件类名 / API | 角色 | 关键设计细节 |
| --- | --- | --- |
| `.cf-window` + `.cf-sidebar` | macOS 窗口双栏骨架 | 桌面端固定 `224px` 半透明毛玻璃侧栏，分组（陪伴、引擎、系统），选中态白底微阴影高亮；`<= 960px` 自动退化为顶部紧凑胶囊切换条 |
| `.cf-toolbar` | 悬浮毛玻璃顶栏 | `sticky top: 0` + `blur(20px) saturate(180%)`，下方用轻微阴影线替代生硬分割线；左侧面包屑/页标，右侧工具控制与源锚点说明气泡 |
| `.cf-page-shell` | 内容居中画布容器 | 自适应最大宽度（默认 `980px`，紧致设定页 `840px`），统一顶部 Hero (`eyebrow` + `h1` + `lead`) |

## 2. 表单与操作控件

| 组件 | 类名 / API | 交互要点 |
| --- | --- | --- |
| Button | `.cf-btn` + `.is-primary` / `.is-secondary` / `.is-ghost` / `.is-danger` / `.is-sm` | `:active` 即刻 `scale(0.97)`（100ms ease-out）；悬停态包裹在 `@media (hover: hover) and (pointer: fine)` |
| Segmented Control | `.cf-segmented` + `ChonkyFishUI.attachSegmented` | 胶囊轨道 + 移动指示滑块，切换时通过测量位置做平滑位移；键盘箭头可用 |
| Switch | `.cf-switch`（基于原生 `<input type="checkbox">`） | macOS 规格开关轨道与白圆钮弹性位移，焦点环清晰可见 |
| Slider | `.cf-range` | 连续值控制，搭配右侧 `tabular-nums` 实时数值胶囊 |
| Field / Input / Textarea | `.cf-field`, `.cf-input`, `.cf-textarea` | 聚焦外环 `--cf-focus-ring`；密码框支持右置切换显示按钮 |
| Pop-Up Dropdown | `.cf-dropdown` + `ChonkyFishUI.enhanceSelect()` | 渐进增强所有桌面 `<select>`：macOS 风格双箭头触发器 + Portal 毛玻璃浮动菜单（自动上下防裁切翻转）、System Blue 悬停/键盘高亮、对勾选中对齐、`<optgroup>` 分组与 `__*` 动作分割线 |

## 3. 展示、浮层与反馈组件

| 组件 | 类名 / API | 交互要点 |
| --- | --- | --- |
| Inset Grouped Card | `.cf-group` / `.cf-group-row` | Apple 设置风内嵌分组列表，行间 1px 发丝隔线 + 末尾圆角收口 |
| Card | `.cf-card` / `.cf-card.is-interactive` | 发丝边 + 顶部高光；可点击卡片悬停微抬、按下 `scale(0.985)` |
| Status Pill / Badge | `.cf-pill` + `.is-ok` / `.is-warn` / `.is-danger` / `.is-accent` | 4 类状态语义对应 4 种人类感知（status / completion / warning / error） |
| Meter | `.cf-meter` + `.cf-meter-fill` | 驱动力/免疫/进度条，带 `tabular-nums` 百分比 |
| Origin Popover | `.cf-popover` + `ChonkyFishUI.attachPopover` | 从触发器方向展开（`transform-origin: top right` 或触发源），外部点击 / `Esc` 立即打断关闭 |
| Modal Dialog | `.cf-dialog-backdrop` + `ChonkyFishUI.dialog()` | 居中缩放 `scale(0.96) → scale(1)` 出现，背后遮罩柔和虚化 |
| Draggable Spring Sheet | `.cf-sheet-backdrop` + `ChonkyFishUI.attachSheet()` | 1:1 指针拖拽（`setPointerCapture` + grab offset）、边界橡皮筋阻尼、松手速度投影 + 弹簧衔接 |
| Toast | `ChonkyFishUI.toast(text, tone)` | 底部悬浮胶囊通知，完全由 CSS transition 控制，连发时可立即重定位/覆盖不跳变 |
