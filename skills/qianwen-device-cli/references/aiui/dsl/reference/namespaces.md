# 数据绑定 · 命名空间引用

### 7.3 命名空间引用

Waft-DSL 支持多个命名空间前缀，用于在 `{{}}` 模板表达式中引用不同来源的数据：

| 语法 | 查找范围 | 示例 |
|------|---------|------|
| `{{key}}` | 主 ctx（dataSource JSON、`a:for` 循环变量） | `{{title}}`、`{{user.name}}` |
| `{{d:key}}` | `<data>` 标签声明的局部变量命名空间（前缀 `d:`，与主 ctx 隔离） | `{{d:selectedIndex}}`、`{{d:flag}}` |
| `{{tick:key}}` | tick 命名空间（倒计时变量，独立 ctx） | `{{tick:countdown}}` |
| `{{ctx:key}}` | 页面运行时上下文（只读，来自 framework 层） | `{{ctx:appId}}`、`{{ctx:pageName}}` |
| `{{task:extensions}}` | 当前页面所属 app task 进入时下发的 extensions 原文（只读，整串不解析） | `{{task:extensions}}` |
| `{{f:func(...)}}` | 内置函数调用 | `{{f:formatDate('now', 'HH:mm')}}` |
| `{{json:name}}` | JSON 模板命名空间（解析 `<json>` 模板，支持 `.key`/`[n]` 路径访问子字段） | `{{json:stats_1}}`、`{{json:order.items[0].name}}` |
| `{{focus.componentId}}` | 焦点上下文（只读，由焦点管理器自动维护）。**用点号访问，`focus:` 不是命名空间前缀**——写成 `{{focus:componentId}}` 会解析成空字符串 | `{{focus.componentId}}` |
| `{{e:key}}` | 事件入参命名空间（`camera-event` / `screen-event` / 自定义 `event`）。**fire 瞬态**：仅在本次 URI 解析期间可见，fire 完成后即卸载，不参与页面数据绑定 | `{{e:path}}`、`{{e:errorCode}}`、`{{e:isMain}}` |

> **注意**：所有命名空间前缀区分大小写，`{{Tick:countdown}}` 或 `{{CTX:appId}}` 不会匹配对应命名空间。

> `{{e:key}}` 的可用键由所属事件标签决定，不是全局表：`camera-event` 的入参见 3.12 相机事件，`screen-event` 为 `{{e:isMain}}` / `{{e:conflict}}`，自定义 `event` 的入参即 `event://` 载荷的 query 参数、另有保留键 `{{e:uri}}` 恒为完整事件 URI（覆盖同名 query 参数，见 3.14 自定义事件）。

#### tick: — 倒计时变量

`tick:` 命名空间用于引用倒计时变量（见 3.6 倒计时），与主数据上下文完全隔离：

```xml
<tick var="countdown" duration="30" />
<label text="倒计时: {{tick:countdown}} 秒" />
```

#### ctx: — 页面运行时上下文

`ctx:` 命名空间用于访问当前页面的**运行时上下文信息**（只读）。这些值由框架在页面加载时自动填充，不可通过 `<data>` 标签覆盖。

**固定字段**：

| 字段名 | 类型 | 说明 | 示例值 |
|--------|------|------|--------|
| `ctx:appId` | STRING | 应用标识 | `"tutorial"` |
| `ctx:pageName` | STRING | 页面名称 | `"dsl_page"` |
| `ctx:pageUuid` | STRING | 页面唯一实例 ID | `"abc-123-def"` |
| `ctx:uri` | STRING | 页面完整 URI | `"waft://lite/dsl/tutorial"` |
| `ctx:traceId` | STRING | 追踪 ID | `"abc123"` |

**错误处理**：

| 场景 | 行为 |
|------|------|
| `{{ctx:unknown}}`（未知字段名） | 替换为空字符串 |
| `{{ctx:appId}}`（页面上下文未设置） | 替换为空字符串 |

