// src/lib/db/client.ts
// IndexedDB 单例连接与统一错误类型。

import { openDB, type IDBPDatabase } from 'idb';

import { DB_NAME, DB_VERSION } from '@/config/app';
import type { PhotoErrorCode } from '@/types/domain';

import { MIGRATIONS, type PhotoStoryDB } from './schema';

export class DbError extends Error {
  readonly code: PhotoErrorCode;

  constructor(code: PhotoErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DbError';
    this.code = code;
  }
}

let dbPromise: Promise<IDBPDatabase<PhotoStoryDB>> | null = null;

/**
 * 取数据库连接。
 *
 * 0.9.0：改成 async。此前是同步 `throw`，而调用方普遍写成
 * `void repo.list().catch(...)`——同步异常在 `.catch` 挂上之前就抛出去了，
 * 渲染树直接炸（隐私模式 / 旧 Electron / 无 IndexedDB 的测试环境都会踩）。
 * 现在「没有 IndexedDB」也以 rejected promise 的形式返回，调用方的 catch 能兜住。
 */
export async function getDB(): Promise<IDBPDatabase<PhotoStoryDB>> {
  if (dbPromise) return dbPromise;

  if (typeof indexedDB === 'undefined') {
    throw new DbError(
      'DB_UNAVAILABLE',
      '当前浏览器不支持 IndexedDB，请更换浏览器或退出无痕模式',
    );
  }

  const opening = openDB<PhotoStoryDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      for (let v = oldVersion; v < MIGRATIONS.length; v += 1) {
        MIGRATIONS[v]?.(db);
      }
    },
    blocked() {
      console.warn('[db] 另一端仍占用旧版本数据库，请关闭其他标签页');
    },
    blocking() {
      console.warn('[db] 当前连接阻止了升级，即将自动关闭');
      // 仅记录日志不会释放 versionchange 锁，其他窗口会一直卡在升级。
      if (dbPromise === opening) dbPromise = null;
      void opening.then((db) => db.close(), () => undefined);
    },
    terminated() {
      console.warn('[db] 连接被浏览器终止，下次调用会重新打开');
      if (dbPromise === opening) dbPromise = null;
    },
  }).catch((error: unknown) => {
    if (dbPromise === opening) dbPromise = null;
    throw new DbError('DB_UNAVAILABLE', '打开本地数据库失败，可能是隐私模式或空间不足', error);
  });

  dbPromise = opening;
  return opening;
}

export async function closeDB(): Promise<void> {
  const closing = dbPromise;
  if (!closing) return;
  dbPromise = null;
  const db = await closing.catch(() => null);
  db?.close();
}

export async function isDBAvailable(): Promise<boolean> {
  try {
    const db = await getDB();
    return db.objectStoreNames.contains('projects');
  } catch {
    return false;
  }
}
