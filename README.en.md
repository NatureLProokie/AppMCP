# AppMCP Frontend MCP Bridge

[English](README.en.md) | [中文](README.md)

![AppMCP Frontend MCP Bridge overview](images/AppMCP_Product_Overview_EN.svg)

### Let MCP Agents directly call JavaScript tools running in your frontend

**Bring your running frontend JavaScript tools to MCP Agents.**

AppMCP exposes JavaScript tools **explicitly registered** in a frontend application as standard MCP Tools over WebSocket/RPC. Claude Code and other MCP Agents discover tools with `tools/list` and invoke them with `tools/call`. The functions stay in the frontend application's JavaScript runtime, so they can access component state, page data, and frontend business services directly.

> **No dependency on any specific browser — and no browser extension or automation.** AppMCP does not rely on the native WebMCP API, Playwright, or CDP. All you need is the JavaScript runtime hosting your frontend app (a browser page or WebView). AppMCP provides the `document.modelContext` tool registration interface through `@w3c/webmcp-polyfill` and a built-in compatibility layer; it is not a native WebMCP implementation.

[30-second quick start](#30-second-quick-start) · [How it works](#how-it-works) · [Integrate your app](#integrate-your-app) · [Production deployment](#production-deployment) · [Security model](#security-model) · [Full technical guide (Chinese)](GUIDE.md)

> **30-second quick start**: Run `npm ci`, then `npm run dev`, open `http://127.0.0.1:5178/`, and run `npm run smoke` in another terminal. No model account or API key is required.

## Why AppMCP

- **Frontend-native execution**: JavaScript functions are not rewritten in the backend and state does not need to move. Tools use the current page's stores, component objects, and business services directly.
- **Standard MCP integration**: Agents use standard `tools/list`, `tools/call`, and `notifications/tools/list_changed`. The Adapter provides Streamable HTTP and stdio without a custom adapter for every client.
- **Browser-agnostic**: No Chrome/Edge lock-in, browser extension, Playwright, or CDP. When the standard WebMCP API is unavailable, the SDK automatically switches to its built-in compatibility implementation.
- **Registered tools, not arbitrary JavaScript**: Agents can only call tools explicitly exposed through `registerTool`, validated by schema, and served by a currently connected page.
- **Built for real deployment**: Loopback-only defaults, exact Origin/Host checks, Bearer tokens, per-user identity isolation, Nginx `auth_request`, HTTPS/WSS, runtime configuration, and subpath deployment.

How it compares with common approaches:

| Approach | Where tools execute | Strengths and constraints |
| --- | --- | --- |
| Browser automation (Playwright / CDP) | Drives a real page or injects scripts | Depends on selectors and UI flows; usually cannot reuse internal app functions directly |
| Traditional backend MCP Server | Backend process | Requires a separate business API; cannot access current frontend state |
| **AppMCP** | **Explicitly registered frontend JavaScript functions** | Requires SDK integration and an online frontend app; does not inject arbitrary code |

## How it works

```mermaid
flowchart LR
  subgraph Frontend["Frontend app runtime (browser / WebView)"]
    direction TB
    Bridge["@appmcp/client<br/>Frontend Bridge"]
    Context["WebMCP Polyfill / compat context<br/>document.modelContext"]
    Tools["Registered JavaScript tools<br/>Component state · Store · Services"]
    Bridge -->|"getTools / executeTool"| Context
    Context -->|"execute(args, { signal })"| Tools
    Tools -->|"JSON result / error"| Context
    Context -->|"result"| Bridge
  end

  Agent["Claude Code / MCP Agent"]
  Adapter["@appmcp/adapter<br/>Tool Registry · Schema · Gateway<br/>Streamable HTTP / stdio"]

  Agent <-->|"Standard MCP<br/>tools/list · tools/call"| Adapter
  Adapter <-->|"WebSocket / RPC<br/>Tool schema · Invoke · Cancel · Result"| Bridge
```

The full call path:

1. The frontend calls `ensureWebMCP()` and registers tools through `document.modelContext.registerTool()`.
2. `@appmcp/client` sends tool names, descriptions, and JSON Schemas to the Adapter over WebSocket and listens for `toolchange`.
3. The Adapter validates and compiles schemas, then exposes the tools as MCP Tools with page-scoped names.
4. The Agent calls `tools/call`; the Adapter validates arguments, selects the page, and forwards the call over WebSocket/RPC.
5. The frontend executes the real function in its own JavaScript runtime; cancellation is forwarded through `AbortSignal`.
6. The result returns to the Adapter, is validated against `outputSchema`, and is returned to the Agent as MCP `content` / `structuredContent`.

**Remember the core design: the Adapter serves tool descriptions and schemas to the Agent, while the actual JavaScript functions execute in the frontend.**

## 30-second quick start

Requirements: Node.js `^22.18.0 || >=24.11.0` and npm. The 3D demo also needs a modern browser with WebGL 2; the SDK itself only requires a standard JavaScript runtime hosting the frontend app.

```sh
npm ci
npm run dev
```

`npm run dev` builds both packages and starts only loopback services:

| Service | Address |
| --- | --- |
| Real frontend demo (Vue 3D model workbench) | `http://127.0.0.1:5178/` |
| MCP Streamable HTTP | `http://127.0.0.1:8789/mcp` |
| Browser WebSocket | `ws://127.0.0.1:8789/appmcp/ws` |

Open `http://127.0.0.1:5178/` and wait for **"已同步 2 个工具"** ("2 tools synced"). Keep the page open and run the following in a second terminal:

```sh
npm run smoke
```

Expected output looks like:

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

This command completes a real round trip: **the page registers tools → the Adapter syncs them → the MCP client discovers them → the client invokes one → the frontend executes the function and returns the result**. No model account or API key is needed.

The Vue demo implements the following real tools (see `examples/vue-demo/src/tools.ts`):

| Page tool | Arguments | Behavior or return value |
| --- | --- | --- |
| `get_current_model` | `{}` | Returns the current model, wireframe state, page ID, and call count |
| `select_model` | `{ "id": "crystal", "wireframe": true }` | Switches the model and wireframe mode; enabling wireframe dynamically registers `model.get_mesh` |
| `model.get_mesh` | `{}` | Returns vertex and triangle counts for the wireframe mesh; unregisters when wireframe is turned off |

After wireframe is enabled, the page tool count changes from 2 to 3, and the Adapter sends `notifications/tools/list_changed` to MCP clients. This is a real example of tools changing with frontend application state.

### Use Claude Code with the page

Load the repository's HTTP configuration directly:

```sh
claude --mcp-config examples/claude-code.http.json
```

Try this prompt in the session:

> Read the current 3D model, switch it to crystal, enable wireframe, then read the vertex count and triangle count once the tool list updates.

You can also add the MCP server manually:

```sh
claude mcp add --transport http appmcp http://127.0.0.1:8789/mcp
```

The stdio configuration is in `examples/claude-code.stdio.json`. Start Claude Code from the repository root so its relative path resolves.

## Integrate your app

### 1. Install packages

Until the packages are published to npm, pack them from the repository root:

```sh
npm run build:packages
npm pack --workspace @appmcp/client
npm pack --workspace @appmcp/adapter
```

Install the two generated `.tgz` files in your application project. After an npm release, install them directly:

```sh
npm install @appmcp/client @appmcp/adapter
```

### 2. Register a tool and connect to the Adapter

The following matches the real tool implementation in `examples/vue-demo/src/tools.ts`:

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
  // This function stays in the page and can access frontend state directly
  execute: () => record('get_current_model', snapshot()),
}, { signal: lifetime.signal })

