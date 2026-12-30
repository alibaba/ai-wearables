# 八段锦练习页（baduanjin-practice-page）

整页示例：S1 640×290 单页，八式固定内容 + 按键/滑动切换 + GIF 自动轮播。本地 Waft-Lite WASM 工作台验证过首帧与按键切换；**真机未验证**。本目录由 CLI 仓库维护，不是 waft-ui 投影库（`dsl/` 才是不可手编辑的投影库），也不是平台已入库模板。

## 文件

| 文件 | 用途 |
|---|---|
| `template.xml` | 整页模板（241 行 / 28 KB），复用为基底时逐字保留未获准修改的部分 |
| `preview-data.json` | 预览数据合同样例（3 字段） |
| [动效录屏](https://img.alicdn.com/imgextra/i4/O1CN01yhCh5UakCTF2b85J_!!6000000006225-1-tps-1280-609.gif) | 工作台动效录屏（CDN 外链，按键切换与轮播） |
| [首帧截图](https://img.alicdn.com/imgextra/i4/O1CN01EKtMS1xhZcL1IZ2Q_!!6000000005714-2-tps-640-290.png) | 本地 WASM 首帧截图，640×290（CDN 外链） |

## 数据合同

| 字段 | 类型 | 含义 |
|---|---|---|
| `title` | string | 顶栏标题，渲染为 `[ {{title}} ]` |
| `currentIndex` | number 0–7 | 当前式索引，驱动离屏切换、进度条与计数 |
| `autoSwitch` | boolean | true 时当前式 GIF 播完一遍自动推进到下一式 |

`{{ctx:appId}}` 属运行时上下文命名空间，不在 data 合同内；本地预览可为空，不影响首帧。

## 交互契约

- `key-event`：prev/next 分别 `emit://event/prev|next?target={{currentIndex ± 1}}`；对应 `event` 动作以三目夹取 0–7 后 `dataSource://update?currentIndex=…`，越界不越页；back 走 `waft://app/exit-page?appid={{ctx:appId}}`。
- GIF：`repeat-count="{{autoSwitch && currentIndex == N ? 1 : 0}}"` + `on-completed="emit://event/next?target={{currentIndex + 1}}"`——仅当前式且 `autoSwitch` 为 true 时有限循环一遍并自动推进；其余式 repeat-count 为 0 不播完回调。
- 底部 `<prompt-config icon="res://prompt/slide" text="前后滑动切换招式 · 双击退出" persistent="true"/>`：系统独占 40px 提示带，正文区按 640×250 设计。

## 可复用技法

1. **固定项离屏切换**：每式一个 `floating="true" left="{{currentIndex == N ? 0 : 2000}}"` 面板，命中归零、未命中移出画布；不用 recycle-view（8 项固定、每式独立 GIF 与文案）。滚动/居中选中列表见 [../../features/list-page.md](../../features/list-page.md)。
2. **进度条**：8 个 48×5 view，`bg-opa`/`border-opa` 用 `currentIndex >= N` 三目点亮（255/40 与 255/64）。
3. **零填充计数**：`0{{currentIndex + 1}} / 08`——DSL 无 padStart 类函数时的字面前缀写法，函数能力见 [../../dsl/reference/builtin-functions.md](../../dsl/reference/builtin-functions.md)。
4. **四角线稿角标**：每卡 8 个 10×2 / 2×10 floating view 拼四角，不引位图。
5. **单色体系**：`#00FF00` + `bg-opa` 分层（10/36/40/56 等）；信息卡横向渐变 `bg-grad="#00FF00 5 0, #00FF00 30 255"` `bg-grad-dir="hor"`；分隔用 `line` 虚线（`line-dash-width/gap`）。

## 本地预览

```sh
qianwen-device-cli --json skill aiui preview \
  --xml template.xml --data preview-data.json
# 只截一帧（--out 不覆盖已有文件，输出到新路径）：
qianwen-device-cli --json skill aiui preview \
  --xml template.xml --data preview-data.json --snapshot --out /tmp/baduanjin-frame.png
```

助手用 Read 检查返回的 `pngPath` 与 `warnings`；按键切换、GIF 播放与自动轮播须在工作台实际操作验证，PNG 只是瞬时首帧。预览不写平台；登录前置见[登录与身份](../../../../SKILL.md#登录与身份)。

## 素材与未验证声明

- 8 个 GIF 为公网 OSS 地址（`wearables-community.oss-cn-zhangjiakou.aliyuncs.com/pre2/11111/gif/…`），照抄自真实素材；地址失效时替换 `src`，不改绑定与事件结构。媒体地址与转义规则见 [../../features/media-assets.md](../../features/media-assets.md)。
- 首帧截图只证明本地 WASM 首帧渲染，不证明真机显示、GIF 流畅度或按键手感；`deviceVerified:false`。
- 复用为基底修改或保存平台模板，一律先走 [AIUI 创作确认门禁](../../../aiui.md#aiui-创作确认门禁)（方案确认 → 真实预览确认 → 具体保存授权）；保存 `name` 用 `baduanjin-practice-page`（合法 kebab-case）。

## 关联

- 整页构造顺序与画布约束：[../../dsl/authoring-guide.md](../../dsl/authoring-guide.md)
- 媒体来源与控件构造：[../../features/media-assets.md](../../features/media-assets.md)
- 按键跳页与业务话语上报：[../../features/page-nav.md](../../features/page-nav.md)
- 改已有基底的逐字保留纪律：[../../workflows/template-modify.md](../../workflows/template-modify.md)
