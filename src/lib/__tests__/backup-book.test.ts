// src/lib/__tests__/backup-book.test.ts
// 回归（0.9.0）：备份必须带上整本书的章节编排（章名、题记、照片归属、顺序）。
// 以前 payload 只有 project + photos + assets，不含 kv 里的 ps:book：
// 用户导出 → 换机/清库 → 导入后照片都在、章节全丢，还不可撤销、没有任何提示。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const projectGet = vi.fn();
const projectCreate = vi.fn();
const projectDelete = vi.fn();
const photoCreate = vi.fn();
const photoListByProject = vi.fn();
const assetGet = vi.fn();
const assetPut = vi.fn();

vi.mock('@/lib/db', () => ({
  ProjectRepository: {
    get: (...args: unknown[]) => projectGet(...args),
    create: (...args: unknown[]) => projectCreate(...args),
    delete: (...args: unknown[]) => projectDelete(...args),
  },
  PhotoRepository: {
    listByProject: (...args: unknown[]) => photoListByProject(...args),
    create: (...args: unknown[]) => photoCreate(...args),
  },
  AssetRepository: {
    get: (...args: unknown[]) => assetGet(...args),
    put: (...args: unknown[]) => assetPut(...args),
  },
}));

// 内存版 ps:book，行为与 src/lib/book/store.ts 一致。
// 用 vi.hoisted：vi.mock 的工厂会被提升到文件顶部，碰不到普通顶层变量。
const { writeBook, bookStore, chaptersOf } = vi.hoisted(() => {
  type Chapters = { id: string; title: string; note: string; photoIds: string[] }[];
  const store = new Map<string, Chapters>();
  // 真正的写入逻辑（saveChapters），writeBook 只是包一层 spy，
  // 这样 await writeBook(...) 能拿到真实行为，也能被 mockRejectedValueOnce 打断。
  const save = async (book: { projectId: string; chapters: Chapters }) => {
    store.set(book.projectId, book.chapters);
  };
  const writeBook = vi.fn(save);
  return {
    bookStore: store,
    writeBook,
    chaptersOf: (projectId: string): Chapters | undefined => store.get(projectId),
  };
});

vi.mock('@/lib/book/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/book/store')>();
  return {
    ...actual,
    readBook: vi.fn(async (projectId: string) => {
      const chapters = bookStore.get(projectId);
      return chapters ? { projectId, chapters, updatedAt: 1 } : null;
    }),
    writeBook,
    removeBook: vi.fn(),
  };
});

import { BACKUP_SCHEMA_VERSION, importProjectBackup, remapBackupChapters } from '@/lib/backup';
import type { Photo, Project } from '@/types/domain';

const project = {
  id: 'old-project',
  name: '雨夜面馆',
  description: '',
  createdAt: 1,
  updatedAt: 1,
} as unknown as Project;

const photo = (id: string): Photo =>
  ({
    id,
    projectId: 'old-project',
    order: 0,
    fileName: `${id}.jpg`,
    mimeType: 'image/jpeg',
    fileSize: 1,
    width: 1,
    height: 1,
    status: 'idle',
    selected: true,
    isEdited: false,
    createdAt: 1,
    updatedAt: 1,
  }) as unknown as Photo;

const backupOf = (patch: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: 'photo-story-backup',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: 1,
    project,
    photos: [photo('p1'), photo('p2')].map((p) => ({ photo: p, assets: {} })),
    ...patch,
  });

/** 导入时按写入顺序拿到的新照片 id */
const newId = (index: number): string => (photoCreate.mock.calls[index][0] as Photo).id;

beforeEach(() => {
  projectGet.mockReset();
  projectCreate.mockReset().mockResolvedValue(undefined);
  projectDelete.mockReset().mockResolvedValue(undefined);
  photoCreate.mockReset().mockResolvedValue(undefined);
  photoListByProject.mockReset().mockResolvedValue([]);
  assetGet.mockReset().mockResolvedValue(undefined);
  assetPut.mockReset().mockResolvedValue(undefined);
  // 用 mockClear 而不是 mockReset：reset 会连实现一起清掉
  writeBook.mockClear();
  bookStore.clear();
});

