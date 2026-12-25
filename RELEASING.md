# 发布流程

`@appmcp/client` 与 `@appmcp/adapter` 使用相同的版本号，并随同一个 Git tag 发布。`examples/vue-demo` 是私有工作区示例，不发布。

## 发布前准备

需要：

- 两个包在 npm 上的 `@appmcp` 作用域发布权限；
- GitHub 仓库的 `NPM_TOKEN` secret（自动化发布 token，仅允许发布所需包），以及仓库变量 `NPM_PUBLISH_ENABLED=true`；
- 公开仓库 `https://github.com/NatureLProokie/AppMCP`；
- 能运行 workflows 的主分支。

仓库地址已配置为 `https://github.com/NatureLProokie/AppMCP`；首次发布前仍需项目所有者确认版权归属、npm 组织权限，并配置 `NPM_TOKEN` 与 `NPM_PUBLISH_ENABLED=true`。

## 版本策略

- 采用 Semantic Versioning。
- `0.x` 阶段允许在次版本号中发布破坏性 API 变更，但必须在 `CHANGELOG.md` 中说明。
- 两个发布包保持相同版本，避免客户端与 Adapter 的协议版本漂移。
- 已发布版本不可覆盖或复用；需要撤回时优先发布修复版本或 `npm deprecate`。

更新版本时同时修改：

- `packages/webmcp-client/package.json`
- `packages/mcp-adapter/package.json`
- `examples/vue-demo/package.json` 中对 `@appmcp/client` 的工作区版本
- `package-lock.json`（执行 `npm install --package-lock-only` 同步）
- `CHANGELOG.md`

## 本地发布前验证

在干净克隆或空的缓存环境中执行：

```sh
npm ci
npm run typecheck
npm test
npm run build
npm audit --registry=https://registry.npmjs.org
npm pack --dry-run --workspace @appmcp/client --workspace @appmcp/adapter
```

确认：

- 两个 tarball 都包含 `LICENSE`、包级 `README.md` 和 `dist/`；
- tarball 不包含 `.env`、证书、私钥、`.local/`、测试、源码 map 或本地配置；
- Node.js 22.18.x 与 24.11+ 都能完成安装、测试和构建；
- 本机演示、`npm run smoke` 和可选的 Edge CDP 验收通过；
- 身份隔离、退出撤销和 Nginx 会话转发的实际环境验证结果已记录。

## 发布步骤

1. 更新版本并补充 `CHANGELOG.md`。
2. 运行本地发布前验证。
3. 提交版本变更，创建并推送标签，例如 `v0.1.0`。
4. `.github/workflows/release.yml` 会在 `v*` 标签上复验。只有仓库变量 `NPM_PUBLISH_ENABLED=true` 且配置了 `NPM_TOKEN` secret 时，才会执行：

   ```sh
   npm publish --workspace @appmcp/client --workspace @appmcp/adapter --access public --provenance
   ```

   否则完成校验后跳过发布步骤，并在 GitHub Actions 日志中给出提示。
   `NPM_TOKEN` 仅通过 GitHub Actions secret 注入，不写入仓库。
5. 在 npm 上确认两个包的版本、README、LICENSE、依赖和 provenance 信息。
6. 用干净目录安装已发布包，确认 `npx appmcp --help` 与最小浏览器连接可用。

若原计划使用的 tag 已被推送但流水线失败，不要移动公开 tag 来覆盖已发布版本；修复后发布新的 patch 版本。

## 包元数据

根清单和两个包清单均已写入 `repository`、`homepage` 和 `bugs` 字段，指向 `https://github.com/NatureLProokie/AppMCP`。若以后迁移托管地址，请同步更新这些字段和 GitHub Actions 配置。

## 首次人工发布（可选）

在确认没有同名版本且本地测试全部通过后，也可以由有权限的维护者手动发布：

```sh
npm login
npm publish --workspace @appmcp/client --workspace @appmcp/adapter --access public
```

手动发布后同样需要完成第 5、6 步校验，并确保版本与 Git tag 对应。
