# 页面开发指南

本文面向编写 XML bundle 和 dataSource 的开发者，也可作为生成 Agent 的页面构造顺序。完整属性定义见 完整参考，紧凑清单见 [能力矩阵](capability-matrix.md)。

## 1. 最小页面

```xml
<view xmlns:a="waft://dsl"
      width="100%" height="100%"
      flex-flow="column" flex-cross="start"
      bg-color="#000000">
  <label text="{{title}}"
         width="600" height="32"
         font-size="24" color="#FFFFFF" />
</view>
```

```json
{
  "title": "Hello Waft-DSL"
}
```

最低要求：

- 根节点使用 `<view>`，设置 `width="100%" height="100%"`。
- 根节点以及每个承载多个子元素的容器显式设置 `flex-flow`。
- 运行时的轻量解析器可直接识别 `a:*`；若文件还要经过标准 XML/XSD 工具，建议在根节点声明 `xmlns:a="waft://dsl"`。生成 Agent 可按其输出契约省略 namespace。
- 尺寸使用纯数值或百分比，不使用 `dp`、`sp`、CSS。
- `{{field}}` 必须能在 dataSource、`<data>`、循环上下文或受支持的命名空间中解析。

## 2. 页面骨架

推荐按“配置 → 本地状态 → 事件 → 正文 → 原生提示”的顺序组织：

```xml
<view xmlns:a="waft://dsl"
      width="100%" height="100%"
      flex-flow="column" flex-cross="start"
      bg-color="#000000">
  <page-meta screen-awake="short" />
  <data selected="0" />

  <key-event on-key-back="waft://app/exit-page?appid={{ctx:appId}}" />

  <view width="100%" height="250"
        flex-flow="column" flex-cross="start"
        padding-left="20" padding-right="20">
    <label text="{{title}}" height="32" font-size="24" color="#FFFFFF" />
  </view>

  <prompt-config icon="res://prompt/double-click" text="双击返回" />
</view>
```

`<page-meta>`、`<data>`、事件标签、`<tick>`、`<json>`、`<prompt-config>` 都不创建可视对象。不要把它们当布局容器，也不要依赖它们占位。

## 3. 画布与布局

### 3.1 可用区域

- DSL 坐标系：`640 × 290`。
- 页面启用 Native prompt 时：正文只使用 `y = 0..249`；`y = 250..289` 由 `<prompt-config>` 独占。
- `<prompt-config>` 必须是根 `<view>` 的直接子元素，不要额外插入 40px 占位 view。

### 3.2 Flex 规则

- `flex-flow="row"`：主轴水平，项目间横向间距用 `column-gap`。
- `flex-flow="column"`：主轴垂直，项目间纵向间距用 `row-gap`。
- `flex-align` 控制主轴；`flex-cross` 控制交叉轴。不存在 `flex-main`。
- 默认交叉轴通常表现为居中；需要左对齐时显式写 `flex-cross="start"`。
- `floating="true"` 表示脱离 flex 排布并参与覆盖，不是 CSS absolute。仅用于高亮框、遮罩等真正的层叠场景。

### 3.3 文本尺寸

- `label` 默认不换行；多行文本使用 `long-mode="wrap"` 并设置宽度。
- 截断省略使用 `long-mode="dot"` 并设置宽度。
- 显式高度通常至少取 `font-size × 1.2`，否则可能裁掉字形顶部或底部。
- 字体只有固定档位；非支持字号会回退。具体档位见完整参考的文本属性章节。

## 4. 数据与绑定

| 写法 | 数据来源 | 是否可变 | 典型用途 |
|---|---|---|---|
| `{{title}}` | dataSource / 当前循环上下文 | 是 | 业务数据 |
| `{{d:selected}}` | `<data selected="..."/>` | 是 | 页面局部状态 |
| `{{tick:remain}}` | `<tick var="remain" .../>` | 是 | 倒计时 |
| `{{ctx:pageName}}` | 页面运行时上下文 | 只读 | 页面、应用、trace 信息 |
| `{{task:extensions}}` | app task 参数 | 只读 | 任务扩展字段透传 |
| `{{e:key}}` | 当前事件 query 参数 | 仅事件触发期间 | camera/screen/custom event 参数 |
| `{{json:payload}}` | `<json payload='...'>` 模板 | 引用时求值 | URI 中的结构化 JSON 参数 |
| `{{f:formatTick(...)}}` | 内置函数 | 求值结果 | 日期、倒计时、数组格式化 |

规则：

- 命名空间区分大小写；`dataSource://` 的 `S` 也区分大小写。
- 不要引用数据 JSON 中不存在的字段；生成器不得凭空补业务字段。
- `<data>` 用于 DSL 内部状态，与 dataSource 分离；`data://update` 只修改 `d:` 状态。
- `dataSource://` 修改主 dataSource，支持根字段和 `array[index].field` 路径；更新或 toggle 后刷新绑定。
- `<json>` 用于把结构化 payload 安全地嵌入 URI，避免手工拼 JSON。

## 5. 事件与 URI

先选“什么时候触发”，再选“触发什么 URI”：

