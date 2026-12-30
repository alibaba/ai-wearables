# 模式 4.5：三栏布局（左中右都有元素时必须使用）

**⚠️ 这是 waft DSL 中最可靠的左中右定位方式。** 当某一行的左、中、右都有独立元素时，必须使用此模式。完整的列表页用法见模式 10（列表页三栏基线模板）。

**核心原理**：左(L) + 中(M) + 右(R) = 620（内容宽度），加左右各10px安全边距等于640px屏幕宽度，自动实现精确定位。

```xml
<!-- 三栏布局：左(150) | 中(320) | 右(150) = 620 -->
<view width="100%" flex-flow="row" flex-align="center" column-gap="0" padding-left="10" padding-right="10">
  <!-- 左侧区域：内容右对齐，靠近中间 -->
  <view width="150" flex-flow="row" flex-align="end">
    <view flex-flow="row" flex-cross="center" column-gap="8" margin-right="10">
      <!-- 左侧内容 -->
    </view>
  </view>
  <!-- 中间区域：固定宽度，自动居中 -->
  <view width="320" flex-flow="column" flex-cross="center">
    <!-- 中间内容 -->
  </view>
  <!-- 右侧区域：内容左对齐，靠近中间 -->
  <view width="150" flex-flow="row" flex-align="start">
    <view flex-flow="row" flex-cross="center" column-gap="4" margin-left="10">
      <!-- 右侧内容 -->
    </view>
  </view>
</view>
```

**宽度计算方法**：
1. 读取中间区域宽度 M（640×290 单位）；没有明确给出时按 620px 内容宽与左右内容需求分配
2. 左右区域宽度 L = R = (620 - M) / 2
3. 如果左右不对称，按实际测量分配
