// src/lib/__tests__/backup-import.test.ts
// 回归：导入备份要先校验结构，写坏了要回滚。
// 以前 importProjectBackup 直接 `for (const entry of parsed.photos)`，
// photos 不是数组时抛 TypeError；缺 exportSettings 的旧备份原样写入，
// 项目页读 project.exportSettings.includeSkipped 时白屏。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const projectCreate = vi.fn();
const projectDelete = vi.fn();
const photoCreate = vi.fn();
const assetGet = vi.fn();
const assetPut = vi.fn();

vi.mock('@/lib/db', () => ({
  ProjectRepository: {
    get: vi.fn(),
    create: (...args: unknown[]) => projectCreate(...args),
    delete: (...args: unknown[]) => projectDelete(...args),
  },
  PhotoRepository: {
    listByProject: vi.fn(),
    create: (...args: unknown[]) => photoCreate(...args),
  },
  AssetRepository: {
    get: (...args: unknown[]) => assetGet(...args),
    put: (...args: unknown[]) => assetPut(...args),
  },
}));

import { DEFAULT_EXPORT_SETTINGS } from '@/config/app';
import { importProjectBackup } from '@/lib/backup';
import type { Project } from '@/types/domain';

const project = {
  id: 'old-project',
  name: '雨夜面馆',
  description: '',
  createdAt: 1,
  updatedAt: 1,
} as unknown as Project;

const backup = (patch: Record<string, unknown> = {}): string =>
  JSON.stringify({
    kind: 'photo-story-backup',
    schemaVersion: 9,
    exportedAt: 1,
    project,
    photos: [],
    ...patch,
  });

beforeEach(() => {
  projectCreate.mockReset().mockResolvedValue(undefined);
  projectDelete.mockReset().mockResolvedValue(undefined);
  photoCreate.mockReset().mockResolvedValue(undefined);
  assetGet.mockReset();
  assetPut.mockReset().mockResolvedValue(undefined);
});

describe('导入备份的结构校验', () => {
  it('photos 不是数组时抛出可读错误，且不写库', async () => {
    await expect(importProjectBackup(backup({ photos: { nope: true } }))).rejects.toThrow(
      '照片列表',
    );
    expect(projectCreate).not.toHaveBeenCalled();
  });

  it('照片记录缺 id 时报错，且不写库', async () => {
    await expect(
      importProjectBackup(backup({ photos: [{ photo: { fileName: 'a.jpg' }, assets: {} }] })),
    ).rejects.toThrow('无法识别的照片记录');
    expect(projectCreate).not.toHaveBeenCalled();
  });

  it('重复照片 id 在写库前拒绝，避免第二张覆盖第一张', async () => {
    await expect(importProjectBackup(backup({ photos: [
      { photo: { id: 'same', fileName: 'a.jpg' }, assets: {} },
      { photo: { id: 'same', fileName: 'b.jpg' }, assets: {} },
    ] }))).rejects.toThrow('重复的照片编号');
    expect(projectCreate).not.toHaveBeenCalled();
    expect(photoCreate).not.toHaveBeenCalled();
  });

  it('空白照片 id 在写库前拒绝', async () => {
    await expect(importProjectBackup(backup({ photos: [
      { photo: { id: '   ' }, assets: {} },
    ] }))).rejects.toThrow('无法识别的照片记录');
    expect(projectCreate).not.toHaveBeenCalled();
  });

  it('缺项目信息时报错，且不写库', async () => {
    const raw = backup();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    delete parsed.project;
    await expect(importProjectBackup(JSON.stringify(parsed))).rejects.toThrow('项目信息');
    expect(projectCreate).not.toHaveBeenCalled();
  });
});

describe('导入备份的容错与回滚', () => {
  it('缺 exportSettings 的旧备份补成完整默认值', async () => {
    const result = await importProjectBackup(backup());

    expect(result.photoCount).toBe(0);
    expect(projectCreate).toHaveBeenCalledTimes(1);
    const created = projectCreate.mock.calls[0][0] as Project;
    expect(created.id).not.toBe('old-project');
    expect(created.exportSettings).toEqual(DEFAULT_EXPORT_SETTINGS);
    // 关键：includeSkipped 必须存在，否则项目页渲染就崩
    expect(created.exportSettings.includeSkipped).toBeTypeOf('boolean');
  });

  it('已有 exportSettings 时与默认值合并，不丢未写的字段', async () => {
    const partial = { includeSkipped: true, includeCover: false } as never;
    await importProjectBackup(
      backup({ project: { ...project, exportSettings: partial } as unknown as Project }),
    );

    const created = projectCreate.mock.calls[0][0] as Project;
    expect(created.exportSettings.includeSkipped).toBe(true);
    expect(created.exportSettings.includeCover).toBe(false);
    expect(created.exportSettings.includeStory).toBe(DEFAULT_EXPORT_SETTINGS.includeStory);
  });

  it('写入中途失败时删掉刚建的项目，不留脏数据', async () => {
    photoCreate.mockRejectedValueOnce(new Error('磁盘满了'));

    await expect(
      importProjectBackup(
        backup({
          photos: [
            {
              photo: {
                id: 'p1',
                projectId: 'old-project',
                order: 0,
                fileName: 'a.jpg',
                mimeType: 'image/jpeg',
                fileSize: 1,
                width: 1,
                height: 1,
                status: 'idle',
                selected: true,
                isEdited: false,
                createdAt: 1,
                updatedAt: 1,
              },
              assets: {},
            },
          ],
        }),
      ),
    ).rejects.toThrow('磁盘满了');

    expect(projectCreate).toHaveBeenCalledTimes(1);
    expect(projectDelete).toHaveBeenCalledTimes(1);
    expect(projectDelete.mock.calls[0][0]).toBe((projectCreate.mock.calls[0][0] as Project).id);
  });
});
