# 常见布局模式速查

生成 XML 时，可直接参考以下常见布局模式的标准写法。

每个模式是一个独立文件，按场景读取对应篇目。路径相对技能根目录；模式 10 是列表页的强制基线模板：

| # | 场景 | 文件 |
|---|---|---|
| 1 | 卡片容器（圆角 + 边框 + 内边距） | `patterns/01-card.md` |
| 2 | 横向图文混排（image + label） | `patterns/02-image-text-row.md` |
| 3 | 纵向信息堆叠（多行文本） | `patterns/03-vertical-stack.md` |
| 4 | 居中容器 | `patterns/04-center.md` |
| 5 | 三栏布局（左中右都有元素时必须使用） | `patterns/045-three-column.md` |
| 6 | 层叠布局（背景图 + 前景内容） | `patterns/05-overlay.md` |
| 7 | 滚动列表（recycle-view + item-template） | `patterns/06-recycle-list.md` |
| 8 | 表单行（label + value 横向排列） | `patterns/07-form-row.md` |
| 9 | 装饰元素 | `patterns/08-decoration.md` |
| 10 | 底部操作提示带（**只能用 `<prompt-config>`**） | `patterns/09-prompt-band.md` |
| 11 | 列表页三栏布局（左侧信息 \| 中间列表 \| 右侧信息） | `patterns/10-list-three-column.md` |
