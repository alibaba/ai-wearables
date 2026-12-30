# AIUI 屏显模板规范

Skill 通过平台注入的屏显工具调起 AIUI 模板，负责「何时调、传什么数据、流程衔接」；模板设计属 UI 域，已有 XML 或数据可用 CLI 创建/更新。本文是 [skill.md](skill.md) 的补充引用，编写含屏显的 Skill 或保存模板时按需加载。

## 外部 CLI 执行与能力边界

外部开发者与助手按本节、对应 CLI 流程和真实命令响应执行；明确标为 UIAgent-only 的工具分支只适用于平台内部，不是 CLI 的前置。

- **基底来源**：用户已有完整本地 XML/JSON 就直接读取；平台模板用 `skill aiui list <slug>` 查询，从当前 `templateXml/dataSourceMock` 取得基底，保留真实名称与 ID。已取得完整基底时不额外要求 `bundleUrl`，图片只表达目标效果。
- **执行主体**：当前助手汇总跨页共性缺口，一次向用户确认其能决定的目标、负载和业务动作，复用已有有效答案；不要求外部环境提供 Main、UIAgent、getSlug 或 waftBuildPageNav。缺少这些内部工具不等于平台不支持跳页。
- **交互依据**：已有经核实有效的绑定保留其 URI、关联配置和负载语义；新增绑定须有完整协议依据，不能由模板名或通用 URI 示例猜出寻址、数据传递与接收能力。缺少依据时仅暂停受影响的接线，其他安全、独立的页面内容继续交付；不把端侧跳页自动改成云端话语。
- **验证层次**：DSL 可描述、本地预览可运行、沙箱可接收、真机已验证是四个不同层次。XML 写入或渲染成功不证明接收方已处理事件，更不证明真机动作完成。
- **宿主支持**：DSL 参考记载 `svc://eventIssued` 的事件表达能力；当前 CLI 宿主、沙箱或真机的接收范围仍须各自核实。未核实前不宣称业务事件已送达；实际拒绝时按真实错误报告，不据此推断全平台不支持，也不自动替换成其他通道。

资料中的内部规则名称按下表解析，不要求用户提供缺失的系统提示词或内部返回字段：

