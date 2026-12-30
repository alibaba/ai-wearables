# 倒计时 · 倒计时

### 3.6 倒计时

#### `tick` — 倒计时变量

`<tick>` 用于声明一个自动递减的倒计时变量。与 `<data>`、`<page-meta>` 类似，`<tick>` **不创建任何可视对象**，仅在渲染阶段注册倒计时配置，渲染完成后自动启动共享 timer。

倒计时变量存储在**独立的 tick 命名空间**中，通过 `{{tick:变量名}}` 引用，与主数据上下文（dataSource、`<data>`、新 intent 注入的数据）**完全隔离**，不存在命名冲突。

| 属性名 | 必填 | 类型 | 默认值 | 说明 |
|--------|------|------|--------|------|
| `var` | ✅ | string | — | 变量名，通过 `{{tick:var}}` 引用 |
| `duration` | ✅ | int (>0) | — | 倒计时总时长（秒） |
| `refresh` | ❌ | `"second"` \| `"minute"` | `"second"` | UI 刷新模式（boundary 模式） |

**`refresh` 说明**：

`refresh` 控制 UI 刷新频率，采用 **boundary 模式**——当 `floor(remaining / refresh) * refresh` 的值发生变化时才触发 UI 刷新。`{{tick:var}}` 的值始终为剩余秒数。

| 值 | UI 刷新时机 | 说明 |
|----|-----------|------|
| `"second"` | 每秒刷新 | 默认，每秒边界触发 |
| `"minute"` | 仅在跨分钟边界时刷新 | 即剩余秒数跨越 60 的倍数时刷新（节省 CPU） |

**引用语法**：

| 语法 | 含义 |
|------|------|
| `{{key}}` | 主数据上下文变量（dataSource、`<data>`、循环变量） |
| `{{tick:key}}` | tick 命名空间变量（倒计时） |

**使用示例**：

```xml
<!-- 基本秒级倒计时 -->
<view width="100%" height="100%" flex-flow="column" flex-cross="center">
    <tick var="countdown" duration="15" />
    <label text="{{tick:countdown}}秒" color="#FFFFFF" font-size="44" />
</view>

<!-- 分钟刷新倒计时（只在跨分钟边界时刷新 UI） -->
<view width="100%" height="100%" flex-flow="column" flex-cross="center">
    <tick var="rest" duration="6000" refresh="minute" />
    <label text="{{f:formatTick(tick:rest, 'HH小时mm分')}}" color="#FFFFFF" font-size="36" />
</view>

<!-- 与主数据共存（命名空间隔离，互不冲突） -->
<view>
    <data countdown="服务端推送的字符串" />
    <tick var="countdown" duration="30" />
    <label text="服务端字段: {{countdown}}" />
    <label text="倒计时: {{tick:countdown}} 秒" />
</view>

<!-- 多倒计时混合刷新模式 -->
<view>
    <tick var="step1" duration="10" />
    <tick var="step2" duration="300" refresh="minute" />
    <label text="步骤1: {{tick:step1}}s" />
    <label text="步骤2: {{f:formatTick(tick:step2, 'mm:ss')}}" />
</view>
```

**约束**：
- 每个页面最多 4 个 `<tick>` 标签
- `tick:` 是保留前缀，`<data tick:foo="bar" />` 是非法的
- `tick:` 与变量名之间**不允许有空格**（`{{tick: countdown}}` 会导致查找失败）
- 不支持嵌套属性：`{{tick:a.b}}` 不识别（tick 变量都是简单 int）
- `duration` 为 0 或负数时，该 `<tick>` 标签被忽略
- 所有 tick 共享一个 1000ms 定时器，倒计时全部归零后 timer 自动销毁
