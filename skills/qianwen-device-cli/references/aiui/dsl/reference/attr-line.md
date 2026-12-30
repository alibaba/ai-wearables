# 属性参考 · 线条属性

### 4.7 线条属性

`<line>` 组件绘制一条水平线段，`width` 属性决定线段长度（单位：像素）。常用于分隔线/虚线分隔符。

| 属性名 | 值格式 | 说明 | 适用组件 |
|--------|--------|------|----------|
| `width` | 数字 | 线段长度（水平方向像素数） | `line` |
| `line-width` | 数字 | 线条粗细（像素），默认 1 | `line` |
| `line-color` | 颜色字符串 | 线条颜色，`#RRGGBB` / `#RRGGBBAA`（透明度在**末**两位，同 §5.1）。不支持 3 位 `#RGB`：会按 6 位解析出错色（`#0F0` → 蓝 `#0000F0`）。设置它同时会改写线条透明度，见下方顺序说明 | `line` |
| `line-opa` | `0`–`255` | 线条透明度，`255` 为完全不透明。**必须写在 `line-color` 之后**，否则被它覆盖 | `line` |
| `line-dash-width` | 数字 | 虚线中每段线的长度（像素），`0` 为实线 | `line` |
| `line-dash-gap` | 数字 | 虚线中每段间隔的长度（像素） | `line` |
| `line-rounded` | `"true"` / `"false"` | 线段端点是否圆角 | `line` |

> 通用布局属性（`align`、`top`、`left`、`opa` 等）照常生效。

> **`line-color` 与 `line-opa` 的先后顺序有意义。** 属性按书写顺序逐个生效，而 `line-color`
> 除了颜色还会一并设置线条透明度：6 位色设为完全不透明，8 位色取其末两位。因此
> `line-opa="163" line-color="#00FF00"` 会把 163 静默重置为 255，且无任何告警。要自定义
> 透明度，把 `line-opa` 写在 `line-color` 之后（下方示例即此顺序），或直接用 8 位
> `#RRGGBBAA` 一次表达。

**示例：虚线分隔符**

```xml
<line width="340" line-color="#00FF00" line-opa="163" line-width="1"
      line-dash-width="6" line-dash-gap="4"
      align="top-mid" top="92" />
```
