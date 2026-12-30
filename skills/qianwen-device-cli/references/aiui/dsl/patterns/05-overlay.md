# 模式 5：层叠布局（背景图 + 前景内容）

```xml
<view width="300" height="100">
  <!-- 底层：背景图 -->
  <image src="{{backgroundImage}}" align="center" />
  <!-- 上层：前景文字 -->
  <label text="{{text}}" floating="true" align="center"
    color="#00FF00" font-size="24" font-weight="bold" />
</view>
```
