# 设计 Token 规范（Tokens）

源文件：[app/desktop/ui/tokens.css](../../app/desktop/ui/tokens.css)

## 1. 色彩体系（Apple System + 小鱼塘青蓝融合）

| Token | 默认值 | 用途 |
| --- | --- | --- |
| `--cf-bg-canvas` | `#f5f8fc` + 顶部极淡天青径向光晕 | 窗口主内容画布底色 |
| `--cf-bg-sidebar` | `rgba(242, 246, 252, 0.78)` | 左侧 macOS Source List 毛玻璃材质底色 |
| `--cf-bg-toolbar` | `rgba(250, 252, 255, 0.78)` | 顶部悬浮透明工具栏底色 |
| `--cf-surface` | `rgba(255, 255, 255, 0.94)` | 主卡片 / 分组面板表层 |
| `--cf-surface-elevated` | `#ffffff` | Popover / Dialog / Sheet 等浮起表层 |
| `--cf-surface-subtle` | `rgba(23, 43, 70, 0.038)` | 分段控件槽底 / 轻底块 / 输入框底 |
| `--cf-ink` | `#14263f` | 主标题、核心正文、高亮项 |
| `--cf-ink-secondary` | `#4c6480` | 副标题、描述说明 |
| `--cf-ink-tertiary` | `#7a91ab` | Eyebrow 标签、时间戳、辅助占位符 |
| `--cf-accent` | `#0a66d6` | Apple System Blue 调和色（主按钮、焦点环、激活态） |
| `--cf-accent-hover` | `#0855b6` | 细指针悬停主强调色 |
| `--cf-accent-soft` | `rgba(10, 102, 214, 0.11)` | 选中胶囊、激活背景底 |
| `--cf-success` / `--cf-success-bg` | `#1c7a4e` / `rgba(34, 150, 96, 0.11)` | 连通、已接入、成功反馈 |
| `--cf-warn` / `--cf-warn-bg` | `#925b0b` / `rgba(196, 136, 32, 0.13)` | 只读观察、全权限提醒、待注意 |
| `--cf-danger` / `--cf-danger-bg` | `#c9343f` / `rgba(201, 52, 63, 0.10)` | 删除、中止、错误提示 |

## 2. 光学排版与字阶（Typography）

遵循 Apple *Details of UI Typography*：**不同字号使用不同的字距（tracking）和行高（leading）**，禁止全站共用一个固定 `letter-spacing`：

- **默认系统字体**：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", Inter, system-ui, sans-serif`，开启 `font-optical-sizing: auto` 与 `font-variant-numeric: tabular-nums`（时间、贝壳数、得分、版本号对齐不抖动）。
- **大标题 Display / H1**（`26px–28px`, `weight: 700`）：`line-height: 1.14`、`letter-spacing: -0.026em`（大字收紧字距）。
- **区域标题 H2**（`17px`, `weight: 660`）：`line-height: 1.25`、`letter-spacing: -0.015em`。
- **正文 Body**（`13.5px–14px`, `weight: 400–500`）：`line-height: 1.55`、`letter-spacing: 0`。
- **小字 Eyebrow / Caption**（`11px–11.5px`, `weight: 650`）：`line-height: 1.35`、`letter-spacing: 0.055em`（小字适当放宽字距并可全大写）。

## 3. 边框、高光与阴影（Depth & Materials）

- **边框发丝线**：`--cf-ring: rgba(20, 38, 63, 0.08)`、`--cf-ring-strong: rgba(20, 38, 63, 0.14)`
- **顶部高光边**：卡片与浮层加入 `inset 0 1px 0 rgba(255, 255, 255, 0.88)` 模拟桌面环境光打在玻璃/面板上沿的效果。
- **阴影尺度**：
  - `--cf-shadow-card`：静止卡片（外发丝环 + 轻环境阴影）
  - `--cf-shadow-floating`：悬浮气泡 Popover / Toast
  - `--cf-shadow-modal`：模态框与物理抽屉 Sheet
