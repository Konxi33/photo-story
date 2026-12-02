// src/lib/export/__tests__/preflight.test.ts
// 0.9.0：导出前预检。规则是「一眼看得出、补起来只有几分钟」的那几类问题。
import { describe, expect, it } from 'vitest';

import {
  blockHint,
  fromAudit,
  runPreflight,
  summarizePreflight,
  type PreflightInput,
} from '@/lib/export/preflight';
import type { ExportAuditReport } from '@/lib/export/audit';

type Item = PreflightInput['photos'][number];

const photo = (patch: Partial<Item> = {}): Item => {
  // 每张标题不同 —— 否则「一切正常」的 fixture 自己就触发标题重复/模板化
  const title = '标题' + Math.random().toString(36).slice(2, 7);
  return {
    id: 'p' + Math.random().toString(36).slice(2, 7),
    status: 'success',
    analysis: {
      title,
      story: '雨停之后，水泥地还没干。',
      technique: {} as never,
      tags: [],
      mood: '',
      alt: '',
      score: { overall: 82, breakdown: {} as never },
    },
    ...patch,
  };
};

const base = (patch: Partial<PreflightInput> = {}): PreflightInput => ({
  photos: [photo(), photo(), photo()],
  coverPhotoId: 'cover',
  hasCoverPage: true,
  chapterCount: 2,
  outputDir: 'C:/out',
  dirWritable: true,
  ...patch,
});

describe('runPreflight', () => {
  it('一切正常时没有条目', () => {
    expect(runPreflight(base())).toHaveLength(0);
  });

  it('没写文案的照片算 bad', () => {
    const items = runPreflight(base({ photos: [photo(), photo({ analysis: undefined })] }));
    const text = items.find((item) => item.id === 'text');
    expect(text?.level).toBe('bad');
    expect(text?.count).toBe(1);
    expect(text?.fixLabel).toBe('去生成文案');
  });

  it('只有标题没有故事也算没写文案', () => {
    const items = runPreflight(
      base({
        photos: [
          photo({
            analysis: {
              title: '只写了标题',
              story: '   ',
              technique: {} as never,
              tags: [],
              mood: '',
              alt: '',
            } as never,
          }),
        ],
      }),
    );
    expect(items.find((item) => item.id === 'text')?.count).toBe(1);
  });

  it('没评分只是 info，不拦导出', () => {
    const items = runPreflight(
      base({
        photos: [
          photo({
            analysis: {
              title: 'a',
              story: 'b',
              technique: {} as never,
              tags: [],
              mood: '',
              alt: '',
            } as never,
          }),
        ],
      }),
    );
    expect(items.find((item) => item.id === 'score')?.level).toBe('info');
    expect(blockHint(items)).toBeNull();
  });

  it('标题重复按「组」算', () => {
    const items = runPreflight(
      base({
        photos: [
          photo({ analysis: { ...photo().analysis!, title: '同一个名字' } }),
          photo({ analysis: { ...photo().analysis!, title: '同一个名字' } }),
          photo({ analysis: { ...photo().analysis!, title: '另一个' } }),
        ],
      }),
    );
    const dup = items.find((item) => item.id === 'dup-title');
    expect(dup?.count).toBe(1);
    expect(dup?.samples).toEqual(['同一个名字']);
  });

  it('标题只有一个符号时单独报出来', () => {
    const items = runPreflight(
      base({
        photos: [
          photo({ analysis: { ...photo().analysis!, title: '—' } }),
          photo({ analysis: { ...photo().analysis!, title: '· ' } }),
          photo(),
        ],
      }),
    );
    const item = items.find((row) => row.id === 'template-title');
    expect(item?.label).toContain('只有一个符号');
    expect(item?.count).toBe(2);
  });

  it('三张以上换成数字的同一句式算模板化', () => {
    const items = runPreflight(
      base({
        photos: [
          photo({ analysis: { ...photo().analysis!, title: '第1页 · 山影' } }),
          photo({ analysis: { ...photo().analysis!, title: '第2页 · 山影' } }),
          photo({ analysis: { ...photo().analysis!, title: '第3页 · 山影' } }),
        ],
      }),
    );
    expect(items.find((row) => row.id === 'template-title')?.label).toContain('同一个句式');
  });

  it('没分章、封面页开着却没选封面、目录写不进去', () => {
    const ids = runPreflight(
      base({ chapterCount: 0, coverPhotoId: null, dirWritable: false }),
    ).map((item) => item.id);
    expect(ids).toContain('chapter');
    expect(ids).toContain('cover');
    expect(ids).toContain('output-dir');
  });

  it('没固定导出目录不算问题（每次问位置是正常用法）', () => {
    const ids = runPreflight(base({ outputDir: '', dirWritable: false })).map((item) => item.id);
    expect(ids).not.toContain('output-dir');
  });

  it('上次往这个目录写失败过时，把真实原因带进提示里', () => {
    const item = runPreflight(
      base({ dirError: 'EACCES: permission denied' }),
    ).find((row) => row.id === 'output-dir');
    expect(item?.level).toBe('bad');
    expect(item?.hint).toContain('EACCES: permission denied');
    expect(item?.fixLabel).toBe('换个位置');
  });

  it('忽略过的问题不再出现', () => {
    const ignored = ['text', 'score', 'chapter'];
    const items = runPreflight(
      base({ photos: [photo({ analysis: undefined })], chapterCount: 0, ignored }),
    );
    expect(items.map((item) => item.id)).toEqual([]);
  });

  it('bad 排在最前，info 垫底', () => {
    const items = runPreflight(
      base({ photos: [photo({ analysis: undefined })], chapterCount: 0 }),
    );
    expect(items[0].level).toBe('bad');
    expect(items[items.length - 1].level).toBe('info');
  });

  it('空列表不炸', () => {
    expect(runPreflight(base({ photos: [] }))).toEqual([]);
  });
});

describe('小结与提醒', () => {
  it('没问题时说预检通过', () => {
    expect(summarizePreflight([])).toEqual({
      tone: 'ok',
      text: '预检通过，没发现需要先处理的问题',
    });
  });

  it('有 bad 时按钮旁给一句提醒（但不阻断）', () => {
    const items = runPreflight(base({ photos: [photo({ analysis: undefined })] }));
    expect(summarizePreflight(items).tone).toBe('bad');
    expect(blockHint(items)).toBe('可以先导，但有 1 张还没写文案。');
  });

  it('体检报告里的硬伤能接回预检', () => {
    const report = {
      format: 'pdf',
      fileName: 'a.pdf',
      pageCount: 3,
      pageWidthMm: 210,
      pageHeightMm: 297,
      photoCount: 2,
      pages: [],
      localIssues: [{ level: 'bad', message: '第 2 页图片压出页边' }],
    } as unknown as ExportAuditReport;
    const items = fromAudit(report);
    expect(items[0].level).toBe('bad');
    expect(items[0].hint).toContain('压出页边');
    expect(fromAudit(null)).toEqual([]);
  });
});
