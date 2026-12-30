# 值格式参考（颜色 / 尺寸 / 对齐 / flex 方向与对齐 / long-mode / 缓动）

## 5. 值格式参考

### 5.1 颜色值

| 格式 | 示例 | 说明 |
|------|------|------|
| `#RRGGBB` | `#FF0000` | 6 位十六进制颜色 |
| `#RRGGBBAA` | `#FF000080` | 8 位十六进制颜色（含透明度） |

默认值：黑色，透明度默认 255（完全不透明）

透明度在**末**两位：`#FF000080` 是约 50% 不透明的红色，**不是** `#AARRGGBB`。写反顺序不会
报错，只会得到另一个颜色——末两位为 `00` 时甚至完全透明、元素不可见。

3 位 `#RGB` 不属于本表：按本套解析的颜色属性会把它当 6 位十六进制读取，`#0F0` 得到蓝色
`#0000F0`，静默出错色。唯一支持 3 位写法的是 `titlebar` 的 `subtitle-color`，而它反过来
**不支持** 8 位。个别属性的取值范围以该属性自己的说明为准（见
3.2 自定义组件、4.7 线条属性）。

### 5.2 尺寸值

| 格式 | 示例 | 说明 |
|------|------|------|
| 整数 | `100` | 像素值 |
| 百分比 | `50%` | 相对父容器的百分比 |
| `fit-content` | `fit-content` | 自适应内容大小 |
| `stretch` | `stretch` | 仅用于 `width` 属性（对齐 CSS Box Sizing Level 4）。匹配父容器的已解析 content width（通过 size-changed 回调延迟设置），解决 `fit-content` 父容器下子元素无法用 `100%` 的问题 |

默认值：`0`

### 5.3 对齐方式

用于 `align` 属性。

取值：`center`、`top-left`、`top-mid`、`top-right`、`bottom-left`、`bottom-mid`、`bottom-right`、`left-mid`、`right-mid`。

默认值：`top-left`（未设置 `align` 时按左上对齐）

### 5.4 Flex 布局方向

用于 `flex-flow` 属性。

| 值 | 说明 |
|---|---|
| `row` | 水平排列（默认） |
| `column` | 垂直排列 |
| `row-wrap` | 水平排列，自动换行 |
| `column-wrap` | 垂直排列，自动换列 |
| `row-reverse` | 水平反向排列 |
| `column-reverse` | 垂直反向排列 |

默认值：`row`

### 5.5 Flex 对齐方式

用于 `flex-align` 和 `flex-cross` 属性。

| 值 | 说明 |
|---|---|
| `start` | 起始对齐（默认） |
| `end` | 末尾对齐 |
| `center` | 居中对齐 |
| `space-between` | 两端对齐，子元素间等距 |
| `space-around` | 每个子元素两侧等距 |
| `space-evenly` | 所有间距完全相等 |

默认值：`start`

> **注意**：`flex-align` 设置主轴对齐时，交叉轴和轨道对齐默认硬编码为 `center`。如需单独控制交叉轴，使用 `flex-cross` 属性。

### 5.6 文本长模式

用于 `long-mode` 属性。

| 值 | 说明 |
|---|---|
| `wrap` | 自动换行 |
| `scroll` | 滚动显示 |
| `scroll-circular` | 循环滚动显示 |
| `dot` | 超出部分显示省略号 |
| `clip` | 超出部分裁剪 |

### 5.7 动画缓动函数

| 值 | 说明 |
|---|---|
| `linear` | 线性（默认） |
| `ease-in` | 缓入 |
| `ease-out` | 缓出 |
| `ease-in-out` | 缓入缓出 |

---
