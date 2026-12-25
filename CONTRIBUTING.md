# 贡献指南

感谢你愿意改进 AppMCP。提交改动前，请先确认你了解本项目处理的是浏览器页面、WebMCP 与 MCP 客户端之间的安全边界。

## 开发环境

- Node.js `^22.18.0 || >=24.11.0`
- npm
- 运行浏览器演示时需要支持 WebGL 2 的现代浏览器
- 需要本机 HTTPS 和 Edge CDP 验收时，分别准备 OpenSSL 与 Edge

```sh
npm ci
npm run typecheck
npm test
npm run build
```

`npm test` 会先构建两个包，再运行 `tests/*.test.mjs`。`npm run build` 还会构建 Vue 示例，并在 `examples/vue-demo/dist/` 生成 `THIRD_PARTY_LICENSES.md`。

`npm run typecheck` 使用 TypeScript 7 原生 `tsc` 检查工作区包；由于 `vue-tsc` 仍依赖旧版 JavaScript Compiler API，Vue SFC 检查通过 `scripts/vue-typecheck.cjs` 调用 `@typescript/typescript6` 兼容编译器完成。升级或移除该兼容依赖前，先确认 `vue-tsc` 已原生支持 TypeScript 7。

## 本机演示与验收

```sh
npm run dev
```

然后在第二个终端运行：

```sh
npm run smoke
```

`npm run dev` 默认只监听 `127.0.0.1`。不要在提交的脚本里恢复 `0.0.0.0` 绑定或免认证的局域网开关。

Edge CDP 验收需要先以远程调试方式启动 Edge，并让 DevTools 端点监听 9333 端口，然后运行：

```sh
npm run edge-acceptance
```

可通过 `EDGE_CDP_URL`、`APPMCP_URL`、`APPMCP_PORT`、`APPMCP_DEMO_URL`、`APPMCP_TOKEN` 调整地址。验收脚本会打开两个演示页面，验证页面前缀、独立页面 ID、状态修改、动态工具数量与调用结果。

## 代码约定

- 代码使用 TypeScript strict 模式和原生 ESM；浏览器包和 Node 包不要互相引入浏览器或 Node 专用 API。
- 新增协议消息或字段时，同时更新 `packages/rpc-protocol/index.ts`、类型检查、运行时校验和对应测试。
- 保持现有错误语义：协议级的无效消息可以关闭连接；单个工具的 Schema 问题应尽量通过 `rejectedTools` 返回给页面。
- 浏览器端不得把 API Key、登录 token 或会话凭据写入 `localStorage`、URL 或静态配置。
- Adapter 新增监听或代理选项时，默认值必须保持回环、最小权限和安全失败。
- 不要提交 `node_modules/`、`dist/`、`.local/`、证书、私钥、`.env`、本地配置文件或打包生成的 `.tgz`。
- 修改身份隔离、来源校验、帧大小限制、Schema 校验或结果脱敏逻辑时，需要补充对应回归测试。

## 测试要求

至少运行：

```sh
npm run typecheck
npm test
npm run build
npm audit --registry=https://registry.npmjs.org
npm pack --dry-run --workspace @appmcp/client --workspace @appmcp/adapter
```

涉及浏览器连接、工具发现、页面路由或输出 Schema 的改动，请再运行 `npm run smoke`。涉及 WebSocket 升级、Nginx 或身份撤销的改动，应在问题描述中写明实际测试环境和结果。

支持的最低 Node.js 分支是 22.18.x，当前主线还应验证 24.11+。如果条件允许，请同时在两个分支运行测试。

## 提交与 Pull Request

- 一个 PR 聚焦一个问题，避免把无关格式化或依赖升级混在一起。
- 说明改动动机、行为变化、测试命令和结果；涉及安全边界时请附威胁分析。
- 新增依赖前说明必要性、许可证、维护状态和体积/安全影响。
- 面向用户的 API、CLI、环境变量、默认监听地址或部署模板变化必须同步更新文档。
- 不要在公开 PR 中粘贴真实密钥、Cookie、用户数据或内部地址。

## 安全漏洞

不要通过公开 issue 报告安全漏洞。请先阅读 [SECURITY.md](SECURITY.md)。

## 许可

提交贡献即表示你同意以 Apache License 2.0 许可你的贡献。请不要提交你无权许可的代码、图片或数据。
