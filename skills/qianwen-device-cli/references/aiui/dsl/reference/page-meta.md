# 页面配置 · 页面配置

### 3.5 页面配置

#### `page-meta` — 页面元信息

`<page-meta>` 用于声明页面级配置，控制主题、退出策略、亮屏模式等行为。
与 `<data>` 类似，`<page-meta>` **不创建任何可视对象**，仅在渲染阶段提取配置信息并应用到页面生命周期。

**命名规则**：所有属性名使用 **kebab-case**（小写 + 连字符），布尔值为 `"true"` / `"false"`，时间值统一用毫秒（ms）。

| 属性名 | 类型 | 可选值 | 默认值 | 说明 |
|--------|------|--------|--------|------|
| `theme` | 枚举（可多选，`\|` 分隔） | 见下方 theme 枚举表 | `status-bar-island` | 页面主题标志，取值与多选规则见下方枚举表 |
| `exit-on-hide` | boolean | `true` · `false` | `false` | 页面被遮挡（`on-hide`）时是否自动退出 |
| `exit-on-app-background` | boolean | `true` · `false` | `false` | 当前 app 的所有页面都退到后台时，自动退出该页面 |
| `auto-exit-ms` | integer (ms) | 正整数，如 `10000` | 不设置 = 不自动退出 | 页面展示后经过指定毫秒自动退出 |
| `on-auto-exit` | URI 模板字符串 | 支持 `{{}}` 插值（含 `{{tick:xxx}}`） | 不设置 = 无回调 | 配合 `auto-exit-ms` 使用。**仅当** auto-exit 超时真正触发时执行该回调 URI（如 toast 提示），随后页面照常退出；页面因其他原因退出（业务关页、跳转等）**不会**触发。回调在触发时刻基于页面当前上下文动态解析 |
| `screen-awake` | 枚举（单选） | `short` · `keep` | `short` | 屏幕唤醒策略（DSL 页面默认短亮） |
| `forbidden` | 枚举（可多选，`\|` 分隔） | 见下方 forbidden 枚举表 | 不设置 = 无禁止行为 | 禁止的页面 UI 行为，取值见下方 forbidden 枚举表 |
| `confirm-back-text` | string | 任意文本 | 不设置 | 返回键二次确认的提示文案。**不能与 `forbidden="back"` 同用**——`forbidden` 优先级更高、会直接吞掉返回键，二次确认根本走不到。单独声明本属性时：第一次按返回键把该文案显示到底部提示区并开始 3 秒等待（这一次按键被消费、`on-key-back` 不触发），3 秒内再按一次才触发 `on-key-back`；超时后回到普通状态 |
| `keep-talk-on-exit` | boolean | `true` · `false` | `false` | 退出页面时是否保持语音对话态 |
| `reset-exit-ms` | 枚举（可多选，`\|` 分隔） | `key-event` · `voice-event` | 不设置 | 哪类事件发生时重置 `auto-exit-ms` 计时器 |
| `chat-bar-loading` | 绑定表达式 | `{{}}` 条件表达式 | 不设置 | 聊天栏 loading 模式，表达式为 true 时持续显示 thinking 动画，数据更新时自动重新求值。页面**失焦**时清除（不是卸载时），重新获焦时按最新值再求一次 |
| `app-task-name` | string | 任务名称或 `{{}}` 表达式 | 不设置 | 设置后，页面生命周期自动与任务状态同步（enter/exit/foreground），用于通知手机端当前活跃任务。支持绑定表达式（如 `{{ctx:appId}}`），在渲染阶段求值。同时决定 `{{task:extensions}}` 读取哪个任务的 extensions；未设置时回退为 `appId` |
| `auto-exit-app-task` | boolean | `true` · `false` | `true` | 配合 `app-task-name` 使用。控制当所有引用同一 task 名称的页面全部卸载时，是否自动发送 app_task exit。默认 `true` = 自动退出（原始行为）；设为 `false` 则不自动退出，由应用自行调用 task 退出。同一 task 名称的多个页面采用 **AND 语义**：仅当所有页面均为 `true`（或未设置）时才自动退出，任一页面设为 `false` 即不自动退出 |
| `keep-on-task-exit` | 枚举（可多选，`\|` 分隔） | `main` · `left` · `any` | 不设置 = 任何屏都照常关页 | **AppTask 退出时按“本页所在的屏”决定是否保留本页**。声明的栈命中页面所属栈时该页留在栈里不被关闭。仅作用于 AppTask 退出这一条链路（`waft://app/exit?from=task-exit`）；用户主动返回、关机、recovery 等走普通关页路径**一律照常关页**。判据是页面**所属**栈而非当前获焦栈——页面在负屏而焦点在主屏是常态。单屏模式下所有页都在 `main`，所以只声明 `left` 时天然不生效。典型用法：`keep-on-task-exit="left"`（云端 task 结束后负屏仍留着进度，便于重连后接着看） |
| `render-coalesce-ms` | integer (ms) | 正整数，如 `400` | 不设置 = 0（关闭） | 高频云端推送页面的**重绘折叠**：>0 时，云端 `action=update` 推送只更新数据、不立即重绘，重绘延迟到定时器到点后执行一次，每次都用**最新完整状态**绘制。数据永不丢失（每帧内容都全量重建）。适用于流式对话等“推送间隔 << 单帧绘制成本”的页面 |