| 资料中的引用 | 外部 CLI 对应规则 |
|---|---|
| DSL 构造契约、S1 页面设计契约 | [开发指南](aiui/dsl/authoring-guide.md)、[能力矩阵](aiui/dsl/capability-matrix.md)、[属性参考](aiui/dsl/reference/_index.md)及本文设备门控与数据侧约束；按实际未知项加载 |
| 技能与资料路由、读取预算 | [本地创作资料](#本地创作资料按需加载不通读)：先定位真实未知项，再读取命中的资料；没有额外固定次数或预算前置 |
| 构造、验收、授权写入 | [AIUI 创作确认门禁](#aiui-创作确认门禁)和[CLI 模板修改流程](aiui/workflows/template-modify.md#cli-本地修改优先)；未经本轮真实预览与具体保存授权，不写回平台 |
| 输出契约、questions、dependencies 等内部返回字段 | 向用户说明已完成范围、需要确认的业务项、暂停动作及其缺口、预览与真机验证状态；不强制内部 JSON 格式，不把技术故障包装成用户选择 |
| 生成器的 REFERENCE_CUTS、未提供的组件专章或主提示词 | 按[本地创作资料](#本地创作资料按需加载不通读)的实际文件链接定位；读不到时报告受影响的规则缺口，不让用户寻找内部生成器注释，不将资料缺席判成能力不支持 |

DSL 文档是生成资料，其修订应从源文档或生成器完成后再同步，不直接手改投影。本节负责外部执行适配，DSL 参考继续用于语言语义；来源未定位的生成层残留不作为本地制作与预览的额外依赖。

## 调用契约

- 唯一格式：`` `ui_tool_name`(templateName="真实模板名",dataSource={字段名=值}) ``——反引号只包 toolCode，参数括号紧跟在反引号外；字符串加双引号，数字与布尔值裸写，嵌套对象同样用 `字段=值`（如 `stage1={targetWater=45,guidance="本段超 15 g，停止注水"}`）。
- `templateName` 取**真实模板名裸值**（如 `v60-pour-over`），不写 `{{ui:...}}` 包装——`{{ui:模板名}}` 只是编辑器里的模板引用写法，不是调用参数值。
- SKILL.md 必须保留至少一处 `{ui:模板名}` **引用声明**（写在模板说明行即可）：服务端保存/导入/恢复时按 `\{ui:([^}]+)\}` 解析声明并增删对齐模板引用，**全文删空即解绑**。工具函数声明由 `` `pluginCode.toolCode` `` 工具引用生成，与 `{ui:}` 声明是两套机制，别混。
- `ui_tool_name` 是真实 toolCode（形如 `MW2nlC.ui_page_render`，官方镜端插件的 UI 页面渲染工具），**取自 `skill tools list` 返回的 `pluginList[].toolList[].unionCode`**（`unionCode` 即 `pluginCode.toolCode`）：优先 `type` 为 `ui` 的插件/工具项，响应未返 `type` 时按 `pluginName`（官方镜端插件）与 `toolName` 辨识；无值不编造、不写模板调用。
- `skill aiui list` 只给 `templateName` 与 `dataSource` 字段合同，**不返回 toolCode**，不去模板列表里找 `ui_tool_name`。
- `skill aiui preview` 三种模式（纯本地、`--slug` 线上、混调）都不需要 `ui_tool_name`；只有编写 SKILL.md 的屏显调用才需要，别为预览去强求 toolCode。
- `templateName` 与 `dataSource` 字段名必须取自 `skill aiui list`（`uiTemplateFacade/listTemplates`）返回的当前模板事实（`dataSourceMock` 即字段合同样例），不可猜；UI 创建/修改后须重查。
- 值可用 `${业务变量}` 留运行时取值；工具返回字段未声明时用语义描述，不猜路径。

## 关联与依赖

- 先有技能实体，保存时使用真实查询/创建响应中的完整 Skill slug；平台自动关联模板，Skill 不另做绑定动作。
- 模板不存在时，已有完整 XML/数据可按下节创建；缺少页面内容或设计事实则交 UI 制作，不编造字段、不把 `Pages/...` 虚拟路径当普通 Skill 文件写入。

## AIUI 创作确认门禁

本节是 AIUI 创作、修改和保存的统一入口，适用于下方 CLI 保存流程、创建 Skill 的 AIUI 分支及 UIAgent `updateTemplate` 路径。仅查看或渲染现有模板时可直接读取并预览，不修改草稿、不写回平台。

1. **方案确认**：读取真实基底后，展示目标 Skill/模板、拟改位置及前后值或核心 XML/数据片段、保留的绑定与交互、数据是否改动。询问是否按此方案制作本地预览，**停止并等待用户回复**；批准前只读，不 Edit XML/JSON，不保存。用户批准方案只授予本地制作与渲染权限。
2. **预览确认**：方案获批后仅用 Edit 制作本地草稿，真实执行 `qianwen-device-cli --json skill aiui preview`，助手 Read 本轮 `pngPath`；向用户展示实际画面或截图、同机可打开的 `previewUrl`、本轮修改摘要及 `warnings`，说明未做真机验证。URL 见[公共约定](../SKILL.md#公共约定)。明确拟保存的 Skill/模板、本轮预览及范围（仅 XML、仅数据或分次保存两者），询问是否确认本轮效果并授权该范围，**停止并等待用户回复**；不能在生成预览的同一轮直接保存。**一轮一交付（硬约束）**：`skill aiui preview` 成功即必须在当轮交付本轮画面、`previewUrl` 与现状并停等——即使 Read PNG 发现画面与预期不符，也须先展示当前结果、说明问题再提修正方案，禁止未交付就连续多轮「preview → 自己看 → 改 → 再 preview」（用户明确要求「先自行调通再看」除外）。
3. **保存授权**：用户在看到本轮预览后明确接受效果并同意写回，才可执行 `skill aiui save --yes` 或 `updateTemplate`。一句“确认这一轮并保存 XML”可同时完成效果确认和 XML 保存授权；只有“效果不错”时仍需询问是否保存。保存内容必须与获确认的预览一致，不能夹带其他模板、数据或 Skill 文件修改；XML/数据分次保存仍按下方每次确认的契约执行。

| 用户回复或状态 | 可执行范围 |
|---|---|
| “帮我改好”“马上更新”“别来回折腾”，尚未展示方案 | 展示方案并等待；不得修改或保存 |
| “方案可以”，尚未展示改后预览 | 本地修改并真实渲染；不得保存 |
| “效果不错”，未授权写回 | 认可画面不等于保存授权；询问具体保存范围 |
| 已展示本轮预览，用户确认效果并授权仅 XML | 只保存这一轮 XML，保留平台数据 |
| 预览后 XML/JSON 或目标模板又发生变化 | 旧预览确认和保存授权失效；重新预览并确认，超出原方案时还须重新确认方案 |

渲染失败、缺浏览器/预览能力、助手无法读取画面或用户尚未看到本轮结果时，停止并报告缺口；不能以语法检查、CLI 成功、旧截图、示例代码或催促替代确认，也不能先保存再预览。`--yes` 只是 CLI 参数，不证明用户已授权。

## 模板预览（CLI）

`skill aiui preview` 单命令三态覆盖，均不创建平台实体；预览不会保存或修改平台模板，写回一律走上方「AIUI 创作确认门禁」的三道确认。产品上是两个工作台：**「AIUI 模板预览」**（仅 `--xml`）围绕「选场景 → 修改数据 → 验证画面」；**「Skill 沙箱联调」**（`--slug`，可接入本地草稿）围绕「确认目标 → 发起一轮 → 核对工具及上屏结果」。技术上仍是一个本地宿主、一套 Waft-Lite 模拟器、一套 CLI 命令，不新增入口或命令。

各模式的登录前置与例外见[登录与身份](../SKILL.md#登录与身份)。

| 模式 | 命令形态 | 能力 |
|---|---|---|
| 纯本地草稿预览（AIUI 模板预览） | `--xml template.xml [--data preview-data.json]` | S1 四键、JSON 场景、检查元素、GIF 与事件日志可用，UI Action 已捕获，未派发到沙箱，相机取景与拍照本地可用 |
| Skill 沙箱联调 | `--slug <完整slug>` | 拉取该 Skill 已入库模板，接通沙箱对话、`onUiAction` 回环、TTS、语音识别、摄像头/传图与经纬度（见「沙箱宿主闭环能力」节） |
| 本地草稿 × 云端沙箱混调 | `--xml template.xml --slug <完整slug> [--template-name <name>]` | 未保存的本地 XML 优先：云端定稿模板名与本地模板名一致时，用**本地最新 XML + 云端下发 dataSource** 渲染；云端能力同上，预览仍不自动写回平台，保存依旧遵守三道确认门禁 |

**AIUI 模板预览页**沿用浅色视觉并对齐平台预览组件：灰底、白色 8px 圆角弱阴影卡片、黑圆角画布无深色外框、单行手势键、蓝色「应用 JSON」主操作、「从入口重跑」描边次按钮；左侧眼镜预览与模拟按键，右侧「预览数据」区下拉选场景、编辑 dataSource JSON。没有聊天、麦克风、上传、TTS 或历史入口，不留置灰占位。按键快捷键与检查元素始终可用；JSON 场景与磁盘热更新只在**有本地草稿时**保留：场景是会话内状态，不写回文件；未改的磁盘场景按现有规则热更，有场景编辑时保留草稿并提示磁盘新版本（「载入磁盘更新」）。收到 UI Action 写明「已捕获，未派发到沙箱」；模板自身的翻页、数据更新、按键与检查元素继续可用。页尾次级入口「如何用沙箱数据验证此草稿」给命令指引：没有平台 Skill 先创建/导入到工作区并核验模板基线，已有 Skill 先纯沙箱跑基线再混调复验；页面不直接创建/上传、不自动登录、不代发。

- `--xml` 与 `--slug` 至少给一个，两者都缺报用法错误（退出码 2）；`--data` 必须配合 `--xml`，单独给报用法错误。
- **启动首屏**：工作台一打开就已有一屏，那一屏不是模型下发的 Render。模板预览页先渲染本地草稿；沙箱页的启动首屏见下节。排查「画面没跟着语音变」时先分清当前这屏是启动首屏还是轮末定稿。
- `--template-name` 显式指定本地草稿模板名，用于匹配云端 `Render` 指令；省略时 `template.xml` 取**父目录名**（`.../v60-pour-over/template.xml` → `v60-pour-over`），其他文件名取去掉 `.xml` 的名字（`weather-card.xml` → `weather-card`）。
- `--org-id <id>` 传沙箱对话组织 ID，须为正整数；非整数、0 与负数在发起请求前拒绝。

### 独立设计 AIUI

1. 按上方门禁先确认页面方案，再按设备门控和 [开发指南](aiui/dsl/authoring-guide.md) 准备 `view` 根的 XML 和真实样例 JSON。保留绑定；循环按文档使用 `view a:for` 包含文本节点，不用图片猜业务字段。整页基底可先查 [完整页面示例](aiui/examples/_index.md)，命中则以其 XML/数据为基底并保留绑定。
2. 用 `--json` 执行预览，助手用 **Read** 读取 `data.pngPath` 并检查 `warnings`，向用户展示画面和同机可操作的 `data.previewUrl`，停止等待反馈。URL 见[公共约定](../SKILL.md#公共约定)。按键、跳转和 GIF 需在浏览器中验证；PNG 只是瞬时画面，生成成功不是保存授权。
3. 用户反馈有新改动时，先确认调整方案，再用 **Edit** 修改本地 XML/JSON。**复用已打开工作台的磁盘热更新**（工作台会自动载入磁盘新版本，不覆盖已编辑的场景），不反复重起多端口工作台；需要新截图时用 `--snapshot --out FRAME.png`。新一轮须重新确认，取得具体保存授权后才执行独立的平台保存。

```sh
qianwen-device-cli --json skill aiui preview \
  --xml template.xml --data preview-data.json --out first-frame.png
```

### 创建 Skill 时使用 AIUI

先遵守下方设备门控与 [skill.md](skill.md) 的屏显模式选择；无屏设备不因创建 Skill 自动生成 UI。有 AIUI 时走同一套模板预览迭代；已有模板先 `skill aiui list <slug>` 获取当前 `templateXml/dataSourceMock`，落成本地草稿，不从截图重建基底、不要求为预览先保存。要用真实业务数据验证未保存草稿时，改用下方「Skill 沙箱联调 · 使用本地草稿联调」：云端沙箱定稿的同名模板把真实 `dataSource` 下发到本地最新 XML，磁盘改动只前进候选修订，不必先保存就能看真实数据效果。用户确认后才执行下方独立保存流程，并重查模板字段合同后编写 Skill 的真实屏显调用。

### 参数与边界

- `--xml` 与 `--slug` 至少给一个（三态见上表）；`--data` 省略即 `{}`，不猜数据；XML/JSON 各最多 1 MiB。直接调用会启动前台工作台并打开浏览器；`--no-open` 只给地址，Ctrl+C 或页面停止按钮可关闭。截图按 `--browser-path` → `QIANWEN_DEVICE_CLI_BROWSER_PATH` → 本机 Chrome/Chromium/Edge 自动探测，不自动下载安装。
- `--json` 返回 `pngPath`、`sourceRevision`、`engine`、`warnings` 和 `deviceVerified:false`；托管工作台另给 `previewUrl`、`expiresAt`、`idleTimeoutSeconds`，传入 `--slug` 时回显 `slug`。工作台仅限同机，30 分钟无操作或最长 2 小时后停止。省略 `--out` 的临时 PNG 随会话清理；指定 `.png` 可保留，父目录须存在、文件以 0600 创建且不覆盖。`--snapshot` 必须指定 `.png`，只截图、不保留工作台。
- `--out REPORT.html` 仍可生成旧离线档案（**该模式仍需 `--xml`**），返回 `htmlPath`、`pngPath`、`revisionCount`。`--compare` 和 `--label` 仅用于此模式；离线报告只展示截图，不支持交互，最多 32 MiB、100 轮，不覆盖旧文件。
- 工作台通过同源代理加载公网图片：PNG、baseline JPEG 用 `<image>`，GIF 用 `<gif>`。内网地址和不支持的格式报告错误，不转为直连；`warnings` 可区分代理失败、在途图片和 GIF 瞬时截图。PNG 截图只保存在本地，不上传，CLI 输出不含图片 base64 或数据全文；`--slug` 模式的照片/选图上传是用户主动触发的多模态输入（见下节），与截图无关。
- Open 模拟器的单色内容区为 640×290；真实 WASM 不等于真机验证。检查元素模式下点击画布只检查命中，确认/返回由模拟按键驱动；JSON 重绑也不等于已验证模板自己的 `dataSource://update`。

## Skill 沙箱联调（CLI）

传入 `--slug` 进入浅色调试控制台（与模板预览同一旧版白卡视觉）：顶部固定目标（完整 slug）、环境（预发/正式）与连接状态；左侧显示本轮画面与来源，输入块并入屏显结果卡片（画布下方、按键上方），摄像头灰条下方为设备环境；右列按轮展示对话与工具，运行日志为独立模块置于调试轮次下方。输入容器沿用旧版 chat-card 样式：带边框圆角容器、内部无边框输入区、圆形加图/语音钮与深色发送钮（aria-label「发送到沙箱」）。**进入页面不会自动发起对话或调用业务工具**；发送或部分按键可能执行 Skill 的业务工具，选图/拍照可能先上传再随下一轮发送。不增加每轮确认弹窗，不把沙箱称为 dry-run；画布页脚保留「模拟画面 · 未验真机」。

- **启动首屏**：纯 `--slug` 取云端模板——平台「设为首页」的模板优先，其次列表首个，用其 `dataSourceMock` 加当前经纬度渲染，标「模板初始预览 · 尚未发起调试」；没有可用模板标「模拟器初始画面」。混调首屏沿用本地草稿初始态，标「草稿初始预览」，不是沙箱回包。
- **未登录／票据失效**：工作台仍会打开并保持沙箱标题及目标；画布显示登录提示页，对话发送置灰，HTML 主界面提供登录指引。离线按键不受影响；按[登录与身份](../SKILL.md#登录与身份)登录后重启联调即可对话。**平台连接失败**单独提示「平台连接失败」，不能误报未登录。
- **模板列表失败**：显示「模板列表加载失败」，不等同「Skill 没有模板」，不因列表失败禁止所有对话；未能解析模板则记录本轮「未匹配模板」，不假装渲染成功。真正无模板时允许文本调试，也可能命中 Markdown、内置屏显或原生兜底。
- **一轮结果分开报**：网络／流状态、每个工具结果、屏显状态分别显示。流 `complete` 不是工具成功，更不是已上屏。屏显归类为「屏显已更新 / 无新屏显 / 未匹配模板 / 渲染失败」四态。无新屏显或未匹配时可继续显示此前确认的画面，但必须标「仍显示此前画面」，不生成本轮快照；渲染失败时隐藏未确认输出或加错误遮罩，不把当前像素认作上一轮成功结果。传输成功后只允许重试**本地渲染**（用已解析的目标），不自动重发工具；传输失败保留已有可显示轮次信息，明确失败阶段。
- **画面与数据来源**：画布旁报告已上屏目标的独立来源。模板来源标「本地草稿 · 模板名 · 修订号」「云端模板 · 模板名」「Markdown」「内置屏显」「原生屏显」；数据来源标「本轮沙箱返回 · Render / 具名引用」「云端模板 Mock」「本地预览数据 / 空对象」「沙箱工具内容 / 入参」「本轮回复兜底」。设备经纬度本地叠加只另注「叠加设备环境」，不改变原模板标签，也不把整份数据重新归类为沙箱回包。
- **历史回看**：点击有新屏显的历史轮次，用当时成功上屏的渲染输入及其来源重新渲染，标「回放 · 第 N 轮」并可「返回实时」；这是重新渲染历史输入，不承诺逐帧录屏。回看期间不发送或派发模板 UI Action、不自动播报，不污染当前会话、轮次或实时画面元数据。

### 使用本地草稿联调

`--slug` 与 `--xml` 同给即混调（必要时 `--template-name` 显式指定模板名）。头部「已接入本地草稿：<模板名>」仅表示可参与选源，**不等于本轮命中草稿**；云端返回其他模板时说明「本轮未命中草稿」。沿用现有模板匹配与数据优先级，不扩大本地覆盖范围：

| 命中分支 | 模板来源 | 数据来源 |
|---|---|---|
| Render/具名引用匹配本地草稿 | 本地草稿（模板名、磁盘修订） | 有有效回包时「本轮沙箱返回」（Render / 具名引用）；否则「云端模板 Mock」或「本地预览数据 / 空对象」 |
| 云端返回其他模板 | 云端模板（模板名），注明「本轮未命中草稿」 | 本轮沙箱返回 / 云端模板 Mock / 空对象 |
| Markdown、内置 DSL、原生百科等 | Markdown / 内置屏显 / 原生屏显 | 实际内容来源（沙箱工具内容或本轮回复兜底），不称「本地草稿 + 真实业务数据」 |

- 混调**不提供 Mock 编辑面板**；改样例数据回「AIUI 模板预览」页。两个页面可并排留着比较。
- 磁盘更新时只刷新候选草稿，**不自动把已上屏的沙箱画面换回 Mock**：若当前显示 v5，提示「草稿已更新至 v6，当前仍为 v5，下次命中时生效」。开始解析本轮屏显时再读取一次宿主最新合法修订，修订和值作为同一快照进入渲染队列；文件读坏时保留上一个有效修订并提示，不归为沙箱执行失败。
- 云端定稿同名模板用**本地最新 XML + 云端下发 dataSource**；云端数据为空回落远端模板 `dataSourceMock`，再回落本地数据。预览始终**不自动写回**平台，保存仍走三道确认门禁；业务回包不自动转成 `dataSourceMock`。

### 沙箱宿主闭环能力（`--slug`）

远程调用一律经 CLI 同源代理复用本机登录态，浏览器侧不持有凭据：

- **多轮沙箱对话**：输入框或语音发起 `sandbox/chat`，逐帧展示回复、工具调用与结果；一轮结束才一次性定稿上屏（具名模板引用 > markdown > 3 套内置 `UiTool` DSL），本轮没有屏显工具且无自建模板时以完整 TTS 文案打开内核原生百科页。流式或落屏进行中拒绝新的对话或直调派发，并在日志记 warn。
- **`onUiAction` 网关回环**：`agent` 事件带 `query` 转沙箱对话，`desktop` 事件带 `toolCode` 走网关直调（`sandbox/direct/invoke`）；直调不回写对话 `sessionId`，不污染多轮上下文。本地模板预览页、历史回看、未连接或在途轮次时不向远程派发（本地写明「已捕获，未派发到沙箱」）。
- **TTS 播报**：回复自动合成语音，经同源音频令牌播放（外链音频在 COEP 下会被拦截）；播放按钮可重听，重播走缓存不重复合成。
- **语音输入（ASR）**：麦克风按 16kHz/16bit 单声道 WAV 采样后送一句话识别，识别文本回填输入框由用户确认发送；无麦克风或权限被拒时降级为手动转写输入。
- **摄像头与传图**：开关打开后 `getUserMedia` 实时取景，拍照把宽度 ≤480px 的缩略图写入内核 MEMFS 供模板读取；快门或「+」选图经 STS 上传 OSS 换取签名 `captureImageUrl`，随下一轮对话作为多模态输入（单张待发、≤10 MiB）。摄像头开关未开启时，内核触发的单次拍摄拍完即停轨。
- **设备设置与机型**：经纬度支持浏览器定位或手填，应用后同时注入模板 `dataSource` 与对话 `requestContext`；定位先查授权态——已拒绝立即提示不再发请求，超时按「未获授权」或「系统定位服务不可用」给出可操作指引并提示可手填兜底；可切换 S1（四键）/ G1（六键）按键面板，Home 键给出「已返回到首页」提示。
- **历史轮次与快照回放**：轮次时间线按轮保留问答、工具调用与屏显快照，点击某轮即回放该轮画面（画布标注回放中），「返回实时」恢复，可清空轮次。

```sh
# Skill 沙箱联调：拉取云端模板并接通对话/语音/传图
qianwen-device-cli --json skill aiui preview --slug "$SKILL_SLUG"
# 本地未保存草稿 × 云端沙箱真实数据（模板名与云端不一致时显式指定）
qianwen-device-cli --json skill aiui preview \
  --xml template.xml --slug "$SKILL_SLUG" --template-name v60-pour-over
```

其中对话、`onUiAction` 网关回环、TTS、ASR 与传图上传这条远程闭环只在 `--slug` 模式（含混调）生效，历史轮次快照依赖对话轮次。机型切换（S1/G1）、Home 键提示、经纬度「应用」注入本地 `dataSource`、摄像头取景与 ≤480px MEMFS 缩略图在纯本地 `--xml` 模式同样可用（照片/选图上传是对话附件，仍需 `--slug`）。云端沙箱与真实 WASM 都不等于真机验证，`deviceVerified:false` 始终成立。

## 保存模板（CLI）

**执行本节前必须完成上方「AIUI 创作确认门禁」**；即使用户提供完整 XML/JSON 或直接请求保存，也须先确认方案、展示真实预览并取得本轮保存授权。以下示例仅说明接口用法，不能整段自动执行，不能先保存再预览。

`skill aiui save <slug>` 支持两种互斥输入方式（均需 `--yes`，每次只保存一种内容）：
- **直读文件模式（推荐，免 XML 转义）**：`--name <name> --xml <xmlFile> [--template-id <id>] --yes` 或 `--name <name> --data <jsonFile> [--template-id <id>] --yes`（`--xml` 与 `--data` 互斥）。
- **JSON 输入模式**：`--input FILE --yes`（支持 `--input -` 从 stdin 读取），文件内含 `{name, templateId?, templateXml | dataSourceMock}`。

不传 `templateId`（或为 null）即创建，传服务端模板 ID 即修改。更新时 ID 与 `name` 来自保存回执或 `skill aiui list` 当前事实，不猜 ID、不用保存命令自动重命名。

- `name` 仅允许英文字母、数字、中划线，推荐英文 kebab-case（如 `weather-detail`）。它是模板引用标识，不是屏幕标题，中文文案可放 XML 或数据中；未指定名称时提议合法英文名，显式名称非法时请用户确认替代名，不静默转换、删字符或改名。
- 输入必须有 `name`，并且恰好提供 `templateXml` 字符串或 `dataSourceMock` JSON 对象/null；XML 与数据分两次保存，每次都须用户确认后附加 `--yes`。
- `meta` 由平台维护，CLI 拒绝保存；`description`、`config`、`dataSourceSchema` 等字段不支持写入，不放进输入文件。模板 ID 须为安全范围内的正整数。

1. 完成方案及真实预览确认，用户明确授权保存本轮 XML 后，准备与获确认草稿一致的 `template.json` 并创建（下方 XML 仅为用法示例）：

   ```json
   {"name":"weather-detail","templateXml":"<view width=\"100%\" height=\"100%\" flex-flow=\"column\"><label text=\"{{city}}\" font-size=\"24\" /></view>"}
   ```

   ```sh
   # 推荐直读 XML 文件（免 JSON 转义）：
   qianwen-device-cli --json skill aiui save "$SKILL_SLUG" --name weather-detail --xml template.xml --yes
   # 或使用 JSON 输入文件：
   qianwen-device-cli --json skill aiui save "$SKILL_SLUG" --input template.json --yes
   ```

2. 从回执取 `data.templateId`，准备与该轮预览一致的数据保存输入（示例 ID 必须替换为真实回执）。仅 XML 的授权不覆盖数据：说明拟保存数据并询问，停止等待用户单独授权后才执行下方数据保存命令：

   ```json
   {"templateId":123,"name":"weather-detail","dataSourceMock":{"city":"杭州"}}
   ```

   ```sh
   # 推荐直读数据 JSON 文件：
   qianwen-device-cli --json skill aiui save "$SKILL_SLUG" --name weather-detail --template-id 123 --data preview-data.json --yes
   # 或使用包装 JSON 文件：
   qianwen-device-cli --json skill aiui save "$SKILL_SLUG" --input data.json --yes
   qianwen-device-cli --json skill aiui list "$SKILL_SLUG"
   ```

3. 重查模板字段后再写屏显调用。XML 保存成功而数据保存失败时，模板已存在；保留真实 ID，不重新创建或自动删除回滚，不声称完整模板已保存。空 XML 交平台校验，数据 null 原样透传，不承诺清空语义；保存成功不代表真机显示已验证。

## 两条触发路径

1. **Skill 显式调用**：Skill 流程/模型决定何时调用 `ui_tool_name`，按上方契约选择模板并组织 dataSource。
2. **Hook 自动执行**：OpenAPI 与 MCP 工具均支持，通过 `ui_schema.json` 在 INPUT/OUTPUT 阶段按规则自动渲染；有序列表首个命中且产出非空动作结果的规则即返回，兜底条件放最后。

选定 Hook 模式时，转 [plugin-tool.md](plugin-tool.md) 的工具直出流程；`ui_schema.json` 可按该 Tool 域流程经用户确认后保存，不按普通模板文件处理。

## 设备门控

- S1 有屏显，默认生成 UI；
- G1/N1/N1pro 无屏显，不生成 UI、不用渲染工具；
- 耳机无屏无摄像头。

冲突按设备能力执行并向用户说明。

## 数据侧约束

- 模板为 waft-lite DSL 640×290 单页（XML + data JSON），页面所有绑定必须在 data 有值；
- 正文区 640×250，底部 40px 提示带系统独占；
- 字号档位固定 13 档：`10/14/16/18/20/22/24/28/32/36/40/44/58`（28/32/40/44/58 仅粗体字模，36 仅常规体，其余两体；非档位值回退默认 14，见 [aiui/dsl/reference/attr-style.md](aiui/dsl/reference/attr-style.md)）——文案长度设计须考虑这些限制。

## 平台维护文件

`tool_schema.json` / `meta.json` 由平台维护，不直接编辑；改工具引用=改 SKILL.md。`ui_schema.json` 是 Tool 域的 Hook 配置，按工具直出流程经用户确认后通过 `skill file apply` 保存。模板字段是稳定合同：改模板须走 UI 域，改完重取事实。

## 消歧

CLI 的 `skill template list/create` 是 **Skill 脚手架模板**，与 AIUI 屏显模板无关。`skill aiui list <slug>` 查询已入库屏显模板，原样返回模板事实（含 `templateXml` 全文与 `dataSourceMock` 字段合同），供写调用契约与改模板取基底；`skill aiui save` 保存已有 XML 或数据，支持创建/更新。模板首页设置、删除与元信息维护仍须去平台操作，CLI 不执行。

## 本地创作资料（按需加载，不通读）

DSL 创作知识已随本技能包分发（来源：平台 waft-ui 资料包），按命中条件只读对应文件：

| 维度 | 命中条件 | 文件 |
|---|---|---|
| 开发指南 | 编写/生成 templateXml 与 dataSource | [aiui/dsl/authoring-guide.md](aiui/dsl/authoring-guide.md) |
| 能力速查 | 标签/属性是否支持的紧凑清单 | [aiui/dsl/capability-matrix.md](aiui/dsl/capability-matrix.md) |
| 渲染陷阱 | 静默失效排错（错 URI/属性不报错） | [aiui/dsl/rendering-pitfalls.md](aiui/dsl/rendering-pitfalls.md) |
| DSL 索引 | 低频属性/绑定/事件细节定位 | [aiui/dsl/README.md](aiui/dsl/README.md) |
| 布局配方 | 卡片/图文行/列表/居中/遮罩等成型布局 | [aiui/dsl/patterns/_index.md](aiui/dsl/patterns/_index.md) |
| 模板修改 | 改已有模板（基底逐字保留纪律） | [aiui/workflows/template-modify.md](aiui/workflows/template-modify.md) |
| 界面图输入 | 照界面图生成/判定图片可用性 | [aiui/inputs/image-to-page.md](aiui/inputs/image-to-page.md) |
| 列表页 | recycle-view/滚动/三栏列表 | [aiui/features/list-page.md](aiui/features/list-page.md) |
| 媒体资产 | image/gif/frame-set/图片 URL/封面 | [aiui/features/media-assets.md](aiui/features/media-assets.md) |
| 按键跳页 | 按键跳已有页面/上报业务话语 | [aiui/features/page-nav.md](aiui/features/page-nav.md) |
| 完整页面示例 | 需要整页基底、数据合同与交互组织参考 | [aiui/examples/_index.md](aiui/examples/_index.md) |

**写 `templateXml` 之前**：先过一遍[渲染陷阱](aiui/dsl/rendering-pitfalls.md)和[完整页面示例](aiui/examples/_index.md)（命中同类整页则直接复用基底并保留绑定），避免先凭经验手写、出错后再盲试。怀疑某条 DSL 特性不生效时，优先写最小对照用例定位，不直接手改本目录下的 DSL 投影文档。

已知具体问题时直接读对应文件：横排「字段名 + 当前值」看[表单行](aiui/dsl/patterns/07-form-row.md)，按键焦点的顺序或组件标识看[焦点属性](aiui/dsl/reference/attr-focus.md)，不必先读 DSL 总索引。只有不确定哪篇覆盖该问题时才查索引；纯文字普通卡片按开发指南即可。资料路径相对本文件目录；DSL 内部索引路径相对 `aiui/dsl/`。
