# AppMCP 技术指南

本指南说明 AppMCP 的架构、浏览器 SDK、Node.js Adapter、身份鉴权、生产部署和验收方式。快速体验请先看 [README.md](README.md)。

AppMCP 将一个页面中通过 `document.modelContext` 注册的 WebMCP 工具桥接为标准 MCP 工具。工具描述、JSON Schema 和调用参数会跨进程传输，但工具函数始终在注册它的浏览器页面中运行，因此可以直接访问组件状态、页面服务对象和当前登录用户的业务数据。

## 架构

```text
浏览器页面
  document.modelContext.registerTool({ name, description, inputSchema, outputSchema, execute })
                   │
                   ▼
@appmcp/client
  getTools() 快照、executeTool() 执行、取消、重连
                   │ WebSocket / WSS
                   ▼
@appmcp/adapter
  Gateway：来源校验、身份隔离、Schema 校验、多页面路由、超时、结果校验
                   │
          ┌────────┴────────┐
          ▼                 ▼
  Streamable HTTP /mcp     stdio
          │                 │
          └────────┬────────┘
                   ▼
              MCP 客户端
```

- 浏览器 SDK 只发送显式选择的元数据，不把工具函数或页面对象发到服务端。
- Adapter 不执行页面代码。它校验输入参数，把调用路由到对应的 WebSocket，并校验返回结果。
- 页面状态变化时，SDK 监听 `toolchange`，重新发现工具并发送快照；Adapter 继而向 MCP 客户端发送 `tools/list_changed`。
- Adapter 支持 MCP Streamable HTTP 的现代无会话协议和 `2025-11-25` 会话协议，也支持 stdio。

## 环境与安装

要求 Node.js `^22.18.0 || >=24.11.0`、npm 和现代浏览器。演示对浏览器没有扩展要求，三维工作台需要 WebGL 2。

### 从源码启动演示

```sh
npm ci
npm run dev
```

该脚本先构建 `@appmcp/client` 与 `@appmcp/adapter`，然后启动：

| 服务 | 默认地址 |
| --- | --- |
| Vue 演示 | `http://127.0.0.1:5178/` |
| MCP Streamable HTTP | `http://127.0.0.1:8789/mcp` |
| 浏览器 WebSocket | `ws://127.0.0.1:8789/appmcp/ws` |

在另一个终端运行 `npm run smoke` 可验证工具发现和真实页面调用。`npm run dev` 默认只监听回环地址；`APPMCP_HOST` 若被设置为非 `127.0.0.1` 会直接拒绝启动。需要局域网或多用户暴露时，应通过程序化 API 启动 Adapter 并配置鉴权，而不是修改演示脚本。

如果希望分开运行两个服务：

```sh
# 终端一
npm run build:packages
npm start -- --allowed-origins http://127.0.0.1:5178

# 终端二
npm run demo
```

`npm run demo` 使用 Vite 配置中的 `127.0.0.1:5178` 和严格端口检查；若 Vite 配置中的端口被修改，需要同时调整 `--allowed-origins`。

### 本机 HTTPS

安装 OpenSSL 后可生成只包含 `localhost` 与 `127.0.0.1` 的自签名开发证书：

```sh
APPMCP_HTTPS=1 npm run dev
```

证书写入被忽略的 `.local/certs/`，有效期 30 天，到期前自动更新。证书只用于本机开发，不应部署到生产环境。页面变为 HTTPS 后，浏览器会使用 WSS，并通过 Vite 代理连接到本机 HTTP Adapter。

### 本地打包与安装

仓库中的包尚未发布到 npm 时，先在 AppMCP 根目录打包：

```sh
npm run build:packages
npm pack --workspace @appmcp/client
npm pack --workspace @appmcp/adapter
```

然后在业务项目目录安装生成的 tarball：

```sh
npm install /绝对路径/AppMCP/appmcp-client-0.1.1.tgz \
            /绝对路径/AppMCP/appmcp-adapter-0.1.1.tgz
```

发布后可以直接安装：

```sh
npm install @appmcp/client @appmcp/adapter
```

