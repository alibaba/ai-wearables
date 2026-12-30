# 设备与真机模块引导

设备标识用 `uuid`；Skill 绑定按 `--mode debug|published` 隔离，两种模式互不影响。先读平台模型与交互规则，再按任务选场景；命令字典与安全边界文末备查。

## 平台模型

- **登记双路径**：设备中心一键绑定（candidates 查可登记设备 → 逐台 add）与 APP 扫码绑定（qr start 生成 H5 二维码，App「我的-扫码」扫码，登记由 App/服务端完成，前端不再调 add）。
- **数量上限**：**个人 5** / **企业 15**——这是**前端门禁**（按账号类型判定，未见服务端限额错误码，服务端未证实）；超限提示先解绑闲置设备后再绑定。
- **开发者模式**：设备级全局开关，非账号级——共享设备开启或关闭对**所有绑定该设备的开发者同时生效**（多开发者共享）；开启后设备可用于开放平台真机测试与私有发布，关闭退出可调试状态、可再次开启。
- **debug/published 隔离**：debug 绑定 = 真机测试（install/uninstall）；published 绑定**只由私有发布 bindDevices 创建**（见 [skill.md](skill.md)），device 侧无 published 解绑能力；私有发布的目标设备必须 debug=true。
- **多开发者共享与 isMySkill**：同一设备可被多个开发者绑定；绑定列表项含 `isMySkill`，他人 Skill 只读，`isMySkill=false` 禁止解绑，如需移除联系对应开发者。
- **双二维码不混用**：`device qr` 是设备登记二维码，`device skill qr` 是 Skill 真机测试二维码；平台 Web UI 真机测试现走**直绑**（install），Skill QR 链路无当前前端消费方（真实 service 调用存在，命令仍有效）。
- **QR 状态开放枚举**：pending/scanned/confirmed 及未知值原样透传，不猜测状态机；`confirmed` 不等于 Skill 安装完成，CLI 不自动绑定。
- **executionVerified 是 CLI 输出语义**，不是平台字段：install 成功只确认绑定（bound:true / executionVerified:false），真机运行证据 = 日志模块的真实会话本身。
- **真机测试不是发布前置门槛**：发布流程无设备/日志校验，发布门槛见 [skill.md](skill.md) S3。

## 交互与确认规则

**前置澄清**：必要输入缺失时先向用户提问，不得猜测默认值往下执行；只问缺失项。操作前确认目标设备 **uuid**、目标 Skill **slug**、**mode**（debug/published，不隐式缺省）。

- **A 必须由用户提供的事实**：设备 uuid；Skill slug；mode（debug/published）；二维码路径选择（登记扫码 / Skill QR）。
- **B 助手提案、用户拍板**：登记路径选择（candidates 有目标设备→一键 add；否则扫码）；解绑前先做绑定查询确认目标与他人 Skill。
- **C 高影响操作显式同意**：`device add`/`remove`/`mode` 与 `device skill install`/`uninstall` 均须用户明确同意后才附加显式 `--yes`，未确认零业务请求。
- **D 副作用事先告知**：mode 作用于共享设备，对所有绑定开发者同时生效；remove 仅移除平台登记，**不解除终端用户绑定**；install 成功≠真机验证（executionVerified:false）；QR confirmed 不自动绑定（登记 QR 的登记由 App/服务端完成）。
- **E 失败交互**：
  - add 业务失败时 CLI 退出码 1 并抛出 `error.code = BUSINESS_ERROR`（失败明细在 `error.details`，含 `{ uuid, message }`）→ 多台登记部分失败时列失败明细，仅对失败设备重试，成功设备不重复登记。
  - 超限（个人 5 / 企业 15）→ 提案先解绑闲置设备，不强行登记。
  - uninstall `isMySkill=false` → 禁止执行，联系对应开发者；未知时由服务端最终判权。
  - remove 门禁：本人 debug Skill 数 >0 时禁止 → **先移除**本人安装的测试 Skill（见 S5）。

## 场景剧本

### S1 登记设备

前置澄清：目标设备 uuid（未知先查 candidates）；是否登记后立即开启开发者模式。

```sh
qianwen-device-cli --json device candidates                 # 设备中心可登记设备
qianwen-device-cli --json device add "$UUID" --debug --yes  # --debug 登记后立即开启开发者模式
```

