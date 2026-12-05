// src/lib/api/settings-test.ts
// 0.9.4：/api/settings/test 的业务逻辑（与宿主无关）。
//
// 不许 import 任何 Next 的宿主 API —— 同一份代码要被 Next 路由（薄壳）和
// Electron 主进程（esbuild 打包后 require）两边共用。

import { AiServiceError, createClient, readAiConfig } from '@/lib/ai/server';

import { json, type ApiResult } from './http';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** 用一个 1 token 的请求验证「Key / 地址 / 模型」三件事能不能跑通。 */
export async function handleTestSettings(): Promise<ApiResult> {
  const startedAt = Date.now();

  try {
    const config = await readAiConfig();
    const client = createClient(config);

    await client.chat.completions.create(
      {
        model: config.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      },
      { signal: AbortSignal.timeout(15000) },
    );

    return json(
      {
        ok: true,
        latencyMs: Date.now() - startedAt,
        model: config.model,
        message: '连接正常',
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    const message =
      error instanceof AiServiceError
        ? error.message
        : error instanceof Error
          ? error.message
          : '连接失败';
    return json(
      { ok: false, message, latencyMs: Date.now() - startedAt },
      { headers: NO_STORE },
    );
  }
}