**`theme` 枚举值**：

| XML 值 | 含义 |
|--------|------|
| `status-bar-island` | 只显示上岛图标（默认） |
| `status-bar-full` | 全状态栏（时间/电量 + 上岛图标） |
| `no-status-bar` | 全屏，无状态栏 |
| `status-bar-keep` | 保持上一个页面的状态栏 |
| `disable-chat-bar` | 禁用精灵球 |
| `mix-chat-bar` | 精灵球背景透明，与页面融合 |
| `camera-mode` | B 屏模式 |
| `chat-bar-bottom-mask` | 精灵球底部遮罩 |
| `translucent` | 半透明页面，下方页面保持可见 |

> **多选规则**：用 `|` 组合，如 `theme="mix-chat-bar|translucent"`，各值独立生效。三点需要注意：
>
> - `status-bar-island` 的含义是"不带任何状态栏标志"，因此与其他值组合时不产生额外效果——它只在单独使用或作为默认值时有意义。
> - `status-bar-full` / `no-status-bar` / `status-bar-keep` 是三种互斥的状态栏形态；同时声明的结果未定义，不要这样写。
> - 无法识别的值被静默忽略，不报错也不告警——拼错等于没写。

> **`translucent` 与页面背景透明度**
>
> 配置 `translucent` 后，下方页面保持可见。页面背景透明度由 `translucent` 和根 `<view>` 的背景属性共同决定：
>
> | `translucent` | 根 `<view>` 的背景配置 | 页面背景行为 |
> |---|---|---|
> | 配置 | 无 `bg-grad`、`bg-opa` 为默认 | 使用默认 80% 黑色背景，下方页面隐约可见 |
> | 配置 | 有 `bg-grad` 或 `bg-opa < 255` | 背景透明度完全由根 `<view>` 控制，可实现渐变透明等效果 |
> | 未配置 | 任意 | 页面背景始终不透明，根 `<view>` 的 `bg-grad`/`bg-opa` 不生效 |
>
> ```xml
> <!-- 示例：translucent + bg-grad 实现渐变透明背景 -->
> <view width="100%" height="100%" bg-grad="#000000 255 0, #000000 0 255">
>     <page-meta theme="mix-chat-bar|translucent"/>
>     ...
> </view>
> ```

**`screen-awake` 枚举值**：

| 值 | 含义 |
|----|------|
| `short` | 短暂亮屏后按系统策略熄屏（默认） |
| `keep` | 持续常亮，直到页面退出或用户手动灭屏 |

**`forbidden` 枚举值**：

| XML 值 | 含义 |
|--------|------|
| `back` | 禁止返回键退出页面。返回键仍可触发 `on-key-back` 事件，但不执行默认的页面退出 |
| `voice-exit` | 禁止语音退出关闭页面。仍会触发 `on-voice-exit` 事件和业务监听者，但不执行 系统默认的退出动作；语音对话仍按 talk-state 退出 |

> **扩展性**：后续可通过 `|` 组合新增页面级 UI 行为（如 `forbidden="back|xxx"`），与 `theme` 模式一致。
>
> **注意**：仅**页面级 UI 行为**适合通过 `forbidden` 声明。涉及系统级硬件权限（如 camera/mic）或跨页面系统行为（如 notification）的禁用配置，应放在 render config 中，不在 XML `<page-meta>` 里声明。

**使用示例**：

```xml
<!-- 通知类页面：全状态栏，10秒自动退出，短亮 -->
<page-meta
    theme="status-bar-full"
    exit-on-hide="true"
    auto-exit-ms="10000"
    screen-awake="short" />

<!-- 加载中页面：10秒超时自动退出，仅超时时弹出提示（业务成功关页不弹） -->
<page-meta auto-exit-ms="10000" on-auto-exit="toast://info?content=请求超时" />

<!-- 沉浸式全屏页面：无状态栏，常亮 -->
<page-meta
    theme="no-status-bar|disable-chat-bar"
    screen-awake="keep" />

<!-- 禁止返回键退出（可配合 on-key-back 自定义返回行为） -->
<page-meta forbidden="back" />

<!-- 聊天栏 loading 模式：message 为空时显示 thinking 动画 -->
<page-meta chat-bar-loading="{{!message}}" />

<!-- 同步任务状态到手机端：页面进入/退出时自动通知 app_task -->
<page-meta app-task-name="Music" />

<!-- 任务名使用绑定表达式，从 page context 动态获取 -->
<page-meta app-task-name="{{ctx:appId}}" chat-bar-loading="{{!message}}" />

<!-- 默认行为：所有页面卸载时自动退出 task -->
<page-meta app-task-name="Music" />

<!-- 禁止自动退出：所有页面卸载后仍保持 task，由应用自行处理退出 -->
<page-meta app-task-name="Music" auto-exit-app-task="false" />
<page-meta keep-talk-on-exit="true" app-task-name="{{ctx:appId}}" render-coalesce-ms="400" />

<!-- 最简配置：仅指定主题 -->
<page-meta theme="status-bar-full" />
```

> **注意**：`<page-meta>` 必须作为根 `<view>` 的直接子元素，每个 XML 页面最多包含一个 `<page-meta>`。
