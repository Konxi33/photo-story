// @vitest-environment jsdom
// src/components/photo-wall/__tests__/preview-cache.test.ts
// 回归：clearPreviewCache() 必须把队列里和正在飞的任务都 settle 掉。
// 以前只 queue.length = 0，await loadPreview 的 promise 永不 settle，
// 那些 photoId 的方块整个会话都是空的；inflight 也一直挂着。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const assetGet = vi.fn();

vi.mock('@/lib/db', () => ({
  AssetRepository: { get: (...args: unknown[]) => assetGet(...args) },
}));

type Cache = typeof import('@/components/photo-wall/preview-cache');

/** 每次拿一份全新的模块状态（模块级 live/inflight/queue 是全局单例） */
async function freshCache(): Promise<Cache> {
  vi.resetModules();
  return import('@/components/photo-wall/preview-cache');
}

const blob = (): Blob => new Blob(['x'], { type: 'image/jpeg' });

beforeEach(() => {
  assetGet.mockReset();
  let n = 0;
  // jsdom 没有 createObjectURL，补上并记次数
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(
    () => 'blob:preview-' + String(++n),
  );
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('clearPreviewCache 的 settle 语义', () => {
  it('清空时把已经发出去、但 blob 还没读到的请求 settle 成 null', async () => {
    const cache = await freshCache();
    assetGet.mockReturnValue(new Promise(() => undefined)); // 永远不返回

    const pending = cache.loadPreview('p1');
    cache.clearPreviewCache();

    await expect(pending).resolves.toBeNull();
    expect(cache.previewCacheStats()).toEqual({ live: 0, inflight: 0, queued: 0 });
  });

  it('并发上限之外排队等待的任务同样不会挂住', async () => {
    const cache = await freshCache();
    assetGet.mockReturnValue(new Promise(() => undefined));

    // MAX_CONCURRENT = 10：前 10 个在飞，后 5 个只在队列里
    const pending = Array.from({ length: 15 }, (_v, i) => cache.loadPreview('p' + i));
    expect(cache.previewCacheStats().queued).toBe(5);

    cache.clearPreviewCache();

    const settled = await Promise.all(pending);
    expect(settled).toEqual(Array.from({ length: 15 }, () => null));
    expect(cache.previewCacheStats()).toEqual({ live: 0, inflight: 0, queued: 0 });
  });

  it('清空后同一个 photoId 还能重新加载（inflight 被清掉，不会复用死 promise）', async () => {
    const cache = await freshCache();
    assetGet.mockResolvedValue({ blob: blob(), mime: 'image/jpeg' });

    const first = cache.loadPreview('p1');
    await expect(first).resolves.toBe('blob:preview-1');
    expect(cache.peekPreview('p1')).toBe('blob:preview-1');

    cache.clearPreviewCache();
    expect(cache.peekPreview('p1')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-1');

    const again = cache.loadPreview('p1');
    await expect(again).resolves.toBe('blob:preview-2');
    expect(cache.previewCacheStats()).toEqual({ live: 1, inflight: 0, queued: 0 });
  });

  it('clear 之后才返回的旧任务不写回缓存，也不污染同 id 的新任务', async () => {
    const cache = await freshCache();
    let releaseOld!: (value: unknown) => void;
    assetGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseOld = resolve;
        }),
    );

    const old = cache.loadPreview('p1');
    cache.clearPreviewCache();
    await expect(old).resolves.toBeNull();

    assetGet.mockResolvedValueOnce({ blob: blob(), mime: 'image/jpeg' });
    const fresh = cache.loadPreview('p1');
    // 旧任务这时才回来
    releaseOld({ blob: blob(), mime: 'image/jpeg' });
    await expect(fresh).resolves.toBe('blob:preview-1');

    // 旧任务的 URL 被 revoke，缓存里留下的是新任务的
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview-2');
    expect(cache.peekPreview('p1')).toBe('blob:preview-1');
  });

  it('clear 之后回来的旧任务当场 revoke，绝不给调用方一个已失效的 URL', async () => {
    const cache = await freshCache();
    const created: string[] = [];
    const revoked = new Set<string>();
    let n = 0;
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = vi.fn(() => {
      const url = 'blob:stale-' + String(++n);
      created.push(url);
      return url;
    });
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = vi.fn((url: string) => {
      revoked.add(url);
    });

    let releaseStale!: (value: unknown) => void;
    assetGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseStale = resolve;
        }),
    );

    const stale = cache.loadPreview('p1');
    cache.clearPreviewCache();

    // clear 之后同一张图又被挂回来，新的任务排队等在旧任务后面
    assetGet.mockResolvedValueOnce({ blob: blob(), mime: 'image/jpeg' });
    const freshTask = cache.loadPreview('p1');

    // 旧任务这时才读到 blob：它的 URL 必须当场 revoke，调用方拿到 null
    releaseStale({ blob: blob(), mime: 'image/jpeg' });
    await expect(stale).resolves.toBeNull();
    await expect(freshTask).resolves.toBe('blob:stale-1');

    // 只有旧任务的那个 URL 被 revoke，缓存里留的是新任务的
    expect([...revoked]).toEqual(['blob:stale-2']);
    expect(cache.peekPreview('p1')).toBe('blob:stale-1');
    // 老账：任何调用方拿到的 URL 都不能在 revoked 集合里
    for (const url of created) {
      if (url === 'blob:stale-1') expect(revoked.has(url)).toBe(false);
    }
    expect(cache.previewCacheStats()).toEqual({ live: 1, inflight: 0, queued: 0 });
  });

  it('clear 前已缓存的结果确实被 revoke（不会泄漏 objectURL）', async () => {
    const cache = await freshCache();
    assetGet.mockResolvedValue({ blob: blob(), mime: 'image/jpeg' });

    await cache.loadPreview('a');
    await cache.loadPreview('b');
    expect(cache.previewCacheStats().live).toBe(2);

    cache.clearPreviewCache();

    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(cache.previewCacheStats().live).toBe(0);
  });
});
