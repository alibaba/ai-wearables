# 列表页（recycle-view）

本文用于外部 CLI 的列表页设计与修改，先遵守 [外部执行边界](../../aiui.md#外部-cli-执行与能力边界)及 [AIUI 创作确认门禁](../../aiui.md#aiui-创作确认门禁)。三栏尺寸是当前 S1 产品模式，不是所有 DSL 列表的语言限制；修改旧模板只约束本次目标及必要依赖。

## 先选行为配方

已确认推进方式与下游数据来源时，复用相关事实，仅设计当前列表的初始化、切换、确认和必要恢复；目标页未创建时仅暂停依赖该目标的接线，不重新问用户端侧还是云端，也不阻断其他独立内容。当前确认值只保存在本页时如实标记，不能把它写成已被下游消费；当前助手汇总跨页共性缺口，一次确认缺失业务事实，本页只补新增差异。

按实际业务用途和已核实能力选一种，不要求调用方先给实现合同。有多个候选不等于要求全部同时可见；选定适用配方后只替换本页文案、字段和合法尺寸，不再完整比较静态/滚动/索引/对象多套方案。明确需求不适配或真实检查失败时才调整受影响决策。

| 语义 | 实施配方 | 必要检查 |
|---|---|---|
| 只展示若干信息 | 用合法 view/label 分组；确需滚动才用 recycle-view，不新增确认动作 | 文案与数据来源齐备，信息可读 |
| 滚动当前项并确认 | recycle-view 维护居中项；event 更新一份当前业务值，根 key-event 确认时消费该值；导航交 page-nav | 首帧、切换、确认负载同源；动作与提示一致 |
| 明确要求所有候选同时可见 | 按合法字号、行高和可用高度计算一次；能容纳则静态排布，不能容纳则报告冲突 | 不把静态多行当作已具有逐项焦点/确认能力，不暗改为滚动后声称全量可见 |
| 列表与独立确认按钮等多组件 | 先核实静态焦点链及按焦点分派动作的真实能力；只有布局要求时静态展示 | 不能用同一确认事件假装实现“行点击”和“按钮确认”两种语义；未证实分派时返回能力缺口 |

普通信息/结果页以 view/label 展示真实输入，只配置已授权且有真实能力的操作；确认页先区分“展示确认信息”与“用户能切换候选并执行确认”。后者必须有候选切换和确认动作的真实链路，不能让 on-key-enter 总写回第一项、绘制几个按钮或重复高亮样式就声称完成。纯视觉配方不赋予动作分派能力。

组件焦点是接收按键的组件，`item.isCenter` 是引擎维护的居中视觉状态，业务当前值是待确认项，确认输出是提交给下游的值；四者不自动等价。不把 isCenter 写入 mock，不因为画了焦点框就宣称已接通选择。

选择/确认字段在本页更新不代表已提交给下游；返回中分别说明本页状态与有真实依据的对外动作。不把 `selectedName={{selectedName}}` 等自赋值当作新增确认能力，也不把本地 confirmed 值描述为 Skill 收到的结果。

### 滚动确认状态闭环

1. 从业务需求、有效前置与真实字段取得数组、当前项的业务标识/文案和授权确认结果；当前助手核实本页输入/输出及实现方式，汇总跨页差异并复用已确认结论。缺字段来源或业务选择时说明具体缺口，不发明字段。显示键与下游键可以不同，但映射首次接线前须明确。
2. 首帧预置与实际初始项一致的当前值，直接确认消费该值，切换由 recycle-view 的直接子 event 更新同一作用域。默认复用已在用的主数据，用 dataSource://update；仅有明确实现需要才用根 data 属性种子与 data://update，显示和确认均读 d:。不同时维护多份无同步规则的索引/对象/文案。
3. 最小主数据链示例（仅字段已授权且数组含对应字段时）：dataSourceMock 提供 listData、selectedId、selectedTitle 的首帧值；切换同步如下；确认负载读取 selectedId/selectedTitle，按 [跳页外部流程](page-nav.md)核实绑定及接收方支持。此例只更新本页状态，不提供导航 URI，不代表确认已回传或初始索引可任意设定。

```xml
<event on-index-changed="dataSource://update?selectedId={{item.id}}&amp;selectedTitle={{item.title}}" />
```

4. 只有业务确需索引时才保存 index，先查真实索引基数和初始项规则；不能凭样例 0/1 推断。动态数量来自真实数组或已声明数据，不自造 totalCount 标签。当前值尚不能可靠初始化或同步时，标明确认链未闭合，不让空值作为有效确认输出。
5. 有返回保留需求时明确“返回携带值 → 当前业务值初始化 → 可见当前项 → 再次确认”的恢复链。把 originName 主数据带回并不能覆盖 `<data originName="首项"/>` 的 d: 局部种子，也不能证明 recycle-view 恢复到对应行；只恢复文本而仍确认首项不算完成。仅使用已证实的初始化/定位能力；资料与工具无法核实则报告具体缺口，不发明初始索引属性、不把返回保留静默改成重置。返回未涉及时不追加恢复设计。
6. 只对实际候选检查首帧直接确认、切换后确认、涉及的返回恢复及下游键名，相关规则和检查结果未变则复用，不在提交前重新逐行推演布局。声明与绑定静态通过不证明初始居中、物理键或实际恢复成功；设备效果仍需单独验证。

## 滚动列表通用结构

滚动列表使用一个 `<recycle-view>` + `<item-template>`；dataSourceMock 中提供真实字段结构的数组（样例值仍是 mock），`{{item.xxx}}` 绑定数组元素字段。`recycle-view` 自身不能写 `flex-flow` / `flex-align` / `flex-cross` / gap，否则内部行被排到滚动 spacer 后并整块空白；`flex-grow` 可以由父容器消费。行布局写在 item-template 内层 view。下面 80 是普通列表结构示例，不覆盖三栏特例的 70，也不规定所有普通页的行高。

```xml
<recycle-view adapter-data="{{listData}}" adapter-item="item" adapter-index="index"
  type-field="type" item-height="80" width="100%" height="100%"
  center-highlight="true" show-scrollbar="false">
  <item-template a:type="typeA" item-height="80">
    <view width="100%" height="80" flex-flow="row" padding-left="16" column-gap="12">
      <label text="{{item.title}}" color="#00FF00" font-size="20" height="24" />
    </view>
  </item-template>
</recycle-view>
```

## 三栏列表页基线模板（强制）

页面是“左侧信息 | 中间列表 | 右侧信息”时，先逐字落下八个指纹再做最小微调：

| # | 属性 | 值 |
|---|---|---|
| 1 | 列表容器 `height` | `210` |
| 2 | `item-height` | `70` |
| 3 | 选中项 `padding-left` | `12` |
| 4 | 非选中项 `padding-left` | `32` |
| 5 | 内层列 `row-gap` | `0` |
| 6 | 第二行 `padding-top` | `2` |
| 7 | 选中框 | `floating="true" align="center" border-color="#00FF00" border-opa="82" border-width="1" radius="4"` |
| 8 | 三栏宽度 | `150 + 320 + 150 = 620`（左右各留 10） |

三栏外层 row 加 `padding-left="10"` / `padding-right="10"`（安全边距）；左右栏各 `width="150"`，左栏主轴 end、右栏 start。**中栏必须是独立的 `<view width="320" height="210">` 包装层**，`<recycle-view>` 与浮动选中框是这个中栏 view 的两个直接兄弟子元素；不能把 `width="320" height="210"` 直接写到 recycle-view 上来省掉包装层，也不能把浮动选中框放进 item-template。item-template 用连续 `a:if="{{item.isCenter}}"` / `a:else` 两套样式；`a:else` 不带值。210 = 70×3，恰好三行居中，不要改成 82 或 225。recycle-view 使用 `center-highlight="true"`、`highlight-border-width="0"`、`highlight-text-opa="255"`、`normal-text-opa="255"`、`infinite-loop="true"`；文字 `long-mode="dot" width="100%"`。

文字色不靠色值区分：`color` 一律 `#00FF00`，层级只用 `opa`——选中主文字 `255`、选中辅助 `224`、非选中项 `194`。

`item.isCenter` 由引擎维护，不进 data。侧栏字段必须预置首值，并由 `<recycle-view>` 的直接子标签同步；写成属性会静默失效：

```xml
<recycle-view adapter-data="{{listData}}" adapter-item="item" item-height="70" center-highlight="true">
  <event on-index-changed="dataSource://update?selectedDateLabel={{item.dateLabel}}&amp;selectedWeekday={{item.weekday}}" />
  <item-template item-height="70">…</item-template>
</recycle-view>
```

数组元素必须有 event 使用的字段，侧栏绑定必须在 data。不要使用未实现的 `center-data-key`。

底部有两条操作提示时必须写 `<prompt-config persistent="true"><item icon="…" text="…"/><item …/></prompt-config>`；子标签名是 `item`，不是 `prompt-item`。页面按键写在根 view 的直接子标签 `<key-event .../>` 上，不能把 `on-key-*` 属性挂到 view。列表页是可操作页面，提示默认写出可用操作。

禁止：item 自带选中 border；用 row-gap 代替第二行 padding-top；选中/非选中相同缩进；把 on-index-changed 写成属性；三栏基线同时使用 header-template——强制 infinite-loop 时 header 会被忽略。用户同时要求列表头时留 NEEDS-INPUT 说明二选一。
