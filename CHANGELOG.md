# Changelog

本项目的所有重要变更都将记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本（SemVer）](https://semver.org/lang/zh-CN/spec/v2.0.0.html)。

## [Unreleased]

## [0.1.0] - 2026-12-30

千问 AI 硬件开放平台开发者 CLI（`qianwen-device-cli`）与配套 Skill（`skills/qianwen-device-cli/`）的首个公开版本。

### 新增

- **Skill 管理与发布前检查**
  - 新增 `skill` 命令组，覆盖列表/详情、空白/脚手架模板/OSS 导入/复制创建、文件树读写与批量变更、可见性与公开市场类目查询。
  - 支持发布前检查链路：`skill validate`（格式校验）、`skill scan`（安全扫描）、`skill privacy detect`（敏感权限检测）及 `skill version list`。
- **插件与工具接入**
  - 新增 `plugin` 命令组，支持 API / MCP / Agent 插件草稿保存、发布、批量导入、复制、删除预检及历史版本查询/回滚。
  - 新增 `tool` 命令组，支持工具增删改查、请求/响应参数配置、启停、调试执行（`tool call`）、入参智能映射与 MCP 差异预览/选择性同步。
- **AIUI 屏显本地真引擎预览**
  - 新增 `skill aiui preview` 双工作台（基于本地 Waft-Lite WASM 与本机浏览器，输出 640×290 PNG 与可交互工作台）：
    - **AIUI 模板预览**（`--xml`）：免登录本地渲染、S1/G1 按键模拟、数据场景编辑与元素检查。
    - **Skill 沙箱联调**（`--slug`，或 `--xml + --slug` 混调）：对接云端沙箱对话、`onUiAction` 回环、TTS、语音识别、摄像头/传图、经纬度与历史轮次回看。
  - 新增 `skill aiui list` / `skill aiui save`，支持查询平台模板合同与显式确认保存。
- **沙箱调试、设备管理、运行日志与平台答疑**
  - 新增 `debug chat` / `debug invoke`（SSE 流式对话与网关直调，支持会话续传与上下文注入）。
  - 新增 `device` 命令组，支持候选设备登记、扫码登记、开发者模式切换及 `debug` / `published` 隔离的 Skill 绑定管理。
  - 新增 `log` 命令组，支持真机运行日志异步查询任务、链路详情查看与 `0600` 受控导出。
  - 新增 `qa ask`，支持平台使用问题 SSE 互动答疑。
- **配套 Skill 与遥测控制**
  - 在仓库 `skills/qianwen-device-cli/` 提供面向 AI 编码助手的操作指引、旅程路由与模块参考文档（含 4 个 AIUI 整页示例模板）。
  - 支持通过 `DO_NOT_TRACK=1` 或 `QIANWEN_DEVICE_CLI_TELEMETRY=0` 关闭命令级遥测。

[Unreleased]: https://github.com/alibaba/ai-wearables/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/alibaba/ai-wearables/releases/tag/v0.1.0
