# 工具直出 Hook 引导（ui_schema.json）

工具直出（业务名）：OpenAPI 与 MCP 插件工具均支持 Hook，在具备 Skill 上下文的工具执行链路中，**调用前（INPUT）/调用后（OUTPUT）**按条件自动执行动作（上屏 RENDER / 播报 SPEAKER），不经过模型生成动作参数。配置载体是 Skill 工作区的 `ui_schema.json`，属 **Tool 域**；Skill 显式调起 AIUI 模板是另一条路径，见 [aiui.md](aiui.md)。本文是 [plugin-tool.md](plugin-tool.md) 的补充引用，配置工具直出时按需加载。

配置保存由平台统一执行格式与语义门禁校验，工具运行时在具备 Skill 上下文的链路中按规则触发 RENDER / SPEAKER 动作。

## 文件契约

顶层数组，每个元素绑定一个工具；无绑定为 `[]`（空串也合法）：

```json
[
  {
    "name": "Edicis.get_daily_news",
    "config": {
      "hooks": [
        {
          "id": "hook-1",
          "stage": "OUTPUT",
          "condition": "true",
          "actions": [
            { "type": "RENDER", "templateName": "daily-news-hot", "renderMode": "open" },
            { "type": "SPEAKER", "template": "{{data.date}}新闻：{{#each data.articles sep='。\n' limit=10}}{{title}}{{/each}}" }
          ],
          "enable": true,
          "intercepted": false
        }
      ]
    }
  }
]
```

字段规则（格式层校验，非法即拒绝保存）：

| 字段 | 规则 |
|---|---|
| `name` | 工具 unionCode（**不带 @版本后缀**），非空、顶层不重复；工具必须真实存在 |
| `hooks[].id` | 非空，同工具内不重复；是 reconcile 的对齐键 |
| `stage` | `INPUT` / `OUTPUT`（大写枚举名） |
| `condition` | Mini-DSL 条件字符串或 null；**空/null 默认命中**；求值异常按不命中处理 |
| `enable` / `intercepted` | 布尔或 null；enable null 视为启用；intercepted null 按阶段兜底（INPUT=true，OUTPUT=false） |
| `actions` | 非空数组，按序执行 |
| RENDER action | `templateName` 必填且**必须已存在于当前 Skill 下**（先建模板再写 hook）；`renderMode` 仅 `open`/`update`/null；`config` 对象或 null，**非 null 时整体覆盖模板默认 config，不是深合并** |
| SPEAKER action | `template` 必填字符串，≤1024 字符；Mini-DSL 占位符（`{{data.x}}`、`{{#each arr sep='…' limit=N}}…{{/each}}`，`_` 当前元素、`@` 下标）；不需要 templateName |

RENDER 与 SPEAKER 可在同一 hook 的 actions 里混配：一次命中同时上屏 + 播报。

## 求值上下文（静默失效陷阱）

- INPUT 阶段：`$` = `input` = 解析后的三方实际请求参数。
- OUTPUT 阶段：`$` = `output` = 工具原始出参（rawResponse）；`input` = 上游调用参数。
- **条件必须显式用顶层根键**：写 `$.success == true` 或 `output.data.articles[0] != null`；裸路径 `data.articles` 恒为 null，条件永远不命中。
- 有序列表**首个命中且产出非空动作结果的规则即返回**，后续规则不再匹配；兜底条件放最后。

## 两阶段语义

| | INPUT | OUTPUT |
|---|---|---|
| 触发时机 | 解析出三方请求参数后、真正调用工具前 | 三方调用完成、构建 MCPResponse 后 |
| 默认拦截 | **是**——短路跳过三方调用，直接返回渲染指令响应 | 否——设备指令追加到响应 deviceCommands 末尾 |
| 典型用途 | 固定提示页/确认页，省一次三方调用 | 工具结果自动上屏/播报 |

SPEAKER 命中时（OUTPUT）：移除原有 MATalk 指令防重复播报，Render 指令置前、MATalk 置后，并在 `toolAnnotations` 写入 `returnDirect: true`——上游 runtime 据此**跳过后续模型轮次直接结束本轮**（工具直出的 RT 收益来源）。官方工具（official=true）的 dataSource 被屏蔽为空，SPEAKER 仅静态文案、RENDER 不透传三方原始数据。

## 配置流程（CLI）

1. **先建模板**（RENDER 需要）：已有 XML 可用 `skill aiui save <slug> --input FILE --yes` 创建，再用回执 templateId 保存数据（详见 [aiui.md](aiui.md)）；模板设计仍属 UI 域。用 `skill aiui list <slug>` 重查模板名与字段合同后再配置 Hook。
2. **写 hook**：`skill file apply <slug> --input actions.json --yes`，action=update、filePath=ui_schema.json（服务端 fileName 必填）。保存即过平台门禁：格式校验 → 语义校验（工具存在、模板归属当前 Skill）→ 文件与 DB 编辑态 reconcile，**同事务，任一失败整体回滚**。
3. **动词边界**：update=校验并对齐；delete=按 `[]` 清空该 Skill 全部工具绑定；rename/其他动词一律拒绝（系统约定文件名）。
4. **验证**：debug 模式即时生效（编辑态直查主表，hook 配置 3s 短缓存）；`debug chat`/`debug invoke` 触发后看会话日志的 render 打点与设备指令。
5. **生效范围**：编辑态只影响 debug；Skill 发版时冻结引用快照并刷新线上缓存，线上按发布态快照执行。版本回滚会把冻结快照写回编辑态。

## 运行时要点（排错用）

- 触发前提：请求带 skillSlug 上下文且 Hook 能力可用；hook 异常一律降级跳过，不影响工具主链路——**hook 没生效先查条件表达式与模板归属，不是报错**。
- 配置缓存与降级：编辑态约有数秒短缓存，发布态走长期缓存；上游限流或存储异常时跳过 hook。工具运行态 code 带 `@版本` 后缀，匹配时自动剥离。
- 模板解析：编辑态读取当前草稿，发布态按 Skill 线上版本定位模板版本快照。模板不存在/未发布/归属不匹配 → 降级跳过。
- 历史负缓存：曾为空绑定的工具可能存在较长负缓存周期，新绑定未及时生效时需联系平台侧清缓存。

## 安全边界

- hook 配置写入是**高影响操作**：改变工具执行行为（可能拦截真实调用），须用户确认后 `--yes`。
- `condition`/`template` 是自由文本，写错不报错只静默失效；保存前逐字核对字段路径与模板名。
- 官方工具 dataSource 屏蔽是平台强制，不可绕过；不要试图用 hook 把官方接口原始数据透传上屏。
- 删除模板前平台会反查 hook 引用，被引用时拒绝删除——先改 ui_schema 移除引用再删模板。