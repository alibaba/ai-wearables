# 模式 6：滚动列表（recycle-view + item-template）

```xml
<recycle-view
  adapter-data="{{listData}}" adapter-item="item" adapter-index="index"
  type-field="type" item-height="70" width="100%" height="210"
  center-highlight="true" show-scrollbar="false">

  <!-- 类型 A 模板 -->
  <item-template a:type="typeA" item-height="70">
    <view width="100%" height="70" flex-flow="row" padding-left="16" column-gap="12">
      <label text="{{item.title}}" color="#00FF00" font-size="20" />
    </view>
  </item-template>

  <!-- 类型 B 模板 -->
  <item-template a:type="typeB" item-height="70">
    <view width="100%" height="70" flex-flow="row" flex-align="center">
      <label text="无数据" color="#00FF00" font-size="18" opa="194" />
    </view>
  </item-template>

</recycle-view>
```
