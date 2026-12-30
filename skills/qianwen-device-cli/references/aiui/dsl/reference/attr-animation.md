# 属性参考 · 动画属性

### 4.8 动画属性

所有动画属性的值格式为：`from,to,duration_ms,repeat,easing`，其中 `repeat` 取字符串 `infinite` 表示无限循环，否则按数字解析为重复次数；`easing` 为缓动函数（可省略，默认 `linear`）。默认值：`duration=1000`、`repeat=infinite`、`easing=linear`。

| 属性名 | 说明 |
|--------|------|
| `animate-translate-x` | X 轴平移动画 |
| `animate-translate-y` | Y 轴平移动画 |
| `animate-rotate` | 旋转动画 |
| `animate-scale-x` | X 轴缩放动画 |
| `animate-scale-y` | Y 轴缩放动画 |
| `animate-alpha` | 透明度动画 |

#### 4.8.1 静态旋转（`rotate`）

W3C 标准属性，用于静态旋转图片/组件，绕元素中心旋转。

| 属性名 | 取值 | 说明 |
|--------|------|------|
| `rotate` | `"20deg"` / `"0.25turn"` | 绕中心旋转，支持 `deg`（度）和 `turn`（圈）单位 |

示例：

```xml
<!-- 绕中心旋转 45° -->
<image src="res://arrow.png" width="80" height="80" rotate="45deg" />

<!-- 配合数据绑定动态旋转 -->
<image src="res://arrow.png" width="80" height="80" rotate="{{d:arAngle}}deg" />
```

**注意**：
- `rotate` 默认绕元素**中心**旋转（等效 `transform-origin: center`）。
- 需要动画旋转时请使用 `animate-rotate`（见上表）。

**缓动函数（`easing`）取值**：

| 值 | 说明 |
|----|------|
| `linear` | 线性（默认） |
| `ease-in` | 缓入 |
| `ease-out` | 缓出 |
| `ease-in-out` | 缓入缓出 |

示例：

```xml
<!-- 从左到右平移 100px，持续 500ms，无限循环，线性缓动 -->
<view animate-translate-x="0,100,500,infinite,linear" width="50" height="50" bg-color="#FF0000"/>
```