const connection = connectWebMCP({
  context,
  label: '三维模型工作台',
  path: 'ws://127.0.0.1:8789/appmcp/ws',
})

// When the page or component unmounts:
// lifetime.abort()
// connection.close()
```

`execute` can be synchronous or return a Promise. Its second argument provides `{ signal }` for responding to MCP cancellation. Results must be JSON-serializable. When `outputSchema` is declared, the Adapter validates the result and does not echo raw results that fail validation.

Use the second argument to `registerTool` for tools that are dynamically registered or unregistered with page state. The following is the real `model.get_mesh` pattern from `examples/vue-demo/src/tools.ts`:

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

// Abort on wireframe off; toolchange makes the Adapter emit notifications/tools/list_changed
meshLifetime.abort()
```

### 3. Start the Adapter

Assuming your development page runs at `http://127.0.0.1:5173`:

```sh
npx appmcp --allowed-origins http://127.0.0.1:5173
```

The Adapter listens on `127.0.0.1:8789` by default. Browser pages connect over WebSocket, and MCP clients connect to `http://127.0.0.1:8789/mcp`.

If the page and Adapter share a same-origin reverse proxy, omit `path` in `connectWebMCP`; it connects to `/appmcp/ws` on the current page by default. HTTPS pages must use WSS or a same-origin proxy.

