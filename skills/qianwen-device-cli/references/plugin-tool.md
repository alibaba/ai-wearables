# 插件与工具模块引导

插件是工具的容器，两者在同一条链路上使用。先读平台模型与交互规则，再按任务选场景剧本；命令字典与安全边界在文末备查。

## 平台模型

- **三类型三路径**：API 插件（`open_api`）手动逐个建工具；MCP 插件（`mcp`）的工具只能靠远端同步产生，名称/类型/结构锁定；Agent 插件（`agent`）无工具概念，custom 子类型走灰度开关，创建后自动生成同名 Skill。
- **草稿 head + 发布快照**：所有保存只改草稿；发布无审核，基于草稿生成 14 位时间戳版本号；历史版本是冻结快照，回滚=快照覆盖草稿，不动线上，覆盖后所有工具需重新调试。
- **工具状态机**：`DRAFT → DEBUGGING_PASSED → PUBLISHED`，随插件发布流转；调试通过是 Skill 发布的硬门槛，未调试工具/未发布插件会被 Skill 发布校验拦截。
- **标识**：插件用 `code`（来自 `plugin list`/创建响应）；工具用 `unionCode = pluginCode.toolCode`（来自 `tool list`）。toolCode 创建后不可改。
- **工具直出**：OpenAPI 与 MCP 工具均支持 Hook；在具备 Skill 上下文的工具执行链路中，调用前（INPUT）/调用后（OUTPUT）按条件自动上屏或播报，配置载体是 Skill 工作区的 `ui_schema.json`，契约与配置流程见 [tool-direct-output.md](tool-direct-output.md)；与 Skill 显式调起 AIUI 模板是两条不同路径。

## 交互与确认规则

**前置澄清**：必要输入缺失时先向用户提问，不得猜测默认值往下执行；只问缺失项，用户已给出的不重复追问。创建插件必须先确认**类型**（已有 HTTP API→API；已有 MCP 服务→MCP；托管 Agent→Agent 且需灰度），类型决定整条链路；其次确认鉴权方式与工具来源。

