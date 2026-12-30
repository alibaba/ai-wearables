# 内置函数 f:（formatDate / formatTick / timestamp / joinArray 与格式符）

## 8. 内置函数

Waft-DSL 通过 `f:` 命名空间在 `{{}}` 模板表达式中提供内置函数。

### 8.1 f:formatDate — 日期时间格式化

```xml
<label text="{{f:formatDate(timestamp, 'yyyy-MM-dd HH:mm:ss')}}" />
<label text="{{f:formatDate('now', 'HH:mm')}}" />
```

| 参数 | 类型 | 说明 |
|------|------|------|
| arg0 | timestamp / `'now'` | 时间戳（INT 为秒级，INT64 为毫秒级自动转换）或 `'now'` 取当前时间 |
| arg1 | 格式字符串 | 使用 Java 格式符（见 8.5 格式符参考） |

**使用示例**：

```xml
<label text="{{f:formatDate(timestamp, 'yyyy-MM-dd HH:mm:ss')}}" />
<label text="{{f:formatDate(timestamp, 'M月d日 HH:mm')}}" />
<label text="当前时间: {{f:formatDate('now', 'HH:mm:ss')}}" />
<label text="{{f:formatDate(timestamp, 'hh:mm')}}" />  <!-- 12小时制 -->
```

### 8.2 f:formatTick — 倒计时格式化

```xml
<tick var="countdown" duration="330" />
<label text="{{f:formatTick(tick:countdown, 'mm:ss')}}" />
```

| 参数 | 类型 | 说明 |
|------|------|------|
| arg0 | 变量引用或整数 | 总秒数（负数视为 0） |
| arg1 | 格式字符串 | 支持 `HH`/`H`/`mm`/`m`/`ss`/`s`（无年月日） |

**时间分解**：`total_seconds` → `hours = total / 3600`, `minutes = (total % 3600) / 60`, `seconds = total % 60`

**使用示例**：

```xml
<tick var="rest" duration="330" />
<label text="{{f:formatTick(tick:rest, 'mm:ss')}}" />
<label text="{{f:formatTick(tick:rest, 'HH:mm:ss')}}" />
<label text="{{f:formatTick(tick:rest, 'mm分ss秒')}}" />
```

### 8.3 f:timestamp — 当前毫秒时间戳

```xml
<label text="{{f:timestamp()}}" />
```

无参数（括号不可省略），返回当前 Unix 时间戳（毫秒）。每次渲染/绑定刷新时重新取值。

### 8.4 f:joinArray — 数组拼接

```xml
<label text="{{f:joinArray(item.tags, ' | ', 'value')}}" />
```

| 参数 | 类型 | 说明 |
|------|------|------|
| arg0 | 变量引用 | 数组变量路径（如 `item.tags`）；若值为字符串则直接返回 |
| arg1 | 字符串字面量 | 元素之间的分隔符 |
| arg2 | 字符串字面量 | 每个数组元素中要提取的字段名（JSON 字符串数组解析后字段名为 `value`） |

**使用示例**：

```xml
<!-- 将 tags 数组拼为 "IMAX | 杜比全景声"，配合 long-mode="dot" 实现省略号 -->
<label text="{{item.distance}}  | {{f:joinArray(item.tags, ' | ', 'value')}}"
       color="#00FF00" font-size="18" max-width="337" long-mode="dot" />
```

> **兼容性**：当数据源传入的 `tags` 已经是拼好的字符串（非数组）时，`f:joinArray` 会直接返回该字符串，无需修改模板。

### 8.5 格式符参考（Java 约定）

| 符号 | 含义 | 不补零 | 补零 |
|------|------|--------|------|
| `y` | 年 | — | `yyyy`=2026, `yy`=26 |
| `M` | 月 | `M`=1~12 | `MM`=01~12 |
| `d` | 日 | `d`=1~31 | `dd`=01~31 |
| `H` | 时(24h) | `H`=0~23 | `HH`=00~23 |
| `h` | 时(12h) | `h`=1~12 | `hh`=01~12 |
| `m` | 分 | `m`=0~59 | `mm`=00~59 |
| `s` | 秒 | `s`=0~59 | `ss`=00~59 |

> **记忆规则**：大写 `M`/`H` = 更大量级（月/24h），小写 `m`/`h` = 更小量级（分/12h）。未知字符原样输出。

**`f:formatDate` 支持全部格式符**，**`f:formatTick` 仅支持** `HH`/`H`/`mm`/`m`/`ss`/`s`（无年月日）。

---
