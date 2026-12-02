// src/lib/db/repository.ts
// 所有 IndexedDB 读写的唯一入口。写操作先落库，UI 由调用方在 await 之后更新。

import { removeBook } from '@/lib/book/store';
import { ORDER_STEP } from '@/config/app';
import type { AssetRecord, AssetVariant, Photo, Project, ProjectSummary } from '@/types/domain';

import { DbError, getDB } from './client';
import { IDX, type KvRecord } from './schema';

const STORES = {
  projects: 'projects',
  photos: 'photos',
  assets: 'assets',
  kv: 'kv',
} as const;

/** nextOrder 的顺序计数器（放在 kv 里，和照片写入共享同一事务才能真正原子） */
const ORDER_COUNTER_PREFIX = 'ps:order:';
const orderCounterKey = (projectId: string): string => ORDER_COUNTER_PREFIX + projectId;

/**
 * 照片排序比较器：order 升序；order 相同时按 createdAt → updatedAt → id 兜底。
 *
 * 为什么需要兜底：nextOrder 虽然在事务里算了，但「算 order」和「写照片」不在同一事务中
 * （上传流水线先算 order 再 create），并发导入两批时理论上有极小概率拿到同一个 order。
 * 只要排序处用这个比较器，冲突时的顺序也是稳定、可复现的，不会出现同一批照片
 * 每次刷新顺序都不一样（手动排序看起来「乱跳」）。
 */