`@appmcp/client` 面向浏览器，`@appmcp/adapter` 是 Node.js 包。`packages/rpc-protocol/` 仅供工作区内部共用，不单独发布。

## 浏览器 SDK

### 初始化 WebMCP

在浏览器入口调用 `ensureWebMCP()`，并确保它在第一次 `registerTool()` 前执行。SSR 项目中只能在客户端生命周期里调用；在 Node.js 中调用会抛出 `WebMCP requires a browser document`。

```ts
import { ensureWebMCP } from '@appmcp/client'

const context = ensureWebMCP()
```

在安全上下文中，SDK 安装 `@w3c/webmcp-polyfill` 并提供标准的 `document.modelContext`。如果浏览器本身已经提供 `document.modelContext`，将保留已有实现。

对于局域网 HTTP 等非安全上下文，浏览器不提供标准 API，SDK 会注册一个最小化的兼容 `document.modelContext`，实现：

- `registerTool(tool, { signal })`
- `getTools()`
- `executeTool(tool, input, { signal })`
- `toolchange` 事件

兼容实现只覆盖命令式注册与执行，不模拟跨 iframe 工具发现等完整 WebMCP 能力。生产环境仍应使用 HTTPS。

### 连接适配器

```ts
import { connectWebMCP } from '@appmcp/client'

const connection = connectWebMCP({
  context,
  label: '商品工作台',
  // path: '/appmcp/ws',
  onStatus(status) {
    if (status.state === 'connected') {
      console.log(status.label, status.toolCount, status.pageId)
      for (const tool of status.rejectedTools) {
        console.warn('未同步:', tool.name, tool.reason)
      }
    } else if (status.state === 'error') {
      console.error(status.message)
    }
  },
})

// 页面卸载或组件销毁时：
// connection.close()
```

`BridgeOptions`：

| 字段 | 说明 |
| --- | --- |
| `context` | 省略时调用 `ensureWebMCP()` |
| `path` | 默认 `/appmcp/ws`。可为根相对路径，或绝对 `ws://`、`wss://`、`http://`、`https://` 地址；HTTP(S) 会转换为 WS(S)。HTTPS 页面禁止 `ws://` |
| `label` | 可读标签，默认使用 `document.title` 或当前 host；SDK 会自动追加 ` · <pageId 前 8 位>`，总长度不超过 80 个字符 |
| `onStatus` | 状态回调，可能收到 `connecting`、`connected`、`reconnecting`、`replaced`、`closed`、`error` |

`connected` 状态包含 `toolCount`、`pageId`、`label` 和 `rejectedTools`。`rejectedTools` 只记录本次快照中被本地或 Adapter 拒绝的工具，下一次成功同步会清空。

### 工具声明

工具名只能是 1–128 位 ASCII 字母、数字、`_`、`-`、`.`。描述不能为空。`inputSchema` 必须是对象根类型的 JSON Schema；`outputSchema` 如果提供，也必须是对象根类型。SDK 会补齐缺少的根 `type: 'object'`，但显式声明的非对象根类型会被拒绝。

```ts
const lifetime = new AbortController()

await context.registerTool({
  name: 'model.select',
  description: '切换当前模型，可同时切换线框模式',
  title: '选择模型',
  annotations: { readOnlyHint: false },
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      wireframe: { type: 'boolean' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      model: { type: 'object' },
      pageId: { type: 'string' },
    },
    required: ['model', 'pageId'],
  },
  execute: ({ id, wireframe }, { signal }) => {
    // signal 在 MCP 客户端取消调用时中止
    return applyModelSelection(id, wireframe, signal)
  },
}, { signal: lifetime.signal })
```

约束与行为：

