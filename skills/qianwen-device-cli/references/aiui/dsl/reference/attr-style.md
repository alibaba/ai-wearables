# 属性参考 · 样式属性

### 4.3 样式属性

| 属性名 | 值格式 | 说明 |
|---|---|---|
| `bg-color` | 颜色值 | 背景色（自动设置不透明） |
| `bg-opa` | 0-255 | 背景透明度 |
| `color` | 颜色值 | 文本颜色 |
| `font-size` | 数字 | 字号，仅支持以下档位：`10/14/16/18/20/22/24/28/32/36/40/44/58`（其中 `28/32/40/44/58` 仅有粗体字模，`36` 仅有常规体；**非档位值统一回退到默认 14pt**，无就近匹配）。**仅 `label`/`span` 生效**（在 `label`/`span` 渲染器中应用，写在 `view` 上无效、不级联） |
| `font-weight` | `"normal"` / `"bold"` / 100-900 | 字体粗细（≥700 为粗体）。**仅 `label`/`span` 生效** |
| `text-decoration` | `"line-through"` / `"strikethrough"` / `"underline"` / 其他 | 文本装饰（删除线 / 下划线 / 无）。**仅 `label` 生效** |
| `radius` | 数字 | 圆角半径 |
| `corner-radius` | 1–4 个整数，空格或逗号分隔 | 每角圆角边框，顺序为 TL、TR、BR、BL；单值作用于四角，缺失值按 0 处理。**适用范围比 `radius` 窄**：只对 `view`（及未知标签）与 `spangroup` 生效，写在 `label` / `image` / `line` / `titlebar` / `scroll-view` / `recycle-view` / `carousel` / `frame-set` / `gif` / `markdown-view` 上会被静默忽略——那些标签请用 `radius`。另外它画的是**边框**：没写 `border-width` 时会按 1px 描边，颜色取 `border-color`（默认黑），只想圆角不想看到线就配 `border-opa="0"` |
| `border-width` | 数字 | 边框宽度 |
| `border-color` | 颜色值 | 边框颜色（支持带透明度） |
| `border-opa` | 0-255 | 边框透明度 |
| `opa` | 0-255 | 整体透明度 |
| `bg-grad` | `"color1 opa1 frac1, color2 opa2 frac2"` | 2-stop 渐变背景。默认方向为垂直（上→下），可通过 `bg-grad-dir` 改为水平。示例：`"#000000 0 0, #000000 255 255"`（透明→纯黑） |
| `bg-grad-dir` | `"ver"` / `"hor"` | 渐变方向，`ver` 垂直（默认），`hor` 水平（左→右）。**须放在 `bg-grad` 之后** |
| `display-z` | `"near1"`~`"near4"` / `"far1"`~`"far4"` / `"none"` / `-4..4` | Z 轴层级（3D 显示相关）；数值超出范围会钳制到 `-4..4` |
