# 客厅智能窗帘

左侧帘褶通过 Waft-Lite 的 `animate-translate-x` 在 6.5 秒内向两边收拢，露出楼影和月牙。月牙由两个错位的 38 × 38 像素正圆叠成。右侧显示模拟开合状态、室内温度和室外天气。

`preview-data.json` 只提供两个显示字段，不控制窗帘动画：

| 字段 | 类型与含义 |
|---|---|
| `temperature` | 数值，室内摄氏温度。模板追加 `℃`，只填数字，例如 `24`。 |
| `weather` | 字符串，室外天气。模板原样显示，例如 `晴朗`，优先使用短文案。 |

在本目录运行以下命令，打开工作台后刷新可重播动画。

```sh
qianwen-device-cli --json skill aiui preview --xml template.xml --data preview-data.json
```

![工作台中的窗帘全开状态](https://img.alicdn.com/imgextra/i3/O1CN01XVCuCfODBuF1IJTh_!!6000000007391-2-tps-638-479.png)

截图来自本地 Waft-Lite 工作台。温度和天气取自示例数据，真机效果待验证。
