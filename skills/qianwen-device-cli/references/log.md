# 运行日志模块引导

日志域即平台「调试日志/真机调试日志」（路由 /aistudio/device-log）。先读平台模型与交互规则，再按任务选场景；命令字典与安全边界文末备查。

## 平台模型

- **异步任务制**：查询先 `log submit` 提交 condition 拿 `taskId`（提交成功≠查询完成）；状态与分页取数是**同一个接口**——`log status`/`log wait` 每次都必须回传原 condition 文件，没有独立的裸 status 查询。
- **状态机**：仅 `QUERYING`（查询中）/`SUCCESS`（成功）/`FAILED`（失败）三态，**无排队/过期枚举**。「任务过期」表现为复用 taskId 时返回非 SUCCESS 或无 page；此时 CLI 不自动重建任务，报告用户决定是否重新 submit。
- **时间窗**：condition 的 startTime/endTime 格式 `yyyy-MM-dd HH:mm:ss`；结束须晚于开始、不晚于当前时间、仅限近 30 天、单次跨度 ≤24 小时。数据起点：线上 2026-10-28 16:00（预发 2026-10-21 12:00），早于起点查不到数据。
- **保留期**：会话日志保留 30 天。`log detail` 返回 null 的语义 = 会话不存在或已超过 30 天保留期（也可能是无权），照实输出 null，不编造详情。
- **权限三层**：① 设备须已登记到当前账号且开启开发者模式（违反分别报 81002/81003）；② 任务归属校验，他人任务报 81004；③ 执行详情（skillExecution）仅 Agent 或**自有生态 Skill** 且有权时非 null，官方/他人技能不下发。
- **脱敏**：加密字段走 `{__enc,__plain}` 密文协议，默认密文；llm 节点仅展示耗时，不展示思考内容与模型输入输出；工具入参仅模型从 Schema 抽取的参数，系统上下文不下发。
- **export 定位**：平台**无任何导出 HTTP 接口**（前端仅复制到剪贴板且强制还原密文）；`log export` 是 **CLI 自建**的受控落盘能力，不是平台导出。
- **两域隔离**：沙箱调试会话（debug chat/invoke）与真机日志是两域，平台无跳转，沙箱日志仅前端内存、不落 device-log——沙箱会话**不能**作为真机日志证据来源。TTS 调试报错带的鹰眼 traceId 是 BFF 链路标识，不是会话日志 traceId，不混用。
- **查询条件边界**：condition 仅 `{uuid,startTime,endTime,keyword?,skill?,executorType?}`；平台无 utdid/sessionId/uid 查询项，不猜测。列表项含 traceId/query/startTime(ms)/reply/executor，最晚在前。

## 交互与确认规则

**前置澄清**：必要输入缺失时先向用户提问，不得猜测默认值往下执行；只问缺失项。查询前确认目标设备 **uuid**、**时间范围**、是否按**技能过滤/关键词**收窄；导出前确认输出路径。

- **A 必须由用户提供的事实**：目标设备 uuid；查询时间范围；keyword 关键词；traceId（来自真实列表返回，不猜）；导出输出路径。
- **B 助手提案、用户拍板**：condition 组装与 executorType 映射（自有技能→`skill_ecosystem`+skill slug、官方技能→`skill_official`、平台通用→`default`）；查询超时后**缩小时间范围**再试的提案。
- **C 高影响操作显式同意**：本模块**无 `--yes` 命令**（submit/status/wait/detail 只读，export 只写本地新文件）；export 靠用户对输出路径的确认，不套用其他模块的 --yes 规则。
- **D 副作用事先告知**：export 落盘内容含用户问题/回复等**敏感链路数据**（0600、不覆盖已有文件）；同条件翻页复用同一 taskId，改条件须重新 submit。
- **E 失败交互**（错误码用列表，处置如下）：
  - 81000 请求参数非法 → 检查 condition 字段与格式，不猜字段。
  - 81001 查询时间范围非法 → 按时间窗规则自检（≤24h、近 30 天、不晚于当前）。
  - 81002 设备未绑定到当前账号 → 先登记设备，见 [device.md](device.md)。
  - 81003 设备未开启开发者模式 → 引导开启开发者模式（共享设备影响其他开发者，先确认）。
  - 81004 无权访问该任务 → 只能查本人提交的任务，不换 taskId 重试。
  - 81006 任务提交失败请稍后重试 → 如实报告，稍后重试。
  - 等待超时 → 提案**缩小时间范围**后重新 submit；FAILED → 稍后重试；任务过期（非 SUCCESS/无 page）→ 报告用户决定是否重新 submit，不自动重建；detail 为 null → 照实输出。

