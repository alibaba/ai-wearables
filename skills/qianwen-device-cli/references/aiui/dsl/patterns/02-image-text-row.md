# 模式 2：横向图文混排（image + label）

```xml
<view flex-flow="row" flex-cross="center" column-gap="12">
  <image src="{{icon}}" width="40" height="40" />
  <view flex-flow="column" flex-cross="start" row-gap="2">
    <label text="{{title}}" color="#00FF00" font-size="20" font-weight="bold" />
    <label text="{{subtitle}}" color="#00FF00" font-size="16" opa="224" />
  </view>
</view>
```
