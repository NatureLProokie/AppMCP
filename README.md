# AppMCP

AppMCP 把浏览器页面里通过 WebMCP（`document.modelContext`）注册的工具桥接为标准 MCP 工具。MCP 客户端可以通过 Streamable HTTP 或 stdio 发现并调用这些工具，而工具函数始终留在原页面中执行，可以访问组件状态、页面数据和业务服务。

它解决的是“让 Agent 操作当前已登录的网页应用”这一类问题：你不需要安装浏览器扩展，也不需要通过远程调试协议操纵页面。前端引入 `@appmcp/client`，服务端或本机运行 `@appmcp/adapter`，Claude Code 等 MCP 客户端即可调用当前标签页里的工具。

## 能力概览

- 浏览器 SDK：基于 `@w3c/webmcp-polyfill`，支持工具发现、执行、取消、动态注册/注销和断线重连；非安全上下文自动使用内置兼容实现。
- MCP Adapter：同时提供 Streamable HTTP 与 stdio 传输、多标签页路由、参数与结果 Schema 校验、请求取消和超时控制。
- 多页面与多用户：工具名带页面前缀；通过 `authenticate(req, channel)` 可按登录身份隔离浏览器连接、MCP 会话、工具目录和调用。
- 安全默认值：默认只监听 `127.0.0.1`，严格校验 Host、Origin；非回环绑定必须提供鉴权策略，开发脚本不会自动暴露到局域网。
- 部署能力：提供 Nginx 会话校验与 HTTPS/WSS 反向代理模板，适合接入现有登录体系。

```text
浏览器页面
  document.modelContext.registerTool(...)
            │
            ▼
@appmcp/client ── WebSocket / WSS ──► @appmcp/adapter
                                        │ 参数校验、路由、超时、身份隔离
                                        ├─ Streamable HTTP /mcp
                                        └─ stdio
                                               │
                                               ▼
                                          MCP 客户端
```

## 快速开始

需要 Node.js `^22.18.0 || >=24.11.0`、npm，以及支持 WebGL 2 的现代浏览器。

在仓库根目录安装依赖并启动本机演示。`npm run dev` 会构建工作区包，同时启动：

- Vue 三维模型工作台：`http://127.0.0.1:5178/`
- MCP Streamable HTTP：`http://127.0.0.1:8789/mcp`
- 浏览器 WebSocket：`ws://127.0.0.1:8789/appmcp/ws`

```sh
npm ci
npm run dev
```

打开 `http://127.0.0.1:5178/`，等待页面显示“已同步 2 个工具”。保持页面打开，在第二个终端运行：

```sh
npm run smoke
```

`smoke` 会通过 MCP SDK 发现带页面前缀的工具，调用 `get_current_model`，并打印页面返回值。整个过程不需要模型账号或 API Key。

需要完整 HTTPS + WSS 本机联调时，安装 OpenSSL 后运行：

```sh
APPMCP_HTTPS=1 npm run dev
```

开发证书只包含 `localhost` / `127.0.0.1`，有效期 30 天，首次访问需手动信任。端口或环境变量调整方式见 [GUIDE.md](GUIDE.md)。

### 接入 Claude Code

HTTP 模式可以直接加载仓库内的配置：

```sh
claude --mcp-config examples/claude-code.http.json
```

也可以手动添加：

```sh
claude mcp add --transport http appmcp http://127.0.0.1:8789/mcp
```

stdio 模式的示例配置位于 [examples/claude-code.stdio.json](examples/claude-code.stdio.json)，需在仓库根目录启动 Claude Code，以便示例中的相对路径可解析。

在会话中输入：

> 读取当前三维模型，然后把它切换为晶体（crystal）并打开线框。等工具列表更新后，读取顶点数和三角面数。

演示注册了三个页面工具：

| 页面工具 | 示例参数 | 行为 |
| --- | --- | --- |
| `get_current_model` | `{}` | 返回当前模型、线框状态、页面 ID 和调用次数 |
| `select_model` | `{ "id": "crystal", "wireframe": true }` | 切换模型和线框模式；线框开启时动态注册 `model.get_mesh` |
| `model.get_mesh` | `{}` | 返回当前网格的顶点数与三角面数；关闭线框后注销 |

MCP 中显示的工具名带页面标识。含点号或过长的名称会生成带摘要的别名，实际名称以 `tools/list` 为准。

## 在自己的应用中使用

仓库当前提供源码与本地打包方式；发布到 npm 后可以直接 `npm install @appmcp/client @appmcp/adapter`。从源码打包：

```sh
npm run build:packages
npm pack --workspace @appmcp/client
npm pack --workspace @appmcp/adapter
```

