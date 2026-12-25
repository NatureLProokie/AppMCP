# @appmcp/client

浏览器端 SDK：将 `document.modelContext` 中注册的 WebMCP 工具通过 WebSocket 同步到 AppMCP Adapter，并在原页面内执行工具调用。

工具函数不会离开浏览器。SDK 只传输工具名称、描述、JSON Schema、调用参数和 JSON 结果，因此工具可以访问组件状态、页面数据和当前用户的业务服务。

## 安装

```sh
npm install @appmcp/client
```

仓库尚未发布到 npm 时，可在 AppMCP 根目录执行 `npm run build:packages && npm pack --workspace @appmcp/client`，然后安装生成的 tarball。

## 快速开始

在浏览器入口、第一次注册工具之前调用 `ensureWebMCP()`：

```ts
import { connectWebMCP, ensureWebMCP } from '@appmcp/client'

const context = ensureWebMCP()
const lifetime = new AbortController()

await context.registerTool({
  name: 'get_cart_count',
  description: '返回当前购物车中的商品数量',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  execute: () => ({ count: cart.length }),
}, { signal: lifetime.signal })

const connection = connectWebMCP({
  context,
  label: '商品工作台',
  // 默认连接当前页面的 /appmcp/ws；跨源或开发代理场景可传绝对 WSS 地址。
  // path: 'wss://app.example.com/appmcp/ws',
  onStatus(status) {
    if (status.state === 'connected') {
      console.log('已同步', status.toolCount, '个工具', status.pageId)
    }
  },
})

// 页面或组件卸载时：
// lifetime.abort()
// connection.close()
```

SSR 项目只能在客户端生命周期调用 `ensureWebMCP()`。在 Node.js 中会抛出 `WebMCP requires a browser document`。

## WebMCP 上下文

- 安全上下文（HTTPS、localhost）下，`ensureWebMCP()` 安装 `@w3c/webmcp-polyfill`，或保留浏览器已有的 `document.modelContext`。
- 非安全上下文（例如局域网 HTTP 页面）中，SDK 提供最小化兼容实现，支持命令式 `registerTool`、`getTools`、`executeTool` 和 `toolchange`。生产环境应优先使用 HTTPS。

## `connectWebMCP(options)`

| 选项 | 说明 |
| --- | --- |
| `context` | 省略时调用 `ensureWebMCP()` |
| `path` | 默认 `/appmcp/ws`。支持根相对路径和绝对 `ws://`、`wss://`、`http://`、`https://` 地址。HTTPS 页面不允许 `ws://` |
| `label` | 可读标签，默认取 `document.title` 或当前 host；会追加页面 ID 前 8 位，总长度不超过 80 |
| `onStatus` | 状态回调 |

返回值是 `{ close() }`。`close()` 会注销该连接的事件监听、取消在途调用并关闭 WebSocket。

状态类型：

```ts
type BridgeStatus =
  | { state: 'connecting' | 'reconnecting' | 'replaced' | 'closed' }
  | { state: 'connected'; toolCount: number; pageId: string; label: string; rejectedTools: RejectedTool[] }
  | { state: 'error'; message: string }
```

连接断开后会以 500ms 起的指数退避重连，最长间隔 10 秒。同一个页面实例重连时保持 `pageId` 和 `pageToken`；关闭码 `1008`、`1009`、`4002`、`4003` 会停止自动重连，`4001` 表示同一页面已被其他连接替换。

## 工具约定

- `name`：1–128 位 ASCII 字母、数字、`_`、`-`、`.`。
- `description`：不能为空，建议写清用途和调用时机。
- `inputSchema`：对象根类型的 JSON Schema。`execute` 收到的参数已由 Adapter 校验。
- `outputSchema`：可选，必须是对象根类型；Adapter 会校验实际返回值，失败时不回显原始结果。
- `annotations.readOnlyHint`：可选，向客户端提示是否为只读工具，不等同于权限控制。
- `execute(args, { signal })`：同步或异步函数；返回值必须可 JSON 序列化。收到 MCP 取消时会中止 `signal`。
- `registerTool` 第二个参数支持 `{ signal }`；中止信号会注销工具并触发 `toolchange` 同步。

每个页面最多接受 128 个工具。无效 Schema、超限工具或 Adapter 拒绝的工具会出现在 `connected` 状态的 `rejectedTools` 中。单个 WebSocket 帧最大 1 MiB。

## 安全提示

- 工具在页面中以当前用户权限执行。写操作应在工具实现或后端服务中校验权限。
- 工具描述、参数、返回值和错误消息都可能传给 MCP 客户端，不要在这些内容中放入不需要暴露的密钥。
- 页面标签和 `pageId` 只用于路由和显示，不能作为登录认证。
- 生产部署应使用 HTTPS/WSS，并在 Adapter 端配置 `authorizeBrowser` 或 `authenticate`。

## 许可

Apache License 2.0。详见包内 `LICENSE` 文件与 <https://www.apache.org/licenses/LICENSE-2.0>。
