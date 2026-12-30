# 能力矩阵

本文是按当前 Waft-DSL 运行时行为整理的**紧凑能力索引**。它用于快速确认“是否支持、如何使用、去哪里查细节”，不替代 完整参考 的完整语义说明。

## 1. 可视标签

| 标签 | 主要能力 | 组件专用属性摘要 |
| --- | --- | --- |
| `view` | 通用容器 | 通用布局/样式/动画/焦点属性 |
| `label` | 单段文本 | `text`、`font-size`、`font-weight`、`long-mode`、`max-width`、`scroll-repeat-count`、`text-decoration`、`text-align` |
| `image` | 本地/远程图片 | `src`、`placeholder`、`image-fit` |
| `line` | 实线/虚线分隔 | `line-width`、`line-color`、`line-opa`、`line-rounded`、`line-dash-width`、`line-dash-gap` |
| `scroll-view` | 可滚动容器 | `scroll-step`（默认 40）、`focus_index`、`id`；其余通用属性 |
| `carousel` | 自动轮播直接子对象 | `mode`、`animation-duration`、`animation-interval`；数据模式使用 `adapter-data` + `item-template`；最多 64 个可视子项，单页最多 4 个 carousel 实例 |
| `titlebar` | 标准标题栏 | `title`、`subtitle`、`subtitle-color`、`logo`、`show-divider`、`width` |
| `recycle-view` | 数据列表、复用、选中与滚动 | `adapter-data`、`adapter-flatten`、`adapter-key`、`item-height`、`item-height-field`、`item-height-mode`、`initial-index(-if)`、`scroll-position`、`scroll-step`、`selectable-types`、`type-field`、`infinite-loop`、`show-scrollbar`、`content-top-inset`、`reset-index-on-focused`、`focus_index`、`id`、`display-z`、高亮相关属性等 |
| `spangroup` | 同行富文本 | 容器：`width`、`max-width`、`max-lines`、`overflow`；`span`：`text`、`color`、`opa`、`font-size`、`font-weight` |
| `frame-set` | FSET 帧动画 | `src`、帧数/时长、循环、自动播放、缓存、异步加载、独占内存、延迟启动、手动帧、`action`、完成回调等 |
| `gif` | GIF 播放 | `src`、`placeholder`、`auto-play`、`repeat-count`、`image-fit`、完成回调 |
| `markdown-view` | Markdown 与流式追加 | `content`、`msg-id`、`has-next`、`content-anchor`、`scroll-step`（默认 30）、`enable-bold`、`focus_index`、`id`、自动滚动配置/动作 |

### 父组件内部标签

| 标签 | 只能出现于 |
| --- | --- |
| `item-template` | `recycle-view` |
| `header-template` | `recycle-view` |
| `event`（含 `on-index-changed`） | `recycle-view` |
| `span` | `spangroup` |
| `item`、`left`、`right` | `prompt-config` |

## 2. 非可视标签

| 标签 | 核心属性/用途 |
| --- | --- |
| `data` | 属性名即局部变量名，读取为 `{{d:key}}` |
| `json` | 属性名即模板名，读取为 `{{json:name}}` |
| `page-meta` | `theme`、`exit-on-hide`、`exit-on-app-background`、`auto-exit-ms`、`on-auto-exit`、`screen-awake`、`forbidden`、`confirm-back-text`、`keep-talk-on-exit`、`reset-exit-ms`、`chat-bar-loading`、`app-task-name`、`auto-exit-app-task`、`keep-on-task-exit`、`render-coalesce-ms` |
| `tick` | `var`、`duration`、`refresh` |
| `prompt-config` | `type`、`icon`、`text`、`persistent`、`fade-time`、`hidden-time`、`align`、`top`、`left`、`hide-divider`、`display-z` |
| `lifecycle-event` | `on-load`、`on-show`、`on-focus`、`on-blur`、`on-hide`、`on-unload`、`on-new-intent`、`on-screen-on`、`on-screen-off` |
| `key-event` | `on-key-enter/back/prev/next/home` |
| `voice-event` | `on-voice-back`、`on-voice-exit` |
| `wear-event` | `on-wear`、`on-wear-off`、`on-wear-off-long`、`on-in-box` |
| `connection-event` | `on-net-connected/disconnected`、`on-gma-connected/disconnected` |
| `screen-event` | `on-screen-change` |
| `camera-event` | `on-cap-on`、`on-cap-off`、`on-capture-start`、`on-capture-done`、`on-record-start`、`on-record-stop`、`on-thumbnail`、`on-error` |
| `event` | `match` 订阅 `event://` 前缀，`action` 为触发 URI |

## 3. 通用属性

| 类别 | 属性 |
|---|---|
| 尺寸 | `width`、`height`、`min-width`、`max-width`；支持纯数字、百分比、`fit-content`，`width` 另支持 `stretch` |
| 背景 | `bg-color`、`bg-opa`、`bg-grad`、`bg-grad-dir` |
| 边框 | `border-width`、`border-color`、`border-opa`、`radius`、`corner-radius` |
| Flex | `flex-flow`、`flex-align`、`flex-cross`、`flex-grow`、`column-gap`、`row-gap` |
| 间距 | `padding`、`padding-top/right/bottom/left`、`margin-top/right/bottom/left` |
| 位置/层叠 | `left`、`top`、`right`、`bottom`、`align`、`floating`、`display-z` |
| 外观 | `color`、`opa`、`rotate` |
| 属性动画 | `animate-translate-x/y`、`animate-rotate`、`animate-scale-x/y`、`animate-alpha` |
| 焦点/按键 | `focus_index`、`id`；按键 URI **只能**写在 `<key-event>` 标签上（`on-key-enter/back/prev/next/home`），写在其他组件上会被静默忽略 |

