# AGENTS.md

本项目为千问 AI 硬件开放平台创建面向开发者（用户）的 SKILL + CLI，帮助开发者理解、接入和使用开放平台。

- **SKILL**：为 AI 编码助手提供平台知识和操作指引。
- **CLI**：提供开发者和 AI 编码助手可调用的命令行工具。

## 本地开发

- CLI 源码、测试和构建脚本位于 `packages/cli/`，面向助手的指引位于 `skills/qianwen-device-cli/`。根包仅用于管理 npm 工作区，不发布。
- 从仓库根目录使用 Node.js `>=22.12.0` 运行 `npm ci` 安装依赖。
- 验证本地 CLI 时，先运行 `npm run build:cli:prod`，再运行 `node packages/cli/dist/index.js --help` 或所需子命令，避免误用全局安装的旧版本。
- 合并前从仓库根运行 `npm run typecheck:cli` 和 `npm run test:cli`。提交信息采用 Conventional Commits，例如 `fix(cli): 修复设备状态输出`。不要强制推送主干 `master`。

## HTTP 接口与实现边界

- CLI 只调用平台现有的 HTTP 接口。新增或修改远程调用时，须有维护者确认的接口契约，说明 URL、HTTP 方法、请求和响应结构。仅有类型声明、模拟数据或路由定义不算依据；无法核实时先联系维护者，不猜测实现。
- 复用 `PortalClient` 处理 HTTP 请求、认证和错误。不要另建传输体系、直接调用后端 RPC、开放任意 HTTP 透传命令，或为 CLI 新增平台接口。

## 日志规范

- 使用 `packages/cli/src/logger.ts` 提供的 `createLogger`。日志统一写入 `stderr`，避免污染 `--json` 的 `stdout`；成功的常规查询不重复打日志。
- 不记录请求体、凭证头或凭证值。敏感字段脱敏与超长字段截断统一由日志模块处理。
