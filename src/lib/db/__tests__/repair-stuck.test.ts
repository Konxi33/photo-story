// src/lib/db/__tests__/repair-stuck.test.ts
// 回归（0.9.0）：repairStuckPhotos 是工作台能直接调的幂等修复入口。
// 只把「processing 且超过 10 分钟没更新」的照片标成 failed，
// 正在跑的照片不能被误伤；读库失败只返回 0，不抛错阻塞页面。
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeDb } from './fake-idb';

const fake = new FakeDb();
let dbUsable = true;
const updateMany = vi.fn();

vi.mock('@/lib/db/client', () => ({
  getDB: async () => {
    if (!dbUsable) throw new Error('DB 不可用');
    return fake;
  },
}));

vi.mock('@/lib/db/repository', () => ({
  PhotoRepository: {
    updateMany: (...args: unknown[]) => updateMany(...args),
  },
}));

import { STUCK_PROCESSING_MS, repairStuckPhotos } from '@/lib/db/repair';

const NOW = Date.now();

const row = (id: string, status: string, updatedAt: number, projectId = 'proj') => ({
  id,
  projectId,
  order: 0,
  status,
  createdAt: updatedAt,
  updatedAt,
});

beforeEach(() => {
  for (const name of ['photos', 'kv']) fake.store(name).clear();
  updateMany.mockReset().mockResolvedValue(undefined);
  dbUsable = true;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('repairStuckPhotos', () => {
  it('只把卡住很久的 processing 标成 failed，正在跑的不动', async () => {
    fake.seed('photos', row('stuck', 'processing', NOW - STUCK_PROCESSING_MS - 1000));
    fake.seed('photos', row('busy', 'processing', NOW));

    await expect(repairStuckPhotos('proj')).resolves.toBe(1);
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany.mock.calls[0][0]).toEqual(['stuck']);
    expect(updateMany.mock.calls[0][1]).toMatchObject({ status: 'failed' });
  });

  it('没有卡住的照片时不写库', async () => {
    fake.seed('photos', row('busy', 'processing', NOW));

    await expect(repairStuckPhotos('proj')).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('只修指定项目，别的项目的照片不碰', async () => {
    fake.seed('photos', row('a', 'processing', 0, 'proj'));
    fake.seed('photos', row('b', 'processing', 0, 'other'));

    await expect(repairStuckPhotos('proj')).resolves.toBe(1);
    expect(updateMany.mock.calls[0][0]).toEqual(['a']);
  });

  it('不传 projectId 时扫描全部项目', async () => {
    fake.seed('photos', row('a', 'processing', 0, 'proj'));
    fake.seed('photos', row('b', 'processing', 0, 'other'));

    await expect(repairStuckPhotos()).resolves.toBe(2);
  });

  it('读库失败只返回 0，不把错误抛给页面', async () => {
    dbUsable = false;

    await expect(repairStuckPhotos('proj')).resolves.toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('写库失败也只返回 0（幂等，下次加载还能再修）', async () => {
    fake.seed('photos', row('stuck', 'processing', 0));
    updateMany.mockRejectedValueOnce(new Error('写满'));

    await expect(repairStuckPhotos('proj')).resolves.toBe(0);
  });
});
