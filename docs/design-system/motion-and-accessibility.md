# 物理动效与无障碍降级规范（Motion & Accessibility）

## 1. 动效决策原则

- **高频键盘 / 导航切换不加长动画**：桌面工具栏和快捷键触发的操作直接响应，避免延迟感。
- **不使用 `ease-in` 做界面动效**：所有入场与反馈使用 `--cf-ease-out: cubic-bezier(0.22, 1, 0.36, 1)` 或弹簧求解器；永不从 `scale(0)` 弹出（最低 `scale(0.95)` + 透明度过渡）。
- **退场快于入场**：例如面板入场 `220ms`，退场 `160ms`。
- **只动画化 GPU 合成属性**：只动 `transform` 与 `opacity`（含 `clip-path` 裁剪），不在动画里改 `width`/`height`/`margin`/`padding`。

## 2. 弹簧与手势公式（`ChonkyFishUI`）

1. **默认界面弹簧**：临界阻尼（`dampingRatio = 1.0`, `response = 0.35s`），顺滑停稳不回弹。
2. **手势抛掷弹簧**：微欠阻尼（`dampingRatio = 0.82`, `response = 0.35s`），仅用于带初速度释放的拖拽（如 Sheet 抽屉）。
3. **速度投影**：`project(v, d = 0.998) = (v / 1000) * d / (1 - d)`，根据投影落点决定吸附到展开还是关闭，并将释放速度连续交给弹簧。
4. **边界橡皮筋**：`rubberband(overshoot, dim, c = 0.55) = (overshoot * dim * c) / (dim + c * Math.abs(overshoot))`，拖过上边界时产生渐进阻力而不是硬撞墙。

## 3. 无障碍三重响应（必须内置于 `tokens.css` / `components.css`）

- `@media (prefers-reduced-motion: reduce)`：关闭位移与入场动画，保留极短淡入淡出（`opacity 160ms ease`），禁用按下缩放；JS 弹簧直接一步到位。
- `@media (prefers-reduced-transparency: reduce)`：侧边栏、工具栏与 Popover 移除 `backdrop-filter`，提高背景不透明度至纯实底色。
- `@media (prefers-contrast: more)`：加深主边框对比度与次级文字颜色。
- `@media (hover: hover) and (pointer: fine)`：所有悬停样式严格包裹在该媒体查询内。
