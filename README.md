# AppMCP Frontend MCP Bridge

[中文](README.md) | [English](README.en.md)

![AppMCP Frontend MCP Bridge 介绍图](images/AppMCP_Product_Overview_ZH.svg)

### 让 MCP Agent 直接调用正在运行的前端 JavaScript 工具

**Bring your running frontend JavaScript tools to MCP Agents.**

AppMCP 把前端应用里**显式注册**的 JavaScript 工具，通过 WebSocket/RPC 适配为标准 MCP Tools。Claude Code 等 MCP Agent 用 `tools/list` 发现工具、用 `tools/call` 发起调用；工具函数始终留在前端应用的 JavaScript Runtime 中执行，可以直接访问组件状态、当前页面数据和前端业务服务。

> **不依赖任何特定浏览器，也不需要浏览器扩展或自动化。** 不依赖原生 WebMCP API、Playwright/CDP；只要有正在承载前端应用的 JavaScript Runtime（浏览器页面或 WebView）即可运行 SDK。AppMCP 基于 `@w3c/webmcp-polyfill` 和内置兼容实现提供 `document.modelContext` 工具注册接口，不是原生 WebMCP 实现。

[30 秒跑通](#30-秒跑通) · [工作原理](#工作原理) · [接入你的应用](#接入你的应用) · [生产部署](#生产部署) · [安全模型](#安全模型) · [完整技术指南](GUIDE.md)

> **30 秒跑通**：执行 `npm ci`、`npm run dev`，打开 `http://127.0.0.1:5178/`，再在另一个终端运行 `npm run smoke`。无需模型账号或 API Key。

## 为什么是 AppMCP

- **前端原生执行（Frontend-native execution）**：JavaScript 函数不在后端重写，也不迁移状态；工具直接使用当前页面里的 store、组件对象和业务服务。
- **标准 MCP 接入**：Agent 使用标准的 `tools/list`、`tools/call` 和 `notifications/tools/list_changed`；Adapter 提供 Streamable HTTP 与 stdio，不需要为每个客户端写专用适配层。
- **浏览器无关（Browser-agnostic）**：不绑定 Chrome/Edge，不依赖浏览器扩展、Playwright 或 CDP；标准 WebMCP API 不可用时，SDK 自动切换到内置兼容实现。
- **调用的是已注册工具，不是任意 JavaScript**：只有前端通过 `registerTool` 显式暴露、通过 Schema 校验并且当前页面在线的工具才能被 Agent 调用。
- **面向真实部署**：默认只监听回环地址，支持精确 Origin/Host 校验、Bearer token、按用户身份隔离、Nginx `auth_request`、HTTPS/WSS、运行时配置和子路径部署。

与常见方案的区别：

| 方案 | 工具在哪里执行 | 特点与边界 |
| --- | --- | --- |
| 浏览器自动化（Playwright / CDP） | 驱动真实页面或注入脚本 | 依赖选择器和页面流程，通常不能直接复用应用内部函数 |
| 传统后端 MCP Server | 后端进程 | 需要另行暴露业务 API，拿不到当前前端状态 |
| **AppMCP** | **前端显式注册的 JavaScript 函数** | 需要接入 SDK 并保持前端应用在线；不向页面注入任意代码 |

## 工作原理

```mermaid
flowchart LR
  subgraph Frontend["前端应用 Runtime（浏览器 / WebView）"]
    direction TB
    Bridge["@appmcp/client<br/>Frontend Bridge"]
    Context["WebMCP Polyfill / 兼容 Context<br/>document.modelContext"]
    Tools["显式注册的 JavaScript 工具<br/>组件状态 · Store · 业务服务"]
    Bridge -->|"getTools / executeTool"| Context
    Context -->|"execute(args, { signal })"| Tools
    Tools -->|"JSON result / error"| Context
    Context -->|"result"| Bridge
  end

  Agent["Claude Code / MCP Agent"]
  Adapter["@appmcp/adapter<br/>Tool Registry · Schema · Gateway<br/>Streamable HTTP / stdio"]

  Agent <-->|"标准 MCP<br/>tools/list · tools/call"| Adapter
  Adapter <-->|"WebSocket / RPC<br/>工具 Schema · 调用 · 取消 · 结果"| Bridge
```

一次完整的调用链：

1. 前端调用 `ensureWebMCP()`，再用 `document.modelContext.registerTool()` 注册工具。
2. `@appmcp/client` 通过 WebSocket 把工具名称、描述和 JSON Schema 同步给 Adapter，并监听 `toolchange`。
3. Adapter 校验并编译 Schema，将工具暴露为带页面前缀的 MCP Tools。
4. Agent 发起 `tools/call`；Adapter 校验参数、选择页面，并通过 WebSocket/RPC 转发调用。
5. 前端在自己的 JavaScript Runtime 中执行真实函数；取消信号通过 `AbortSignal` 传入。
6. 结果返回 Adapter，按 `outputSchema` 校验后以 MCP `content` / `structuredContent` 返回给 Agent。

**一句话记住核心设计：工具描述和 Schema 由 Adapter 提供给 Agent，实际 JavaScript 函数在前端执行。**

## 30 秒跑通

需要 Node.js `^22.18.0 || >=24.11.0` 与 npm。快速开始的三维示例还需要支持 WebGL 2 的现代浏览器；SDK 本身只要求承载前端应用的标准 JavaScript Runtime。

```sh
npm ci
npm run dev
```

`npm run dev` 会构建两个包，并只在本机启动：

| 服务 | 地址 |
| --- | --- |
| 真实前端示例（Vue 三维模型工作台） | `http://127.0.0.1:5178/` |
| MCP Streamable HTTP | `http://127.0.0.1:8789/mcp` |
| 浏览器 WebSocket | `ws://127.0.0.1:8789/appmcp/ws` |

打开 `http://127.0.0.1:5178/`，等待页面显示“已同步 2 个工具”。保持页面打开，在第二个终端运行：

```sh
npm run smoke
```

预期输出类似：

```text
MCP 2026-07-28 tools/list [
  'p_<page-id>__get_current_model',
  'p_<page-id>__select_model'
]
tools/call get_current_model {
  model: { id: 'trefoil', name: '三叶结', color: '#ff6d20', wireframe: false },
  pageId: '...',
  callNumber: 1
}
```

这条命令完成了一次真实闭环：**页面注册工具 → Adapter 同步工具 → MCP 客户端发现工具 → 发起调用 → 前端执行函数并返回结果**。不需要模型账号或 API Key。

仓库中的 Vue 示例实现了以下真实工具（见 `examples/vue-demo/src/tools.ts`）：

| 页面工具 | 调用参数 | 页面行为或返回值 |
| --- | --- | --- |
| `get_current_model` | `{}` | 返回当前模型、线框状态、页面 ID 和调用次数 |
| `select_model` | `{ "id": "crystal", "wireframe": true }` | 切换模型和线框模式；开启线框时动态注册 `model.get_mesh` |
| `model.get_mesh` | `{}` | 返回线框网格的顶点数和三角面数；关闭线框后自动注销 |

切换线框后，页面工具数从 2 变为 3，Adapter 会向 MCP 客户端发出 `notifications/tools/list_changed`。这就是“工具随前端应用状态动态变化”的实际示例。

### 用 Claude Code 操作页面

HTTP 模式可直接加载仓库配置：

```sh
claude --mcp-config examples/claude-code.http.json
```

在会话中尝试：

> 读取当前三维模型，然后把它切换为晶体（crystal）并打开线框。等工具列表更新后，读取顶点数和三角面数。

也可以手动添加 MCP Server：

```sh
claude mcp add --transport http appmcp http://127.0.0.1:8789/mcp
```

stdio 配置位于 `examples/claude-code.stdio.json`，需在仓库根目录启动，保证其中的相对路径可解析。

## 接入你的应用

### 1. 安装包

包尚未发布到 npm 时，先在仓库根目录打包：

```sh
npm run build:packages
npm pack --workspace @appmcp/client
npm pack --workspace @appmcp/adapter
```

在业务项目中安装生成的两个 `.tgz` 文件；发布到 npm 后可直接执行：

```sh
npm install @appmcp/client @appmcp/adapter
```

### 2. 在前端注册工具并连接 Adapter

下面是与 `examples/vue-demo/src/tools.ts` 对应的真实工具写法：

```ts
import { connectWebMCP, ensureWebMCP } from '@appmcp/client'
import { record, snapshot } from './state'

const context = ensureWebMCP()
const lifetime = new AbortController()

await context.registerTool({
  name: 'get_current_model',
  description: '读取当前选中的三维模型与显示模式',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  // 函数留在当前页面执行，可以直接访问前端状态
  execute: () => record('get_current_model', snapshot()),
}, { signal: lifetime.signal })

const connection = connectWebMCP({
  context,
  label: '三维模型工作台',
  path: 'ws://127.0.0.1:8789/appmcp/ws',
})

// 页面或组件卸载时：
// lifetime.abort()
// connection.close()
```

`execute` 可以同步或返回 Promise，第二个参数提供 `{ signal }`，用于响应 MCP 取消。返回值必须能 JSON 序列化；声明了 `outputSchema` 时，Adapter 会校验返回值，不匹配时不会回显原始结果。

工具随页面状态动态注册/注销时，使用 `registerTool` 的第二个参数。下面是 `examples/vue-demo/src/tools.ts` 中 `model.get_mesh` 的真实模式：

```ts
import { current, record, stats } from './state'

const meshLifetime = new AbortController()
await context.registerTool({
  name: 'model.get_mesh',
  description: '读取当前几何体的顶点数与三角面数',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  execute: () => record('model.get_mesh', { id: current.value.id, ...stats.value }),
}, { signal: meshLifetime.signal })

// 关闭线框时中止注册；触发 toolchange 后 Adapter 发出 notifications/tools/list_changed
meshLifetime.abort()
```

### 3. 启动 Adapter

假设你的开发页面运行在 `http://127.0.0.1:5173`：

```sh
npx appmcp --allowed-origins http://127.0.0.1:5173
```

默认监听 `127.0.0.1:8789`。浏览器页面通过 WebSocket 连接，MCP 客户端连接 `http://127.0.0.1:8789/mcp`。

如果页面与 Adapter 之间使用同源反向代理，`connectWebMCP` 可以省略 `path`，默认连接页面的 `/appmcp/ws`。HTTPS 页面必须使用 WSS 或同源代理。

## MCP 配置

Claude Code HTTP 配置（`examples/claude-code.http.json`）：

```json
{
  "mcpServers": {
    "appmcp": {
      "type": "http",
      "url": "http://127.0.0.1:8789/mcp"
    }
  }
}
```

stdio 模式下，MCP 客户端会拉起 Adapter 进程，但浏览器 WebSocket 仍会监听。需先执行 `npm run build:packages`，并在仓库根目录启动：

```json
{
  "mcpServers": {
    "appmcp": {
      "type": "stdio",
      "command": "node",
      "args": ["packages/mcp-adapter/dist/cli.mjs", "--stdio"]
    }
  }
}
```

发布到 npm 后，可将 stdio 配置换成 `npx -y @appmcp/adapter --stdio`；若项目已经安装 `@appmcp/adapter`，也可以直接使用其本地 `appmcp` 可执行文件。不同 MCP 客户端的配置格式可能不同，核心地址始终是同一个 Streamable HTTP `/mcp` 端点或 stdio 进程。

## 生产部署

```mermaid
flowchart TB
  subgraph Users["用户侧"]
    Front["Browser / WebView<br/>前端 dist + @appmcp/client"]
    Agent["Claude Code / MCP Agent"]
  end

  subgraph Server["服务端主机"]
    Nginx["Nginx<br/>HTTPS · 静态资源 · auth_request<br/>WebSocket Upgrade · /mcp 代理"]
    Adapter["@appmcp/adapter<br/>127.0.0.1:8789"]
  end

  Front <-->|"HTTPS 静态资源 / WSS /appmcp/ws"| Nginx
  Agent <-->|"MCP Streamable HTTP /mcp"| Nginx
  Nginx <-->|"反向代理：WS /appmcp/ws + 可选 /mcp"| Adapter
```

> **Nginx 只负责静态资源托管和请求转发，不负责执行前端工具。** 真正的 JavaScript 函数始终在用户浏览器/WebView 的前端 Runtime 中执行。

| 场景 | 部署方式 |
| --- | --- |
| 本地开发 | `npm run dev`：Vite `127.0.0.1:5178` + Adapter `127.0.0.1:8789`，开发代理转发 `/appmcp/ws` |
| 生产静态站点 | `npm run build` 后部署你的前端 `dist`（演示为 `examples/vue-demo/dist`），单独运行 `npx appmcp` 或程序化 `startAdapter()` |
| Nginx + HTTPS/WSS | 使用 `examples/nginx-deployment/appmcp.conf`：TLS、`map`、`proxy_set_header Upgrade`、`auth_request` 和长时间 WebSocket 超时 |
| 子路径部署 | 使用 Vite `--base /myapp/`，在 `runtime-config.js` 中配置 `window.APP_CONFIG.appMcpPath` 与 `mcpUrl` |
| 多实例 | 页面 WebSocket 状态保存在单个 Adapter 进程；MCP 调用必须路由到持有该页面的实例，或自建共享 Gateway/跨实例消息通道 |

生产部署的核心约束：

- **会话校验**：Nginx 模板通过 `auth_request` 把浏览器 Cookie 交给站点登录服务校验，并继续把 Cookie 转发给 Adapter。
- **Adapter 侧鉴权**：非回环绑定必须使用程序化 `startAdapter()`，提供 `authenticate(req, channel)` 或 `authorizeBrowser`；HTTP 传输还必须提供 `token` 或由 `authenticate` 同时认证 MCP 请求。
- **MCP HTTP 访问控制**：模板默认把 `/mcp` 限制在回环地址，方便同机 Claude Code 使用；远程开放 `/mcp` 必须额外配置 token 或 `authenticate`。
- **运行时配置**：`dist/runtime-config.js` 是公开配置，部署后即可替换，不需要重新构建前端。
- **多实例边界**：单实例已实现完整 Gateway；多实例不会自动共享浏览器连接状态。需要跨实例路由时，必须在基础设施层实现粘性路由或共享消息层。

详细配置、`Identity` 回调、Nginx 完整说明和故障排查见 [GUIDE.md](GUIDE.md)；可直接参考 [examples/nginx-deployment/appmcp.conf](examples/nginx-deployment/appmcp.conf)。

## 安全模型

- **只暴露显式工具**：Agent 不会向页面注入或远程执行任意 JavaScript；它只能调用 `registerTool` 明确注册并由当前连接同步的工具。
- **默认最小暴露面**：Adapter 和开发脚本默认只监听 `127.0.0.1`；浏览器 WebSocket 精确校验 `Origin` 与 `Host`。
- **非回环强制鉴权**：对外绑定时要求 `authenticate` 或 `authorizeBrowser`、`allowedOrigins`，并按传输方式要求 Bearer token 或统一认证。
- **按身份隔离**：`authenticate(req, channel) => Identity` 为浏览器和 MCP 请求返回同一个 `subject` 时共享作用域，不同 `subject` 互相不可见；中止 `Identity.signal` 会断开该身份的活动连接和 HTTP 流。
- **Schema 与结果保护**：Adapter 校验输入参数，按 `outputSchema` 校验输出；不匹配时返回错误且不回显原始结果。`readOnlyHint` 只是提示，不是权限控制。
- **工具权限仍属于应用**：写操作必须在工具函数或前端业务服务内做权限校验；页面工具以当前用户的权限执行。
- **资源上限**：每页最多 128 个工具；单网关最多 128 个待处理调用；单帧 1 MiB；调用默认 30 秒超时；每身份最多 100 个作用域。

完整威胁模型和部署检查清单见 [SECURITY.md](SECURITY.md)。

## 兼容性与边界

**已验证范围（本仓库测试）**

| 项目 | 验证范围 |
| --- | --- |
| Node.js | `22.18.0`（npm 10.9.3）与 `24.15.0`（npm 12.2.2）的干净安装、类型检查、测试、构建与打包 |
| MCP 客户端库 | `@modelcontextprotocol/client` `2.6.0`，覆盖 Streamable HTTP 与 stdio |
| MCP 协议 | `2025-11-25`（会话模式）与 `2026-07-28`（现代模式） |
| 真实浏览器 | Edge `159` Headless：`npm run smoke` 与双页面 `npm run edge-acceptance` |
| Claude Code | 本机版本 `2.1.353`：提供 HTTP/stdio 配置示例并按 `mcp__appmcp__` 前缀长度适配；完整模型会话需在实际账户环境复验 |
| Nginx | `nginx:stable-alpine` 配置检查、mock 登录会话的 `auth_request` + Cookie/WebSocket 转发 + `authenticate` 联调 |

**已知边界**

- 前端应用和工具函数必须在线；页面关闭后，对应工具从 MCP 目录移除。
- 不是浏览器自动化工具，不负责点击 UI、滚动、截图或绕过页面交互。
- 不承诺“支持所有 MCP 客户端”；未列出的客户端请按你的协议版本和传输方式复验。
- 多实例部署需要额外的会话路由或共享 Gateway；单机单实例是默认支持的拓扑。
- 非安全上下文会启用内置兼容注册接口，但生产环境仍应使用 HTTPS/WSS。
- Nginx 模板已通过语法检查和 mock 登录会话联调；真实站点的登录 Cookie、会话过期与权限撤销仍需按你的环境验收。
- 当前发布的包尚未在 npm 上架，源码仓库提供本地打包与安装流程。

## 项目结构与开发

| 路径 | 职责 |
| --- | --- |
| `packages/webmcp-client/` | 浏览器 SDK：WebMCP 初始化、工具发现/执行、取消、重连 |
| `packages/mcp-adapter/` | Node.js Gateway、MCP Streamable HTTP/stdio、鉴权、身份隔离与 CLI |
| `packages/rpc-protocol/` | 浏览器与 Adapter 的共享 RPC 类型和运行时检查 |
| `examples/vue-demo/` | 真实 Vue 三维模型工作台（`get_current_model`、`select_model`、`model.get_mesh`） |
| `examples/nginx-deployment/` | Nginx HTTPS/WSS 与会话校验模板 |
| `scripts/` | `dev`、`smoke`、`edge-acceptance`、证书和发布检查脚本 |
| `tests/` | 协议、网关、客户端、身份隔离与兼容上下文测试 |

```sh
npm run typecheck
npm test
npm run build
npm audit --registry=https://registry.npmjs.org
npm pack --dry-run --workspace @appmcp/client --workspace @appmcp/adapter
```

当前自动化测试共 28 项。参与开发请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，发布流程见 [RELEASING.md](RELEASING.md)。

## 常见问题

**需要 Chrome 扩展、Playwright 或 CDP 吗？** 不需要。SDK 运行在前端应用自身的 JavaScript Runtime 中；不需要扩展或浏览器自动化。工具执行仍依赖前端应用在线。

**能调用任意浏览器 JavaScript 吗？** 不能。只能调用前端通过 `registerTool` 显式注册、同步到 Adapter 并处于当前连接作用域内的工具。

**`/mcp` 已连接但看不到工具？** 先确认页面已打开并显示“已同步”，检查 WebSocket 代理路径和 `allowedOrigins`，再查看页面上的 `rejectedTools`。

**多个标签页或多个用户怎么办？** 多标签页由页面前缀区分；多用户通过 `authenticate` 的 `subject` 隔离，并可通过 `Identity.signal` 在退出或过期时撤销连接。

**多实例部署可以直接水平扩展吗？** 不能自动共享页面 WebSocket。MCP 调用必须到达持有目标页面的 Adapter 实例；需要跨实例路由时请设计共享 Gateway 或消息转发。

## 贡献与许可

- 开发与提交要求：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全漏洞报告与威胁模型：[SECURITY.md](SECURITY.md)
- 版本与 npm 发布流程：[RELEASING.md](RELEASING.md)
- 完整技术说明：[GUIDE.md](GUIDE.md)
- 项目采用 [Apache License 2.0](LICENSE)，第三方归属见 [NOTICE](NOTICE)