- `execute` 可以同步或返回 Promise，第一个参数是按 Schema 解析后的对象，第二个参数是 `{ signal }`。
- 返回值必须可 JSON 序列化。顶层 `undefined`、循环引用、`BigInt` 等不可序列化结果会返回错误。
- 工具抛出错误时，MCP 调用结果会变为 `isError: true`，错误消息作为文本内容返回；不要在错误中放入敏感数据。
- 如果声明了 `outputSchema`，Adapter 会在调用完成后校验结果。校验失败时只返回通用错误，不回显原始结果。
- 每个工具应使用自包含 Schema；跨工具引用的 `$ref`、重复的根 `$id`、`$async` Schema 或无法编译的 Schema 会导致该工具被拒绝。
- 每个页面最多接受 128 个工具，超出的工具会出现在 `rejectedTools` 中。
- `readOnlyHint` 只是给客户端的提示，不是权限控制。

`registerTool` 的第二个参数支持 `{ signal }`。中止该信号会注销工具并触发一次快照更新，不需要手动刷新 MCP 工具列表：

```ts
const temporary = new AbortController()
await context.registerTool({
  name: 'export_report',
  description: '导出当前报表',
  inputSchema: { type: 'object', properties: {} },
  execute: () => ({ rows: currentRows() }),
}, { signal: temporary.signal })

temporary.abort()
```

### 快照、取消与重连

SDK 在连接建立时读取 `getTools()` 快照，并把每个工具句柄映射为当前连接内的本地 ID。Adapter 确认快照后，SDK 只保留被接受句柄；被拒绝的工具不会用于后续调用。

调用过程中会：

- 以本地 ID 关联并发的 Adapter 调用和页面执行结果；
- 在收到 `cancel` 时中止对应的 `AbortController`，并将信号传给 `execute`；
- 在页面断开、MCP 取消或 Adapter 超时时放弃迟到结果；
- 为每个调用 ID 保留 60 秒的重复保护，最多记录 2048 个近期调用 ID；
- 在断线后以 500ms 起的指数退避重连，最大间隔 10 秒。

页面刷新会创建新的 `pageId`；同一个页面实例重连时保留 `pageId` 和客户端生成的 `pageToken`。`pageToken` 用来防止同源页面仅凭 `pageId` 接管连接，但它不是用户身份认证。退出登录或权限变化应通过 Adapter 的 `authorizeBrowser` / `authenticate` 和 `Identity.signal` 处理。

关闭码含义：

| 关闭码 | 含义 |
| --- | --- |
| `1000` | 页面主动关闭 |
| `1008` | 协议消息、工具描述或身份令牌无效 |
| `1009` | 帧超过 1 MiB |
| `4001` | 同一 `pageId` 的连接已被其他连接替换 |
| `4002` | 工具发现失败 |
| `4003` | 返回消息格式无效、重复调用 ID 或帧过大 |

收到 `1008`、`1009`、`4002`、`4003` 时 SDK 停止自动重连并报告错误；`4001` 报告 `replaced`。

## 多页面与工具命名

一个 Adapter 可以同时承载多个页面。每个页面生成随机 `pageId`，工具描述前会加上 `[label] `。公开工具名包含页面标识和工具名：

```text
p_<pageId 可读前缀>_<SHA-256(pageId) 前 16 位>__<工具名>
```

`pageId` 可读前缀取前 8 位字母数字；不足时使用 `page`。为了兼容 Claude Code 的 `mcp__appmcp__` 服务名前缀，公开名总长控制在 115 个字符内。含点号或超长的工具名会改用带 8 位摘要的别名：

```text
p_<pageId 可读前缀>_<pageId 摘要>_h__<规范化名称>_<工具名摘要>
```

`model.select` 的别名类似 `p_..._h__model_select_<8位十六进制>`。相同工具名在不同页面间不会冲突；调用时必须使用 `tools/list` 返回的公开名。调整 MCP 服务名或客户端名称前缀后，超长工具名可能被客户端截断，应检查实际显示名称。

## Adapter

### CLI

```sh
npx appmcp --help
npx appmcp --port 8789 --allowed-origins http://127.0.0.1:5173
npx appmcp --stdio
```

参数：

