# Skill 模块引导

Skill 是以 SKILL.md 为核心的文件工作区。先读平台模型与交互规则，再按任务选场景；编写 SKILL.md 本身遵循「SKILL.md 编写规范」；命令字典与安全边界文末备查。

## 平台模型

- **工作区**：SKILL.md 是核心交付文件，可含附属文件；`tool_schema.json` 由平台按 SKILL.md 的工具引用自动生成，只读、禁编辑、禁重命名删除。改工具引用=改 SKILL.md。
- **双层 slug**：用户填 displaySlug（字母开头、字母/数字/连字符、创建后不可改）；服务端加系统前缀生成完整 slug，**所有接口用完整 slug**（来自 `skill list`/`skill create` 响应的 `slug` 字段）。
- **屏显（AIUI）**：独立设计 AIUI 无需先创建 Skill；`skill aiui preview` 提供两个工作台——仅 `--xml` 的「AIUI 模板预览」（选场景/改数据/验画面）与 `--slug` 的「Skill 沙箱联调」（确认目标/发起一轮/核对工具及上屏结果，可加 `--xml` 接入本地草稿混调），均在真实 Waft-Lite WASM 运行，`--json` 同时交付 PNG 和 `previewUrl`。登录前置见[登录与身份](../SKILL.md#登录与身份)。查已入库模板用 `skill aiui list`，从 `templateXml/dataSourceMock` 取真实基底；用户确认后才用 `skill aiui save --yes`。**区分三种动作**：工作区创建/导入（平台入口上传压缩包，或已有 OSS objectKey 时 `skill import --oss-file-path`，不是发布）、基线模板入库（首次沙箱可联调的前提，没有模板时经用户确认先登记一份本地验证过的基线）、混调后更新（末尾保存本轮确认过的改动，按原模板 ID）。保存工作区不等于发布，也不等于真机验证。保存及创作边界见 [aiui.md](aiui.md)；与脚手架 `skill template` 无关。
- **创建来源**：空白创建、模板创建、OSS 导入、复制；Agent 插件自动生成的 Skill 其 SKILL.md 只读、禁复制。
- **版本状态机**：`WAIT_PUBLISH → REVIEWING → PUBLISHED / REJECT_PUBLISH`。候选版本创建后待提审；提审进 REVIEWING（返回 approvalId）；审核通过自动上线，拒绝可重新提审；存在 REVIEWING 版本时拦截再次提审，须先撤回。
- **发布四步流水线**：格式校验 → 安全扫描（+并行隐私检测）→ 创建版本+填表提审 → 审核。检查是硬门槛，任何违规无绕过。**CLI 只覆盖前两步（S3 发布前检查）**；创建版本、提审、撤回、工作区恢复、下架申请已交回平台，对应命令调用即返回 `PLATFORM_ONLY` 并给出平台地址。
- **平台操作地址**：`{origin}/aistudio/skill-editor?slug=<完整slug>`（`skill list`/`skill get` 的 `platformUrl` 字段）。平台无提审/下架直达路由，须在编辑器页面内操作。
- **可见性**：公开/私有/企业；发布到公开或企业后范围**永久锁定**，个人转出不可逆。

## 交互与确认规则

**前置澄清**：必要输入缺失时先向用户提问，不得猜测默认值往下执行；只问缺失项。创建前确认**创建方式**（空白/模板/导入/复制）、name/slug、description 意图。

- **A 必须由用户提供的事实**：OSS objectKey（已有上传结果，非 URL、非本地文件）。提审所需的可见性、私有目标设备、公开市场四字段（shortIntro/intro/categoryCode/icon）、隐私协议、下架原因与版本号均由平台页面收集，CLI 不再询问。
- **B 助手提案、用户拍板**：SKILL.md 内容按编写规范起草后**整体经用户确认**再提交；文件动作批；工具引用选择（code 必须来自真实查询，不猜别名）。
- **C 高影响操作显式同意**：create、update、file apply、delete、import --overwrite、aiui save、tools refresh/publish 须用户明确同意后才附加 `--yes`；未确认时在发起请求前拒绝。AIUI 创作/修改先按 [AIUI 创作确认门禁](aiui.md#aiui-创作确认门禁) 展示方案并停等，再制作本地草稿和真实预览；展示本轮画面后再次停等，取得本轮效果确认及具体保存授权才可写回。CLI 与 UIAgent 共用门禁，保存示例不是执行授权。
- **D 副作用事先告知**：privacy detect 会更新服务端 privacyDraft，非只读；tools refresh 等同一次保存；可见性发布到公开/企业后永久锁定；平台侧恢复历史版本会丢当前工作区。
- **E 失败交互**：`AUTH_REQUIRED` 见[登录与身份](../SKILL.md#登录与身份)；`PLATFORM_ONLY` 按[公共约定](../SKILL.md#公共约定)交付 `error.details.platformUrl`，引导用户去平台操作，不尝试绕过；扫描 FAIL/EXCEPTION 报告用户不自动重试；导入部分失败列 detail 明细由用户处置；删除门禁不满足时说明前置动作（去平台撤回/下架），不绕过。

## 屏显模式选择

用户在接入/编辑 Skill 时希望上屏或工具结果自动上屏/播报，先确认触发方式：

- **未指定模式**：先说明下表两种方式的差异与适用场景，请用户选择；不代为默认选择，不用平台答疑代替模式澄清。
- **已指定模式**：直接进入对应引导，不重复询问；不自行叠加两条触发路径，避免重复上屏或播报。

| 模式 | 触发方式与适用场景 | 去哪 |
|---|---|---|
| Skill 显式调用 | Skill 流程/模型决定何时调用 UI 工具、选择模板并组织 dataSource；适合按对话上下文选页面或整理展示数据 | [aiui.md](aiui.md) |
| Hook 自动执行（工具直出） | 工具调用前 INPUT / 调用后 OUTPUT 按规则自动上屏 RENDER 或播报 SPEAKER；OpenAPI 与 MCP 工具均支持，适合直接按工具入参/原始结果驱动动作 | [plugin-tool.md](plugin-tool.md) → tool-direct-output.md |

**判别口径**：画面内容能否由「某一个工具的入参或原始出参」直接决定？能 → Hook；不能（要按对话上下文选页、加工数据或跨轮切换页面）→ 显式调用。

- **选 Hook 前先确认**：没有工具调用就不触发（请求须带 Skill 上下文）；有序规则首个命中即返回，同轮多页面切换不好表达；官方工具（`official=true`）的 dataSource 被平台屏蔽为空，拿不到三方原始数据；`condition`/`template` 写错不报错、只静默失效。细则由 plugin-tool.md 跨引 tool-direct-output.md。
- **选显式调用要接受的代价**：多一轮模型生成动作参数，RT 更高，模型可能漏调或改写参数；换来按语义选页与数据加工能力。Hook 在 OUTPUT 命中 SPEAKER 时上游跳过后续模型轮次直接结束本轮，这是它的 RT 收益来源。

涉及上屏时，两种方式共用当前 Skill 下的 AIUI 模板；仅创建/编辑模板时直接走模板管理，不要求选择触发模式。Hook 配置保存在 `ui_schema.json`，须按 Tool 域指引经用户确认后保存。

## 场景剧本

### S1 创建与编辑 Skill

前置澄清：创建方式、name/slug、description 意图（决定召回）。

```sh
qianwen-device-cli --json skill create --input skill.json --yes    # 取响应完整 slug
# 或从模板：
qianwen-device-cli --json skill template list
qianwen-device-cli --json skill template create --input template-create.json
qianwen-device-cli --json skill files "$SKILL_SLUG"
qianwen-device-cli --json skill file get "$SKILL_SLUG" SKILL.md
# 按「SKILL.md 编写规范」起草，用户确认后整批提交：
qianwen-device-cli --json skill file apply "$SKILL_SLUG" --input file-actions.json --yes
```

有 AIUI 的创作分支：先按 [aiui.md](aiui.md) 设备门控判断是否需要 UI；S1 有屏，G1/N1/N1pro 与耳机无屏，不自动生成 UI。**新建带 AIUI 的 Skill 主旅程**：本地模板预览验证 XML/样例数据（仅 `--xml`）→ 创建/导入 Skill 到平台工作区（不是发布；上传未完成不虚构 slug）→ 取响应完整 slug 并核验目标模板基线（导入已带模板直接核验；没有时经用户确认先登记本地验证过的基线模板，模板未入库给明确检查点，不宣称已具备模板级联调条件）→ 纯沙箱（`--slug`）跑已入库基线 → 改本地草稿用 `--slug + --xml` 混调复验 → 经授权保存到平台。含 AIUI 时，让助手 Read PNG，用户打开模板预览页实际操作，再按反馈修改草稿；本地未验不催用户上传。只有用户确认后的平台保存才用 `skill aiui save --yes`，保存后重查真实字段合同。仅设计/修改模板不强制选择显式或 Hook 触发模式。

分支判断：保存 SKILL.md 会触发重新校验；工具引用写入后 `tool_schema.json` 由平台更新，不手改。单文件下载用 `skill file download`（0600、不覆盖）。工具可选：纯提示词 Skill 合法——无工具引用时 `tool_schema.json` 为 null，格式校验不强制引用工具，同样走完整发布流水线（校验→扫描→版本提审→审核）。

```json
// skill.json
{ "name": "天气查询", "description": "查询天气。Use when: 用户问天气。Trigger: 今天天气怎么样。Do NOT use for: 历史气候研究。", "slug": "weather" }
// template-create.json
{ "templateId": "TEMPLATE_ID", "slug": "weather", "name": "天气查询" }
// file-actions.json（写入 ui_schema.json 时服务端要求同时提供 fileName 字段）
{ "actions": [{ "action": "update", "filePath": "SKILL.md", "content": "---\nname: 天气查询\ndescription: ...\n---\n..." }] }
```

### S2 导入与复制

前置澄清：objectKey 来源（用户已完成上传）；是否覆盖同名。

```sh
qianwen-device-cli --json skill import --oss-file-path "$OSS_OBJECT_KEY"
qianwen-device-cli --json skill import --oss-file-path "$OSS_OBJECT_KEY" --overwrite --yes
qianwen-device-cli --json skill copy "$SKILL_SLUG" --name 副本名称
```

分支判断：导入只接收已有 OSS objectKey，不接完整 URL、不做本地上传；外层成功不代表全部成功，逐项 detail 有失败即退出 1；`--overwrite` 覆盖已有 Skill 必须同时 `--yes`。复制仅限本人普通 Skill，Agent 来源禁复制。

### S3 发布前检查

```sh
qianwen-device-cli --json skill validate start "$SKILL_SLUG"
qianwen-device-cli --json skill validate status "$SKILL_SLUG"      # verdict 按明细逐项判定；WARN 不阻断、FAIL 阻断
qianwen-device-cli --json skill scan start "$SKILL_SLUG"
qianwen-device-cli --json skill scan status "$SKILL_SLUG"          # 轮询至全部 PASS；FAIL/EXCEPTION 即失败
qianwen-device-cli --json skill privacy detect "$SKILL_SLUG"       # 同步检测，更新 privacyDraft
```

分支判断（格式校验违规分流）：

- **TOOL_UNDEBUGGED**（工具未调试）→ 先去调试，见 [plugin-tool.md](plugin-tool.md) 的 `tool call`（同步链路，与沙箱直调的区分见 [debug.md](debug.md) S4）。
- **PUBLISH_PLUGIN**（依赖插件未发布）→ `skill tools publish "$SKILL_SLUG" --input plugin-codes.json --yes`（`plugin-codes.json` 示例：`{"pluginCodes":["PLUGIN_CODE"],"comment":"发布说明"}`）发布显式选择的插件；**必须在安全扫描之前**，成功后重跑校验+扫描。
- 扫描是异步触发：旧 PASS 不能当新扫描通过，改文件后重新 start；不提供自动 wait。
- 轮询建议：前端每 3s 轮询、无超时上限且 FAIL 不停轮询；CLI 不复制该行为——建议间隔 3s 轮询 `skill scan status`，语义以 scanVerdict 为准：verdict=failed（FAIL/EXCEPTION）即停并报告用户，passed 才推进下一步，不无限等待。
- 隐私检测结果写服务端 privacyDraft，提审只读快照——**改文件/工具后必须重测**。

### S4 版本与提审

**提审已交回平台**：创建候选版本、提交审核、撤回审批都不在 CLI 执行，调用即返回 `PLATFORM_ONLY` 与平台地址。CLI 在本场景只做版本查询。

```sh
qianwen-device-cli --json skill version list "$SKILL_SLUG"     # 查版本号与状态，供用户去平台提审时填写
qianwen-device-cli --json skill get "$SKILL_SLUG"              # 取 platformUrl 交给用户
```

平台操作：打开 `platformUrl`（`{origin}/aistudio/skill-editor?slug=<完整slug>`），在编辑器内创建版本并填表提审。可见性、公开四字段（shortIntro/intro/categoryCode/icon）、隐私协议、私有目标设备均由平台页面收集。

分支判断：`REVIEWING` 只是提审状态，**不是上线**，上线以审批结果为准；拒绝后可在平台重新提审（重测隐私）；存在 REVIEWING 版本时平台拦截再提审，须先在平台撤回。可见性公开/企业发布后永久锁定，提醒用户确认后再提交。CLI **不自动发布**，也不代替用户填表。

公开字段来源（供用户在平台填写时参考）：categoryCode 用 `skill categories` 查询公开市场类目字典（取 `code` 值，不猜编码）；icon 为 OSS objectKey——可复用已有 Skill 的 icon（`skill get` 返回签名 URL，取其中 objectKey 部分回填），新图标上传走门户页面，CLI 不上传（不引入 OSS SDK）。

### S5 迭代与回滚

迭代：改文件（file apply）→ 重跑校验/扫描/隐私（S3）→ 去平台创建新版本并提审（S4）。工具版本变化用 `skill tools refresh "$SKILL_SLUG" --yes`（等同一次保存，changed=true 时重新读取文件并重新校验）。**迭代已有线上 Skill 的 AIUI 主旅程**：直接纯沙箱（`--slug`）用现有模板复现问题 → `skill aiui list` 取已入库模板的 `templateXml/dataSourceMock` 落成本地基底（保留真实模板名和 ID）→ 修改本地稿并混调（`--slug + --xml`）→ 经授权按原模板 ID 保存（`skill aiui save --template-id`，不重新创建）；保存后重查模板，如需确认平台基线也能用新模板，再纯 `--slug` 复验。只定位问题可停在沙箱；只调布局或空态可单独回模板预览，不强制跑一轮业务。

```sh
qianwen-device-cli --json skill version list "$SKILL_SLUG"     # 定位历史版本号
qianwen-device-cli --json skill get "$SKILL_SLUG"              # 取 platformUrl
```

分支判断：**工作区恢复已交回平台**，`skill version restore` 调用即 `PLATFORM_ONLY`。平台侧恢复把历史版本写回工作区草稿，**丢当前本地修改不可恢复**，不自动发布、不改线上；恢复后须重跑 S3 再去平台提审。

### S6 下架与删除

```sh
qianwen-device-cli --json skill get "$SKILL_SLUG"              # 取 platformUrl，下架申请去平台提交
qianwen-device-cli --json skill delete "$SKILL_SLUG" --yes
```

分支判断：**下架申请已交回平台**，`skill offline` 调用即 `PLATFORM_ONLY`；平台提交的是下架申请（运营审核），非立即下架，企业已挂载禁下架。delete 仍在 CLI，发送二次确认字段 confirmSlug；门禁顺序：reviewing 先去平台撤回审批、published 先去平台下架、上过公开广场/行业平台永久禁删。真机运行证据以会话日志为准，见入口 SKILL.md 的真机验证流程。

## SKILL.md 编写规范

起草 SKILL.md 时遵循（平台官方创作规范）：

- **frontmatter**：生成/修改只针对 name/description 两字段，**其余字段保留不动**；单行普通标量，真实非空；name ≤50 字贴合意图。
- **description 四段式**（决定召回，召回失败优先改它）：一句话定位 + `Use when:` 场景 + `Trigger:` 触发话术短语 + `Do NOT use for:` 排除场景。
- **工具引用唯一格式**：`` `pluginCode.toolCode`(参数) ``——反引号只包完整 code，参数括号在外；字符串双引号、数字/布尔不加、无参保留 `()`；全文所有位置统一。code 只能来自真实工具查询，不猜别名；参数名/类型/必填以真实 inputSchema 为准。版本后缀由 `skill tools refresh` 维护，不手写。
- **每个工具写前后置**：场景、前置状态、入参来源、失败话术与停止位置、成功后流转；同一工具全文一种口径。
- **体量与组织**：≤50000 字符、≤2000 行；「最小完整」原则——满足意图前提下最小化，不堆可选功能；用户技能执行逻辑全放根 SKILL.md，超限先精简。
- **章节顺序**：全局规则 → 能力概览/状态转移 → 工具 → 按意图组织的使用模式 → DO/DON'T → 多通道输出格式 → 异常处理 → examples（末尾必有，≥2 个正反兼有，取自真实场景）。
- **质量红线**：承诺门控（工具成功前不说"已设置"）；异常即停不靠其他工具补救；不写 cron/定时/后台计时/被动事件驱动；数据真实不编造字段；不泄露内部工具名/slug；静态检查≠设备验证。
- **屏显边界**：Skill 调起 AIUI 模板的调用契约、设备门控与数据约束见 [aiui.md](aiui.md)；模板设计属 UI 域，已有 XML/数据的保存走 `skill aiui save`，不把模板作为普通 Skill 文件写入。

## 最小完整 SKILL.md 范例

以下为完整天气查询 Skill 示范，遵守「最小完整」原则与 ≤50000 字符体量上限，章节顺序与编写规范一致。范例中工具 code 为示意占位，实际编写必须替换为 `skill tools list` 真实查询返回的 code，参数以真实 inputSchema 为准。

```markdown
---
name: 天气查询
description: 查询国内城市实时天气与未来预报。Use when: 用户询问某城市天气、气温、降雨或是否带伞。Trigger: 今天天气怎么样；杭州明天下雨吗。Do NOT use for: 历史气候研究、境外城市天气。
---

# 天气查询

## 全局规则
- 用简体中文口语化播报，温度用摄氏度，播报不超过 3 句。
- 工具成功前不说"已查到"；失败即停并说明原因，不编造数据、不换工具补救。
- 播报中不向用户提及内部工具名或 slug。

## 能力概览
- 实时天气：指定城市当前温度、天气现象、风力。
- 未来预报：未来最多 3 天的高低温与降雨概率。
- 状态转移：待明确城市 → 查询中 → 播报完成 / 查询失败（终态，不再继续）。

## 工具
### `weatherPlugin.getWeather`(city, days)
- 场景：用户询问某城市天气或未来降雨。
- 前置状态：城市已明确；缺失时先问"想查哪个城市？"，不猜默认城市。
- 入参来源：city 取自用户话术（字符串，双引号）；days 取自用户意图（数字，默认 1，最大 3）。
- 调用示例：`weatherPlugin.getWeather`(city="杭州", days=1)
- 失败话术与停止位置："天气查询失败，请稍后再试。"说完立即结束本轮，不重试、不编造。
- 成功后流转：按使用模式播报数据，可追问是否需要未来几天。

## 使用模式
### 问今天天气
1. 提取城市；缺失先问清。
2. 调 `weatherPlugin.getWeather`(city="杭州", days=1)。
3. 成功后播报："杭州今天多云，18 摄氏度，微风，适合出行。"

### 问未来几天
1. 确认城市与天数（不超过 3 天）。
2. 调 `weatherPlugin.getWeather`(city="杭州", days=3)。
3. 逐日播报高低温与降雨概率；降雨概率高时提醒带伞。

## DO / DON'T
- DO：城市缺失先提问；只播报工具返回的数据；失败即停。
- DON'T：编造温度或降雨；失败后继续查其他城市；承诺"明早自动提醒"等定时/后台行为。

## 异常处理
- 工具返回失败或超时：播报"天气查询失败，请稍后再试"，结束本轮。
- 城市无法识别：请用户确认城市名，不用猜测值调用。
- 用户问境外城市或历史气候：说明不支持该场景，不调用工具。

## examples
- 正例：用户"杭州今天天气怎么样？"→ 调 `weatherPlugin.getWeather`(city="杭州", days=1) → 成功 → "杭州今天多云，18 摄氏度，微风。"
- 正例：用户"北京这几天会下雨吗？"→ 调 `weatherPlugin.getWeather`(city="北京", days=3) → 成功 → "北京明天小雨，降雨概率 60%，出门记得带伞；后两天多云。"
- 反例：用户"1998 年今天杭州天气如何？"→ 命中 Do NOT use for（历史气候）→ 不调用工具，说明不支持历史气候查询。
- 反例：工具调用失败 → 播报"天气查询失败，请稍后再试"并停止；不说"已查到"，不编造数据。
```

纯提示词变体：不引用任何工具时省略「工具」节（此时 `tool_schema.json` 为 null），其余章节保留，同样走完整发布流水线。

## 命令字典

| 命令 | 用途 |
|---|---|
| `skill list` | 分页查询 Skill，含 platformUrl 门户链接。 |
| `skill get` | 按完整 slug 查看详情，含 platformUrl 门户链接。 |
| `skill files` | 读取 Skill 文件树。 |
| `skill file get` | 读取指定文件的内容。 |
| `skill file apply` | `SLUG --input FILE --yes` 批量提交 update/delete/rename 文件动作。 |
| `skill file download` | `SLUG PATH --out FILE` 下载单文件到本地新文件（0600，不覆盖）。 |
| `skill create` | `--input FILE --yes` 创建 Skill，返回服务端完整 slug。 |
| `skill update` | `SLUG --name NAME --description TEXT --yes` 快捷修改基础信息。 |
| `skill copy` | `SLUG [--name NAME] [--description TEXT]` 复制本人普通 Skill。 |
| `skill delete` | `SLUG --yes` 删除 Skill（发送二次确认字段）。 |
| `skill template list` | 查询 Skill 模板列表。 |
| `skill template create` | `--input FILE` 从模板创建 Skill。 |
| `skill aiui preview` | `--xml FILE [--data FILE]` 前台工作台；`--json` 返回 URL 和 PNG；`--snapshot --out FRAME.png` 只截帧。三态及参数见 [AIUI](aiui.md)，登录前置见[登录与身份](../SKILL.md#登录与身份)。 |
| `skill aiui list` | `SLUG` 查询已入库 AIUI 屏显模板，原样返回（含 templateXml/dataSourceMock）；与脚手架 `skill template` 无关。 |
| `skill aiui save` | `SLUG (--input FILE \| --name NAME --xml\|--data FILE [--template-id ID]) --yes` 保存 XML 或数据；无 templateId 创建、有 ID 修改；名称仅允许英文字母、数字、中划线，步骤见 aiui.md。 |
| `skill options` | 查询可见性/适用设备等选项。 |
| `skill categories` | 查询公开市场类目字典（提审 categoryCode 来源）。 |
| `skill import` | `--oss-file-path KEY` 导入已上传 OSS 的压缩包；`--overwrite` 需同时 `--yes`。 |
| `skill validate start` / `skill validate status` | 触发/查询格式校验（passed 为字符串）。 |
| `skill scan start` / `skill scan status` | 触发/查询安全扫描与判定。 |
| `skill privacy detect` | 同步敏感权限检测（更新服务端 privacyDraft）。 |
| `skill tools list` | 查询工具候选。 |
| `skill tools refresh` | `SLUG --yes` 刷新引用工具版本。 |
| `skill tools publish` | `SLUG --input FILE --yes` 发布显式选择的引用插件。 |
| `skill version create` | **已交回平台**：`SLUG` 调用即 `PLATFORM_ONLY`，返回平台地址。 |
| `skill version list` | `SLUG` 分页查询版本与状态（保留可用）。 |
| `skill version restore` | **已交回平台**：`SLUG` 调用即 `PLATFORM_ONLY`，返回平台地址。 |
| `skill publish` | **已交回平台**：`SLUG` 调用即 `PLATFORM_ONLY`，返回平台地址。 |
| `skill approval cancel` | **已交回平台**：`SLUG` 调用即 `PLATFORM_ONLY`，返回平台地址。 |
| `skill offline` | **已交回平台**：`SLUG` 调用即 `PLATFORM_ONLY`，返回平台地址。 |

## 安全与 wire 边界

- `skill delete` 发送二次确认字段 `confirmSlug`（与 slug 相同），`--yes` 在请求前检查。
- `skill import` 仅支持已上传 OSS 的 `objectKey`；本地文件上传能力暂停，不猜测上传接口。`--overwrite` 覆盖已有 Skill，必须同时 `--yes`。
- 提审在平台完成：公开信息（`intro`/`categoryCode`/`icon`）与隐私协议由平台页面收集；`REVIEWING` 只是提审状态，不是上线，上线以审批结果为准。
- `skill version create`/`version restore`/`publish`/`approval cancel`/`offline` 调用即返回 `PLATFORM_ONLY`（退出 1），**零请求、不创建客户端**，`error.details.platformUrl` 给出平台编辑器地址。命令与 `<slug>` 参数保留以便帮助可查，业务 option（`--version`/`--input`/`--reason`/`--comment`/`--yes`）已移除。
- `skill privacy detect` 是同步检测且会更新服务端 `privacyDraft`，不是只读查询。
- `skill validate status` 的 verdict **以校验明细为判据**：任一校验项带 violations（含 PUBLISH_PLUGIN / TOOL_UNDEBUGGED）或 result=FAIL 即阻断，WARN 不阻断。latest 接口的 `passed` 表示法与 start 不同（实测 `"1"` 对 `"true"`），不以该字符串判定；无明细时仅 start 口径的 `passed="true"` 判通过，其余保守 pending。
- 平台侧下架提交的是申请（运营审核），非立即下架；撤回审批只取消审批，不删除版本。
- 平台侧工作区恢复只写回草稿，不自动发布；创建版本只生成候选版本。
- `skill file download` 输出 0600、不覆盖已有文件，父目录须存在。
