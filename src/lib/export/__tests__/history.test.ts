// src/lib/export/__tests__/history.test.ts
// 0.9.0：导出历史。重点两条：同一次导出重试只留一条；永远不超过 30 条。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, unknown>();

vi.mock('@/lib/db', () => ({
  KvRepository: {
    get: vi.fn(async (key: string) => (store.has(key) ? store.get(key) : null)),
    set: vi.fn(async (key: string, value: unknown) => {
      store.set(key, value);
    }),
  },
}));

import {
  HISTORY_KEY,
  HISTORY_LIMIT,
  appendHistory,
  dedupeHistory,
  isOlderThan,
  normalizeEntry,
  pushHistory,
  readHistory,
  trimHistory,
  type ExportHistoryEntry,
} from '@/lib/export/history';

const entry = (patch: Partial<ExportHistoryEntry> = {}): ExportHistoryEntry => ({
  ts: 1_000,
  projectId: 'p1',
  projectName: '雨后',
  format: 'pdf',
  fileName: '雨后_2026-03-05.pdf',
  filePath: 'C:/out/雨后_2026-03-05.pdf',
  photoCount: 12,
  ok: true,
  ...patch,
});

describe('history 纯逻辑', () => {
  it('新记录插在最前', () => {
    const rows = [entry({ ts: 2, fileName: 'b.pdf', filePath: 'C:/out/b.pdf' })];
    const next = pushHistory(rows, entry({ ts: 3, fileName: 'c.pdf', filePath: 'C:/out/c.pdf' }));
    expect(next[0].fileName).toBe('c.pdf');
    expect(next).toHaveLength(2);
  });

  it('同一次导出重试成功：替换原来的失败记录，不新增一条', () => {
    const failed = entry({ ts: 1_000, ok: false, error: '磁盘满' });
    const retried = entry({ ts: 1_020, ok: true });
    const next = pushHistory([failed], retried);
    expect(next).toHaveLength(1);
    expect(next[0].ok).toBe(true);
    expect(next[0].error).toBeUndefined();
  });

  it('超过一分钟、或换了格式/项目，就是另一条', () => {
    const old = entry({ ts: 1_000 });
    expect(pushHistory([old], entry({ ts: 1_000 + 61_000 }))).toHaveLength(2);
    expect(pushHistory([old], entry({ ts: 1_100, format: 'docx' }))).toHaveLength(2);
    expect(pushHistory([old], entry({ ts: 1_100, projectId: 'p2' }))).toHaveLength(2);
  });

  it('没有路径（浏览器下载）时按文件名判断是不是同一次', () => {
    const a = entry({ ts: 1_000, filePath: undefined, fileName: 'x.docx', format: 'docx' });
    const b = entry({ ts: 1_100, filePath: undefined, fileName: 'x.docx', format: 'docx' });
    expect(pushHistory([a], b)).toHaveLength(1);
  });

  it('只留最近 30 条，且按时间倒序', () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      entry({ ts: 1_000 + i * 100_000, fileName: `f${i}.pdf` }),
    );
    const trimmed = trimHistory(rows);
    expect(trimmed).toHaveLength(HISTORY_LIMIT);
    expect(trimmed[0].fileName).toBe('f39.pdf');
    expect(trimmed.every((row, i) => i === 0 || trimmed[i - 1].ts >= row.ts)).toBe(true);
  });

  it('pushHistory 一步完成插入 + 去重 + 裁剪', () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      entry({ ts: 10_000_000 + i * 100_000, fileName: `old${i}.pdf` }),
    );
    const next = pushHistory(rows, entry({ ts: 20_000_000, fileName: 'new.pdf' }));
    expect(next).toHaveLength(HISTORY_LIMIT);
    expect(next[0].fileName).toBe('new.pdf');
    expect(next.some((row) => row.fileName === 'old0.pdf')).toBe(false);
  });

  it('补丁式合并：旧记录里没有的字段不会把新记录带坏', () => {
    const rows = [entry({ ts: 1_000, filePath: undefined, fileName: 'same.pdf' })];
    const merged = dedupeHistory(entry({ ts: 1_001, fileName: 'same.pdf', filePath: 'C:/x/same.pdf' }), rows);
    expect(merged).toHaveLength(1);
    expect(merged[0].filePath).toBe('C:/x/same.pdf');
  });

  it('脏数据被挡在外面', () => {
    expect(normalizeEntry(null)).toBeNull();
    expect(normalizeEntry({ format: 'xls' })).toBeNull();
    expect(normalizeEntry({ format: 'pdf', fileName: '' })).toBeNull();
    expect(normalizeEntry({ format: 'pdf', fileName: 'a.pdf', ts: Number.NaN })).toBeNull();
    const ok = normalizeEntry({
      format: 'pdf',
      fileName: 'a.pdf',
      ts: 1,
      projectName: '书',
      photoCount: 3,
      ok: true,
    });
    expect(ok?.projectId).toBe('');
    expect(ok?.ok).toBe(true);
  });

  it('老于 30 天的记录可以标出来（文件可能已被移走）', () => {
    const now = 100 * 24 * 60 * 60 * 1000;
    expect(isOlderThan(entry({ ts: now - 31 * 24 * 60 * 60 * 1000 }), 30, now)).toBe(true);
    expect(isOlderThan(entry({ ts: now - 1_000 }), 30, now)).toBe(false);
  });
});

describe('history kv 读写', () => {
  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
  });

  it('append 进去、读出来还在，且裁剪生效', async () => {
    for (let i = 0; i < 35; i += 1) {
      await appendHistory({
        projectId: 'p1',
        projectName: '书',
        format: 'pdf',
        fileName: `n${i}.pdf`,
        photoCount: 1,
        ok: true,
        ts: 1_000 + i * 100_000,
      });
    }
    const rows = await readHistory();
    expect(rows).toHaveLength(HISTORY_LIMIT);
    expect(rows[0].fileName).toBe('n34.pdf');
    expect(store.has(HISTORY_KEY)).toBe(true);
  });

  it('存储里有坏行时跳过而不是整条列表报错', async () => {
    store.set(HISTORY_KEY, [
      { format: 'pdf', fileName: 'ok.pdf', ts: 5, projectName: '书', photoCount: 1, ok: true },
      'nonsense',
      { format: 'xls', fileName: 'bad.xls', ts: 6 },
    ]);
    const rows = await readHistory();
    expect(rows).toHaveLength(1);
    expect(rows[0].fileName).toBe('ok.pdf');
  });

  it('键是 ps:export-history', () => {
    expect(HISTORY_KEY).toBe('ps:export-history');
  });
});
