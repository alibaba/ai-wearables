# 属性参考 · 布局属性

### 4.1 布局属性

| 属性名 | 值格式 | 说明 |
|---|---|---|
| `width` | 尺寸值 / `"stretch"` | 宽度，支持像素、百分比、`fit-content`、`stretch`。`stretch` 为特殊值（对齐 CSS Box Sizing Level 4 `stretch` 关键字）：元素宽度延迟到父容器尺寸确定后，再自动匹配父容器的 content width。适用于父容器为 `fit-content` 宽度时，子元素需要撑满父容器但无法使用 `100%`（会造成尺寸循环依赖）的场景。对 `line` 组件同时更新线段长度 |
| `min-width` | 尺寸值 | 最小宽度约束 |
| `max-width` | 尺寸值 | 最大宽度。对 `label` 组件：框架自行实现 `min(text_width, max_width)` 约束（DOT 长文本模式下原生约束不可靠），text binding 更新时自动重算宽度；对其他组件：走通用约束 |
| `height` | 尺寸值 | 高度 |
| `left` | 尺寸值 | X 坐标位置 |
| `top` | 尺寸值 | Y 坐标位置 |
| `right` | 尺寸值 | 右边距 + 右上对齐 |
| `bottom` | 尺寸值 | 底边距 + 左下对齐 |
| `align` | 对齐值 | 对齐方式 |
| `floating` | `"true"` / `"1"` | 浮动状态，脱离布局流 |
