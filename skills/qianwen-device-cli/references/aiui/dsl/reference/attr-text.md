# 属性参考 · 文本属性

### 4.5 文本属性

| 属性名 | 值格式 | 说明 | 适用组件 |
|--------|--------|------|----------|
| `text` | 字符串 | 文本内容（支持数据绑定） | `label` |
| `text-align` | `"left"` / `"center"` / `"right"` / `"center-overflow-left"` | 文本对齐 | `label` |
| `long-mode` | `"wrap"` / `"scroll"` / `"scroll-circular"` / `"dot"` / `"clip"` | 文本超长显示模式（换行 / 滚动 / 循环滚动 / 省略号 / 裁剪） | `label` |
| `scroll-repeat-count` | 数字 | `long-mode="scroll"` / `"scroll-circular"` 时滚动动画的重复次数（`-1` = 无限）。设置它会同时把该滚动动画的重复/回放延迟清零 | `label` |

`text-align` 扩展值：

| 值 | 说明 |
|----|------|
| `center-overflow-left` | 文本不换行时居中，溢出换行后自动切换为左对齐 |
