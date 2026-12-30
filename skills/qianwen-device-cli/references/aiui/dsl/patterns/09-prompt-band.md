# 模式 9：底部操作提示带（**只能用 `<prompt-config>`**）

30px 原生提示控件位于页面底部 40px 预留区内：操作提示只写进根级 `<prompt-config>`，不要再画一条提示行。640×290 布局下，顶部自留 40px，应用主体 210px、止于 y=250；不要插占位节点，剩余底部 40px = 10px 边距 + 30px 原生提示。

```xml
<!-- ✅ 正确：一个 prompt-config 承载整条提示带，作为根 view 的直接子元素 -->
<prompt-config persistent="true">
  <item icon="res://prompt/slide" text="滑动 · 浏览" />
  <item icon="res://prompt/double-click" text="双击 · 后退" />
</prompt-config>
```

```xml
<!-- ❌ 错误：用 view + image + label 手搓提示栏。
     会与 Native prompt 争抢同一区域、图标资源不存在静默不显示、
     丢掉内置淡出/轮播行为。任何形式的手搓底部提示栏都禁止。 -->
<view width="100%" flex-flow="row" flex-align="center" padding-bottom="10" column-gap="10">
  <image src="res://icon_swipe.png" width="48" height="32" />
  <label text="滑动 · 浏览" color="#00FF00" opa="194" font-size="18" />
</view>
```

> 前景装饰保持在 y=250 以上。原生提示负责显示操作文案，不能用页面节点复制一份。
