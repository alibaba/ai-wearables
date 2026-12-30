# 属性参考 · 按键事件属性

### 4.10 按键事件属性

按键事件**只能写在 `<key-event>` 标签上**，支持以下属性：

| 属性名 | 说明 |
|--------|------|
| `on-key-enter` | 确认键事件 |
| `on-key-back` | 返回键事件 |
| `on-key-prev` | 上一个/上键事件（物理上方向键） |
| `on-key-next` | 下一个/下键事件（物理下方向键） |
| `on-key-home` | Home 键事件 |

> 注意：**不支持** `on-key-up` / `on-key-down` / `on-key-left` / `on-key-right`，请使用 `on-key-prev` / `on-key-next`。

> ⚠️ **把 `on-key-*` 写在 `view` 等组件上不会生效**：它不是通用属性，会被静默忽略，连告警都没有。需要"按当前选中项发不同的 URI"时，先用 `<event on-index-changed="data://update?selectedIndex={{index}}">` 把选中项落到 `d:` 状态，再在页面级 `<key-event>` 的 URI 里读 `{{d:selectedIndex}}`。

属性值为 URI 字符串，支持数据绑定：

```xml
<key-event on-key-enter="waft://page/detail?id={{item_id}}"
           on-key-back="waft://action/go-back" />
```

---