## MCP configuration

Claude Code HTTP configuration (`examples/claude-code.http.json`):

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

In stdio mode, the MCP client starts the Adapter process, while the browser WebSocket still listens. Run `npm run build:packages` first and start from the repository root:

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

After an npm release, the stdio configuration can use `npx -y @appmcp/adapter --stdio`; if your project already installs `@appmcp/adapter`, use its local `appmcp` executable directly. Client configuration formats vary, but the endpoint is always the same Streamable HTTP `/mcp` endpoint or stdio process.

## Production deployment

```mermaid
flowchart TB
  subgraph Users["Client side"]
    Front["Browser / WebView<br/>Frontend dist + @appmcp/client"]
    Agent["Claude Code / MCP Agent"]
  end

  subgraph Server["Server host"]
    Nginx["Nginx<br/>HTTPS · Static files · auth_request<br/>WebSocket Upgrade · /mcp proxy"]
    Adapter["@appmcp/adapter<br/>127.0.0.1:8789"]
  end

  Front <-->|"HTTPS static files / WSS /appmcp/ws"| Nginx
  Agent <-->|"MCP Streamable HTTP /mcp"| Nginx
  Nginx <-->|"Reverse proxy: WS /appmcp/ws + optional /mcp"| Adapter
```

> **Nginx only serves static files and forwards requests; it does not execute frontend tools.** The actual JavaScript functions always execute in the frontend runtime of the user's browser or WebView.

| Scenario | Deployment |
| --- | --- |
| Local development | `npm run dev`: Vite `127.0.0.1:5178` + Adapter `127.0.0.1:8789`; the dev proxy forwards `/appmcp/ws` |
| Production static site | Run `npm run build` and deploy your frontend `dist` (the demo uses `examples/vue-demo/dist`); run `npx appmcp` or programmatic `startAdapter()` separately |
| Nginx + HTTPS/WSS | Use `examples/nginx-deployment/appmcp.conf`: TLS, `map`, `proxy_set_header Upgrade`, `auth_request`, and long WebSocket timeouts |
| Subpath deployment | Use Vite `--base /myapp/` and set `window.APP_CONFIG.appMcpPath` and `mcpUrl` in `runtime-config.js` |
| Multi-instance | Page WebSocket state lives in one Adapter process; MCP calls must route to the instance holding that page, or use a shared Gateway / cross-instance message channel |

Key production constraints:

- **Session validation**: the Nginx template sends the browser cookie to the site login service through `auth_request`, then forwards the cookie to the Adapter.
- **Adapter-side authentication**: non-loopback bindings must use programmatic `startAdapter()` with `authenticate(req, channel)` or `authorizeBrowser`; HTTP transport must also have a token or an `authenticate` implementation that validates MCP requests.
- **MCP HTTP access control**: the template restricts `/mcp` to loopback by default for a local Claude Code instance. Exposing `/mcp` remotely requires a token or `authenticate`.
- **Runtime configuration**: `dist/runtime-config.js` is public configuration and can be replaced after deployment without rebuilding the frontend.
- **Multi-instance boundary**: a single instance has a complete Gateway; multiple instances do not automatically share browser connection state. Cross-instance routing requires sticky routing or a shared message layer.

For details on configuration, the `Identity` callback, Nginx, and troubleshooting, see [GUIDE.md](GUIDE.md) (Chinese); see also [examples/nginx-deployment/appmcp.conf](examples/nginx-deployment/appmcp.conf).

## Security model

- **Explicit tools only**: Agents cannot inject or remotely execute arbitrary JavaScript. They can only call tools explicitly registered through `registerTool` and synced on the current connection.
- **Minimal defaults**: the Adapter and dev scripts listen on `127.0.0.1` by default; browser WebSocket upgrades check `Origin` and `Host` exactly.
- **Authentication outside loopback**: external bindings require `authenticate` or `authorizeBrowser` and `allowedOrigins`; depending on transport, they also require a Bearer token or unified authentication.
- **Isolation by identity**: when `authenticate(req, channel) => Identity` returns the same `subject` for browser and MCP requests, they share a scope; different subjects cannot see each other. Aborting `Identity.signal` disconnects active WebSocket/HTTP streams for that identity.
- **Schema and result protection**: the Adapter validates input arguments and checks outputs against `outputSchema`; mismatches return an error without echoing the raw result. `readOnlyHint` is advisory, not access control.
- **Tool permissions remain the app's responsibility**: write operations must enforce authorization in the tool or frontend service; page tools run with the current user's permissions.
- **Resource limits**: 128 tools per page; 128 pending calls per gateway; 1 MiB per frame; 30-second default call timeout; 100 identity scopes.

