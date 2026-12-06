import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('openai', () => {
  class APIError extends Error {
    constructor(public status: number, message: string, public param?: string) { super(message); }
  }
  class MockOpenAI {
    static APIError = APIError;
    chat = { completions: { create: mocks.create } };
  }
  return { default: MockOpenAI };
});
import OpenAI from 'openai';
import { analyzeImage } from '@/lib/ai/server/provider';
import type { AiConfigInternal } from '@/lib/ai/server/config';

const config = {
  provider: 'custom', apiKey: 'fixture-only', baseURL: 'https://fixture.invalid/v1',
  model: 'fixture', reasoning: 'off', maxTokens: 1000, temperature: 0.5, imageDetail: 'low',
  visionEnabled: false, updatedAt: 0,
} as AiConfigInternal;
const completion = (finish = 'stop', content = '{"title":"未熄"}') => ({
  choices: [{ finish_reason: finish, message: { content } }],
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }, model: 'fixture',
});
// Mock constructor signature is deliberately tiny; no real SDK/network request occurs.
const apiError = (status: number, message: string) => new (OpenAI.APIError as unknown as new (status: number, message: string) => Error)(status, message);

beforeEach(() => { mocks.create.mockReset(); });
afterEach(() => vi.useRealTimers());

describe('provider lifecycle（全 mock，无真实照片或密钥）', () => {
  it('已取消请求不发给模型', async () => {
    const controller = new AbortController(); controller.abort();
    await expect(analyzeImage({ userDescription: '窗台有杯子', config, signal: controller.signal })).rejects.toMatchObject({ code: 'INTERRUPTED' });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('取消会传给正在进行的请求，且不继续补生成', async () => {
    const controller = new AbortController();
    mocks.create.mockImplementationOnce((_body, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const pending = analyzeImage({ userDescription: '窗台有杯子', config, signal: controller.signal });
    const check = expect(pending).rejects.toMatchObject({ code: 'INTERRUPTED' });
    controller.abort(); await check;
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('格式降级共享一次超时预算，不能重新计时', async () => {
    vi.useFakeTimers();
    mocks.create.mockImplementationOnce(() => new Promise((_resolve, reject) => {
      setTimeout(() => reject(apiError(400, 'unsupported response_format')), 60);
    }));
    mocks.create.mockImplementationOnce((_body, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const pending = analyzeImage({ userDescription: '窗台有杯子', config, timeoutMs: 100 });
    const check = expect(pending).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(100); await check;
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls[0][1].signal).toBe(mocks.create.mock.calls[1][1].signal);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('无关400不执行三轮相同失败请求', async () => {
    mocks.create.mockRejectedValue(apiError(400, 'invalid image input'));
    await expect(analyzeImage({ userDescription: '窗台有杯子', config })).rejects.toMatchObject({ code: 'AI_HTTP' });
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('中文格式不支持仍可降级', async () => {
    mocks.create.mockRejectedValueOnce(apiError(400, '不支持响应格式')).mockResolvedValueOnce(completion());
    expect((await analyzeImage({ userDescription: '窗台有杯子', config })).responseFormat).toBe('json_object');
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  it('SDK超时类按超时报告，不落进普通APIError', async () => {
    const error = apiError(0, 'Request timed out'); error.name = 'APIConnectionTimeoutError';
    mocks.create.mockRejectedValueOnce(error);
    await expect(analyzeImage({ userDescription: '窗台有杯子', config })).rejects.toMatchObject({ code: 'AI_TIMEOUT' });
  });

  it('补生成累计token用量，非DeepSeek不虚增思考预算', async () => {
    mocks.create.mockResolvedValueOnce(completion('length')).mockResolvedValueOnce(completion());
    const result = await analyzeImage({ userDescription: '窗台有杯子', config: { ...config, reasoning: 'low' } });
    expect(result.usage).toEqual({ promptTokens: 20, completionTokens: 40, totalTokens: 60 });
    expect(mocks.create.mock.calls.map(([body]) => body.max_tokens)).toEqual([1000, 2000]);
  });
});