| 参数 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--host` | `APPMCP_HOST` | `127.0.0.1` |
| `--port` | `APPMCP_PORT` | `8789` |
| `--ws-path` | `APPMCP_WS_PATH` | `/appmcp/ws` |
| `--allowed-origins` | `APPMCP_ALLOWED_ORIGINS`，逗号分隔 | `http://127.0.0.1:5178`、`http://localhost:5178` |
| `--stdio` | — | 关闭，使用 Streamable HTTP |
| — | `APPMCP_TOKEN` | 未设置 |
| — | `APPMCP_CALL_TIMEOUT_MS` | `30000` |
| — | `APPMCP_HEARTBEAT_MS` | `25000` |

`APPMCP_TOKEN` 只从环境变量读取，避免出现在进程命令行中。它只用于 MCP HTTP Bearer 鉴权，不会发送给浏览器。`--help` 会输出用法和可用环境变量。

CLI 只适用于回环绑定。若传入非回环 `--host`，`startAdapter()` 会因缺少 `authorizeBrowser` / `authenticate` 而拒绝启动。需要对外提供服务时，请使用下面的程序化 API。

`--stdio` 模式仍会监听浏览器 WebSocket 端口；HTTP 监听器在该模式下只接受 WebSocket 升级。Adapter 的日志写入 stderr，stdin 结束、SIGINT 或 SIGTERM 会关闭服务。

### 程序化 API

```ts
import { startAdapter } from '@appmcp/adapter'

const adapter = await startAdapter({
  host: '127.0.0.1',
  port: 8789,
  transport: 'http',
  wsPath: '/appmcp/ws',
  allowedOrigins: ['http://127.0.0.1:5173'],
  callTimeoutMs: 30_000,
  heartbeatMs: 25_000,
})

console.log(adapter.port)
await adapter.close()
```

`AdapterOptions`：

| 字段 | 说明 |
| --- | --- |
| `host` | 默认 `127.0.0.1` |
| `port` | 默认 8789；传 `0` 可让操作系统分配端口 |
| `transport` | `'http'`（默认）或 `'stdio'` |
| `wsPath` | 默认 `/appmcp/ws`，必须是绝对路径，不能为 `/mcp` |
| `allowedOrigins` | 精确的浏览器 Origin 数组；省略时只允许本机 5178 的两个开发来源 |
| `authorizeBrowser` | 浏览器 WebSocket 升级的额外校验，返回布尔值或 Promise |
| `token` | MCP HTTP Bearer token；空字符串、空白字符串会被拒绝 |
| `authenticate` | 同时认证 `browser` 和 `mcp` 通道并按 `subject` 隔离；仅 HTTP 传输可用 |
| `callTimeoutMs` | 页面调用超时，默认 30000 毫秒 |
| `heartbeatMs` | WebSocket ping 间隔，默认 25000 毫秒 |

返回值为 `{ port, close }`。`close()` 可重复调用，会停止心跳、关闭所有作用域、WebSocket、stdio 和监听器。

### 来源与 Host 校验

浏览器连接必须同时满足：

1. URL 路径等于 `wsPath`；
2. 请求带 `Origin`，且与一个 `allowedOrigins` 完全相等（包括协议和端口）；
3. `Host` 头是回环主机或某个允许 Origin 的主机名。

MCP HTTP 请求也必须通过 Host 校验；带 `Origin` 的 HTTP 请求还要求 Origin 在白名单中。Node.js MCP 客户端通常不发送 `Origin`，应通过 `token` 或 `authenticate` 进行认证，而不是依赖 Origin。

Origin 采用完整 URL 精确匹配，配置值必须是规范化后的 origin；例如 `https://app.example.com:443` 需要写成 `https://app.example.com`。不接受通配符、路径或 `null`。生产部署前请确认代理是否正确传递浏览器 `Origin`。

### 非回环绑定

`startAdapter()` 按以下规则拒绝不安全的网络配置：

- 非回环 `host` 必须提供 `authorizeBrowser` 或 `authenticate`；
- 非回环 HTTP 传输必须提供 `token` 或 `authenticate`；
- 非回环绑定必须显式提供 `allowedOrigins`；
- `authenticate` 只能与 HTTP 传输一起使用。

不要通过额外的反向代理绕过这些检查。代理层的 `auth_request` 只能作为第一道门，Adapter 自身仍应验证会话或 token。

