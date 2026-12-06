import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Photo } from '@/types/domain';
const m = vi.hoisted(() => ({ analyze: vi.fn(), update: vi.fn(), sleep: vi.fn() }));
vi.mock('@/lib/db', () => ({ AssetRepository: { get: async () => ({ blob: new Blob(['fixture']), mime: 'image/png' }) }, PhotoRepository: { update: m.update } }));
vi.mock('../client', () => ({ analyzePhotoLocally: m.analyze }));
vi.mock('@/lib/utils', () => ({ sleep: m.sleep }));
import { runBatchAnalysis } from '../client-queue';
const success = () => ({ ok: true, analysis: { title: '未熄', story: '杯子靠着窗沿。' }, meta: { model: 'fixture', promptVersion: 'v18', temperature: 0.5 } });
const options = () => ({ photos: [{ id: 'a' }, { id: 'b' }] as Photo[], concurrency: 2, maxRetries: 2, timeoutMs: 1000, onPhotoStart: vi.fn(), onPhotoSuccess: vi.fn(), onPhotoError: vi.fn(), shouldStop: () => false });
beforeEach(() => { vi.clearAllMocks(); m.update.mockResolvedValue(null); });
describe('队列可靠性固定fixture', () => {
  it('已停止的失败请求不继续退避或重试', async () => {
    let stopped = false;
    m.analyze.mockImplementation(async () => { stopped = true; return { ok: false, error: { code: 'AI_TIMEOUT', retryable: true } }; });
    const result = await runBatchAnalysis({ ...options(), concurrency: 1, shouldStop: () => stopped });
    expect(m.analyze).toHaveBeenCalledTimes(1);
    expect(m.sleep).not.toHaveBeenCalled();
    expect(result).toMatchObject({ failed: 1, canceled: 1 });
  });
  it('并发同名结果在await写库之前登记，第二条附带重复告警', async () => {
    m.analyze.mockImplementation(async () => success());
    const input = options();
    await runBatchAnalysis(input);
    const results = input.onPhotoSuccess.mock.calls.map((call) => call[1]);
    expect(results).toHaveLength(2);
    expect(results.filter((r) => r.meta.warnings?.some((w: string) => w.includes('标题重复')))).toHaveLength(1);
    expect(results.map((r) => r.analysis.title)).toEqual(['未熄', '未熄']);
  });
});
