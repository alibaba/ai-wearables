# V60 手冲咖啡助手

配方示例采用 15 g 咖啡粉和 225 g 水。左侧展示滤杯和接液杯的动效，右侧提示操作及累计目标水量。

`preview-data.json` 的 `stage` 是当前步骤的整数编号（`1`、`2` 或 `3`）。修改初值可直接预览对应步骤及动画；它不表示实时重量或计时结果。

| `stage` | 步骤 | 累计注水 |
|---|---|---|
| 1（默认） | 润湿粉床，闷蒸 30 秒 | 45 g |
| 2 | 由内向外绕圈注水 | 180 g |
| 3 | 补足水量，停水等待滴滤 | 225 g |

在本目录运行 `qianwen-device-cli --json skill aiui preview --xml template.xml --data preview-data.json`。工作台按 ↓ 前进，按 ↑ 返回。实际重量由使用者对照咖啡秤读取。

![第一段闷蒸](https://img.alicdn.com/imgextra/i3/O1CN01EVF9QCTcjxF1IJTh_!!6000000002444-2-tps-638-479.png)