### 身份隔离与鉴权

HTTP 模式下推荐使用 `authenticate(req, channel)`。Adapter 会对浏览器 WebSocket 和 MCP HTTP 请求分别调用它，并要求返回非空 `subject`：

```ts
import { startAdapter, type Identity } from '@appmcp/adapter'

const sessions = new Map<string, AbortController>()

function signalFor(userId: string) {
  let controller = sessions.get(userId)
  if (!controller) {
    controller = new AbortController()
    sessions.set(userId, controller)
  }
  return controller.signal
}

const adapter = await startAdapter({
  host: '0.0.0.0',
  allowedOrigins: ['https://app.example.com'],
  authenticate: async (req, channel): Promise<Identity | null> => {
    const user = channel === 'browser'
      ? await verifyBrowserSession(req.headers.cookie)
      : await verifyMcpRequest(req.headers.authorization)
    if (!user) return null
    return { subject: user.id, signal: signalFor(user.id) }
  },
  // 可选：MCP HTTP 客户端先经过独立 Bearer 校验，再调用 authenticate
  token: process.env.APPMCP_TOKEN,
})
```

`Identity`：

- `subject`：稳定、已验证的账户或租户 ID。浏览器通道与 MCP 通道必须返回同一个 `subject`，才能共享同一个隔离作用域。
- `signal`：可选。退出登录、会话过期或管理员撤销权限时中止该信号；Adapter 会终止该身份的活动 WebSocket、销毁活动 HTTP 响应/流，并拒绝后续请求。

行为与边界：

- 每个 `subject` 拥有独立 Gateway、工具目录、在途调用和 MCP 会话。
- 不同 `subject` 之间不能发现或调用对方工具；使用别的用户会话 ID 会得到 404 或不存在的工具错误。
- 同一 `subject` 的多个浏览器页面共享一个 Gateway，页面前缀仍然用于区分。
- 同时最多保留 100 个作用域；第 101 个不同身份会收到 503。
- 当 `authenticate` 启用时，空闲清理任务每分钟检查一次：没有活动 HTTP 请求、没有 WebSocket 客户端且 30 分钟未使用的作用域会被关闭并删除。
- `authenticate` 不适用于 stdio；stdio 模式只适合受信任的本机单用户环境。
- 若同时设置 `token` 与 `authenticate`，MCP HTTP 请求必须同时通过 Bearer token 和 `authenticate`。
- `authorizeBrowser` 仍可与 `authenticate` 同时使用，顺序是先通过可选的浏览器回调，再进入统一认证。

如果认证回调抛错、返回 `null`、返回空白 `subject` 或返回已中止的 `signal`，Adapter 会把请求视为未认证（HTTP 401 / WebSocket 401）。

### 输入、输出与协议行为

Adapter 使用 MCP SDK 的 Schema 校验器解析每个工具的输入；输入不合法会作为工具调用错误返回。输出 Schema 在调用开始时固定，调用过程中即使页面重新同步了不同 Schema，也按旧 Schema 校验本次结果。

支持的 MCP 工具信息包括：

- `name`（会自动生成页面级公开名）
- `title`
- `description`
- `inputSchema`
- `outputSchema`
- `annotations.readOnlyHint`

对象结果会同时放入 `content` 文本和 MCP `structuredContent`；字符串、数字、数组等非对象结果只放入文本内容。Tool 抛出错误时返回 `isError: true`；Schema 不合法、目标页面不可用、调用超时或输出结果不匹配时不会回显页面原始结果。

HTTP 传输的 `/mcp` 路由由 MCP Streamable HTTP 处理：

- 现代协议（例如 `2026-07-28`）按请求创建 MCP Server，通过订阅机制发送工具列表变化；
- 旧协议（例如 `2025-11-25`）使用 `Mcp-Session-Id` 和持久 GET 流；
- 一个隔离作用域内最多保留 100 个旧协议会话；超过限制返回 503；
- 失效会话返回 404；会话默认在 30 分钟无活动后清理。

## 限制与超时

