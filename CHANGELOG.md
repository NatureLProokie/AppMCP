# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/)。

## [0.1.1] - 2026-12-25

### 新增

- 新增英文 `README.en.md`，并在中英文 README 中加入可缩放的 SVG 产品介绍图与语言切换链接。

### 变更

- 开发依赖升级到 TypeScript `~7.1.2`，工作区包由 TypeScript 7 原生 `tsc` 与 `tsdown` 检查和生成声明。

### Fixed

- 恢复 TypeScript 7.1.2 下的 `npm run typecheck`：工作区包继续使用 TypeScript 7 原生 `tsc`，Vue SFC 通过 `@typescript/typescript6` 兼容编译器运行 `vue-tsc`。

## [0.1.0] - 2026-12-25

首次以独立开源仓库形式整理 `@appmcp/client` 与 `@appmcp/adapter`。

### 新增

- 浏览器 SDK：`ensureWebMCP()`、`connectWebMCP()`、动态工具同步、取消、超时结果忽略和自动重连。
- Node.js Adapter：MCP Streamable HTTP、MCP stdio、浏览器 WebSocket Gateway、多页面路由和 CLI。
- 工具描述、输入 Schema、输出 Schema、`readOnlyHint` 与对象结果 `structuredContent` 支持。
- `authenticate(req, channel) => Identity` 身份隔离，支持按 `subject` 共享或隔离网关作用域，并通过 `Identity.signal` 撤销活动连接。
- Nginx HTTPS/WSS 与 `auth_request` 会话校验模板。
- Vue 三维模型工作台示例，以及本机冒烟与 Edge CDP 验收脚本。
- GitHub Actions CI、发布工作流和依赖更新配置。

### 安全

- 所有服务和开发脚本默认只监听 `127.0.0.1`。
- 浏览器 WebSocket 严格校验 `Origin` 与 `Host`；非回环绑定需要认证策略和 `allowedOrigins`。
- MCP HTTP 支持独立 Bearer token；非回环 HTTP 必须提供 token 或 `authenticate`。
- 增加每页工具数、待处理调用数、帧大小、身份作用域和 MCP 会话上限。
- 工具输出不匹配 `outputSchema` 时返回错误且不回显原始结果。
- 敏感配置不再从静态 `.env` 读取到监控页，浏览器端 API Key 仅保留在页面内存中。

### 兼容性说明

- Node.js 要求 `^22.18.0 || >=24.11.0`。
- 测试覆盖 MCP `2025-11-25` 会话协议与 `2026-07-28` 现代协议。
- 在 `0.x` 阶段，次版本升级可能包含 API 调整；破坏性变化会在本文件中记录。
