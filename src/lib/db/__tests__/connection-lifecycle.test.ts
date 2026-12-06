import { afterEach, describe, expect, it, vi } from 'vitest';

const opens = vi.hoisted(() => vi.fn());
vi.mock('idb', () => ({ openDB: opens }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('数据库连接生命周期', () => {
  it('升级阻塞释放旧连接，旧 terminated 回调不清掉新连接', async () => {
    vi.resetModules();
    vi.stubGlobal('indexedDB', {});
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const first = { close: vi.fn() };
    const second = { close: vi.fn() };
    opens.mockReset().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const { getDB, closeDB } = await import('../client');
    expect(await getDB()).toBe(first);
    const callbacks = opens.mock.calls[0][2];
    callbacks.blocking();
    expect(await getDB()).toBe(second);
    expect(first.close).toHaveBeenCalledOnce();
    callbacks.terminated();
    expect(await getDB()).toBe(second);
    expect(opens).toHaveBeenCalledTimes(2);
    await closeDB();
  });

  it('关闭尚未打开的连接不覆盖随后新建的连接', async () => {
    vi.resetModules();
    vi.stubGlobal('indexedDB', {});
    const first = { close: vi.fn() };
    const second = { close: vi.fn() };
    let resolveFirst!: (value: typeof first) => void;
    opens.mockReset().mockReturnValueOnce(new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(second);
    const { getDB, closeDB } = await import('../client');
    const pending = getDB();
    const closing = closeDB();
    expect(await getDB()).toBe(second);
    resolveFirst(first);
    await pending;
    await closing;
    expect(first.close).toHaveBeenCalledOnce();
    expect(await getDB()).toBe(second);
    expect(opens).toHaveBeenCalledTimes(2);
    await closeDB();
  });
});