| 项目 | 限制 |
| --- | --- |
| 页面标签长度 | 80 个字符（含自动追加的短 pageId） |
| 单页工具数 | 128 |
| 单帧大小 | 1 MiB |
| 单网关待处理调用 | 128 |
| 身份作用域 | 100 |
| 单作用域旧协议 MCP 会话 | 100 |
| 调用超时 | 默认 30 秒，可用 `callTimeoutMs` 配置 |
| WebSocket 心跳 | 默认 25 秒，可用 `heartbeatMs` 配置 |
| 近期调用 ID | 每个页面最多 2048 个，保留 60 秒 |
| 重连退避 | 500ms 起，最大 10 秒 |
| 空闲作用域清理 | 默认 30 分钟 |

超过单页工具数、单帧或待处理调用上限的请求会返回错误或被拒绝，不会自动扩容。需要更多并发时应部署多个 Adapter 并做明确的会话路由。

## 生产部署

### 部署清单

1. 使用 HTTPS 和 WSS；不要把 HTTP 页面与 `ws://` 混用。
2. 将 `allowedOrigins` 收敛到精确站点 Origin，不使用通配符。
3. 在 Adapter 层实现 `authenticate`，把应用登录会话映射为稳定的 `subject`，并在退出或过期时中止对应 `signal`。
4. 通过反向代理的 `auth_request` 或同类机制验证浏览器 Cookie；不要只依赖前端隐藏按钮。
5. 为 MCP HTTP 配置 `token` 或由 `authenticate` 完成 MCP 通道认证；不要将 token 写入静态文件、`localStorage` 或 `monitor.config`。
6. 工具函数自身必须校验业务权限，特别是写操作；MCP 客户端调用参数不可信。
7. 保留真正的 TLS 终止点和代理日志，确认 `Host`、`Origin`、`Cookie`、`Authorization` 和 `X-Forwarded-Proto` 按要求传递。
8. 若 Adapter 与静态站点不在同一台主机，确认浏览器能访问 WSS 地址，并在运行时配置中设置 `window.APP_CONFIG.appMcpPath`。

### Nginx 示例

[examples/nginx-deployment/appmcp.conf](examples/nginx-deployment/appmcp.conf) 提供完整片段：

- `map` 设置 WebSocket 的 `Upgrade` / `Connection` 头；
- `/_appmcp_session` 通过 `auth_request` 校验登录 Cookie，只接受 2xx；
- `/appmcp/ws` 转发 Cookie、`Origin` 与代理头到本机 Adapter；
- `/mcp` 默认只允许回环来源，供同机 MCP 客户端使用；
- 静态 SPA 的 `index.html` 禁止缓存，`assets` 使用长期缓存。

常见调整：

- 将 `server_name`、证书路径、`root`、会话校验地址和 `appmcp_backend` 替换为实际值。
- 确认外层 `http {}` 包含 `include /etc/nginx/mime.types;`，否则构建后的 ES module 会被当作 `text/plain` 拒绝执行。
- 若 `/mcp` 需要被远程 MCP 客户端访问，必须移除仅回环的 IP 限制或改用明确的访问策略，并在 Adapter 上设置 Bearer token 或 `authenticate`。
- 若使用 `authenticate`，代理需要把原始 `Cookie` 和 `Authorization` 传给 Adapter，并在应用侧维护 `subject -> AbortSignal`。
- 登录校验接口必须返回明确的 401/403 或 204；不要把会返回 200 的登录页或 SPA fallback 用作会话校验端点。
- 没有登录服务时，可只在回环监听的 Nginx 上使用 `allow 127.0.0.1; allow ::1; deny all;` 代替 `auth_request`，但这不适用于对外服务。

Adapter 与 Nginx 之间建议使用 `127.0.0.1:8789`。若 Adapter 监听非回环地址，必须按前文要求提供程序化鉴权，而不是仅依赖 Nginx 的 IP 白名单。

### 前端构建与运行时配置

```sh
npm run build
```

静态产物位于 `examples/vue-demo/dist/`。`dist/runtime-config.js` 是公开配置，部署后可替换：

