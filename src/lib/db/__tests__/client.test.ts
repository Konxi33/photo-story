// src/lib/db/__tests__/client.test.ts
// 回归（0.9.0）：getDB() 在没有 IndexedDB 的环境里必须返回 rejected promise，
// 而不是同步 throw。以前调用方写 `void repo.list().catch(...)`：同步异常在 .catch
// 挂上之前就抛出去了，渲染树直接炸（隐私模式 / 旧 Electron / 测试环境都会踩）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DbError, getDB, isDBAvailable } from '@/lib/db/client';

// node 环境本来就没有 indexedDB，这里显式保证
beforeEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
});

describe('没有 IndexedDB 时的 getDB', () => {
  it('不抛同步异常，而是返回 rejected promise', () => {
    let promise: Promise<unknown> | undefined;
    expect(() => {
      promise = getDB();
    }).not.toThrow();

    expect(promise).toBeInstanceOf(Promise);
    return expect(promise).rejects.toBeInstanceOf(DbError);
  });

  it('错误码是 DB_UNAVAILABLE，信息能直接展示给用户', async () => {
    await expect(getDB()).rejects.toMatchObject({
      code: 'DB_UNAVAILABLE',
      message: expect.stringContaining('IndexedDB'),
    });
  });

  it('用 .catch 兜得住（调用方的写法 void repo.list().catch(...)）', async () => {
    let caught: unknown = null;
    void getDB().catch((error: unknown) => {
      caught = error;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(caught).toBeInstanceOf(DbError);
  });

  it('isDBAvailable() 在这种情况下返回 false，不炸', async () => {
    await expect(isDBAvailable()).resolves.toBe(false);
  });
});