**`ctx:` 命名空间仅支持固定字段**，不支持动态扩展。这确保了 `{{ctx:xxx}}` 的行为完全可预期——开发者可以明确知道每个变量的含义。

**使用示例**：

```xml
<!-- 在生命周期事件中使用 -->
<lifecycle-event
    on-hide="waft://app/exit-page?appid={{ctx:appId}}&amp;page=list"
    on-focus="svc://pageInfo?pageUuid={{ctx:pageUuid}}&amp;index=1" />

<!-- 在文本中展示 -->
<label text="App: {{ctx:appId}}, Page: {{ctx:pageName}}" />

<!-- 与其他命名空间混用 -->
<label text="{{ctx:appId}} | {{tick:remaining}}s | {{f:timestamp()}}" />

<!-- 在 for 循环中使用（自动沿 parent 链查找） -->
<view a:for="{{items}}">
    <label text="{{ctx:appId}} - {{item.name}}" />
</view>
```

**与主数据上下文的区别**：

```xml
<!-- dataSource: {"appId": "from-datasource"} -->
<label text="ctx:appId = {{ctx:appId}}" />   <!-- 来自页面运行时上下文 -->
<label text="data appId = {{appId}}" />       <!-- 来自 dataSource JSON -->
```

`ctx:` 前缀确保不会与 dataSource 中的同名变量冲突。

#### task: — app task 进入参数

`task:` 命名空间只有一个键 **`{{task:extensions}}`**，返回**当前页面所属 app task 进入时（TaskEnter）下发的 extensions 原文**（只读字符串）。用途是把云端唤起任务时携带的参数**原样回传**给后端，页面无需理解其内容。

> extensions 在端上**不做解析**，整串返回。DSL 表达式没有字符串截取能力（`f:` 只有 `timestamp` / `formatDate` / `formatTick` / `joinArray`），因此**取不到其中单个字段**。需要单字段时，应由 native 侧解析后写入 `d:` 变量（见 `dsl_register_data_provider`）。

**task 名称的确定**：

| 来源 | 说明 |
|------|------|
| `<page-meta app-task-name="...">` | 优先使用；支持 `{{}}` 表达式 |
| `{{ctx:appId}}` | 未声明 `app-task-name` 时的回退值（即 DSL 约定 `app-task-name="{{ctx:appId}}"`） |

**数据链路**：调度器的 TaskEnter 通知早于任务准入，因此任务首个页面渲染时数据已就位——不需要重试，也不存在取到空值的竞态。

**生命周期**：task 结束或全部 task 停止时清除，此后 `{{task:extensions}}` 解析为空字符串。

**错误处理**：

| 场景 | 行为 |
|------|------|
| task 未进入 / extensions 为空 | 替换为空字符串 |
| 写成其他键（如 `{{task:taskLinkId}}`） | 替换为空字符串——只认 `task:extensions` |
| 首次渲染期间（`<page-meta>` 由渲染遍历解析，而 recycle-view 会在遍历中触发 `on-index-changed`） | `app-task-name` 写成字面量时已提前生效；写成 `{{}}` 表达式时该轮回退用 `appId`，之后的绑定刷新才用解析结果 |

**URI 编码**：URI 模板中 `{{}}` **求值出来的那段值**会自动做 URL 编码、接收侧再解码回来，因此含 `"`、`{`、`&` 的 JSON 原文可以直接拼进 query，无需手工转义。`data://` / `dataSource://` 走的是同一套编解码，**不是例外**。模板里手写的字面文本不参与编码，所以分隔符仍要自己写成 `&amp;`，也不要把裸 `&` / `=` 直接写进某个参数值。

**使用示例**：

```xml
<page-meta app-task-name="{{ctx:appId}}" />

<!-- 原样回传给后端，取值自动 URL 编码；也可与其他命名空间混用 -->
<key-event on-key-enter="svc://eventIssued?pageUuid={{ctx:pageUuid}}&amp;ext={{task:extensions}}" />
```
