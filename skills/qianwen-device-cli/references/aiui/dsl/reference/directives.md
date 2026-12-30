# 指令系统：条件渲染 a:if、循环渲染 a:for、数据定义 data

### 6.1 条件渲染

```xml
<view xmlns:a="waft://dsl">
    <label a:if="{{showTitle}}" text="标题"/>
    <label a:elif="{{showSubtitle}}" text="副标题"/>
    <label a:else text="默认文本"/>
</view>
```

> `a:else` 是**布尔标志属性**（无需赋值），直接写 `a:else` 即可；解析器即使收到 `a:else=""` 也会丢弃其值，规范写法为不带 `=""`。

支持的比较运算符（共 6 个）：`>=`, `<=`, `==`, `!=`, `>`, `<`。另支持取反运算符 `!`（前缀，如 `{{!flag}}`）。

支持的逻辑运算符：`&&`（与）、`||`（或），可组合多个条件：

```xml
<!-- 单条件 -->
<view a:if="{{count > 0}}">
    <label text="有数据"/>
</view>

<!-- 逻辑与：两个条件都为 true 时渲染 -->
<label a:if="{{item.isBold && item.isHighlight}}" text="{{item.content}}" font-weight="bold" opa="255"/>

<!-- 逻辑或：任一条件为 true 时渲染 -->
<view a:if="{{isVip || isAdmin}}">
    <label text="特权用户"/>
</view>

<!-- 组合使用（优先级：|| 先拆分，&& 后拆分，即 && 优先级高于 ||） -->
<label a:if="{{a && b || c}}" text="等价于 (a && b) || c"/>
```

> **注意**：逻辑运算符通过递归拆分求值，`||` 优先级低于 `&&`。表达式 `a && b || c` 等价于 `(a && b) || c`。

### 6.2 循环渲染

```xml
<view a:for="{{listData}}" a:for-item="item" a:for-index="index">
    <label text="{{index}}. {{item.name}}"/>
</view>
```

| 指令 | 说明 | 默认值 |
|------|------|--------|
| `a:for` | 要遍历的数组（绑定表达式） | — |
| `a:for-item` | 循环变量名 | `item` |
| `a:for-index` | 索引变量名 | `index` |

### 6.3 数据定义

`<data>` 标签用于在 DSL 中定义初始上下文变量，支持自动类型推断（int、bool、string）：

```xml
<data selectedIndex="0" showHeader="true" userName="Guest"/>
```