See [SECURITY.md](SECURITY.md) for the full threat model and deployment checklist.

## Compatibility and boundaries

**Verified in this repository**

| Area | Verification |
| --- | --- |
| Node.js | Clean install, typecheck, tests, build, and pack on `22.18.0` (npm 10.9.3) and `24.15.0` (npm 12.2.2) |
| MCP client library | `@modelcontextprotocol/client` `2.6.0`, covering Streamable HTTP and stdio |
| MCP protocols | `2025-11-25` (session mode) and `2026-07-28` (modern mode) |
| Real browser | Edge `159` Headless: `npm run smoke` and two-page `npm run edge-acceptance` |
| Claude Code | Local version `2.1.353`: HTTP/stdio examples and `mcp__appmcp__` prefix-length handling; verify a full model session in your own account environment |
| Nginx | `nginx:stable-alpine` config check and a mock-login test of `auth_request` + cookie/WebSocket forwarding + `authenticate` |

**Known boundaries**

- The frontend app and its tool functions must stay online; closing a page removes its tools from the MCP catalog.
- This is not a browser automation tool: it does not click UI, scroll, take screenshots, or bypass page interaction.
- We do not claim support for every MCP client; verify unlisted clients against your protocol version and transport.
- Multi-instance deployment needs explicit session routing or a shared Gateway; single-instance, single-host is the default supported topology.
- Insecure contexts use the built-in compatibility registration layer, but production should use HTTPS/WSS.
- The Nginx template has passed syntax checks and mock session tests; real-site cookies, session expiry, and permission revocation still need to be verified in your environment.
- Packages are not yet published to npm; the source repository provides a local pack and install path.

## Project structure and development

| Path | Responsibility |
| --- | --- |
| `packages/webmcp-client/` | Browser SDK: WebMCP initialization, tool discovery/execution, cancellation, reconnection |
| `packages/mcp-adapter/` | Node.js Gateway, MCP Streamable HTTP/stdio, authentication, identity isolation, and CLI |
| `packages/rpc-protocol/` | Shared RPC types and runtime checks between browser and Adapter |
| `examples/vue-demo/` | Real Vue 3D model workbench (`get_current_model`, `select_model`, `model.get_mesh`) |
| `examples/nginx-deployment/` | Nginx HTTPS/WSS and session-validation template |
| `scripts/` | `dev`, `smoke`, `edge-acceptance`, certificate, and release check scripts |
| `tests/` | Protocol, gateway, client, identity isolation, and compatibility-context tests |

```sh
npm run typecheck
npm test
npm run build
npm audit --registry=https://registry.npmjs.org
npm pack --dry-run --workspace @appmcp/client --workspace @appmcp/adapter
```

The repository currently has 28 automated tests. See [CONTRIBUTING.md](CONTRIBUTING.md) for development and [RELEASING.md](RELEASING.md) for the release process.

## FAQ

**Do I need a Chrome extension, Playwright, or CDP?** No. The SDK runs in the frontend app's own JavaScript runtime; no extension or browser automation is needed. Tool execution still requires the frontend app to be online.

**Can it call arbitrary browser JavaScript?** No. It can only call tools explicitly registered with `registerTool`, synced to the Adapter, and visible in the current connection's scope.

**`/mcp` is connected but no tools appear. What should I check?** Confirm the page is open and says it has synced, check the WebSocket proxy path and `allowedOrigins`, then inspect `rejectedTools` on the page.

**How are multiple tabs or multiple users handled?** Page prefixes distinguish tabs. `authenticate` isolates users by `subject`, and `Identity.signal` can revoke connections on logout or expiry.

**Can I scale horizontally across multiple instances?** Not automatically for page WebSockets. MCP calls must reach the Adapter instance holding the target page; use a shared Gateway or message forwarding for cross-instance routing.

## Contributing and license

- Development and contribution requirements: [CONTRIBUTING.md](CONTRIBUTING.md)
- Security reporting and threat model: [SECURITY.md](SECURITY.md)
- Versioning and npm release process: [RELEASING.md](RELEASING.md)
- Full technical guide (Chinese): [GUIDE.md](GUIDE.md)
- This project uses the [Apache License 2.0](LICENSE); third-party attribution is in [NOTICE](NOTICE).