## 场景剧本

### S1 准备查询条件

前置澄清：目标设备 uuid、时间范围、是否按技能/关键词过滤。

```sh
qianwen-device-cli --json device list        # 确认设备已登记且 debug=true
```

分支判断：设备未登记或未开启开发者模式 → 先走 [device.md](device.md) S1（登记）/S2（开发者模式），否则必报 81002/81003。时间窗自检：结束晚于开始、跨度 ≤24 小时、落在近 30 天内且不晚于当前、不早于数据起点；不满足先与用户修正范围，不带非法条件提交。executorType 映射：查自有技能会话→`skill_ecosystem` 并同时填 skill slug；官方技能→`skill_official`；不限技能→`default` 或省略。

以下两个 condition 示例（log-query.json 即 condition 本体，uuid/startTime/endTime 必填）**二选一**；时间戳按当前时刻重算，满足近 30 天/跨度 ≤24 小时。

基础条件：

```json
{ "uuid": "DEVICE_UUID", "startTime": "2026-11-26 10:00:00", "endTime": "2026-11-26 11:00:00" }
```

按自有技能过滤时改用（增加 executorType 与 skill）：

```json
{ "uuid": "DEVICE_UUID", "startTime": "2026-11-26 10:00:00", "endTime": "2026-11-26 11:00:00", "executorType": "skill_ecosystem", "skill": "SKILL_SLUG" }
```

### S2 提交与等待

前置澄清：condition 已按 S1 确认；用户知晓查询是异步任务。

```sh
qianwen-device-cli --json log submit --input log-query.json     # 取响应 taskId
qianwen-device-cli --json log wait "$TASK_ID" --input log-query.json --timeout-seconds 60
# wait 超时后也可单次查看状态与当前页：
qianwen-device-cli --json log status "$TASK_ID" --input log-query.json --page 1 --page-size 20
```

分支判断：轮询节奏参考前端每 1s 一次、总超时 60s（CLI wait 默认即每秒至多一次、60s，`--timeout-seconds` 可自定）。QUERYING 超时 → 向用户提案**缩小时间范围**后重新 submit，不无限等待；FAILED → 稍后重试；复用 taskId 返回非 SUCCESS 或无 page = 任务已失效 → 报告用户决定是否重新 submit，**不自动重建**。SUCCESS 后翻页复用同一 taskId 并回传原 condition；空页如实返回空列表，不视为错误、不编造会话。

### S3 链路详情分析

前置澄清：traceId 取自 S2 列表真实返回；taskId 仍有效。

```sh
qianwen-device-cli --json log status "$TASK_ID" --input log-query.json   # 列表取 traceId
qianwen-device-cli --json log detail "$TRACE_ID" --task-id "$TASK_ID"
```

分支判断（执行详情可见性三分支）：自有生态 Skill 或 Agent 且有权 → skillExecution 非 null，可分析召回→执行→设备输出链路；官方技能 → 平台暂不提供执行详情；他人技能 → 仅技能所属开发者可查看。后两种如实告知用户不可见，不绕过、不猜测内容。detail 返回 null = 会话不存在或已超过 30 天保留期（或无权），照实输出 null。进行中的会话详情可能不完整，可稍后重查。llm 节点只有耗时，无思考内容可分析。

### S4 受控导出

前置澄清：输出路径由用户指定；用户知晓导出内容含敏感链路数据。

```sh
qianwen-device-cli --json log export "$TRACE_ID" --task-id "$TASK_ID" --out trace.json
```

分支判断：export 是 CLI 自建受控落盘（平台无导出接口）——输出文件权限 0600、**不覆盖已有文件**、父目录须已存在，任一不满足即失败，先与用户修正路径。详情为 null 时报错不落盘。导出 JSON 中加密字段保持 `__enc` 密文协议原样，不做解密还原。

### S5 真机验证证据链

前置澄清：目标设备与 Skill 已完成真机测试绑定（见 [device.md](device.md) S6）。

```sh
# 闭环：device skill install → 用户对眼镜说话触发真实会话 → 按 uuid+近 1 小时查日志
qianwen-device-cli --json log submit --input log-query.json     # condition：uuid + 近 1 小时时间窗
qianwen-device-cli --json log wait "$TASK_ID" --input log-query.json
qianwen-device-cli --json log detail "$TRACE_ID" --task-id "$TASK_ID"
```

