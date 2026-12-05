// src/lib/api/settings.ts
// 0.9.4：/api/settings 的业务逻辑（与宿主无关）。
//
// 不许 import 任何 Next 的宿主 API —— 同一份代码要被 Next 路由（薄壳）和
// Electron 主进程（esbuild 打包后 require）两边共用。

import { z } from 'zod';

import { getPublicConfig, writeAiConfig } from '@/lib/ai/server';

import { json, type ApiResult } from './http';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function handleGetSettings(): Promise<ApiResult> {
  return json(await getPublicConfig(), { headers: NO_STORE });
}

const SettingsPatchSchema = z
  .object({
    provider: z.enum(['deepseek', 'zhipu', 'custom']).optional(),
    baseURL: z.string().url().max(300).optional(),
    model: z.string().min(1).max(120).optional(),
    temperature: z.number().min(0).max(1).optional(),
    maxTokens: z.number().int().min(64).max(8192).optional(),
    visionEnabled: z.boolean().optional(),
    reasoning: z.enum(['off', 'low', 'high']).optional(),
    imageDetail: z.enum(['low', 'high']).optional(),
    apiKey: z.string().max(400).optional(),
  })
  .strict();

/**
 * @param body 已经解析好的请求体；`undefined` 表示调用方解析失败
 *   （原来 `await request.json()` 抛异常的那条分支）。
 */
export async function handlePutSettings(body: unknown): Promise<ApiResult> {
  if (body === undefined) {
    return json(
      { ok: false, message: '请求体不是合法 JSON' },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = SettingsPatchSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return json(
      {
        ok: false,
        message: first ? first.path.join('.') + '：' + first.message : '参数不合法',
      },
      { status: 400, headers: NO_STORE },
    );
  }

  await writeAiConfig(parsed.data);
  return json({ ok: true }, { headers: NO_STORE });
}