export function comparePhotoOrder(a: Photo, b: Photo): number {
  if (a.order !== b.order) return a.order - b.order;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function wrap(error: unknown, fallback = '数据库操作失败'): DbError {
  if (error instanceof DbError) return error;
  return new DbError('UNKNOWN', fallback, error);
}

const now = (): number => Date.now();

export const ProjectRepository = {
  async create(project: Project): Promise<Project> {
    try {
      const db = await getDB();
      const value: Project = { ...project, createdAt: project.createdAt || now(), updatedAt: now() };
      await db.put(STORES.projects, value);
      return value;
    } catch (error) {
      throw wrap(error, '创建项目失败');
    }
  },

  async get(id: string): Promise<Project | undefined> {
    try {
      const db = await getDB();
      return await db.get(STORES.projects, id);
    } catch (error) {
      throw wrap(error, '读取项目失败');
    }
  },

  async list(): Promise<ProjectSummary[]> {
    try {
      const db = await getDB();
      const projects = await db.getAllFromIndex(STORES.projects, IDX.projectsByUpdatedAt);
      const summaries: ProjectSummary[] = [];

      for (const project of projects.reverse()) {
        const photos = await db.getAllFromIndex(STORES.photos, IDX.photosByProject, project.id);
        summaries.push({
          id: project.id,
          name: project.name,
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
          coverPhotoId: project.coverPhotoId,
          photoCount: photos.length,
          successCount: photos.filter((p) => p.status === 'success').length,
          failedCount: photos.filter((p) => p.status === 'failed').length,
        });
      }

      return summaries;
    } catch (error) {
      throw wrap(error, '读取项目列表失败');
    }
  },

  async update(id: string, patch: Partial<Omit<Project, 'id'>>): Promise<Project> {
    try {
      const db = await getDB();
      const tx = db.transaction(STORES.projects, 'readwrite');
      const current = await tx.store.get(id);
      if (!current) throw new DbError('UNKNOWN', '项目不存在');
      const next: Project = { ...current, ...patch, id, updatedAt: now() };
      await tx.store.put(next);
      await tx.done;
      return next;
    } catch (error) {
      throw wrap(error, '更新项目失败');
    }
  },

  async rename(id: string, name: string): Promise<Project> {
    return ProjectRepository.update(id, { name: name.trim() });
  },

  async delete(id: string): Promise<void> {
    try {
      const db = await getDB();
      const tx = db.transaction(
        [STORES.projects, STORES.photos, STORES.assets, STORES.kv],
        'readwrite',
      );
      const photos = await tx.objectStore(STORES.photos).index(IDX.photosByProject).getAll(id);

      for (const photo of photos) {
        await tx.objectStore(STORES.photos).delete(photo.id);
        const assets = await tx
          .objectStore(STORES.assets)
          .index(IDX.assetsByPhoto)
          .getAllKeys(photo.id);
        for (const key of assets) {
          await tx.objectStore(STORES.assets).delete(key);
        }
      }

      await tx.objectStore(STORES.projects).delete(id);
      // 顺序计数器不再需要，一并清掉，避免 kv 里越攒越多
      await tx.objectStore(STORES.kv).delete(orderCounterKey(id));
      await tx.done;
    } catch (error) {
      throw wrap(error, '删除项目失败');
    }

    // 章节编排存在 kv 的 ps:book 里（一个 key 存所有项目），不在刚提交的事务范围内。
    // 以前这里不清理：删掉的项目会在 kv 里永久残留章节（含已删照片 id），
    // readAllBooks 越读越大，导入同名备份时还可能把旧章节翻出来。
    try {
      await removeBook(id);
    } catch (error) {
      // 项目/照片已经删掉，章节残留不致命（导出时会按有效照片 id 清洗），
      // 所以只记日志，不让「删除成功」变成一句报错。
      console.warn('[db] 清理项目章节失败', error);
    }
  },
};

export const PhotoRepository = {
  async create(photo: Photo): Promise<Photo> {
    try {
      const db = await getDB();
      const value: Photo = { ...photo, createdAt: photo.createdAt || now(), updatedAt: now() };
      await db.put(STORES.photos, value);
      return value;
    } catch (error) {
      throw wrap(error, '保存照片失败');
    }
  },

  async get(id: string): Promise<Photo | undefined> {
    try {
      const db = await getDB();
      return await db.get(STORES.photos, id);
    } catch (error) {
      throw wrap(error, '读取照片失败');
    }
  },

  async listByProject(projectId: string, options?: { includeDeleted?: boolean }): Promise<Photo[]> {
    try {
      const db = await getDB();
      const range = IDBKeyRange.bound([projectId, -Infinity], [projectId, Infinity]);
      const rows = await db.getAllFromIndex(STORES.photos, IDX.photosByProjectOrder, range);
      // 索引只按 order 排；order 相同的记录用比较器兜底，保证顺序稳定
      const list = rows.filter((row) => options?.includeDeleted || !row.deletedAt);
      return list.sort(comparePhotoOrder);
    } catch (error) {
      throw wrap(error, '读取照片列表失败');
    }
  },

  /** 0.5.2：跨项目读取全部照片（摄影档案统计用） */
  async listAll(options?: { includeDeleted?: boolean }): Promise<Photo[]> {
    try {
      const db = await getDB();
      const rows = await db.getAll(STORES.photos);
      return options?.includeDeleted ? rows : rows.filter((row) => !row.deletedAt);
    } catch (error) {
      throw wrap(error, '读取全部照片失败');
    }
  },

  /** 0.5.6：回收站列表，按删除时间倒序 */
  async listDeleted(): Promise<Photo[]> {
    const rows = await PhotoRepository.listAll({ includeDeleted: true });
    return rows
      .filter((row) => Boolean(row.deletedAt))
      .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));
  },

  /** 0.5.6：软删除（进回收站，可恢复） */
  async softDelete(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const stamp = now();
    await PhotoRepository.updateMany(ids, { deletedAt: stamp });
  },

  /** 0.5.6：从回收站恢复 */
  async restore(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await getDB();
    const tx = db.transaction(STORES.photos, 'readwrite');
    for (const id of ids) {
      const current = await tx.store.get(id);
      if (!current) continue;
      const next: Photo = { ...current, deletedAt: undefined, updatedAt: now() };
      await tx.store.put(next);
    }
    await tx.done;
  },

  /**
   * 0.5.6：彻底删除（连素材一起删，不可恢复）。
   *
   * 0.9.0：assets 与 photo 必须在同一个 readwrite 事务里删。
   * 以前是「先 AssetRepository.deleteByPhoto，再 PhotoRepository.delete」两次事务：
   * 中途失败会留下「assets 已删、photo 还在」的半截数据——回收站里点开是破图，
   * 而且无法恢复。现在任何一步失败整笔事务回滚，照片与素材要么都在、要么都不在。
   */
  async purge(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      const db = await getDB();
      const tx = db.transaction([STORES.photos, STORES.assets], 'readwrite');
      const photoStore = tx.objectStore(STORES.photos);
      const assetIndex = tx.objectStore(STORES.assets).index(IDX.assetsByPhoto);

      for (const id of ids) {
        const keys = await assetIndex.getAllKeys(id);
        for (const key of keys) {
          await tx.objectStore(STORES.assets).delete(key);
        }
        await photoStore.delete(id);
      }

      await tx.done;
    } catch (error) {
      throw wrap(error, '彻底删除照片失败');
    }
  },

  /**
   * 下一个可用的 order。
   *
   * 0.9.0：读最大值 + 写计数器放在同一个 readwrite 事务里（计数器在 kv）。
   * 以前是「读最后一张的 order 再 +1000」：同时导入两批照片时，两个调用都读到
   * 同一个最大值，于是两批拿到相同的 order（手动排序不稳定）。
   * 现在同一项目上的两次调用会在 kv 上串行化，后一次一定看到前一次写入的计数器。
   */
  async nextOrder(projectId: string): Promise<number> {
    try {
      const db = await getDB();
      const tx = db.transaction([STORES.photos, STORES.kv], 'readwrite');
      const range = IDBKeyRange.bound([projectId, -Infinity], [projectId, Infinity]);
      const cursor = await tx
        .objectStore(STORES.photos)
        .index(IDX.photosByProjectOrder)
        .openCursor(range, 'prev');
      const maxOrder = cursor?.value?.order ?? 0;

      const counterKey = orderCounterKey(projectId);
      const record = (await tx.objectStore(STORES.kv).get(counterKey)) as KvRecord | undefined;
      const counter = typeof record?.value === 'number' ? record.value : 0;

      const next = Math.max(maxOrder, counter) + ORDER_STEP;
      await tx.objectStore(STORES.kv).put({ key: counterKey, value: next } satisfies KvRecord);
      await tx.done;
      return next;
    } catch (error) {
      throw wrap(error, '计算照片顺序失败');
    }
  },

  async update(id: string, patch: Partial<Omit<Photo, 'id' | 'projectId'>>): Promise<Photo> {
    try {
      const db = await getDB();
      const tx = db.transaction(STORES.photos, 'readwrite');
      const current = await tx.store.get(id);
      if (!current) throw new DbError('UNKNOWN', '照片不存在');
      const next: Photo = { ...current, ...patch, id, updatedAt: now() };
      await tx.store.put(next);
      await tx.done;
      return next;
    } catch (error) {
      throw wrap(error, '更新照片失败');
    }
  },

  async updateMany(ids: string[], patch: Partial<Omit<Photo, 'id' | 'projectId'>>): Promise<void> {
    if (ids.length === 0) return;
    try {
      const db = await getDB();
      const tx = db.transaction(STORES.photos, 'readwrite');
      for (const id of ids) {
        const current = await tx.store.get(id);
        if (!current) continue;
        await tx.store.put({ ...current, ...patch, id, updatedAt: now() });
      }
      await tx.done;
    } catch (error) {
      throw wrap(error, '批量更新照片失败');
    }
  },

  async delete(id: string): Promise<void> {
    try {
      const db = await getDB();
      const tx = db.transaction([STORES.photos, STORES.assets], 'readwrite');
      await tx.objectStore(STORES.photos).delete(id);
      const keys = await tx.objectStore(STORES.assets).index(IDX.assetsByPhoto).getAllKeys(id);
      for (const key of keys) {
        await tx.objectStore(STORES.assets).delete(key);
      }
      await tx.done;
    } catch (error) {
      throw wrap(error, '删除照片失败');
    }
  },

  async deleteByProject(projectId: string): Promise<void> {
    try {
      const db = await getDB();
      const tx = db.transaction(STORES.photos, 'readwrite');
      const keys = await tx.store.index(IDX.photosByProject).getAllKeys(projectId);
      for (const key of keys) {
        await tx.store.delete(key);
      }
      await tx.done;
    } catch (error) {
      throw wrap(error, '按项目删除照片失败');
    }
  },

  async reorder(orderedIds: string[]): Promise<void> {
    if (orderedIds.length === 0) return;
    try {
      const db = await getDB();
      const tx = db.transaction(STORES.photos, 'readwrite');
      for (let i = 0; i < orderedIds.length; i += 1) {
        const id = orderedIds[i];
        if (!id) continue;
        const current = await tx.store.get(id);
        if (!current) continue;
        await tx.store.put({ ...current, order: (i + 1) * ORDER_STEP, updatedAt: now() });
      }
      await tx.done;
    } catch (error) {
      throw wrap(error, '重排照片失败');
    }
  },
};