分支判断：真机运行证据 = 日志里的真实会话本身；`device skill install` 成功只确认绑定（executionVerified=false），须由用户**对眼镜说话**产生会话后再查。沙箱调试（debug chat/invoke）会话不进真机日志域，查不到也不作为真机证据。列表为空 → 确认说话时间落在时间窗内、设备 uuid 正确，必要时扩大窗口（仍 ≤24h）重查。

#### 真机调试结果交付

S3 和 S5 在同一答复中按以下顺序给出证据。以本轮 `log status`/`log wait` 和 `log detail` 的实际返回为准，真机详情不套用沙箱帧结构。

已实测的真机详情结构：`data.executor.skill` 标识命中技能，`data.skillExecution.success/cost/content` 记录执行状态、耗时和内容，`data.skillExecution.iterations[].tools[]` 记录工具名、输入与输出。工具 `input` 可为 JSON 字符串，`output` 可仅为文本（例如「页面渲染成功」）。`content` 中的 `<cmd>Speak,Render</cmd>` 是执行内容里的命令标记，不能填作 TTS 原文或完整 Render 载荷。`data.reply` 和 `data.deviceResult.completeReply` 可同时为空。

只拿到渲染工具记录时，也可提供「按工具入参复现」：从实际 `input` 解析 `templateName`（例如 `living-room-curtain`）和 `dataSource`，用 `data.executor.skill.slug` 查模板列表。模板名称精确且唯一匹配时，用当前模板 XML 和本次工具入参启动 Waft-Lite 预览，并注明真机下发载荷及模板版本未核实。若同时有完整 Render 载荷，则按下文优先使用指令数据复现。

1. **会话与执行**：给出匹配会话的时间、traceId、脱敏后的触发话术、命中的 Skill 和可见的执行结果。空列表、详情为 null、执行节点不可见或会话进行中时，说明缺失的证据。只有会话记录时，只确认会话已发生。
2. **回复与 TTS**：列表的 `reply` 单独标为「平台记录的回复」。只有详情实际记录了可读的播报内容，例如 `MACE / MATalk` 指令的 `payload.tts`，才按顺序展示为「TTS 下发」。设备实际播出需要独立的设备侧证据或用户观察。未记录、无权访问或字段加密时说明原因，保留密文协议，不用 `reply` 补成 TTS。
3. **屏显与本地复现**：如详情可见 `AliGenie.Screen / Render`，列出实际 `pageType`、`uri`、脱敏后的 `dataSource` 和有意义的 `config`，省略签名资源地址。同一条指令的外层和 `gwCommand` 合并展示。有可用的指令数据且能用 `pageType` 精确匹配真实模板时，复用 [沙箱指引的 Waft-Lite 预览步骤](debug.md#调试结果交付)，交付首帧、工作台链接和 warnings，并标为「本地复现」。若只能确认匹配到当前模板、无法确认与真机下发时的版本一致，注明版本差异未核实。没有完整 Render 时按上方工具入参路径判断。两条路径均缺少可用模板或输入时，说明原因并跳过预览。
4. **真机证据结论**：分别说明会话发生、Skill 执行、指令下发、设备回执和实际播报或画面播放中哪些已证实。回执按其实际语义解读。动画是否实际播放由设备侧明确记录或用户在眼镜上的观察确认。本地首帧仅用于对照。

## 命令字典

| 命令 | 用途 |
|---|---|
| `log submit` | `--input FILE` 提交日志查询任务，返回 taskId。 |
| `log status` | `TASK_ID --input FILE [--page N --page-size N]` 查询任务状态与当前页。 |
| `log wait` | `TASK_ID --input FILE [--timeout-seconds N] [--page N --page-size N]` 等待任务终态。 |
| `log detail` | `TRACE_ID --task-id TASK_ID` 链路详情（null 照实输出）。 |
| `log export` | `TRACE_ID --task-id TASK_ID --out FILE` 受控导出（敏感内容，0600，不覆盖）。 |

## 安全与 wire 边界

- 查询条件 `condition` 的时间格式为 `yyyy-MM-dd HH:mm:ss`；`executorType` 仅 `skill_ecosystem`/`skill_official`/`default` 三个已有枚举，不猜测其他值。
- 空页如实返回空列表，不视为错误；`log detail` 服务端返回 null 时照实输出 null，不编造详情。
- `log detail`/`log export` 必须显式 `--task-id`，任务过期/不存在时不自动重建任务。
- `log export` 导出内容含敏感链路数据：输出文件 0600、不覆盖已有文件，父目录须存在。
