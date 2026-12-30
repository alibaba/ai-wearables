# 列表页三栏基线模板（模式 10：列表页三栏布局（左侧信息 | 中间列表 | 右侧信息））

左右两侧要显示与当前选中行关联的信息时，用三栏布局。先把侧栏数据预置成首个选中项的值，再通过列表回调同时更新两侧。选中框放在专门的中栏包装层里、不放进 item。本模式选择无限循环，所以标题放到列表外，不要给它加列表头。示例使用 150 + 320 + 150 = 620 内容宽、左右各 10px 边距、三行各 70px。下面展示的值都来自 data；这些是布局选择，不是新的 DSL 属性或运行时限制。

```xml
<view width="100%" height="100%" flex-flow="column" row-gap="0" padding-top="40">
  <page-meta app-task-name="{{ctx:appId}}" />
  <view width="100%" height="210" flex-flow="row" column-gap="0" flex-cross="center" padding-left="10" padding-right="10">
    <view width="150" height="210" flex-flow="column" flex-align="end" flex-cross="end" row-gap="0" padding-right="16">
      <label text="{{selectedPrimary}}" color="#00FF00" font-size="24" font-weight="bold" height="30" />
      <label text="{{selectedSecondary}}" color="#00FF00" font-size="16" height="20" padding-top="2" opa="224" />
    </view>
    <view width="320" height="210" flex-flow="column">
      <recycle-view adapter-data="{{listData}}" adapter-item="item" adapter-index="index" type-field="type" item-height="70" width="100%" height="100%" center-highlight="true" show-scrollbar="false" highlight-border-width="0" highlight-text-opa="255" normal-text-opa="255" infinite-loop="true">
        <event on-index-changed="dataSource://update?selectedPrimary={{item.selectedPrimary}}&amp;selectedSecondary={{item.selectedSecondary}}" />
        <item-template a:type="default" item-height="70">
          <view a:if="{{item.isCenter}}" width="100%" height="70" flex-flow="column" flex-align="center" row-gap="0" padding-left="12" padding-right="12">
            <label text="{{item.primary}}" color="#00FF00" font-size="20" font-weight="bold" height="24" width="100%" long-mode="dot" />
            <label text="{{item.secondary}}" color="#00FF00" font-size="16" height="20" padding-top="2" width="100%" long-mode="dot" opa="224" />
          </view>
          <view a:else width="100%" height="70" flex-flow="column" flex-align="center" row-gap="0" padding-left="32" padding-right="12">
            <label text="{{item.primary}}" color="#00FF00" font-size="20" height="24" width="100%" long-mode="dot" opa="194" />
            <label text="{{item.secondary}}" color="#00FF00" font-size="16" height="20" padding-top="2" width="100%" long-mode="dot" opa="194" />
          </view>
        </item-template>
      </recycle-view>
      <view width="312" height="70" floating="true" align="center" border-color="#00FF00" border-opa="82" border-width="1" radius="4" />
    </view>
    <view width="150" height="210" flex-flow="column" flex-align="start" flex-cross="start" padding-left="16">
      <label text="{{totalLabel}}" color="#00FF00" font-size="20" font-weight="bold" height="24" />
    </view>
  </view>
  <key-event on-key-back="waft://app/exit-page?appid={{ctx:appId}}" />
  <prompt-config persistent="true">
    <item icon="res://prompt/slide" text="{{browseHint}}" />
    <item icon="res://prompt/double-click" text="{{backHint}}" />
  </prompt-config>
</view>
```
