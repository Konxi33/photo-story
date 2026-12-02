// src/lib/ai/server/__tests__/provider-timeout.test.ts
// 回归（0.9.0）：OpenAI SDK 自己的 timeout 以前写死 30000，把用户在设置里
// 调的 60/90/180 秒全吃掉了 —— 30 秒报 AI_TIMEOUT，再按重试跑一遍（双计费）。
// 真正的超时必须由 analyzeImage 传入的 AbortSignal.timeout(timeoutMs) 决定，
// SDK 侧只做「别永远挂着」的兜底，且不得小于业务超时。
import { describe, expect, it, vi } from 'vitest';

const constructed = vi.hoisted(() => [] as Array<Record<string, unknown>>);

// provider.ts 顶部有 `import 'server-only'`，在 node 测试里它一加载就抛错
vi.mock('server-only', () => ({}));

vi.mock('openai', () => ({
  default: class MockOpenAI {
    constructor(options: Record<string, unknown>) {
      constructed.push(options);
    }
  },
}));

import { createClient } from '@/lib/ai/server/provider';
import type { AiConfigInternal } from '@/lib/ai/server/config';

const config = {
  provider: 'openai',
  apiKey: 'sk-test',
  baseURL: 'https://api.example.com/v1',
  model: 'gpt-4o-mini',
  reasoning: 'off',
} as unknown as AiConfigInternal;

const lastTimeout = (): number => {
  const options = constructed[constructed.length - 1];
  return options.timeout as number;
};

describe('createClient 的 SDK 超时', () => {
  it('不传业务超时时用 180 秒兜底', () => {
    constructed.length = 0;
    createClient(config);
    expect(lastTimeout()).toBe(180_000);
  });

  it('业务超时 30/60/90 秒时 SDK 都用 180 秒（不能被 SDK 提前掐断）', () => {
    for (const budget of [30_000, 60_000, 90_000, 180_000]) {
      constructed.length = 0;
      createClient(config, budget);
      expect(lastTimeout()).toBe(180_000);
    }
  });

  it('业务超时比兜底更长时以业务超时为准', () => {
    constructed.length = 0;
    createClient(config, 300_000);
    expect(lastTimeout()).toBe(300_000);
  });

  it('仍然不重试（重试由上层分析逻辑自己控制，避免双计费）', () => {
    constructed.length = 0;
    createClient(config, 60_000);
    expect(constructed[constructed.length - 1].maxRetries).toBe(0);
  });
});