分支判断：candidates 有目标设备 → 一键绑定路径（前端默认勾选「绑定后立即开启开发者模式」，对应 `--debug`）；设备中心没有 → 扫码路径（见下）。上限门禁：**个人 5 / 企业 15**（前端门禁），超限先解绑闲置设备。多台部分失败：add 业务失败返回退出码 1、`error.code = BUSINESS_ERROR`（`error.details` 含 `{ uuid, message }`），逐台列明细，仅重试失败设备。

扫码路径：

```sh
qianwen-device-cli device qr start                         # 生成本地 HTML 扫码页，stderr 提示路径
qianwen-device-cli --json device qr start                  # 返回会话信息和 qrCodeHtml 路径
qianwen-device-cli --json device qr status "$QR_CODE_ID"   # 状态查询，不自动轮询
```

`device qr start` 复用 CLI 构建环境与当前账号类型（个人/企业），返回会话信息、开发者标识、账号类型及 `qrCodeHtml`（本地 HTML 扫码页绝对路径）。扫码页自包含内嵌二维码与平台视觉样式、零外部请求。助手只交付本地扫码页或二维码截图，不转述二维码内的地址，即使旧版 CLI 返回了该地址。同会话重复 start 不覆盖已生成页面。

用户使用千问 AI 穿戴 App「我的-扫码」扫描二维码，在手机上选择眼镜并确认。不要把 qrCodeId 本身当作扫码内容，也不要因为接口不返回二维码图片就要求用户另到门户重新生成会话。

账号类型缺失或无法识别时，命令返回 INVALID_RESPONSE，不创建二维码会话；不得手工猜测类型。confirmed 表示登记由 App/服务端完成，刷新 device list 确认，不再调用 device add。命令不会自动轮询、登记设备或安装 Skill。

分支判断：状态为开放枚举（pending/scanned/confirmed 及未知值）原样输出；`confirmed` 即登记完成（由 App/服务端完成），**不再调 add**，刷新 `device list` 确认即可。

### S2 开发者模式

前置澄清：设备已登记（S1）；用户知晓共享设备影响（多开发者同时生效）。

```sh
qianwen-device-cli --json device list                        # 确认设备与当前 debug 状态
# 二选一：按用户意图选 on 或 off，勿顺序执行两条
qianwen-device-cli --json device mode "$UUID" --debug on --yes
qianwen-device-cli --json device mode "$UUID" --debug off --yes
```

分支判断：设备级全局开关——共享设备确认文案「当前设备被多个开发者绑定，开启或关闭开发者模式将对所有绑定该设备的开发者同时生效」，先取得用户同意再加 `--yes`；`--debug` 只接受 `on`/`off`。开启后设备可用于真机测试与私有发布；关闭后退出真机测试可调试状态，可再次开启。日志查询前置 = 设备已登记 + 开发者模式已开启（违反分别报 81002/81003），见 [log.md](log.md) S1。

### S3 Skill 真机测试绑定

前置澄清：设备 debug=true（否则先走 S2）；Skill slug 由用户提供；mode 确认为 debug。

```sh
qianwen-device-cli --json device skill install "$UUID" "$SKILL_SLUG" --mode debug --yes
```

分支判断：安装门禁 = 设备已开启开发者模式且该 Skill 未安装；多台下发先告知「当前 Skill 将同时下发到 N 台设备」再执行。install 成功输出 `bound:true` 与 `executionVerified:false`——只确认绑定，真机验证走 S6。替代路径：Skill QR（`device skill qr start` / `device skill qr status`）——平台 Web UI 现走直绑，QR 链路无当前前端消费方（命令仍有效）；`confirmed` 不等于安装完成，CLI 不自动绑定。

### S4 绑定查询与解绑

前置澄清：`--mode` 必填（debug/published，不隐式缺省 published）；解绑目标 uuid+slug 经用户确认。

```sh
qianwen-device-cli --json device skill list "$UUID" --mode debug          # 设备下已绑定 Skill（含 isMySkill）
qianwen-device-cli --json device skill bindings "$SKILL_SLUG" --mode debug --uuid "$UUID"
qianwen-device-cli --json device skill uninstall "$UUID" "$SKILL_SLUG" --mode debug --yes
```

分支判断：bindings 的 `--all`（带出他人 Skill）与显式 `--page` 分页不能混用；他人 Skill（`isMySkill=false`）只读，uninstall 禁止执行，如需移除联系对应开发者。published 绑定只由私有发布 bindDevices 创建，**device 侧无 published 解绑**——调整绑定设备走 [skill.md](skill.md) 私有发布路径。

