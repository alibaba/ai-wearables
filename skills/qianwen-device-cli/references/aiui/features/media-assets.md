# 媒体与资产

本文件是 waft-ui 内部特性模块，不独立注册。先判定来源，再构造控件，最后披露缺口；地址存在不等于设备显示已验证。

## 1. 来源决策

| 已知事实 | 处理 |
|---|---|
| 用户给出真实 URL | 原文写 src；已有绑定时改对应 data，不拆绑定；不下载探测、不改签名、不拼缩放后缀 |
| mockData 有对应地址字段 | 使用该字段绑定，不造新地址 |
| 只是圆点、竖条、色块或分隔线 | 用 view 的 width/height/bg-color/radius 构造，不寻找位图；颜色 #00FF00，radius 4/8，分隔层级 opa 61 |
| 照片、logo、复杂插画但无可引用素材 | 使用 image 的描述性 `res://placeholder/<语义名>.png`，记录 placeholder 与 reduction，并披露渲染时不会显示 |

界面图只提供需求，不提供可用 src；本路径无裁图、位图暂存或资产解析能力。不存在的 res:// 位图会静默不显示，因此占位不得声称为真实资源。

内部 asset 记录唯一 id、kind、src、origin；placeholder 的 origin 为 `placeholder`，同时有 reduction 与注释，例如：

```xml
<!-- NEEDS-INPUT asset weather_icon: 缺天气图标素材，当前为占位路径，渲染时不会显示；提供真实文件或 URL 后替换。 -->
```

## 2. 地址与转义

- `res://`：本地资源，运行时强制拼 `img/` 前缀；`ext://`：外部大资源；`ar1://`：image/gif 可原样透传；`http(s)://`：远程下载缓存。
- 无 scheme 的包内相对路径仅用于 wasm 页面，从该 app 自己的 ZIP 条目读取，不猜包内文件是否存在。
- 媒体 src 查询串保留裸 `&`，不能写 `&amp;`：该解析路径不做 XML 实体解码，会污染参数和签名。
- 路由 URI 则按「页面交互契约」使用 `&amp;`；两条解析路径规则相反，不能通用转义或二次转义。

## 3. 控件构造

- image/gif 的 width/height 是容器尺寸，不会自动缩放画面；需缩放时写 image-fit="stretch" 并显式宽高或由 flex-grow 撑开，否则可能塌为 0×0。大 GIF 配小容器不加 fit 只露左上角。
- frame-set 不支持 image-fit；width/height 同样不缩放帧图。src 与 total-frames 必须有真实来源，frame-duration 默认 41，非默认速度须依据真实输入。
- 缺 `.fset` 素材或帧数时省略动画节点，保留可完成部分，留 NEEDS-INPUT asset 与 validation.not_verified；不能猜帧数、写缺必填属性的节点或用静态图冒充动画。任务只有这段动画且无安全产物时按 missing_input 返回。
- 完成回调需要有限循环 repeat-count ≥1，不写低层禁止属性，具体属性按「DSL 构造契约」和对应资料。

## 4. 产品策略与验收

当前 S1 生成采用保守 PNG/JPEG 静态占位策略，不使用 GIF 作占位。这是产品策略，不断言所有运行时都禁止 gif/frame-set 的其他资源形态；通用能力必须核对实际版本。

只有真实尺寸和体积才能核算主提示词的 742400 字节/1MiB 预算，未知不伪造 N 字节或越界结论。URL 照抄不等于素材实测通过；在 validation.not_verified 说明尺寸、体积、设备显示未验证。用户要求的素材/实测仍未完成时如实报告剩余范围与 partial，不只留 XML 注释。