const assetKey = (photoId: string, variant: AssetVariant): string => `${photoId}:${variant}`;

export const AssetRepository = {
  async put(
    photoId: string,
    variant: AssetVariant,
    blob: Blob,
    meta: { mime: string; width: number; height: number },
  ): Promise<AssetRecord> {
    try {
      const db = await getDB();
      const record: AssetRecord = {
        key: assetKey(photoId, variant),
        photoId,
        variant,
        blob,
        mime: meta.mime,
        width: meta.width,
        height: meta.height,
        bytes: blob.size,
        createdAt: now(),
      };
      await db.put(STORES.assets, record);
      return record;
    } catch (error) {
      throw wrap(error, '保存图片资源失败');
    }
  },

  async get(photoId: string, variant: AssetVariant): Promise<AssetRecord | undefined> {
    try {
      const db = await getDB();
      return await db.get(STORES.assets, assetKey(photoId, variant));
    } catch (error) {
      throw wrap(error, '读取图片资源失败');
    }
  },

  async getByPhoto(photoId: string): Promise<AssetRecord[]> {
    try {
      const db = await getDB();
      return await db.getAllFromIndex(STORES.assets, IDX.assetsByPhoto, photoId);
    } catch (error) {
      throw wrap(error, '读取照片资源失败');
    }
  },

  async deleteByPhoto(photoId: string): Promise<void> {
    try {
      const db = await getDB();
      const tx = db.transaction(STORES.assets, 'readwrite');
      const keys = await tx.store.index(IDX.assetsByPhoto).getAllKeys(photoId);
      for (const key of keys) {
        await tx.store.delete(key);
      }
      await tx.done;
    } catch (error) {
      throw wrap(error, '删除照片资源失败');
    }
  },

  async deleteByProject(projectId: string): Promise<void> {
    try {
      const db = await getDB();
      const tx = db.transaction([STORES.photos, STORES.assets], 'readwrite');
      const photoKeys = await tx.objectStore(STORES.photos).index(IDX.photosByProject).getAllKeys(
        projectId,
      );
      for (const photoId of photoKeys) {
        const keys = await tx
          .objectStore(STORES.assets)
          .index(IDX.assetsByPhoto)
          .getAllKeys(photoId);
        for (const key of keys) {
          await tx.objectStore(STORES.assets).delete(key);
        }
      }
      await tx.done;
    } catch (error) {
      throw wrap(error, '按项目删除图片资源失败');
    }
  },
};

export const KvRepository = {
  async get<T>(key: string): Promise<T | undefined> {
    try {
      const db = await getDB();
      const record = (await db.get(STORES.kv, key)) as KvRecord | undefined;
      return record?.value as T | undefined;
    } catch (error) {
      throw wrap(error, '读取本地设置失败');
    }
  },

  async set(key: string, value: unknown): Promise<void> {
    try {
      const db = await getDB();
      await db.put(STORES.kv, { key, value } satisfies KvRecord);
    } catch (error) {
      throw wrap(error, '写入本地设置失败');
    }
  },

  async delete(key: string): Promise<void> {
    try {
      const db = await getDB();
      await db.delete(STORES.kv, key);
    } catch (error) {
      throw wrap(error, '删除本地设置失败');
    }
  },
};