describe('导入备份里的章节编排', () => {
  it('章节名 / 题记 / 顺序 / 照片归属都还原，且照片 id 重映射到新项目', async () => {
    await importProjectBackup(
      backupOf({
        book: {
          chapters: [
            { id: 'c1', title: '一 · 雨夜', note: '那晚她没带伞', photoIds: ['p2'] },
            { id: 'c2', title: '二 · 收摊', note: '', photoIds: ['p1'] },
          ],
        },
      }),
    );

    const newProjectId = (projectCreate.mock.calls[0][0] as Project).id;
    expect(newId(0)).not.toBe('p1');

    expect(writeBook).toHaveBeenCalledTimes(1);
    const saved = chaptersOf(newProjectId);
    expect(saved?.map((c) => c.title)).toEqual(['一 · 雨夜', '二 · 收摊']);
    expect(saved?.[0].note).toBe('那晚她没带伞');
    expect(saved?.[0].photoIds).toEqual([newId(1)]);
    expect(saved?.[1].photoIds).toEqual([newId(0)]);
  });

  it('旧备份（没有 book 字段）照常导入，只是没有章节', async () => {
    const result = await importProjectBackup(backupOf());

    expect(result.photoCount).toBe(2);
    expect(photoCreate).toHaveBeenCalledTimes(2);
    expect(chaptersOf(result.projectId)).toBeUndefined();
  });

  it('章节里引用了已删除的照片 id 不报错，只把那几张剔掉、空章节保留章名', async () => {
    await importProjectBackup(
      backupOf({
        book: {
          chapters: [
            { id: 'c1', title: '只剩一张', note: '', photoIds: ['p1', 'p-deleted'] },
            { id: 'c2', title: '全被删了', note: '题记还在', photoIds: ['p-gone'] },
          ],
        },
      }),
    );

    const newProjectId = (projectCreate.mock.calls[0][0] as Project).id;
    const saved = chaptersOf(newProjectId);
    expect(saved).toHaveLength(2);
    expect(saved?.[0].photoIds).toEqual([newId(0)]);
    expect(saved?.[1].title).toBe('全被删了');
    expect(saved?.[1].note).toBe('题记还在');
    expect(saved?.[1].photoIds).toEqual([]);
  });

  it('book 字段结构坏掉时不拒绝整份备份，照片照常恢复', async () => {
    const result = await importProjectBackup(backupOf({ book: { chapters: '坏了' } }));

    expect(result.photoCount).toBe(2);
    expect(chaptersOf(result.projectId)).toBeUndefined();
  });

  it('写章节失败时连项目一起回滚，不留只剩下照片的脏项目', async () => {
    writeBook.mockRejectedValueOnce(new Error('kv 写满'));

    await expect(
      importProjectBackup(
        backupOf({ book: { chapters: [{ id: 'c1', title: 'x', note: '', photoIds: [] }] } }),
      ),
    ).rejects.toThrow('kv 写满');

    expect(projectDelete).toHaveBeenCalledTimes(1);
    expect(projectDelete.mock.calls[0][0]).toBe((projectCreate.mock.calls[0][0] as Project).id);
  });
});

describe('remapBackupChapters（纯函数）', () => {
  it('重复出现的照片只保留第一次，章节对象不被原地修改', () => {
    const chapters = [
      { id: 'a', title: 'A', note: '', photoIds: ['old1', 'old2'] },
      { id: 'b', title: 'B', note: '', photoIds: ['old2'] },
    ];
    const idMap = new Map([
      ['old1', 'new1'],
      ['old2', 'new2'],
    ]);

    const out = remapBackupChapters(chapters, idMap);

    expect(out[0].photoIds).toEqual(['new1', 'new2']);
    expect(out[1].photoIds).toEqual([]);
    expect(chapters[0].photoIds).toEqual(['old1', 'old2']);
    expect(out[0].id).toBe('a');
  });
});
