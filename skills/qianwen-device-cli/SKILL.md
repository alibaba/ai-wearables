---
name: qianwen-device-cli
description: 千问 AI 硬件开放平台开发者指引与 CLI（qianwen-device-cli）。Use when：登录开发者账号、接入插件/工具、创建或编辑 Skill、设计或预览 AIUI 屏显、沙箱调试、发布前检查、登记或绑定设备、真机验证、查询运行日志、平台答疑或环境自检（doctor）。Trigger：只要请求涉及千问开放平台的眼镜 Skill、平台报错码（如 TOOL_UNDEBUGGED、PUBLISH_PLUGIN）或设备日志，即便用户没有说要用 CLI，也应主动使用本技能判断下一步；Hook 模式、工具直出和 ui_schema.json 也走本技能。Do NOT use for：替代平台 UI 创作助手进行创作对话、在 CLI 完成 Skill 提审/撤回/工作区恢复/下架申请（已交回平台，须引导用户去 platformUrl 操作）、触发真机对话（由用户对眼镜说话发起），或翻本地源码仓追错误文案/调用链找根因（排障只以 CLI 返回与平台门户为准）。
---
# 开放平台 CLI 操作

本技能帮助开发者在千问 AI 硬件开放平台接入能力、验证效果和定位问题，并区分 CLI 可办与需回平台处理的动作。
按[旅程路由](#旅程路由)选择模块：插件与工具、Skill 与 AIUI、沙箱调试、运行日志、设备与真机、平台答疑；CLI 本身有问题则看[环境自检](#环境自检)。

## 版本检测与升级（同会话首次必跑）

**命令已安装同样要跑版本检测**。**同会话同一执行环境仅检查一次**：已检查过就复用结论；换终端、换机器或用户明确要求时才重查。

1. 取当前版本：`qianwen-device-cli --cli-version`。命令不存在时，确认本机 Node.js **18.17.0 或更高版本**、有 npm 且能访问 npmjs（终端用户无需克隆仓库或自行构建），征得用户确认后执行全局安装，再验证命令与版本：
   ```sh
    npm install -g qianwen-device-cli --registry=https://registry.npmjs.org
    qianwen-device-cli --help
    qianwen-device-cli --cli-version
   ```
2. 检测最新版本：`qianwen-device-cli --json upgrade`（只读），读 `data.current` / `data.latest` / `data.upgradeAvailable`。CLI 内部已按 SemVer 逐段数值比较，助手不再自行比字符串。
3. `upgradeAvailable` 为 `true`：展示 `current`/`latest` 与 `data.upgradeCommand`，**征得用户确认后**才执行；为 `false`：已是最新，不再提升级。执行后用 `qianwen-device-cli --cli-version` 复核版本等于 `latest`。
4. 检测失败（`UPGRADE_CHECK_FAILED`）或禁网：说明「最新版本未核实」，继续已证实可用的任务（包括仅 `--xml` 的离线预览），**不当作已最新**，不反复重试。

不自动安装、不自动升级、不改 PATH 或 shell 配置文件。目标环境（预发/正式）由所安装的版本决定，用 `doctor` 的 `cli` 项确认；`-V` / `--cli-version` 是 CLI 自身版本，子命令的 `--version` 用于传业务版本号。


| 命令        | 用途                                                                  |
| --------- | ------------------------------------------------------------------- |
| `upgrade` | 检测 npm 最新版本（只读），输出 current/latest/upgradeAvailable 与升级命令。          |
| `doctor`  | 只读自检环境（版本与目标环境、Node、凭据与登录态、AIUI 预览器、安装与可升级状态），逐项输出 ok/warn/missing。 |


## 登录与身份


| 命令            | 用途                    |
| ------------- | --------------------- |
| `auth login`  | 通过系统浏览器和 PKCE 完成千问登录。          |
| `auth status` | 查询当前身份摘要。             |
| `auth logout` | 清除本机保存的凭据（不影响浏览器登录态）。 |


- 平台业务命令需要登录时，先用 `qianwen-device-cli auth status` 确认身份；未登录或凭据失效时，引导用户执行 `qianwen-device-cli auth login`，不自动登录。首次登录会自动创建开发者账号，无需单独注册。
- 命令返回 `AUTH_REQUIRED` 时按上述身份流程处理；凭据失效不会自动续期。
- 仅 `--xml` 的纯本地「AIUI 模板预览」不执行 `auth status`，无需登录、slug 或 `--yes`，也不用先创建 Skill 或保存平台模板。带 `--slug` 的「Skill 沙箱联调」（含 `--xml` 混调）复用本机登录态，联调前按上述流程确认身份。
- `upgrade` 和 `doctor` 不需要先登录；`doctor` 自行探测身份，不需要先执行 `auth status`。
- `auth status` 返回 `{ isLogin, nickname?, accreditStatus? }` 等身份摘要；账号类型（个人/企业）以平台账号信息为准，设备登记二维码命令自动复用，无需用户手工传入，缺失时不影响其他命令的身份确认。真机设备绑定上限（个人 5 台、企业 15 台，见 references/device.md）同样按账号类型判定，不影响沙箱调试与其他能力。

## 执行前置

1. 执行 CLI 前先按[版本检测与升级](#版本检测与升级同会话首次必跑)检查，再按[登录与身份](#登录与身份)确认是否需要登录。
2. 远端业务标识：完整 Skill slug（含系统前缀）、插件 code、工具 unionCode **一律来自 list/create 响应**，不猜、不用用户填的 displaySlug。纯本地预览只使用用户的 XML/JSON 路径；`--slug` 线上或混调预览的 slug 同样取自响应事实。
3. 按旅程路由选模块。做 AIUI 或工具直出时，先经主模块确认设备能力、触发方式或保存授权，不能用 DSL 片段代替这些判断；仅查 DSL 语法时可[直接查资料](#模块引导按任务按需阅读)。
4. **AIUI 创作或修改必须停等确认**：经 skill.md 进入「AIUI 创作确认门禁」，依次完成方案确认、真实预览确认、具体保存授权；方案获批只允许制作本地预览。不得将“帮我改好”、催促、助手自行添加 `--yes` 或选择 UIAgent 路径视为跳过门禁的授权。
5. **排障边界（硬规则）**：只能基于 `qianwen-device-cli` 返回的 JSON 与平台门户（platformUrl）做判断。调试/报错后禁止翻本地源码仓或服务代码去 grep 错误文案、追调用链、猜根因——即使本机就有这些项目源码。工具失败时按 debug.md E 节如实转述 CLI payload 里的 error/message/maPattern/tts/traceId，交用户决定；确需定位根因，先问用户。

## 旅程路由

按用户意图直达模块场景（S# 为对应引导文件中的场景剧本标题）：


| 用户意图                           | 去哪                                                                                  | 判别与前置                                                                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 调试 / 预览 / 预览&调试 / 调试预览 / debug / 测试（泛化入口） | 按本地/平台分流：[skill.md](references/skill.md) / [device.md](references/device.md) / [debug.md](references/debug.md) | **先判状态再动手**：① **本地开发中**（有本地 XML/草稿、尚未上平台或仅验证本地改稿）→ 直接打开**本地模拟器**（`skill aiui preview --xml FILE [--data FILE]`）；② **Skill 已保存在平台**（已有完整 slug）→ **先询问用户选「真机调试」还是「沙箱调试」**（当轮已明确指定则直接进入）。选**真机**走 [device.md](references/device.md) S3/S6 + [log.md](references/log.md) S5；选**沙箱**优先打开**云端沙箱模拟器**（`skill aiui preview --slug <完整slug>`，有本地草稿加 `--xml` 混调），仅无界面/脚本化对话或直调工具时走 `debug chat` / `debug invoke` |
| 建插件/接入工具（HTTP API、MCP、Agent）   | [plugin-tool.md](references/plugin-tool.md) S1–S3                                   | 先定插件类型；MCP 工具只能远端同步产生                                                                                                                                |
| 创建/编辑 Skill                    | [skill.md](references/skill.md) S1                                                  | 导入与复制走 [skill.md](references/skill.md) S2；先确认创建方式                                                                                                    |
| 屏显触发模式未确定                      | [skill.md](references/skill.md)「屏显模式选择」节                                            | 由 Skill 模块说明两种触发方式并确认选择                                                                                                                              |
| AIUI 模板预览（看布局、测空态、数据绑定或按键） | [skill.md](references/skill.md)（独立设计 AIUI） | `skill aiui preview --xml FILE`；[登录前置](#登录与身份)。助手读 PNG，用户在工作台验证场景与按键；UI Action 只观察不派发 |
| Skill 沙箱联调（测对话、工具及业务结果上屏） | [skill.md](references/skill.md)（本地 AIUI 创作） | `skill aiui preview --slug <完整slug>`（可加 `--xml` 混调）；[登录前置](#登录与身份)。发送或部分按键可能执行业务工具；预览不写回平台 |
| Skill 显式屏显 / AIUI 模板管理         | [skill.md](references/skill.md)                                                     | 有 AIUI 时共用 `skill aiui preview`；已入库模板查询用 `skill aiui list`，用户确认后保存用 `skill aiui save --yes`；调用契约与 DSL 创作由 [skill.md](references/skill.md) 跨引 aiui.md |
| Hook 自动上屏/播报（工具直出）             | [plugin-tool.md](references/plugin-tool.md)                                         | OpenAPI 与 MCP 工具均支持；`ui_schema.json` 属 Tool 域，由 [plugin-tool.md](references/plugin-tool.md) 跨引 tool-direct-output.md                                 |
| 沙箱调试草稿（无界面命令行对话/上下文/工具直调）        | [debug.md](references/debug.md) S1–S3                                               | 优先用上方 `skill aiui preview --slug` **云端沙箱模拟器**做可视沙箱联调；仅无界面/脚本化发 query、带 `--context` 或直调工具（`debug invoke`）时走本行。读取完整事件，展示回复和 TTS；如有屏显指令，核对载荷并尝试 Waft-Lite 预览 |
| 工具调试门槛（发布校验报 TOOL\_UNDEBUGGED） | [debug.md](references/debug.md) S4                                                  | 解除命令是 `tool call`，命令字典在 [plugin-tool.md](references/plugin-tool.md)                                                                                  |
| 发布前检查                          | [skill.md](references/skill.md) S3                                                  | 校验→扫描→隐私；报 PUBLISH\_PLUGIN 须先发布依赖插件再扫描                                                                                                               |
| 版本提审/发布                        | **平台操作**                                                                            | [skill.md](references/skill.md) S4 给出 platformUrl；CLI 只保留版本查询                                                                                        |
| 设备登记/开发者模式/真机测试绑定              | [device.md](references/device.md) S1–S3                                             | 上限个人 5 台 / 企业 15 台                                                                                                                                   |
| 真机证据取证                         | [log.md](references/log.md) S1–S3                                                   | 先由用户对眼镜说话触发真实会话；按 [log.md](references/log.md) S5 汇总回复、TTS、屏显和设备证据，有完整可匹配的 Render 时提供本地预览                                                             |
| 迭代与回滚                          | [skill.md](references/skill.md) S5 / [plugin-tool.md](references/plugin-tool.md) S4 | Skill 工作区恢复已交回平台                                                                                                                                     |
| 下架与删除                          | [skill.md](references/skill.md) S6 / [plugin-tool.md](references/plugin-tool.md) S5 | Skill 下架申请在平台，删除仍在 CLI                                                                                                                               |
| 平台使用答疑（问平台怎么用，不是创作 Skill）      | [qa.md](references/qa.md) S1                                                        | 问平台流程/规则/概念（如三方账号关联、审核规范）一律先 `qa ask`，不得以搜本地文档代替提问；失败或答非所问有人工兜底                                                                                      |
| 安装 CLI / 命令不存在 | [版本检测与升级](#版本检测与升级同会话首次必跑) | 查看安装条件与验证步骤 |
| 升级 CLI 自身 | [版本检测与升级](#版本检测与升级同会话首次必跑) | 按检测结果决定是否升级 |
| 命令报错 / 登录态异常 / 预览打不开 / 不确定是否装好 | [环境自检](#环境自检) | 先 `doctor` 定位再按 missing 处置 |


## 易混淆意图

- **调试分流与四义**：用户说「调试 / 预览 / 预览&调试 / 调试预览 / debug / 测试」时先按位置分流——**本地开发**直接开**本地模拟器**（仅 `--xml` 模板预览，免登录）；**Skill 已保存在平台**先问用户选「真机调试」还是「沙箱调试」（不替用户拍板），选沙箱时优先开**云端沙箱模拟器**（`skill aiui preview --slug`，本地有未保存改稿可加 `--xml` 混调）。四类能力不可互相替代：可视沙箱联调优先云端沙箱模拟器 `skill aiui preview --slug`（无界面/脚本化对话走 debug.md S1–S2）；工具直调屏显 → debug.md S3；解除发布门槛的工具调试 → `tool call`（plugin-tool.md，通过即 DEBUGGING_PASSED）；真机运行验证 → device.md S3/S6 + log.md S5。
- **模板三义**：Skill 脚手架 `skill template`（skill.md）；AIUI 屏显模板 `skill aiui`（skill.md → aiui.md）；工具直出 `ui_schema.json`（plugin-tool.md → tool-direct-output.md）。
- **发布三域**：Skill 发布前检查在 CLI（skill.md S3）；Skill 提审与上线在平台；插件发布在 CLI 且无审核（plugin-tool.md）。三条生命周期不同，不共用命令。
- **日志两源**：真机运行日志可查（log.md）；沙箱调试会话不进日志域，查不到也不作为真机证据。

## 错误码 → 动作


| error.code                                             | 动作                                                                                                                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AUTH_REQUIRED` | 见[登录与身份](#登录与身份) |
| `ACCESS_DENIED` / `CSRF_MISSING`                       | 核查门户权限与会话（`error.details.traceId` 可供排障）                                                                                                                                        |
| `CREDENTIAL_ERROR`                                     | 本机凭据库或加密密钥异常，按提示恢复/移除损坏密钥后重新 `auth login`                                                                                                                                      |
| `PLATFORM_ONLY`                                        | 取 `error.details.platformUrl` 交用户去平台操作，不绕过                                                                                                                                     |
| `VALIDATION_FAILED`                                    | 读 `error.details.checkItems[].violations` 分流：`TOOL_UNDEBUGGED` → `tool call` 调试（plugin-tool.md，流程见 debug S4）；`PUBLISH_PLUGIN` → `skill tools publish` 发布显式选择的依赖插件，**须在安全扫描之前** |
| `SCAN_FAILED`                                          | 安全扫描触发或执行失败，如实展示 `error.details` 报告用户，不自动重试                                                                                                                                    |
| `TOOL_EXECUTION_FAILED` / `SANDBOX_FAILED`             | 工具调试或沙箱执行失败，展示服务端错误文案由用户修正参数/配置，不自动重试                                                                                                                                          |
| `TASK_FAILED` / `TASK_TIMEOUT` / `NOT_FOUND_OR_DENIED` | 日志任务失败/超时或无权查看：超时提案缩小时间窗重提交，其余如实报告                                                                                                                                             |
| `RESOURCE_REFERENCED`                                  | 插件被已发布 Skill 引用，从 `error.details.referencedSkills` 列出引用清单交用户先解绑                                                                                                                |
| `NOT_MY_SKILL`                                         | 非本人 Skill 只读，禁止解绑，联系对应开发者                                                                                                                                                      |
| `QR_RENDER_FAILED` | 告知用户本地二维码未生成；保留 `error.details.qrCodeId` 供查询会话状态，不展示扫码地址，不自动重建会话。 |
| `IMPORT_FAILED` / `PARTIAL_FAILURE`                    | 批量导入存在失败项，逐条展示 `error.details` 明细由用户处置                                                                                                                                         |
| `BUSINESS_ERROR` / `HTTP_ERROR` / `NETWORK_ERROR`      | 平台拒绝或网络/HTTP 异常，报告消息及 `error.details.traceId`（若有），不盲目重试                                                                                                                        |
| `QA_FAILED`                                            | 上游限流或异常，等待后由用户决定是否重问；持续不可用给 qa.md 人工兜底                                                                                                                                         |
| `STREAM_ABORTED` / `STREAM_IDLE_TIMEOUT`               | 事件流被主动取消或连续 60 秒无数据中断，不当成功                                                                                                                                                     |
| `STREAM_INCOMPLETE` / `STREAM_TRUNCATED`               | 未拿到完整回答，不当成功、不把半截内容当答案                                                                                                                                                         |
| `UPGRADE_CHECK_FAILED` | 见[版本检测与升级](#版本检测与升级同会话首次必跑)的失败处置 |
| `AIUI_BROWSER_UNAVAILABLE`                             | 核查本机 Chrome/Chromium/Edge，或通过 `--browser-path` / `QIANWEN_DEVICE_CLI_BROWSER_PATH` 指定可执行文件，不自动安装                                                                                              |
| `AIUI_RENDER_FAILED` / `AIUI_RENDER_TIMEOUT`           | 查看 `error.details`（`reason`/`diagnostics`）并检查 XML/图源，不当成功，不自动重试或覆盖旧报告                                                                                                          |
| `PREVIEW_CANCELLED`                                    | 预览已中断，不声称已生成完整报告                                                                                                                                                               |
| `USAGE_ERROR`（退出 2）                                    | 运行对应子命令 `--help` 核对用法                                                                                                                                                          |


## 转平台清单

CLI 不覆盖、须给 platformUrl 引导用户去平台的能力：Skill 提审/撤回/工作区恢复/下架申请（skill.md S4–S6）、OSS 压缩包上传与公开市场新图标、AIUI 模板首页设置/删除与元信息维护、Skill 创作对话、实名与扫码授权。真机对话须由用户**对眼镜说话**发起，CLI 不代发。

## 公共约定

- 业务命令统一加 `--json`：成功 stdout 返回 `{"success":true,"data":...}`，失败返回 `{"success":false,"error":{"code":"...","message":"..."}}`。
- **URL 交付格式**：向用户交付 `previewUrl` 或 `platformUrl` 时，必须使用可点击的 Markdown 超链接（如 [打开 AIUI 工作台](<url>)，将 url 替换为实际返回值）或独立成行的裸 URL；严禁将 URL 包裹在反引号或代码块中。
- 退出码 `0` 成功；`1` 访问或业务失败（按上方错误码表处置）；`2` 用法有误。
- `skill create`、`skill update`、`plugin save`，以及删除、覆盖、恢复草稿、发布、下架、启停、智能映射、MCP 同步、AIUI 模板保存、设备登记/移除/模式/绑定等高影响操作需显式 `--yes`，未确认时在发起请求前拒绝。**Skill 的提审/撤回/工作区恢复/下架申请已交回平台**，对应命令调用即返回 `PLATFORM_ONLY`；插件与工具域不受影响。
- 分页与筛选参数按命令而定：多数列表支持 `--page`、`--page-size`、`--keyword`，`device list` 用 `--query`（无分页），`skill tools list` 只有 `--keyword`，`plugin/skill version list` 无 `--keyword`，`device skill list` 仅 `--mode`。所有 `--input <file>` 命令均支持 `--input -` 从标准输入读取 JSON 对象（≤2 MiB，非 TTY）。标识取值见执行前置第 2 步。
- 受控输出文件（下载/导出）一律 0600、不覆盖已有文件，父目录须存在。
- **调用方归因（埋点）**：AI 助手执行本 CLI 时，统一以 `QIANWEN_DEVICE_CLI_CALLER_TYPE=agent QIANWEN_DEVICE_CLI_CALLER_NAME=<助手标识，如 qoder/claude-code/cursor> QIANWEN_DEVICE_CLI_SKILL_VERSION=<本 SKILL frontmatter version> qianwen-device-cli …` 前缀注入（仅这三个显式环境变量，CLI 不探测 TTY）。人类直接在终端执行则不设置。CLI 会上报命令级用量（命令名/版本/退出码/耗时/白名单参数），不上传 prompt、token、路径、URL、错误文案或 Skill 业务内容；用户要求关闭时设置 `DO_NOT_TRACK=1` 或在 `~/.config/qianwen-device-cli/config.json` 写 `{"telemetry": false}`，助手须尊重并不得代为移除。

## 环境自检

`doctor` 是只读自检：不写文件、不启动浏览器或本地服务、不安装任何东西；登录前置见[登录与身份](#登录与身份)。命令报错、登录态异常、AIUI 预览打不开或不确定 CLI 是否装好时，先跑它定位，再按结论处置。

```sh
qianwen-device-cli --json doctor
qianwen-device-cli --json doctor --offline   # 跳过联网检查（门户身份与最新版本）
```

读 `data.ok` 与 `data.checks[]`，每项含 `id` / `status` / `summary` / `hint` / `details`：


| status    | 含义          | 处置                  |
| --------- | ----------- | ------------------- |
| `ok`      | 该项就绪且已确认    | 无需动作                |
| `warn`    | 可用但有风险或未能确认 | 展示 `hint`，由用户决定是否处理 |
| `missing` | 缺失或已确认失效    | 必须按 `hint` 修复后重跑    |


七项检查：`cli`（版本与目标环境 `env`/`origin`）、`node`（要求 ≥18.17.0）、`credential`（票据来源与本机凭据库）、`auth`（门户身份连通性）、`aiuiEngine`（Waft-Lite 内核资源）、`aiuiBrowser`（本机浏览器候选）、`install`（安装形态与可升级状态）。

- `ok:false` 表示存在 `missing`，命令本身仍正常执行（退出码 0），按 `skill validate status` 的 verdict 口径理解，不当作用法错误重试。
- `--offline` 只跳过联网探测（`auth` 身份校验与 `install` 版本检查），被跳过项记 `warn` 且 `details.skipped:true`；本机没有票据时 `auth` 仍为 `missing`，离线不掩盖本地缺失。
- `credential.source` 为 `env` 说明票据由环境变量注入并优先于本机凭据库，日常使用建议 `auth login`。**非交互 shell 不加载 `~/.zshrc`**：助手进程读不到用户终端 export 的变量，`source:none` 不等于用户没登录，先请用户在其交互终端复跑或改用 `auth login`。
- `aiuiBrowser` 为 `warn` 只说明未探测到本机浏览器、预览会尝试 Playwright 通道，不等于预览一定失败；`missing` 才需要用户装浏览器或指定 `QIANWEN_DEVICE_CLI_BROWSER_PATH`。
- `install` 的升级处置见[版本检测与升级](#版本检测与升级同会话首次必跑)。
- 严禁索取、打印或写入票据值；doctor 只报告来源与是否存在。

## 模块引导（按任务按需阅读）


| 模块    | 引导                                                     | 覆盖                            |
| ----- | ------------------------------------------------------ | ----------------------------- |
| 插件与工具 | [references/plugin-tool.md](references/plugin-tool.md) | 平台模型/六场景剧本/参数来源/命令字典          |
| Skill | [references/skill.md](references/skill.md)             | 平台模型/六场景剧本/SKILL.md 编写规范/命令字典 |
| 沙箱调试  | [references/debug.md](references/debug.md)             | 多轮聊天/工具直调（SSE 终态语义）           |
| 运行日志  | [references/log.md](references/log.md)                 | 日志查询任务/链路详情/受控导出              |
| 设备与真机 | [references/device.md](references/device.md)           | 设备登记/开发者模式/二维码/真机绑定           |
| 互动答疑  | [references/qa.md](references/qa.md)                   | 平台使用问题答疑（SSE 纯文本帧，独立于创作与沙箱）   |


补充引用（aiui.md 由 skill.md 跨引、tool-direct-output.md 由 plugin-tool.md 跨引）不在本表，按主模块指引按需加载。

只查 Waft-DSL 标签或属性是否支持，直接读[能力速查](references/aiui/dsl/capability-matrix.md)；排查 DSL 写法的静默失效，直接查[渲染陷阱](references/aiui/dsl/rendering-pitfalls.md)。两类查阅都不需要先加载创作流程。

真机验证闭环：`device skill install` 只确认绑定（`executionVerified:false`）→ 用户对眼镜说话产生真实会话 → 按 uuid+近 1 小时走 `log submit` → `log wait` → `log detail/export` 取证（详见 references/log.md S5 / references/device.md S6）。
