# @appmcp/adapter

Node.js MCP Adapter：通过 WebSocket 接收浏览器页面注册的 WebMCP 工具，并以 MCP Streamable HTTP 或 stdio 暴露给 MCP 客户端。

Adapter 负责 Origin/Host 校验、可选身份隔离、多页面路由、输入参数校验、调用取消、超时、心跳和输出 Schema 校验。工具函数仍在浏览器页面执行。

## 环境要求

Node.js `^22.18.0 || >=24.11.0`。浏览器 SDK 使用 `@appmcp/client`。

## 安装与启动

```sh
npm install @appmcp/adapter
npx appmcp
```

默认监听 `127.0.0.1:8789`：

- MCP Streamable HTTP：`http://127.0.0.1:8789/mcp`
- 浏览器 WebSocket：`ws://127.0.0.1:8789/appmcp/ws`

常用命令：

```sh
npx appmcp --help
npx appmcp --port 8789 --allowed-origins http://127.0.0.1:5173
npx appmcp --stdio
```

## CLI 参数与环境变量

| 参数 | 环境变量 | 默认值 |
| --- | --- | --- |
| `--host` | `APPMCP_HOST` | `127.0.0.1` |
| `--port` | `APPMCP_PORT` | `8789` |
| `--ws-path` | `APPMCP_WS_PATH` | `/appmcp/ws` |
| `--allowed-origins` | `APPMCP_ALLOWED_ORIGINS`，逗号分隔 | 本机 5178 的 `127.0.0.1` / `localhost` |
| `--stdio` | — | 使用 Streamable HTTP |
| — | `APPMCP_TOKEN` | 未设置 |
| — | `APPMCP_CALL_TIMEOUT_MS` | `30000` |
| — | `APPMCP_HEARTBEAT_MS` | `25000` |

`APPMCP_TOKEN` 仅从环境变量读取，避免出现在命令行进程中。它只用于 MCP HTTP 的 `Authorization: Bearer ...` 校验，不会发送给浏览器。

CLI 只适用于回环绑定。非回环部署必须通过程序化 API 配置认证策略和允许来源。

## 程序化 API

```ts
import { startAdapter } from '@appmcp/adapter'

const adapter = await startAdapter({
  host: '127.0.0.1',
  port: 8789,
  transport: 'http',
  wsPath: '/appmcp/ws',
  allowedOrigins: ['http://127.0.0.1:5173'],
})

console.log(adapter.port)
await adapter.close()
```

`startAdapter(options)` 返回 `{ port, close }`。选项：

| 字段 | 说明 |
| --- | --- |
| `host` | 默认 `127.0.0.1` |
| `port` | 默认 8789；`0` 表示随机可用端口 |
| `transport` | `'http'`（默认）或 `'stdio'` |
| `wsPath` | 默认 `/appmcp/ws`，不能为 `/mcp` |
| `allowedOrigins` | 精确的浏览器 Origin 列表；非回环绑定必须显式提供 |
| `authorizeBrowser` | 浏览器 WebSocket 升级前的异步或同步登录校验 |
| `token` | MCP HTTP Bearer token |
| `authenticate` | HTTP 模式下同时认证 `browser` 和 `mcp` 通道，并按 `subject` 隔离 |
| `callTimeoutMs` | 页面调用超时，默认 30000ms |
| `heartbeatMs` | WebSocket ping 间隔，默认 25000ms |

`wsPath` 必须是绝对路径。所有超时必须为正整数且不超过 32 位计时器上限。

## 身份隔离

非回环组织方式：

- 监听非回环地址时必须提供 `authorizeBrowser` 或 `authenticate`。
- 非回环 HTTP 传输还必须提供 `token` 或 `authenticate`。
- 非回环绑定必须提供 `allowedOrigins`。
- `authenticate` 仅支持 `transport: 'http'`。

`authenticate(req, channel)` 对浏览器 WebSocket（`channel === 'browser'`）和 MCP HTTP（`channel === 'mcp'`）分别调用，返回 `Identity | null`：

```ts
import { startAdapter } from '@appmcp/adapter'

const adapter = await startAdapter({
  host: '0.0.0.0',
  allowedOrigins: ['https://app.example.com'],
  authenticate: async (req, channel) => {
    const user = channel === 'browser'
      ? await verifyBrowserSession(req.headers.cookie)
      : await verifyMcpCredential(req.headers.authorization)
    if (!user) return null
    return { subject: user.id, signal: user.sessionSignal }
  },
})
```

- 相同 `subject` 的浏览器与 MCP 连接进入同一隔离作用域；不同 `subject` 的工具、调用和 MCP 会话互相不可见。
- `Identity.signal` 中止时，该身份的活动 WebSocket 和 HTTP 流会被断开，后续请求返回 401。
- 最多保留 100 个身份作用域；空闲 30 分钟且无活动连接的作用域会自动清理。
- 如果同时设置 `token` 和 `authenticate`，MCP HTTP 请求需要同时通过两者。
- 无效认证结果（`null`、空白 `subject`、已中止的 `signal` 或抛错）按 401 处理。

## 来源和 Host 校验

浏览器 WebSocket 必须满足：

1. 路径精确等于 `wsPath`；
2. 请求带 `Origin` 且与 `allowedOrigins` 中的完整 origin 精确匹配；
3. `Host` 头是回环主机或某个允许 Origin 的主机名。

MCP HTTP 请求同样校验 Host，带 `Origin` 时还会校验 Origin。由于 MCP 命令行客户端通常不发送 Origin，远程访问应配置 `token` 或 `authenticate`。

`allowedOrigins` 必须使用规范化后的 origin，不支持通配符、路径或 `null`。默认仅允许 `http://127.0.0.1:5178` 和 `http://localhost:5178`。

## 协议与限制

- `/mcp` 支持 Streamable HTTP 的现代无会话协议和 `2025-11-25` 会话协议，并通过 `tools/list_changed` 通知目录变化。
- `transport: 'stdio'` 仍会监听 WebSocket；stdio 模式不能启用 `authenticate`，适合受信任的本机环境。
- 每个页面最多 128 个工具；每个网关最多 128 个待处理调用；单帧最多 1 MiB。
- 输入参数按工具 Schema 校验；对象结果会写入 `structuredContent`，并同时在文本内容中返回。
- 声明了 `outputSchema` 的工具会在调用完成后校验结果；不匹配时不回显页面原始结果。
- 非对象输出会作为文本返回。

## 反向代理

生产环境应通过 HTTPS/WSS 对外提供服务，并在代理层传递 `Host`、`Origin`、`Cookie`、`Authorization` 与 `X-Forwarded-Proto`。Adapter 自身仍必须配置 `authenticate`，`authorizeBrowser` 和/或 `token`；不要只依赖代理 IP 白名单。

示例 Nginx 配置和部署说明在 AppMCP 仓库的 `examples/nginx-deployment/appmcp.conf` 与根目录 `GUIDE.md`。

## 许可

Apache License 2.0。详见包内 `LICENSE` 文件与 <https://www.apache.org/licenses/LICENSE-2.0>。
