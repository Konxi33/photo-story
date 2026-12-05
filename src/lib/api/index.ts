// src/lib/api/index.ts
// 0.9.4：本地程序（Electron 主进程）用的 API 汇总入口。
//
// esbuild 把这个文件打成 electron/api-bundle.cjs，主进程在 protocol.handle('http')
// 里按路径直接调用这里的函数 —— 不起 HTTP 服务、不占端口，但客户端看到的仍然是
// POST /api/analyze 这样的普通请求，前端一行都不用改。
//
// Next 侧不用这个文件（各 route.ts 直接 import 自己的模块，薄壳里没有分发逻辑，
// 免得把 6 份 handler 全部拉进每个路由的构建产物）。
export { handleAnalyze } from './analyze';
export { handleExportAudit } from './export-audit';
export { handleGetSettings, handlePutSettings } from './settings';
export { handleLayoutReview } from './layout-review';
export { handleTestSettings } from './settings-test';
export { handleSystemInfo } from './system';
export type { ApiResult } from './http';
