<div align="center">

<img src="hhttps://img.alicdn.com/imgextra/i3/O1CN01w27PDh4amdE451aO_!!6000000003491-2-tps-2010-1074.png" alt="device.qian.com" />

# 千问 AI 硬件开放平台 CLI (`qianwen-device-cli`)

[![npm version](https://img.shields.io/npm/v/qianwen-device-cli.svg)](https://www.npmjs.com/package/qianwen-device-cli)
[![license](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18.17.0-brightgreen.svg)](https://nodejs.org/)
[![skills.sh](https://skills.sh/b/alibaba/ai-wearables)](https://skills.sh/alibaba/ai-wearables)

面向开发者与 AI 编码助手的千问 AI 硬件开放平台命令行工具，覆盖登录身份、插件与工具接入、Skill 创建编辑、AIUI 屏显本地真引擎预览、沙箱调试、设备登记与真机绑定、运行日志取证、平台使用答疑与版本检测。



## 核心功能介绍

| 功能域 | 核心能力 |
|---|---|
| **Skill 管理** | Skill 文件树读写、空白/模板/OSS 导入/复制创建、编辑删除、类目与可见性查询、发布前检查（格式校验 / 安全扫描 / 敏感权限检测）、工具依赖与版本查询 |
| **插件与工具** | API / MCP / Agent 三类插件接入、工具三段参数保存与调试、MCP 差异预览与选择性同步、入参智能映射、草稿发布与版本回滚、Hook 工具直出 |
| **沙箱调试** | 对草稿工作区进行 SSE 多轮对话与工具直调、上下文续传与屏显调试 |
| **运行日志** | 真机运行日志异步查询任务、链路详情分析与受控导出（`0600`） |
| **设备与真机** | 设备登记（候选绑定 / 扫码绑定）、开发者模式、debug/published 绑定隔离与真机 Skill 管理 |
| **平台答疑** | 平台使用问题互动答疑（SSE 纯文本流） |
| **AIUI 屏显** | 基于本地 Waft-Lite WASM 真引擎的双工作台：**模板预览**（`--xml` 免登录看布局/改 XML/测数据与按键）与 **沙箱联调**（`--slug` 复现已入库模板，或 `--xml + --slug` 混调云端真实数据）；支持 PNG 截图与浏览器工作台双交付 |

![skill本地调试](https://img.alicdn.com/imgextra/i3/O1CN01aqX9tycT3kE5Udni_!!6000000004120-2-tps-2706-1812.png)


## 安装

### 方式一：安装配套 Skill（推荐，AI 编码助手）

通过 [skills.sh](https://skills.sh/alibaba/ai-wearables) 将 [`qianwen-device-cli`](skills/qianwen-device-cli/SKILL.md) 技能安装到你的 AI 编码助手（如 Claude Code、Cursor、Windsurf 等）。安装后，助手会在首次对话时引导完成 CLI 安装与登录：

```sh
# 交互式选择并安装
npx skills add alibaba/ai-wearables

# 或直接全局安装 qianwen-device-cli
npx skills add alibaba/ai-wearables@qianwen-device-cli -g -y
```

查看或检索该 Skill：

```sh
npx skills add alibaba/ai-wearables --list
npx skills find qianwen-device-cli
```

### 方式二：直接安装 CLI

运行要求 **Node.js `>=18.17.0`**。

```sh
npm install -g qianwen-device-cli --registry=https://registry.npmjs.org
```

验证安装与环境：

```sh
qianwen-device-cli --cli-version
qianwen-device-cli --json doctor
qianwen-device-cli auth login
qianwen-device-cli --json upgrade   # 只读检测最新版本，不自动安装
```

- 查看 CLI 自身版本用 `-V` 或 `--cli-version`；子命令的 `--version` 用于传业务版本号。
- 若从源码本地运行，请参见下方「[开发与测试](#开发与测试)」。

## 开发与测试

本地开发要求 **Node.js `>=22.12.0`**（发布后的 CLI 运行时要求 `>=18.17.0`）。

```sh
npm ci
npm run build:cli:prod        # 构建正式环境产物 packages/cli/dist/
node packages/cli/dist/index.js --help

npm run typecheck:cli         # TypeScript 类型检查（含测试与工作台）
npm run test:cli              # 编译测试产物并运行全量单测与本地契约测试
npm run test:cli:e2e          # 仅运行 CLI 入口 E2E
```

可选的真实浏览器 + WASM 工作台回归（默认跳过）：

```sh
QIANWEN_DEVICE_CLI_AIUI_BROWSER_E2E=1 node --test packages/cli/dist-test/test/aiui-browser.test.js
```

## 支持与反馈

- **平台文档**：https://device.qianwen.com/docs?docId=6668302
- **问题反馈**：[GitHub Issues](https://github.com/alibaba/ai-wearables/issues)
- **在线答疑**：工作日 9:00–18:00，钉钉群号 `174890015510`

## License

本项目采用 [Apache License 2.0](LICENSE)。随包分发的第三方与独立组件许可/说明见：

- [`packages/cli/lib/remote-telemetry/NOTICE`](packages/cli/lib/remote-telemetry/NOTICE)（Apache-2.0）
- [`packages/cli/lib/waft-lite/LICENSE`](packages/cli/lib/waft-lite/LICENSE)