关键取值：

- `flex-flow`：`row`、`column`、`row-wrap`、`column-wrap`、`row-reverse`、`column-reverse`。
- `flex-align` / `flex-cross`：`start`、`center`、`end`、`space-between`、`space-around`、`space-evenly`。
- `align`：`top-left`、`top-mid`、`top-right`、`left-mid`、`center`、`right-mid`、`bottom-left`、`bottom-mid`、`bottom-right`。
- `display-z`：`none`、`near1`、`near2`、`near3`、`near4`、`far1`、`far2`、`far3`、`far4`，或 `-4..4` 数值（超出会钳制）。
- `corner-radius`：一个值应用四角；也可按 `TL TR BR BL` 提供 2–4 个空格或逗号分隔整数，缺失角为 0。**只对 `view`（及未知标签）与 `spangroup` 生效**，写在专用组件上会被静默忽略——那些组件请用 `radius`。它画的是边框，没写 `border-width` 时按 1px 描边。
- `opa`、`bg-opa`、`border-opa`、`line-opa`：`0..255`。

## 4. 指令与表达式

| 能力 | 语法 |
|---|---|
| 条件链 | `a:if`、`a:elif`、`a:else`（布尔标志属性，规范写法不带 `=""`） |
| 循环 | `a:for`、`a:for-item`、`a:for-index` |
| 语义标注 | `a:semantic` |
| 比较 | `==`、`!=`、`>`、`>=`、`<`、`<=` |
| 逻辑 | `!`、`&&`、`||` |
| 算术插值 | `+`、`-`、`*`、`/` |
| 三元插值 | `condition ? value1 : value2` |
| 内置函数 | `f:timestamp`、`f:formatDate`、`f:formatTick`、`f:joinArray` |

完整表达式限制、字符串字面量、数组/对象访问和条件链规则见完整参考 §6–§8。

## 5. 路由分支

| 前缀 | DSL 层行为 |
| --- | --- |
| `emit://event/` | 转换为 `event://` 并异步发布 |
| `toast://` | 本地 Toast |
| `data://` | 修改 `d:` 局部状态 |
| `dataSource://` | 修改主 dataSource；支持 update/toggle |
| `waft://` | 延时分发（异步） |
| `svc://ui-action` | 调页面层 UI 动作回调 |
| `svc://pageInfo` / `svc://eventIssued` / `svc://skillAttempt` | 异步（严格 FIFO）业务反馈：页面信息上报与清空、业务事件透传、ASR 文本转 skill |

上表就是页面可用的全部前缀，`svc://` 的 host 也只有那四条。

## 6. 容量与组件限制

| 限制 | 当前值/行为 |
| --- | --- |
| 节点普通属性 | 最多 32 |
| 节点直接子节点 | 最多 64 |
| 页面 binding | 最多 128 |
| 绑定路径最大嵌套深度 | 6 |
| `<json>` 模板 | 最多 16 |
| `<tick>` | 最多 4 |
| 单事件类型 listener | 最多 32 |
| 自定义事件 match | 最多 32 |
| Carousel 可视子项 | 最多 64；单页实例最多 4 |
| Prompt 条件配置 | 最多 4 |
| RecycleView 模板类型 | 最多 16 |
| RecycleView 渲染项 | 最多 64 |
| RecycleView 数据项 | 最多 512 |
| 远端图（`http(s)://`）解码后像素字节 | WASM 模拟器上限 742400 B（一屏 ARGB8888，640×290×4）。折算：PNG/GIF 最大 640×290，JPEG 最大约 640×386。超限在模拟器中不显示、保留 `placeholder` 并告警 |
| 远端图（`http(s)://`）文件字节 | WASM 模拟器上限 1 MiB。超限同上。需在服务端/CDN 侧缩到显示尺寸，`image-fit="stretch"` 无法绕过 |

> 以上两条是 **WASM 模拟器的编写期检查**，只约束远端图，本地 `res://` 资源不受限。真机
> 不执行该判定（行为不变）：真机上超预算的图通常显示异常或极慢，所以**模拟器的拒绝就是"这张图
> 上不了真机"的信号**——看到告警应回服务端缩图，而不是去调 DSL。

## 7. 重要兼容性说明

- 未知标签退化为普通 `view` 风格容器；未知属性通常被忽略。不要借此依赖未公开语法。
- `carousel` 接管子项布局，不支持其自身的 flex 流属性；通用尺寸、背景、padding 等仍可用。
- `page-meta` 多数配置只在首次渲染读取；不要把动态 binding 当作持续更新配置。
- `prompt-config` 不创建对象且只允许根级直接子元素。
- 相机、系统事件和业务 service 具有平台依赖，必须在目标平台验证。