### S5 移除设备

前置澄清：用户确认移除；知晓 remove 仅移除平台登记、不解除终端用户绑定。

```sh
qianwen-device-cli --json device skill list "$UUID" --mode debug          # 查本人测试 Skill
qianwen-device-cli --json device skill uninstall "$UUID" "$SKILL_SLUG" --mode debug --yes
qianwen-device-cli --json device remove "$UUID" --yes
```

分支判断：门禁顺序——本人 debug Skill 数 >0 时禁止移除，**先移除**当前账号安装的测试 Skill（逐台 uninstall）再 `remove`；他人 Skill 不属本人门禁、也不能代为解绑。移除后该设备无法用于当前账号的真机测试与私有发布，确认前告知用户。

### S6 真机验证闭环

前置澄清：设备已登记 + 开发者模式已开启 + Skill 已完成 debug 绑定（S1–S3）。

```sh
# 闭环：device skill install → 用户对眼镜说话触发真实会话 → 按 uuid+近 1 小时查日志
qianwen-device-cli --json device skill install "$UUID" "$SKILL_SLUG" --mode debug --yes
# 用户对眼镜说话后，走 log.md S1–S3 取证据：
qianwen-device-cli --json log submit --input log-query.json     # condition：uuid + 近 1 小时时间窗
qianwen-device-cli --json log wait "$TASK_ID" --input log-query.json
```

分支判断：install 成功只确认绑定（executionVerified:false，CLI 输出语义），真机运行证据 = 日志里的真实会话本身，须由用户**对眼镜说话**产生会话后再查，CLI 不自动向设备发送对话；证据查询与链路详情分析见 [log.md](log.md) S1–S3（其 S5 为本闭环的反向引用）。沙箱调试（debug chat/invoke）会话不进真机日志域，不能作为真机证据。真机测试**不是发布前置门槛**，发布门槛见 [skill.md](skill.md) S3。

## 命令字典

| 命令 | 用途 |
|---|---|
| `device list` | 查询当前账号已登记设备（不默认输出 originUserId）。 |
| `device candidates` | 查询设备中心可登记设备。 |
| `device add` | `UUID [--debug] --yes` 登记设备到当前账号。 |
| `device remove` | `UUID --yes` 移除平台登记（不解除终端用户绑定）。 |
| `device mode` | `UUID --debug on\|off --yes` 开发者模式（共享设备影响其他开发者）。 |
| `device qr start` / `device qr status` | 创建登记会话并生成本地 HTML 扫码页（qrCodeHtml）；查询扫码状态。 |
| `device skill qr start` | `SLUG --mode debug\|published` 真机测试二维码。 |
| `device skill qr status` | `QR_CODE_ID` Skill 二维码状态（不解释为安装完成）。 |
| `device skill list` | `UUID --mode debug\|published` 设备已绑定 Skill。 |
| `device skill bindings` | `SLUG --mode M [--uuid UUID --all] [--page N]` 绑定查询（--all 与分页隔离）。 |
| `device skill install` | `UUID SLUG --mode M --yes` 绑定（executionVerified=false，真机验证另查 log）。 |
| `device skill uninstall` | `UUID SLUG --mode M --yes` 解绑（非本人 Skill 禁止）。 |

## 安全与 wire 边界

- `device remove` 仅移除平台登记，不解除终端用户绑定；`device add`/`remove`/`mode` 均需 `--yes`，未确认零业务请求。
- 开发者模式作用于共享设备，会影响其他开发者；`--debug` 只接受 `on`/`off`。
- 两种二维码 Facade 不混用：`device qr` 走设备登记二维码，`device skill qr` 走真机测试二维码；状态字符串（pending/scanned/confirmed 及未知值）原样保留，`confirmed` 不等于 Skill 安装完成，CLI 不自动绑定。
- `device skill install` 成功输出 `bound:true` 与 `executionVerified:false`：只确认绑定，真机运行证据以 `log` 模块会话日志为准，CLI 不自动向设备发送对话。
- `device skill uninstall` 先查询同模式绑定，`isMySkill=false` 禁止执行；未知时由服务端最终判权。
- `device skill bindings` 的 `--all` 与显式 `--page` 分页不能混用；`--mode` 必填，不隐式缺省 published。published 模式的绑定查询已有接口支持，但真机执行未经端到端验证。
