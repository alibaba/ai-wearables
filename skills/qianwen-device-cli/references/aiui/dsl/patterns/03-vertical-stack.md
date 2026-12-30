# 模式 3：纵向信息堆叠（多行文本）

```xml
<view flex-flow="column" flex-cross="start" row-gap="4">
  <label text="{{title}}" color="#00FF00" font-size="22" font-weight="bold" />
  <label text="{{description}}" color="#00FF00" font-size="20" opa="224"
    width="400" long-mode="wrap" />
  <label text="{{time}}" color="#00FF00" font-size="16" opa="194" />
</view>
```
