// src/lib/db/__tests__/repair.test.ts
// 回归（0.9.0）：卡在 processing 的照片永远进不了批量生成。
// 批量生成只挑 idle | failed，而修复函数以前只在首页调用、且会无差别把所有
// processing 标成 failed（正在跑的照片会被误伤）。现在：
//   - isRegenerable / pickRegenerable 是纯函数，工作台一行就能用来筛目标；
//   - repairStuckPhotos 只在 processing 超过 10 分钟没更新时才动手，可重复调用。
import { describe, expect, it } from 'vitest';

import {
  STUCK_PROCESSING_MS,
  isRegenerable,
  isStuckProcessing,
  pickRegenerable,
  pickRegenerableIds,
} from '@/lib/db/repair';
import type { Photo } from '@/types/domain';

const NOW = 1_700_000_000_000;

const photo = (patch: Partial<Photo> = {}): Photo =>
  ({
    id: 'p1',
    projectId: 'proj',
    order: 0,
    fileName: 'a.jpg',
    mimeType: 'image/jpeg',
    fileSize: 1,
    width: 1,
    height: 1,
    status: 'idle',
    selected: true,
    isEdited: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch,
  }) as unknown as Photo;

describe('isStuckProcessing', () => {
  it('刚更新过的 processing 不算卡死', () => {
    expect(isStuckProcessing(photo({ status: 'processing', updatedAt: NOW - 1000 }), NOW)).toBe(
      false,
    );
  });

  it('超过阈值的 processing 算卡死', () => {
    expect(
      isStuckProcessing(photo({ status: 'processing', updatedAt: NOW - STUCK_PROCESSING_MS }), NOW),
    ).toBe(true);
  });

  it('非 processing 状态永远不算卡死', () => {
    for (const status of ['idle', 'failed', 'success'] as const) {
      expect(isStuckProcessing(photo({ status, updatedAt: 0 }), NOW)).toBe(false);
    }
  });

  it('updatedAt 缺失时按 0 处理，不会算出 NaN', () => {
    expect(isStuckProcessing(photo({ status: 'processing', updatedAt: 0 }), NOW)).toBe(true);
  });
});

describe('isRegenerable（批量生成该不该挑它）', () => {
  it('idle / failed 都可以重新生成', () => {
    expect(isRegenerable(photo({ status: 'idle' }), NOW)).toBe(true);
    expect(isRegenerable(photo({ status: 'failed' }), NOW)).toBe(true);
  });

  it('正在跑的 processing 不抢', () => {
    expect(isRegenerable(photo({ status: 'processing', updatedAt: NOW - 1000 }), NOW)).toBe(false);
  });

  it('卡死的 processing 当作失败，可以重新生成（批量中途崩溃后的照片就不会被永久跳过）', () => {
    expect(
      isRegenerable(photo({ status: 'processing', updatedAt: NOW - STUCK_PROCESSING_MS - 1 }), NOW),
    ).toBe(true);
  });

  it('success 不重复生成', () => {
    expect(isRegenerable(photo({ status: 'success' }), NOW)).toBe(false);
  });

  it('回收站里的照片不挑', () => {
    expect(isRegenerable(photo({ status: 'failed', deletedAt: NOW }), NOW)).toBe(false);
    expect(isRegenerable(photo({ status: 'idle', deletedAt: NOW }), NOW)).toBe(false);
  });
});

describe('pickRegenerable / pickRegenerableIds', () => {
  it('按顺序挑出所有可生成的照片，保持原数组顺序', () => {
    const photos = [
      photo({ id: 'a', status: 'idle' }),
      photo({ id: 'b', status: 'processing', updatedAt: NOW }),
      photo({ id: 'c', status: 'failed' }),
      photo({ id: 'd', status: 'success' }),
      photo({ id: 'e', status: 'processing', updatedAt: NOW - STUCK_PROCESSING_MS * 2 }),
      photo({ id: 'f', status: 'idle', deletedAt: NOW }),
    ];

    expect(pickRegenerable(photos, NOW).map((p) => p.id)).toEqual(['a', 'c', 'e']);
    expect(pickRegenerableIds(photos, NOW)).toEqual(['a', 'c', 'e']);
  });

  it('空数组返回空', () => {
    expect(pickRegenerable([], NOW)).toEqual([]);
    expect(pickRegenerableIds([], NOW)).toEqual([]);
  });
});
