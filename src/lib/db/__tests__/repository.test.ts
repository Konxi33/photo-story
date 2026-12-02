// src/lib/db/__tests__/repository.test.ts
// 回归（0.9.0）：
//   1. purge 必须在同一个 readwrite 事务里删 assets + photo，中途失败要整体不生效
//      （以前是两次事务，中途失败会留下「assets 已删、photo 还在」的破图）；
//   2. nextOrder 要在事务里带计数器，并发/连续调用不能拿到同一个 order
//      （以前读最后一张的 order 再 +1000，两批并发导入会撞同一个值）；
//   3. 删项目要顺手清掉 kv 里的章节（ps:book）。
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeDb } from './fake-idb';

const fake = new FakeDb();
const removeBook = vi.fn();

vi.mock('@/lib/db/client', () => ({
  getDB: async () => fake,
  DbError: class DbError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
}));

// 章节存在 kv 的 ps:book 里，由 book/store 负责；仓库只负责「删项目时叫一声」
vi.mock('@/lib/book/store', () => ({
  removeBook: (...args: unknown[]) => removeBook(...args),
}));

// repository 里用 IDBKeyRange.bound 做项目内顺序范围查询；jsdom / node 都没有这个全局
(globalThis as unknown as { IDBKeyRange: unknown }).IDBKeyRange = {
  bound: (lower: unknown, upper: unknown) => ({ lower, upper }),
  only: (value: unknown) => ({ lower: value, upper: value }),
  lowerBound: (lower: unknown) => ({ lower, upper: undefined }),
  upperBound: (_lower: unknown, upper: unknown) => ({ lower: undefined, upper }),
};

import { PhotoRepository, ProjectRepository, comparePhotoOrder } from '@/lib/db/repository';
import type { Photo, Project } from '@/types/domain';

const photo = (id: string, order: number, patch: Partial<Photo> = {}): Photo =>
  ({
    id,
    projectId: 'proj',
    order,
    fileName: `${id}.jpg`,
    mimeType: 'image/jpeg',
    fileSize: 1,
    width: 1,
    height: 1,
    status: 'idle',
    selected: true,
    isEdited: false,
    createdAt: order,
    updatedAt: order,
    ...patch,
  }) as unknown as Photo;

const project = (id: string): Project => ({ id, name: 'p', createdAt: 1, updatedAt: 1 }) as Project;

/** assets 的 key 是 `${photoId}:${variant}` */
const asset = (photoId: string, variant: string): Record<string, unknown> => ({
  key: `${photoId}:${variant}`,
  photoId,
  variant,
  mime: 'image/jpeg',
  width: 1,
  height: 1,
  size: 1,
  createdAt: 1,
});

beforeEach(() => {
  for (const name of ['projects', 'photos', 'assets', 'kv']) {
    fake.store(name).clear();
  }
  fake.transactions.length = 0;
  fake.failOn = undefined;
  removeBook.mockReset().mockResolvedValue(undefined);
});

describe('PhotoRepository.purge 的事务原子性', () => {
  it('assets 与 photo 在同一个 readwrite 事务里删掉', async () => {
    fake.seed('photos', photo('p1', 1000));
    fake.seed('assets', asset('p1', 'original'));
    fake.seed('assets', asset('p1', 'preview'));

    await PhotoRepository.purge(['p1']);

    expect(fake.transactions).toHaveLength(1);
    expect(fake.transactions[0].mode).toBe('readwrite');
    expect([...fake.transactions[0].names].sort()).toEqual(['assets', 'photos']);
    expect(fake.peek('photos', 'p1')).toBeUndefined();
    expect(fake.rows('assets')).toEqual([]);
  });

  it('中途失败时整笔不生效：assets 不会被单独删掉，照片还在', async () => {
    fake.seed('photos', photo('p1', 1000));
    fake.seed('assets', asset('p1', 'original'));
    fake.failOn = 'photos.delete'; // 删照片时炸，assets 那步已经「写过」了

    await expect(PhotoRepository.purge(['p1'])).rejects.toThrow('彻底删除照片失败');

    expect(fake.peek('photos', 'p1')).toBeDefined();
    expect(fake.rows('assets')).toHaveLength(1);
  });

  it('空数组直接返回，不白开事务', async () => {
    await PhotoRepository.purge([]);
    expect(fake.transactions).toHaveLength(0);
  });
});

describe('PhotoRepository.nextOrder', () => {
  it('空项目从 1000 起', async () => {
    await expect(PhotoRepository.nextOrder('proj')).resolves.toBe(1000);
  });

  it('接着最大 order 往下走（与升序/降序写入的顺序无关）', async () => {
    fake.seed('photos', photo('a', 1000));
    fake.seed('photos', photo('b', 3000));
    fake.seed('photos', photo('c', 2000));

    await expect(PhotoRepository.nextOrder('proj')).resolves.toBe(4000);
  });

  it('连续两次调用拿到不同的值（计数器在同一事务里递增）', async () => {
    fake.seed('photos', photo('a', 5000));

    const [first, second] = await Promise.all([
      PhotoRepository.nextOrder('proj'),
      PhotoRepository.nextOrder('proj'),
    ]);

    expect(first).toBe(6000);
    expect(second).toBe(7000);
    expect(first).not.toBe(second);
  });

  it('计数器比现存照片的 order 大时以计数器为准（照片还没写进去也不回退）', async () => {
    fake.seed('kv', { key: 'ps:order:proj', value: 9000 });

    await expect(PhotoRepository.nextOrder('proj')).resolves.toBe(10000);
  });
});

describe('ProjectRepository.delete', () => {
  it('在一个事务里删项目、照片、素材和顺序计数器，然后清章节', async () => {
    fake.seed('projects', project('proj'));
    fake.seed('photos', photo('p1', 1000));
    fake.seed('assets', asset('p1', 'original'));
    fake.seed('kv', { key: 'ps:order:proj', value: 2000 });

    await ProjectRepository.delete('proj');

    expect(fake.transactions).toHaveLength(1);
    expect(fake.peek('projects', 'proj')).toBeUndefined();
    expect(fake.rows('photos')).toEqual([]);
    expect(fake.rows('assets')).toEqual([]);
    expect(fake.peek('kv', 'ps:order:proj')).toBeUndefined();
    expect(removeBook).toHaveBeenCalledWith('proj');
  });

  it('清章节失败不算删除失败（项目已经删掉了，章节残留不致命）', async () => {
    fake.seed('projects', project('proj'));
    removeBook.mockRejectedValueOnce(new Error('kv 挂了'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(ProjectRepository.delete('proj')).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('listByProject 的顺序稳定性', () => {
  it('order 相同时按 createdAt 兜底，不会每次读出来顺序都不一样', async () => {
    fake.seed('photos', photo('later', 1000, { createdAt: 20, updatedAt: 20 }));
    fake.seed('photos', photo('earlier', 1000, { createdAt: 10, updatedAt: 10 }));

    const rows = await PhotoRepository.listByProject('proj');

    expect(rows.map((row) => row.id)).toEqual(['earlier', 'later']);
  });

  it('comparePhotoOrder 在 order 相同、createdAt 也相同时按 id 收敛', () => {
    const a = photo('a', 1000, { createdAt: 5, updatedAt: 5 });
    const b = photo('b', 1000, { createdAt: 5, updatedAt: 5 });
    expect(comparePhotoOrder(a, b)).toBeLessThan(0);
    expect(comparePhotoOrder(b, a)).toBeGreaterThan(0);
  });
});
