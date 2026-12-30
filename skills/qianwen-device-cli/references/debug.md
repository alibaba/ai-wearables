# 沙箱调试模块引导

沙箱域即平台技能编辑器的「沙箱调试」面板：对草稿工作区做 SSE 对话与工具直调。先读平台模型与交互规则，再按任务选场景；命令字典与安全边界文末备查。

> **入口分流前置**：用户泛称「调试 / 预览 / 预览&调试 / 调试预览 / debug / 测试」时，先按 [SKILL.md 旅程路由](../SKILL.md#旅程路由) 分流：本地开发直接开**本地模拟器**（`skill aiui preview --xml`）；Skill 已保存在平台则**先询问用户选「真机调试」还是「沙箱调试」**。确认选「沙箱调试」后，**默认优先打开云端沙箱模拟器**（`skill aiui preview --slug <完整slug>`，可视化对话 + 屏显 + TTS + 工具回环，有本地草稿时加 `--xml` 混调）；仅当用户需要无界面/命令行发 query、带 `--context` 或执行 `debug invoke` 直调工具时，才走本模块的 `debug chat` / `debug invoke`。

## 平台模型

- **草稿即可调**：技能一旦创建（有 slug、草稿态）即可沙箱调试，不必发布；沙箱跑的是草稿工作区，不是线上版本。尚未创建（无 slug）时不可调试，先走 [skill.md](skill.md) S1 创建。
- **两条 SSE 链路同构帧**：`debug chat`（模型对话）与 `debug invoke`（网关事件直调工具，不经模型）都返回 SSE 帧 `{chatSessionId,rawRequest,rawResponse}`；`rawResponse.data.messages[]` 三类消息：`text/plain`（同 msg_id 增量）、`plugin/call`、`plugin/result`。call/result 配对键优先 `meta_data.tool_invocation_id`（并行调用时 plugin_call_id 会重复）。
- **终态**：只有 `complete` 事件才算成功；`error` 事件即失败；EOF/断流而无 `complete` 按失败处理，不自动重发。
- **sessionId 内存态续传**：首轮从帧 `chatSessionId`（成功输出 `sessionId`）取得会话号，续传经 `--session-id` 回传；会话历史是前端/调用方**内存态**，不落服务端，清空即丢；`debug invoke` 带回的会话号不回写续传状态。
- **invoke 的标识语义**：`--slug` 只进 `skillSlug` 请求头不进 body，是**屏显模板渲染必需**——缺失会导致屏显模板定位工具失败，工具返回 500（上游要求「使用 templateName 定位时 skillSlug header 必填」）；`--device-id` 是任意**稳定标识**（平台预览态用浏览器级 UUID），不是真机绑定设备 uuid，不做设备选择；userId 由服务端从登录态注入，无须传。
- **单飞、无自动重连**：同一沙箱会话流式进行中拒绝新的 send/invoke（单飞）；断流后无自动重连，重试=用户确认后重新发送。
- **沙箱≠真机**：沙箱会话不进真机日志域（真机日志按绑定设备 uuid 查询，见 [log.md](log.md)）；沙箱结果不能作为真机验证证据，真机闭环见 [device.md](device.md) S6。
- **tool call 是另一条链路**：解除发布拦截 TOOL_UNDEBUGGED 的是 [plugin-tool.md](plugin-tool.md) 的 `tool call`——同步 toolFacade/toolCall JSON 调用，`success=true` 即调试通过，服务端把工具状态流转 DRAFT→DEBUGGING_PASSED；`debug invoke` 是 SSE 沙箱直调，**不**改变工具调试状态，两者不可混用（见 S4）。
- **创作对话是另一域**：平台创作助手对话（creator）的次数预检与重连机制不适用沙箱，勿挪用到本模块。

## 交互与确认规则

**前置澄清**：进入本模块前先确认用户目标为「沙箱调试」（而非真机调试或本地模拟器预览），且确需命令行 SSE 调试而非**云端沙箱模拟器**（`skill aiui preview --slug`）。必要输入缺失时先向用户提问，不得猜测默认值往下执行；只问缺失项。执行前确认目标 **slug**（chat）或 **toolCode**（invoke）、**query 或 params** 内容、是否**续传已有会话**（sessionId）。

- **A 必须由用户提供的事实**：query 提示词；params JSON（工具入参实际值）；context 文件内容；续传用 sessionId（来自真实首轮输出，不猜）。
- **B 助手提案、用户拍板**：params 按工具 inputSchema 组装（schema 转化工作流见 [plugin-tool.md](plugin-tool.md)）；多轮时建议携带 sessionId 续传；屏显调试建议补 `--slug`。
- **C 高影响操作显式同意**：本模块**无 `--yes` 命令**；`debug invoke` 非 dry-run，执行前必须向用户确认意图，未确认不发起请求。
- **D 副作用事先告知**：invoke 可能触发第三方写业务与设备指令；沙箱单飞，勿并发发起 chat/invoke。
- **E 失败交互**（错误码处置如下，均不自动重试）：
  - `SANDBOX_FAILED`（收到 error 事件）→ 阅读事件 payload 报告失败原因，询问用户是否修改输入后重发。
  - `STREAM_INCOMPLETE`（EOF/断流无 complete）→ 按失败报告，重试=用户确认后重新发送，不自动重连。
  - `INVALID_RESPONSE`（帧非 JSON/结构异常/会话号非数字）→ 如实报告响应异常，不猜测内容。
  - 事件负载内的**工具级失败**不改变退出码：收到 complete 即 CLI 成功，业务结果须阅读 plugin/result payload 判断。
  - 排障边界：不得脱离 CLI 返回去翻本地源码定位根因。收到 error 事件或 `plugin/result` 里工具级失败时，只报告 payload（is_error、maPattern、message、deviceCommands 的 tts、traceId）并询问用户下一步，不自行扩大排查范围。

## 调试结果交付

S1、S2、S3 在执行调试时保留完整 JSON 事件流，必要时重定向到权限为 0600 的临时文件，避免终端截断大帧。返回前按以下顺序核对并交付结果：

1. **会话与回复**：先看终态和 sessionId，再逐行读取 `.data.event`。若 `rawResponse` 是 JSON 字符串，先解码，再读取 `data.messages[]`。按 `msg_id` 合并 `mime_type: text/plain` 的增量，展示完整回复。S3 无模型回复时报告工具结果。即使流正常结束，也要单独判断工具是否成功。
2. **TTS 播报**：按调用与结果配对检查 `plugin/result`。依次解码消息的 `content` 及其中的 `output`（字段若已是对象直接读取），检查 `is_error` 和工具业务结果。读取 `response.deviceCommands[]` 中 `commandDomain: MACE`、`commandName: MATalk` 的 `payload.tts`，按下发顺序展示原文。若无这类指令，标注「本轮无独立 TTS 指令」。同一条指令的外层和 `gwCommand` 是同一结果，只展示一次。
3. **AIUI 屏显**：同一指令列表出现 `AliGenie.Screen / Render` 时，展示其实际 `pageType`、`uri`、`dataSource` 和有意义的 `config`，省略带签名的资源地址。对本轮 Skill 执行 `qianwen-device-cli --json skill aiui list "$SKILL_SLUG"`，用 `pageType` 精确找到对应 `templateXml`。将原始 XML 和本轮指令的 `payload.data.dataSource` 写到本地临时文件。载荷及命令名优先读取外层字段，外层缺失时再读 `gwCommand`。预览执行 `qianwen-device-cli --json skill aiui preview --xml "$TEMPLATE_XML" --data "$RENDER_DATA" --out "$FIRST_FRAME_PNG"`，读取首帧和 warnings，在同一次答复按[公共约定](../SKILL.md#公共约定)交付工作台链接。多个页面按下发顺序核对。没有 Render 指令时不启动预览；模板无法匹配、数据缺失或预览失败时，如实报告具体原因，不选其他模板或用样例数据替代。要直接用云端真实数据与沙箱闭环复现（免去落临时 XML/数据），改用 `skill aiui preview --slug "$SKILL_SLUG"`，可加 `--xml` 混调未保存草稿。预览操作和验证边界见 [aiui.md](aiui.md)。
4. **验证结论**：分别交代沙箱流、工具结果和本地预览。首帧支持确认画面与数据。动画需要实际观察播放或比较不同时间的帧才能确认，模型描述的时长仅作为模型回复展示。沙箱指令和本地预览都不能证明真机执行。

## 场景剧本

### S1 首轮沙箱对话

前置澄清：目标技能 slug 已创建（草稿即可）；query 由用户提供。

```sh
qianwen-device-cli --json debug chat "$SKILL_SLUG" --query 你好
# 成功输出取 sessionId（帧内为 chatSessionId），供 S2 续传
```

分支判断：技能尚未创建 → 先走 [skill.md](skill.md) S1；收到 complete 才成功，从输出取 sessionId；SANDBOX_FAILED/STREAM_INCOMPLETE → 按 E 节处置，报告用户后由用户决定重发，不自动重试。会话历史是内存态，CLI 进程结束即丢，续传须自行保存 sessionId。

### S2 多轮续传与上下文

前置澄清：sessionId 取自 S1 真实输出；context 键值由用户提供，值均字符串。

```sh
qianwen-device-cli --json debug chat "$SKILL_SLUG" --query 继续 --session-id "$SESSION_ID"
# 需要位置/图片上下文时加 --context（值统一字符串，约定键 latitude/longitude/captureImageUrl）：
qianwen-device-cli --json debug chat "$SKILL_SLUG" --query 附近有什么 --session-id "$SESSION_ID" --context request-context.json
```

```json
// request-context.json（值均为字符串；captureImageUrl 为 OSS 签名 URL）
{ "latitude": "30.27", "longitude": "120.15", "captureImageUrl": "https://oss.example.com/signed-image.jpg" }
```

分支判断：sessionId 必须是正整数且来自真实首轮输出，不猜测；context 只传已有会话上下文 JSON，不猜测字段结构，非字符串值会被拒绝。会话历史内存态不落服务端——换进程/清空后旧 sessionId 可能失效，失效则重新首轮，不自动重建。

### S3 工具直调与屏显调试

前置澄清：toolCode 与 params 实际值由用户确认；invoke 非 dry-run，执行前确认意图；调试屏显须带 `--slug`。

```sh
qianwen-device-cli --json debug invoke "$TOOL_CODE" --input call-params.json --slug "$SKILL_SLUG"
# --device-id 可选：任意稳定标识（非真机绑定设备 uuid），同一标识贯穿多次调用即可
qianwen-device-cli --json debug invoke "$TOOL_CODE" --input call-params.json --slug "$SKILL_SLUG" --device-id "$STABLE_ID"
```

```json
// call-params.json（params 本体，JSON 对象，按工具入参定义组装）
{ "city": "杭州" }
```

分支判断：屏显模板须已保存到 `--slug` 对应技能，缺 `--slug` 头会导致屏显模板定位工具失败（工具返回 500）；业务结果读 `plugin/call`+`plugin/result` 事件 payload 判断（配对优先 `meta_data.tool_invocation_id`），complete 只表示流正常结束，不代表工具业务成功。本场景**不**解除 TOOL_UNDEBUGGED——发布门槛走 S4。

### S4 发布前工具调试门槛

前置澄清：Skill 发布校验（[skill.md](skill.md) S3）报 TOOL_UNDEBUGGED；确认目标工具 unionCode 与 params。

```sh
# 解除 TOOL_UNDEBUGGED 用同步 tool call（plugin-tool.md），不是 debug invoke：
qianwen-device-cli --json tool call "$UNION_CODE" --input tool-call.json    # 非 dry-run，先确认
# 调试通过后重跑发布前校验（skill.md S3）：
qianwen-device-cli --json skill validate start "$SKILL_SLUG"
qianwen-device-cli --json skill validate status "$SKILL_SLUG"
```

```json
// tool-call.json（tool call 输入：{params?,context?}，context 值均字符串）
{ "params": { "city": "杭州" } }
```

分支判断：`tool call` 走同步 toolCall 链路，`success=true` 即调试通过、工具状态流转 DEBUGGING_PASSED；`debug invoke` 是 SSE 沙箱直调，不改变调试状态，不能替代。通过后**重跑校验**确认 TOOL_UNDEBUGGED 消除（见 [skill.md](skill.md) S3）；若校验转报 PUBLISH_PLUGIN → `skill tools publish` 发布显式选择的插件（须 `--yes`，见 [skill.md](skill.md) S3），再重跑校验+扫描。`tool call` 失败读 errorMsg 报告用户，不自动重试（详见 [plugin-tool.md](plugin-tool.md)）。

## 命令字典

| 命令 | 用途 |
|---|---|
| `debug chat` | `SLUG --query TEXT [--session-id N --context FILE]` 沙箱多轮聊天（SSE）。 |
| `debug invoke` | `TOOL_CODE --input FILE [--slug SLUG --device-id UUID]` 工具直调（非 dry-run）。 |

## 安全与 wire 边界

- SSE 终态语义：只有收到 `complete` 事件才算成功；消息体里 `status=complete` 不算终态。EOF/断流而无 `complete` 事件按失败处理（退出 1），不自动重发。
- `debug invoke` 非 dry-run：可能触发第三方写业务与设备指令。失败判定同样以 SSE 为准：收到 `error 事件`或缺少 `complete` 事件才退出 1；事件负载内的工具级失败内容不改变退出码，须阅读事件 payload 判断业务结果，不自动重试。
- `--context FILE` 只传已有会话上下文 JSON，不猜测上下文字段结构。
- 排障边界：调试失败只以 CLI 返回的 event/plugin payload 与平台门户为准；禁止翻本地源码仓或服务代码 grep 错误文案、追调用链、猜根因（本机有源码也算）。需要定位根因先征得用户同意。