| 触发入口 | 适用场景 |
|---|---|
| `<lifecycle-event>` | load/show/focus/blur/hide/unload/new-intent/screen-on/screen-off |
| `<key-event>` | enter/back/prev/next/home。**只能写在这个标签上**，写在 `view` 等组件上会被静默忽略 |
| `<voice-event>` | voice-back/voice-exit |
| `<wear-event>` | 戴上、摘下、长时间摘下、入盒 |
| `<connection-event>` | 网络/GMA 连接与断开 |
| `<screen-event>` | 主副屏切换，事件参数在 `e:` 命名空间 |
| `<camera-event>` | 拍照/录像状态，事件参数在 `e:` 命名空间 |
| `<event match="..." action="...">` | 订阅自定义 `event://` 事件 |
| 组件回调 | GIF/FSET 完成、列表索引变化 |

| URI | 行为与选型 |
|---|---|
| `data://update?...` | 同步更新 `<data>` 的 `d:` 状态 |
| `dataSource://update?...` / `dataSource://toggle?...` | 同步更新主 dataSource |
| `toast://...` | 显示系统 Toast |
| `emit://event/<topic>?...` | 异步发布自定义事件；订阅端匹配 `event://<topic>` |
| `waft://...` | 异步页面/应用路由；不要依赖同一回调内多条 `waft://` 的严格顺序 |
| `svc://ui-action?...` | 页面层 UI 动作回调；需宿主已注册对应处理，否则该 URI 无效果 |
| `svc://pageInfo?...` / 裸 `svc://pageInfo` | 页面信息上报（带 query）/ 清空（不带 query），通常接 `on-focus` / `on-blur` |
| `svc://eventIssued?...` | 业务事件透传到云端；query 的扁平 KV 直接构成事件负载 |
| `svc://skillAttempt?skillAttempt=<文案>` | ASR 文本透传作为 skill；参数名逐字与 host 同名，只有这一个 |

上表就是可写的全部，`svc://` 的 host 也只有那四条。有顺序依赖的后台操作优先使用 `svc://` 通道——它严格 FIFO，`waft://` 不是。三条业务 `svc://` 的 query 一律写**扁平 KV**，不要把整段 JSON 塞进某一个参数值：任何一层对 `"` 的隐式转义都会让设备侧解析失败，而它失败时是静默的。URI 查询参数中的 `&` 在 XML 中写成 `&amp;`。

## 6. 组件选择

- 普通布局：`view`。
- 文本：`label`；同一行混合样式：`spangroup` + `span`；Markdown 流式内容：`markdown-view`。
- 图片：`image`；逐帧资源：`frame-set`；GIF：`gif`。
- 普通滚动内容：`scroll-view`；数据列表、选中态、复用：`recycle-view`。
- 自动轮播：`carousel`。

DSL 没有公开的 `button`、`progress`、`icon`、`divider`、`spacer` 标签。点击/按键行为通过事件属性表达；分隔线使用 `<line>`；图标使用 `<image>` 或 prompt 内置图标。

## 7. 资源

- `res://...`：端内置资源，随固件镜像打包——**应用自己无法往这个分区投放文件**，写了一个不存在的路径不会报错，只会静默不显示。第三方自己的资源用 `https://`，或（wasm 页面）下面那条包内 ZIP 相对路径。
- `http://` / `https://`：远程资源，异步加载。`placeholder` 的可用来源**按组件不同**：`<image>` 的 `placeholder` 只接受本地静态图（填远程 URL 会被忽略并打一条告警），也不走包内 ZIP 通道，所以第三方应用实际上无法为它提供来源；`<gif>` / `<frame-set>` 的 `placeholder` 可以用远程静态图（PNG / JPEG——不要填 GIF，占位图走静态图解码路径）。详见完整参考 §3.4 与 §4.6。
- WASM 包内也可使用无 scheme 的 ZIP 相对路径，详见完整参考的资源章节。

不要把线上业务 URL、生产环境参数或私有路由复制成公共示例。

## 8. 排错顺序

1. **XML**：标签闭合、属性引号、`&amp;`、`xmlns:a`。
2. **能力**：标签/属性是否在 [能力矩阵](capability-matrix.md) 中；注意未知属性通常会被忽略。
3. **布局**：根和容器是否有 `flex-flow`；主轴/交叉轴、gap、宽高是否正确。
4. **文本**：`long-mode`、宽度、高度、字体档位。
5. **资源**：路径、打包开关、远程下载、placeholder。
6. **绑定**：字段、命名空间、类型、数组下标、循环变量。
7. **事件**：事件标签、条件链、URI scheme、目标平台 handler。
8. **生命周期/顺序**：异步 bundle、catch-up、`waft://` 异步执行、页面是否已销毁。
9. **视觉回归**：最后再比较像素差异，避免用视觉微调掩盖结构错误。

## 9. 提交前检查

- [ ] 根 `<view>` 是 `100% × 100%` 且显式设置 `flex-flow`。
- [ ] 使用 prompt 时，正文没有占用底部 40px，也没有手搓提示栏。
- [ ] 所有 `{{}}` 字段都有明确数据来源。
- [ ] 所有资源路径已验证存在或可下载。
- [ ] 所有 URI 都来自公开约定或业务方提供，没有凭空编造。
- [ ] 列表项有稳定 key（需要锚点保持时配置 `adapter-key`）。
- [ ] 页面在目标平台至少完成一次渲染验证。
- [ ] 关键页面增加或更新视觉回归用例。
