# 模式 4：居中容器

**⚠️ 注意**：根容器的 `flex-cross="center"` 可能不生效。正确的居中方式是用 `<view width="100%" flex-flow="column" flex-cross="center">` 包裹需要居中的内容。

```xml
<!-- 正确的居中方式 -->
<view width="100%" flex-flow="column" flex-cross="center">
  <view flex-flow="row" flex-align="center">
    <!-- 居中内容 -->
  </view>
</view>
```