- **A 必须由用户提供的事实**：插件类型；MCP 的 baseUrl/transport/endpoint；鉴权方式（NONE/BEARER/OAUTH/CUSTOMIZED）与凭证值（只走受控输入、不回显）；API 的 endpoint/method/参数定义；CONSTANT 常量值；CONTEXT 上下文字段与档位；Agent 描述（分流召回依据，Use when/Trigger/Do NOT use for 格式）；SCRIPT 脚本内容。
- **B 助手提案、用户拍板**：参数 from/position 映射（含 schema 转化结果）；MCP 同步勾选范围（默认建议仅 ADD/UPDATE，UNCHANGED/DELETE 逐项问）；智能映射预览经用户审核后才落库；版本说明、副本名称、导入 jsonConfig 内容。
- **C 高影响操作显式同意**：`plugin save`、发布、版本覆盖草稿、删除插件/工具、启停、智能映射、MCP 同步、`skill tools refresh/publish` 须用户明确同意后才附加 `--yes` 执行；未确认时在发起请求前拒绝。
- **D 副作用事先告知**：`tool call` 非 dry-run，可能触发第三方写业务与设备指令，写类工具执行前必须确认；custom Agent 创建自动生成同名 Skill；UNCHANGED 同步会改草稿，同步可能覆盖本地未发布修改；版本覆盖丢未发布草稿且覆盖后需重调试。
- **E 失败交互**：`AUTH_REQUIRED` 见[登录与身份](../SKILL.md#登录与身份)；业务失败/内层 `success=false` 报告 errorMsg 并询问用户，不自动重试；删除预检发现线上 Skill 引用时列出清单，由用户决定去哪个 Skill 解除引用。

## 场景剧本

### S1 接入已有 HTTP API

前置澄清：插件类型=API、鉴权方式、接口定义（endpoint/method/参数）来源。

```sh
qianwen-device-cli --json plugin save --input plugin.json --yes          # 取响应 code 与 platformUrl 门户链接
qianwen-device-cli --json tool create --input tool.json            # 取响应 unionCode
qianwen-device-cli --json tool request-params "$UNION_CODE" --input request-params.json
qianwen-device-cli --json tool response-params "$UNION_CODE" --input response-params.json
qianwen-device-cli --json tool call "$UNION_CODE" --input call-params.json   # 非 dry-run，先确认
qianwen-device-cli --json plugin publish "$PLUGIN_CODE" --comment 发布说明 --yes
```

**schema 转化工作流（模型侧，CLI 无 schema 解析命令）**：用户可提供工具入参的 schema.json（JSON Schema/OpenAPI/接口文档），由助手提取转化为 CLI 输入 JSON：

- 类型映射：string→STRING、number/integer→NUMBER、boolean→BOOLEAN、object→OBJECT（子参数递归）、array→ARRAY（子参数固定名 items）。
- required/description/default 对应 required/description/defaultValue；空字符串常量保留。
- JSON Schema 无法表达 position（QUERY/HEADER/PATH/BODY）与 from（见参数来源速查）：助手按接口文档提案（默认 MODEL），**转化结果整体呈现用户确认后才执行**；常量值、上下文字段/档位必须用户提供。
- 输出用字符串枚举（如 `STRING`/`QUERY`/`MODEL`），响应为 `responseParameter` 单数树；枚举包装由 CLI 创建出口负责，模型不预包装。

最小输入示例（只含已核实必填字段；鉴权 authInfo 结构以接口为准，凭证只走受控输入）：

```json
// plugin.json（API）
{ "name": "天气查询", "type": "open_api", "config": {} }
// tool.json
{ "pluginCode": "PLUGIN_CODE", "toolCode": "lookup", "name": "查询", "endpoint": "/lookup", "method": "POST",
  "requestParameters": [{ "name": "city", "type": "STRING", "position": "QUERY", "from": "MODEL" }] }
// request-params.json
{ "requestParameters": [{ "name": "city", "type": "STRING", "position": "QUERY", "from": "MODEL" }] }
// response-params.json
{ "responseParameter": { "name": null, "type": "OBJECT", "subParameters": [{ "name": "temp", "type": "NUMBER", "description": "温度" }] } }
```

### S2 接入 MCP 服务

前置澄清：baseUrl、transport（SSE/STREAMABLE/STATELESS）、endpoint 必填，均由用户提供。

```sh
qianwen-device-cli --json plugin save --input plugin.json --yes          # type=mcp，config.mcp 必填
qianwen-device-cli --json tool mcp preview "$PLUGIN_CODE"          # 只读差异：ADD/UPDATE/UNCHANGED/DELETE
qianwen-device-cli --json tool mcp sync "$PLUGIN_CODE" --input mcp-selection.json --yes
qianwen-device-cli --json tool param-map "$UNION_CODE" --yes       # 可选：服务端推断映射，仅预览
qianwen-device-cli --json tool request-params "$UNION_CODE" --input request-params.json  # 用户审核映射后才落库
qianwen-device-cli --json tool call "$UNION_CODE" --input call-params.json
qianwen-device-cli --json plugin publish "$PLUGIN_CODE" --comment 发布说明 --yes
```

```json
// plugin.json（MCP）
{ "name": "远端 MCP", "type": "mcp", "config": { "mcp": { "transport": "SSE", "endpoint": "https://example.com/mcp" } } }
// mcp-selection.json（只含用户明确勾选的项，code 为远端原始 code）
{ "tools": [{ "code": "REMOTE_CODE", "changeType": "ADD" }] }
```

分支判断：勾选默认建议仅 ADD/UPDATE；UNCHANGED 服务端按 UPDATE 处理会改草稿，DELETE 逐项经用户确认；同步可能覆盖本地未发布修改，同步后工具回草稿、可能需重新调试。MCP 工具名称/结构锁定，仅描述、必填、来源可改。

### S3 接入 Agent 插件

前置澄清：Agent 描述（分流召回依据）；custom 子类型先查灰度。

```sh
qianwen-device-cli --json plugin agent-enabled                     # custom 灰度开关
qianwen-device-cli --json plugin save --input plugin.json --yes          # type=agent
```

无工具链路。副作用告知：custom Agent 创建后自动生成同名 Skill；自定义 Agent 不参与多版本链路。

### S4 迭代与回滚

迭代：任何保存（plugin save / 工具三段保存）只改草稿，确认后重新 `plugin publish --yes` 生成新版本。

```sh
qianwen-device-cli --json plugin version list "$PLUGIN_CODE"
qianwen-device-cli --json plugin version get "$PLUGIN_CODE" --id 41        # 数值 versionId
qianwen-device-cli --json plugin version restore "$PLUGIN_CODE" --id 41 --yes
```

分支判断：restore 只把历史快照写回草稿，不动线上、不生成新版本；会丢未发布草稿，覆盖后所有工具需重新调试。

### S5 下线与删除

```sh
qianwen-device-cli --json plugin delete-check "$PLUGIN_CODE"       # 预检：是否被线上 Skill 引用
qianwen-device-cli --json plugin delete "$PLUGIN_CODE" --yes
qianwen-device-cli --json tool disable "$UNION_CODE" --yes         # 工具启停/删除只影响草稿
qianwen-device-cli --json tool delete "$UNION_CODE" --yes
```

分支判断：预检 deletable=false 时列出引用的线上/审核中 Skill 清单，由用户决定去哪个 Skill 解除引用（见 references/skill.md）后再删；删除不可撤销，须用户确认。

### S6 供 Skill 使用

Skill 通过工作区引用工具，命令见 [references/skill.md](skill.md) 的 `skill tools list/refresh/publish`，此处不重复其命令表。

- `skill tools refresh` 等同一次保存：把引用版本刷成工具当前状态（已发布→最新发布版，草稿→草稿版），须用户确认。
- Skill 发布校验拦截未调试工具（去调试）与未发布插件（先发布插件）；发布依赖插件在安全扫描之前。
- 真机运行证据以会话日志为准，见入口 SKILL.md 的真机验证流程。
- 工具直出（ui_schema.json hook，INPUT/OUTPUT 自动上屏/播报）见 [tool-direct-output.md](tool-direct-output.md)。

## 参数来源速查

| 来源 | 运行时取值 |
|---|---|
| MODEL | 模型从对话抽取（默认） |
| CONTEXT | 系统上下文字段（如设备拍照 URL），带档位，按工具下发 |
| CONSTANT | 固定值，常量值必须用户提供 |
| GOP_SHORTCUT | 平台内置语法糖（预置取值公式） |
| SCRIPT | Groovy 脚本生成（MCP 工具隐藏此项） |

`tool context-options [CODE]` 查上下文字段选项（带工具 code 取档位）；`tool shortcut-options` 查内置语法糖清单。

## 插件命令

| 命令 | 用途 |
|---|---|
| `plugin list` | 分页查询插件，每项含 `platformUrl` 门户链接。 |
| `plugin get` | 查看插件详情，含 `platformUrl` 门户链接。 |
| `plugin save` | `--input FILE --yes` 保存插件（含 pluginCode 更新，否则创建），响应含 `platformUrl` 门户链接。 |
| `plugin import` | `--input FILE` 按 `{type,jsonConfig}` 批量导入插件。 |
| `plugin copy` | `CODE --name NAME` 复制插件为草稿，`--input FILE` 可选覆盖字段，响应含 `platformUrl` 门户链接。 |
| `plugin delete-check` | 删除预检：是否被线上 Skill 引用。 |
| `plugin delete` | 删除插件，需显式 `--yes`，先预检。 |
| `plugin agent-enabled` | 查询自定义 Agent 灰度能力开关。 |
| `plugin version list` | `CODE` 分页查询历史版本。 |
| `plugin version get` | `CODE --id NUMBER` 查看历史版本快照摘要。 |
| `plugin version restore` | `CODE --id NUMBER --yes` 历史版本写回草稿，不改线上、不发布。 |
| `plugin publish` | `CODE [--comment TEXT] --yes` 基于草稿发布新版本。 |

## 工具命令

| 命令 | 用途 |
|---|---|
| `tool list` | 按插件查询工具。 |
| `tool get` | 按 unionCode 查询工具详情。 |
| `tool create` | `--input FILE` 在插件下创建 OpenAPI 工具。 |
| `tool update` | `[CODE] --input FILE` 保存工具基础信息（支持可选位置参数 code）。 |
| `tool request-params` | `CODE --input FILE` 保存请求参数。 |
| `tool response-params` | `CODE --input FILE` 保存响应参数。 |
| `tool enable` / `tool disable` | 启停工具，需显式 `--yes`。 |
| `tool delete` | 删除工具，需显式 `--yes`。 |
| `tool call` | `CODE --input FILE` 调试执行工具，可能触发第三方写业务，非 dry-run。 |
| `tool context-options` | 上下文字段选项（可带工具 code 取档位）。 |
| `tool shortcut-options` | 内置语法糖选项。 |
| `tool param-map` | 入参智能映射，需显式 `--yes`。 |
| `tool mcp preview` | `PLUGIN_CODE` 预览远端 MCP 工具差异（只读）。 |
| `tool mcp sync` | `PLUGIN_CODE --input FILE --yes` 同步勾选的 MCP 工具，不自动发布。 |

## 安全与 wire 边界

插件：

- 删除先经 `checkDeletePlugin` 预检，被线上已发布 Skill 引用时拒绝并返回 `RESOURCE_REFERENCED`（`error.details.referencedSkills` 含引用清单）；`--yes` 在预检请求之前检查。预检通过不保证事务安全，服务端仍可能因资源变化拒绝。
- `plugin import` 的 `jsonConfig` 必须是对象（不是字符串）；外层成功不代表全部成功，逐项 `detail` 有失败即退出 1 并保留安全明细。
- `plugin version restore` 只写回草稿，不改线上版本、不自动发布；`plugin publish` 基于草稿生成新版本，版本号由服务端生成，不猜测。
- 历史版本详情/恢复使用数值 `versionId`（`--id`），不是显示用的 14 位 version 字符串。
- 输出摘要不回显 authInfo/config 内密钥。

工具：

- 仅 `tool create` 在出口递归包装字符串枚举（type/position/from → `{name:...}`，叶子 subParameters 缺省 null）；`update`/`request-params`/`response-params` 三种保存原样发送，不包装、不补缺省节点。输入文件使用前端接口定义的字符串枚举（如 `STRING`/`QUERY`/`MODEL`）。
- `tool call` 非 dry-run：可能触发第三方写业务与设备指令；内层 `success=false` 即失败（退出 1），不自动重试；普通输出不回显 toolInput/toolOutput 正文。
- MCP 同步只发送用户明确勾选的原始 `code` + `changeType`；`UNCHANGED` 服务端按 UPDATE 处理，会改变草稿；不提供同步全部默认值，不自动删除远端缺失项。`oauthProbeToken` 仅经权限受控的 JSON 输入，不走命令参数。
- `tool param-map` 的 schema 由服务端负责，CLI 不另造推导算法。
- 基础保存唯一路径为 `hsf/toolFacade/saveToolBaseInfo`，失败不切换其他路由。
