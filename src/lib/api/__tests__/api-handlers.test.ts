// src/lib/api/__tests__/api-handlers.test.ts
// 0.9.4：薄壳抽离后的回归。
//
// 这里只测「宿主无关」的那一层：传 body 进来、拿 { status, headers, body } 出去。
// 重点是那条容易改坏的语义：body === undefined 代表调用方 JSON 解析失败，
// 必须走原来那条 400「请求体不是合法 JSON」分支，而不是被 zod 当成「参数不合法」。

import { describe, expect, it, vi } from 'vitest';

// 被测模块间接依赖 @/lib/ai/server（里面有 `import 'server-only'`），
// 在 node 下它一加载就抛错，必须先打桩。
vi.mock('server-only', () => ({}));

const aiServer = vi.hoisted(() => ({
  readAiConfig: vi.fn(),
  writeAiConfig: vi.fn(),
  getPublicConfig: vi.fn(),
  createClient: vi.fn(),
  analyzeImage: vi.fn(),
}));

vi.mock('@/lib/ai/server', () => {
  class AiServiceError extends Error {
    code: string;
    status?: number;
    constructor(code: string, message: string, status?: number, cause?: unknown) {
      super(message, { cause });
      this.name = 'AiServiceError';
      this.code = code;
      this.status = status;
    }
  }
  return {
    AiServiceError,
    readAiConfig: aiServer.readAiConfig,
    writeAiConfig: aiServer.writeAiConfig,
    getPublicConfig: aiServer.getPublicConfig,
    createClient: aiServer.createClient,
    analyzeImage: aiServer.analyzeImage,
  };
});

import { handleAnalyze } from '@/lib/api/analyze';
import { handleExportAudit } from '@/lib/api/export-audit';
import { handleLayoutReview } from '@/lib/api/layout-review';
import { handleGetSettings, handlePutSettings } from '@/lib/api/settings';
import { handleTestSettings } from '@/lib/api/settings-test';
import { handleSystemInfo } from '@/lib/api/system';

const NO_STORE = 'no-store';

function parsed(result: { body: string }): Record<string, unknown> {
  return JSON.parse(result.body) as Record<string, unknown>;
}

describe('解析失败（body === undefined）走原来的 400 JSON 分支', () => {
  it('analyze', async () => {
    const result = await handleAnalyze(undefined);
    expect(result.status).toBe(400);
    expect(result.headers['Cache-Control']).toBe(NO_STORE);
    const body = parsed(result) as {
      ok: boolean;
      error: { code: string; message: string; retryable: boolean };
    };
    expect(body.ok).toBe(false);
    expect(body.error.code).toBe('SCHEMA_INVALID');
    expect(body.error.message).toBe('请求体不是合法 JSON');
  });

  it('settings PUT', async () => {
    const result = await handlePutSettings(undefined);
    expect(result.status).toBe(400);
    expect(parsed(result)).toEqual({ ok: false, message: '请求体不是合法 JSON' });
  });

  it('export-audit', async () => {
    const result = await handleExportAudit(undefined);
    expect(result.status).toBe(400);
    expect((parsed(result) as { error: { message: string } }).error.message).toBe(
      '请求体不是合法 JSON',
    );
  });

  it('layout-review', async () => {
    const result = await handleLayoutReview(undefined);
    expect(result.status).toBe(400);
    expect((parsed(result) as { error: { message: string } }).error.message).toBe(
      '请求体不是合法 JSON',
    );
  });
});

describe('schema 校验', () => {
  it('analyze：空对象报第一条必填项', async () => {
    const result = await handleAnalyze({});
    expect(result.status).toBe(400);
    const body = parsed(result) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('SCHEMA_INVALID');
    expect(body.error.message).toBe('photoId：Required');
  });

  it('analyze：refine 兜住「有 id 但既没图也没描述」', async () => {
    const result = await handleAnalyze({ photoId: 'p1' });
    expect(result.status).toBe(400);
    const body = parsed(result) as { error: { message: string } };
    expect(body.error.message).toContain('imageBase64');
    expect(body.error.message).toContain('至少提供一个');
  });

  it('settings PUT：未知字段被 strict 拒绝', async () => {
    const result = await handlePutSettings({ nope: 1 });
    expect(result.status).toBe(400);
    const body = parsed(result) as { ok: boolean; message: string };
    expect(body.ok).toBe(false);
    expect(body.message.length).toBeGreaterThan(0);
  });

  it('settings PUT：合法补丁写进配置后返回 ok', async () => {
    aiServer.writeAiConfig.mockResolvedValueOnce(undefined);
    const result = await handlePutSettings({ temperature: 0.5 });
    expect(result.status).toBe(200);
    expect(parsed(result)).toEqual({ ok: true });
    expect(aiServer.writeAiConfig).toHaveBeenCalledWith({ temperature: 0.5 });
  });

  it('layout-review：重叠的排版在调模型之前就退回 400', async () => {
    const result = await handleLayoutReview({
      layout: {
        cols: 2,
        rows: 2,
        items: [
          { id: 'a', col: 0, row: 0, colSpan: 2, rowSpan: 2 },
          { id: 'b', col: 0, row: 0, colSpan: 1, rowSpan: 1 },
        ],
      },
      contentCm: 16.6,
      contentHeightCm: 23.4,
    });
    expect(result.status).toBe(400);
    const body = parsed(result) as { error: { message: string } };
    expect(body.error.message).toContain('当前排版不合法');
    expect(aiServer.readAiConfig).not.toHaveBeenCalled();
  });
});

describe('无 body 的接口', () => {
  it('settings GET 原样吐出公开配置', async () => {
    aiServer.getPublicConfig.mockResolvedValueOnce({ provider: 'deepseek', model: 'x' });
    const result = await handleGetSettings();
    expect(result.status).toBe(200);
    expect(result.headers['Cache-Control']).toBe(NO_STORE);
    expect(parsed(result)).toEqual({ provider: 'deepseek', model: 'x' });
  });

  it('system 返回数据目录 / 平台 / node 版本', async () => {
    const result = await handleSystemInfo();
    expect(result.status).toBe(200);
    expect(result.headers['Cache-Control']).toBe(NO_STORE);
    const body = parsed(result) as { platform: string; node: string; dataDir: string };
    expect(body.platform).toBe(process.platform);
    expect(body.node).toBe(process.version);
    expect(typeof body.dataDir).toBe('string');
  });

  it('settings/test 失败时也返回 200，把错误写进 message', async () => {
    aiServer.readAiConfig.mockRejectedValueOnce(new Error('没有 Key'));
    const result = await handleTestSettings();
    expect(result.status).toBe(200);
    const body = parsed(result) as { ok: boolean; message: string; latencyMs?: number };
    expect(body.ok).toBe(false);
    expect(body.message).toBe('没有 Key');
    expect(typeof body.latencyMs).toBe('number');
  });
});
