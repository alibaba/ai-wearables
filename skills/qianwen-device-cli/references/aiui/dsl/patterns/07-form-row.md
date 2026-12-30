# 模式 7：表单行（label + value 横向排列）

适合展示设置摘要、设备状态或确认页中的「字段名 + 当前值」，例如「温度  24℃」。固定左列宽度，可让多个同结构的行对齐；根据最长标签调整宽度，避免中英文混排时截断。

```xml
<view width="100%" flex-flow="row" flex-align="start" column-gap="12" padding="12">
  <label text="标签" color="#00FF00" font-size="18" width="80" />
  <label text="{{value}}" color="#00FF00" font-size="18" opa="224" />
</view>
```

`value` 来自当前页的预览数据，例如 `{"value":"24℃"}`。用最长的实际值验证右侧是否放得下；需要展示长文案时，改用上下堆叠而不是把两列挤在同一行。这里的「表单行」仅展示数据，不自带输入、提交或按键交互。
