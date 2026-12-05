// src/lib/api/system.ts
// 0.9.4：/api/system 的业务逻辑（与宿主无关）。
//
// 不许 import 任何 Next 的宿主 API —— 同一份代码要被 Next 路由（薄壳）和
// Electron 主进程（esbuild 打包后 require）两边共用。

import { json, type ApiResult } from './http';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** 只读系统信息：数据目录、平台、版本，供设置页展示 */
export async function handleSystemInfo(): Promise<ApiResult> {
  return json(
    {
      dataDir: process.env.PHOTO_STORY_DATA_DIR ?? '',
      platform: process.platform,
      node: process.version,
    },
    { headers: NO_STORE },
  );
}
