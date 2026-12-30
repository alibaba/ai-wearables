# 属性参考 · 焦点属性

### 4.9 焦点属性

当页面有多个可接收按键的区域，例如设置项与可滚动说明区，用 `focus_index` 控制焦点顺序。只显示标题、分隔线或静态状态的普通 `view` 不必加入焦点链。

| 属性名 | 值格式 | 说明 | 适用组件 |
|--------|--------|------|----------|
| `focus_index` | 静态整数 | 焦点链顺序索引，值越小越靠前。**不支持数据绑定**（如 `focus_index="{{dynamic}}"` 会被拒绝并忽略）。`recycle-view` / `scroll-view` / `markdown-view` 默认值为 `0`，即不写该属性也默认参与焦点链；`view` 未设置时不参与焦点链。 | `view`、`recycle-view`、`scroll-view`、`markdown-view` |
| `id` | 字符串 | 组件标识符，用于 `focus.componentId` 的值。**可选**——未设置时 `componentId` 为空字符串。 | `view`、`recycle-view`、`scroll-view`、`markdown-view` |

> **注意**：`focus_index` 必须是静态整数字面量，不支持 `{{}}` 数据绑定表达式。渲染阶段会检测并拒绝绑定表达式，输出警告日志。

例如可给设置区写 `focus_index="1" id="settings"`，给说明区写 `focus_index="2" id="instructions"`，用 `{{focus.componentId}}` 区分当前区域。若说明区是 `scroll-view`，省略索引时它默认按 `0` 参与焦点链，反而排在设置区前面；预览时用模拟按键检查实际切换顺序。焦点属性不绑定动作，按键动作仍须通过 `<key-event>` 声明。