将生成的 `appmcp-client-*.tgz` 和 `appmcp-adapter-*.tgz` 安装到你的项目。浏览器端注册工具并连接 Adapter：

```ts
import { connectWebMCP, ensureWebMCP } from '@appmcp/client'

const context = ensureWebMCP()
const lifetime = new AbortController()

await context.registerTool({
  name: 'get_page_title',
  description: '读取当前标签页的标题',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  execute: () => ({ title: document.title }),
}, { signal: lifetime.signal })

const connection = connectWebMCP({
  context,
  label: '我的应用',
  path: 'ws://127.0.0.1:8789/appmcp/ws',
})

export function dispose() {
  lifetime.abort()
  connection.close()
}
```

然后启动 Adapter，并把页面 Origin 加入白名单：

```sh
npx appmcp --allowed-origins http://127.0.0.1:5173
```

刷新页面后，MCP 客户端即可在 `http://127.0.0.1:8789/mcp` 发现 `get_page_title`。若通过同源反向代理转发 `/appmcp/ws`，可以省略 `path`，SDK 默认连接当前页面的 `/appmcp/ws`；HTTPS 页面自动使用 WSS。

## 安全默认值

- **仅回环监听**：`startAdapter()`、CLI、`npm run dev` 和 Vue 演示默认只绑定 `127.0.0.1`。
- **严格匹配来源**：浏览器 WebSocket 必须提供精确匹配 `allowedOrigins` 的 `Origin`，Host 头也会校验。
- **非回环强制鉴权**：监听非回环地址时必须传入 `authorizeBrowser` 或 `authenticate`，并配置 `allowedOrigins`；HTTP 传输还必须提供 Bearer `token` 或由 `authenticate` 同时校验 MCP 请求。
- **按身份隔离**：HTTP 模式下可用 `authenticate(req, channel) => Identity` 同时认证 `browser` 和 `mcp` 两条通道。相同 `subject` 共享隔离作用域，不同 `subject` 互相不可见；`Identity.signal` 中止时会断开该身份的活动连接和 HTTP 流。
- **资源上限**：每页最多 128 个工具，每个网关最多 128 个待处理调用，单帧最多 1 MiB，调用默认 30 秒超时，按身份最多保留 100 个活动作用域。
- **页面权限**：工具在页面上下文中以当前用户权限执行。Adapter 只转发元数据、参数和结果，业务授权仍应在工具实现或后端服务内完成。

生产部署应使用 HTTPS/WSS，并通过 Nginx 或其他网关把登录会话传给 Adapter。完整说明、回调示例和部署清单见 [GUIDE.md](GUIDE.md)。

## 仓库结构

| 路径 | 职责 |
| --- | --- |
| `packages/webmcp-client/` | 浏览器 SDK：WebMCP 初始化、发现、执行、取消、重连 |
| `packages/mcp-adapter/` | Node.js 网关、MCP 服务、身份隔离与 CLI |
| `packages/rpc-protocol/` | 浏览器与 Adapter 之间的共享消息类型和运行时检查 |
| `examples/vue-demo/` | Vue 三维模型工作台 |
| `examples/nginx-deployment/` | Nginx HTTPS/WSS 与会话校验模板 |
| `scripts/` | 本机开发、冒烟和浏览器验收脚本 |
| `tests/` | 协议、网关、客户端与兼容上下文测试 |

## 开发与验证

```sh
npm run typecheck
npm test
npm run build
npm audit --registry=https://registry.npmjs.org
npm pack --dry-run --workspace @appmcp/client --workspace @appmcp/adapter
```

需要真实浏览器联调时，先运行 `npm run dev`，再在另一个终端运行 `npm run smoke`。Edge CDP 验收流程与发布步骤见 [GUIDE.md](GUIDE.md)、[CONTRIBUTING.md](CONTRIBUTING.md) 和 [RELEASING.md](RELEASING.md)。

## 文档与社区

- [GUIDE.md](GUIDE.md)：架构、SDK/Adapter API、鉴权、部署与故障排查
- [CONTRIBUTING.md](CONTRIBUTING.md)：开发环境、测试要求和提交规范
- [SECURITY.md](SECURITY.md)：漏洞报告、威胁模型和部署检查清单
- [RELEASING.md](RELEASING.md)：版本、打包、npm 发布和校验流程
- [WebMCP 草案](https://webmachinelearning.github.io/webmcp/)
- [WebMCP Polyfill](https://github.com/w3c-oss/webmcp-polyfill)

## 许可

本项目使用 [Apache License 2.0](LICENSE)。第三方依赖与归属说明见 [NOTICE](NOTICE)。