```js
window.APP_CONFIG = {
  appMcpPath: '/appmcp/ws',
  // mcpUrl: 'https://app.example.com/mcp',
}
```

`appMcpPath` 支持同源路径或绝对 `ws://` / `wss://` 地址，不随 Vite 的 `base` 前缀变化。`mcpUrl` 只用于演示页显示接入命令，不参与实际 MCP 连接。

部署到子路径时：

```sh
npm run build -w @appmcp/vue-demo -- --base /myapp/ --outDir /绝对路径/myapp-dist
```

Nginx 将 `/myapp/` 映射到构建目录，并保留 SPA fallback；运行时配置中的 WebSocket 路径仍按代理配置填写。

### 多实例

Gateway 状态和页面 WebSocket 保存在单个 Adapter 进程中。没有共享状态或跨实例转发时，MCP 调用必须路由到持有目标页面 WebSocket 的那个实例。否则应实现共享 Gateway、消息总线或带一致性的会话路由，不能只依赖普通轮询负载均衡。

## 故障排查

| 现象 | 检查项 |
| --- | --- |
| `/mcp` 已连接但没有工具 | 页面是否已打开并显示已同步；检查 WebSocket 是否连通；查看 `rejectedTools` |
| WebSocket 握手 401 | `authorizeBrowser` / `authenticate` 是否认可 Cookie；会话是否过期；MCP token 是否被错误发送到浏览器 |
| WebSocket 握手 403 | `Origin` 是否与 `allowedOrigins` 完全匹配；Host 是否属于允许的来源；代理是否改写 Host |
| `/appmcp/ws` 返回 404 | Vite 代理路径、`wsPath`、Nginx location 是否一致 |
| 浏览器控制台混合内容错误 | HTTPS 页面必须使用 WSS 或同源路径代理 |
| 工具未出现 | 工具名/描述/Schema 是否有效；查看页面 `rejectedTools` 与 Adapter 日志 |
| 调用返回 “Tool result does not match outputSchema” | 页面返回值与声明的 `outputSchema` 不一致；Adapter 不会回显不匹配的原始结果 |
| 调用超时 | 检查工具是否阻塞主线程；调整 `callTimeoutMs`；确保页面收到 `cancel` 后及时结束工作 |
| Claude Code 工具名被截断 | 工具名超过客户端允许长度；缩短工具名或服务名前缀，检查 `tools/list` |

## 开发与验收

常用命令：

```sh
npm run typecheck
npm test
npm run build
npm audit --registry=https://registry.npmjs.org
npm pack --dry-run --workspace @appmcp/client --workspace @appmcp/adapter
```

自动化测试覆盖：

- MCP `2026-07-28` 现代协议与 `2025-11-25` 会话协议；
- HTTP 与 stdio；
- 动态工具、重连、页面接管、并发结果关联、取消、超时和心跳；
- Origin、Host、Bearer token、浏览器会话回调与 `authenticate`；
- 不同身份之间的工具、会话和撤销隔离；
- 输入/输出 Schema、结果脱敏、每页工具上限和 HTTP 兼容上下文。

真实浏览器烟雾测试：

```sh
npm run dev
# 第二个终端
npm run smoke
```

Edge CDP 验收脚本需要一个允许远程调试的 Edge 页面：

```sh
# 启动 Edge 后，监听 9333 的 DevTools 端点
npm run edge-acceptance
```

可用环境变量调整端口和地址：`EDGE_CDP_URL`（默认 `http://127.0.0.1:9333`）、`APPMCP_URL` 或 `APPMCP_PORT`、`APPMCP_DEMO_URL`、`APPMCP_TOKEN`。脚本会打开两个演示标签页，验证各自独立的页面 ID、模型状态、动态工具数量和调用结果。

浏览器验收和真实登录会话联调不能替代单元测试；发布前还应按 [RELEASING.md](RELEASING.md) 在干净克隆和 Node.js 22/24 两个分支上复验。

## 许可与归属

仓库使用 Apache License 2.0，见 [LICENSE](LICENSE)。第三方依赖和项目归属说明见 [NOTICE](NOTICE)。
