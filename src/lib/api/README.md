# src/lib/api —— 框架无关的 API 业务层

0.9.4 起，`/api/*` 的业务逻辑（zod schema、提示词组装、模型调用、返回值整理）都住在
这个目录里，**不依赖 Next**。同一个模块有两类调用方：

1. **Next 路由（薄壳）**：`src/app/api/**/route.ts` 只做
   「读 `request.json()` → 调 `handleXxx()` → 用 `new NextResponse(...)` 写回」。
2. **Electron 主进程**：esbuild 把本目录打包成 CJS，主进程直接 `require`，
   `protocol.handle('http')` 里按路径分发，不再起 HTTP 服务、不占端口。

## 约定

- 输入一律是 `body: unknown`（而不是 `NextRequest`）。
- `body === undefined` 表示**调用方解析请求体失败**（等价于原来
  `await request.json()` 抛异常），各 handler 据此返回原来那条 400
  「请求体不是合法 JSON」分支。
- 输出一律是 `ApiResult`（`{ status, headers, body }`），用 `json()` 构造。
  没有流式响应、没有 `redirect()`、没有 cookie 读写。

## 硬性要求：本目录不许 import Next 的宿主 API

`src/lib/api/**` 里**绝对不能**出现：

- `next/server`
- `server-only`
- `next/headers`
- `next/navigation`

原因：esbuild 打 Electron 主进程包时没有 Next 运行时，这些 import 会直接把构建
打挂（`server-only` 那个包在 Next 之外会抛错，`next/server` 依赖整条 Next 服务端栈）。

## 关于 `src/lib/ai/server/*` 里的 `import 'server-only'`

`src/lib/ai/server/config.ts`、`provider.ts`、`index.ts` 开头各有一行
`import 'server-only';`。**这三行不要删**：Next 侧靠它们保证 API Key 读写代码
不会被误 import 进客户端 bundle（`server-only` 在 client component 里是编译期报错）。

Electron 侧不受影响：esbuild 打包时用一个 alias 把 `server-only` 映射成空模块，例如

```js
// electron 侧的 esbuild 配置（示例，实际以 electron/ 目录里的构建脚本为准）
alias: { 'server-only': path.join(__dirname, 'empty-module.js') }
```

所以这里**不需要**为了 Electron 去掉 `server-only`，也不需要条件编译。

## 文件对照

| 模块 | 原路由 | 导出 |
| --- | --- | --- |
| `analyze.ts` | `POST /api/analyze` | `handleAnalyze(body)` |
| `settings.ts` | `GET /api/settings` | `handleGetSettings()` |
| `settings.ts` | `PUT /api/settings` | `handlePutSettings(body)` |
| `settings-test.ts` | `POST /api/settings/test` | `handleTestSettings()` |
| `system.ts` | `GET /api/system` | `handleSystemInfo()` |
| `export-audit.ts` | `POST /api/export-audit` | `handleExportAudit(body)` |
| `layout-review.ts` | `POST /api/layout-review` | `handleLayoutReview(body)` |
| `http.ts` | — | `ApiResult`、`json()` |

## 响应细节

`json()` 固定带上 `Content-Type: application/json; charset=utf-8`，各 handler 再叠加
`Cache-Control: no-store`（原来的 `NO_STORE` 常量原样保留）。状态码、错误体结构
（`{ ok: false, error: { code, message, retryable, attempts, at, raw } }`）与改造前一致。
