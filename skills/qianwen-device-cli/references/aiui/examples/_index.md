# AIUI 完整页面示例

本目录由 CLI 仓库维护（`dsl/` 才是不可手编辑的 waft-ui 投影库），收录本地 Waft-Lite WASM 验证过的整页基底：XML + 数据合同 + 首帧截图（CDN 外链）+ 说明。示例不是平台已入库模板；复用为基底或保存平台模板一律先走 [AIUI 创作确认门禁](../../aiui.md#aiui-创作确认门禁)。

| 示例 | 命中条件 | 入口 | 体积 |
|---|---|---|---|
| 八段锦练习页 | 固定多页签切换 + GIF 轮播 + 进度条的整页基底 | [baduanjin-practice-page/README.md](baduanjin-practice-page/README.md) | XML 28 KB / PNG 32 KB |
| Tesla 语音车控 | 后备箱开启动画与车况反馈 | [tesla-voice-control/README.md](tesla-voice-control/README.md) | XML 4 KB / PNG 30 KB |
| 客厅智能窗帘 | 原生帘褶平移动画、开合状态与环境读数 | [living-room-curtain/README.md](living-room-curtain/README.md) | XML 10 KB / PNG 22 KB |
| V60 手冲咖啡助手 | 三段式冲煮引导、按键切换与阶段动效 | [v60-pour-over/README.md](v60-pour-over/README.md) | XML 7 KB / PNG 30 KB |

纪律：

1. 先读示例 README 的数据合同与交互契约，再整篇读 `template.xml`；不为局部问题通读全部示例。
2. 只改获准范围，未获准部分逐字保留；改基底流程见 [../workflows/template-modify.md](../workflows/template-modify.md)。
3. 截图是本地首帧证据，不是真机验收；按键、GIF 与跳转须在工作台实际操作验证。
4. 新增示例按同一四件套（`template.xml` / `preview-data.json` / 首帧截图外链 / `README.md`）落独立子目录，并在本表登记命中条件与体积。
