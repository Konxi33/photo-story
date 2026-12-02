// src/lib/export/__tests__/file-name.test.ts
// 0.9.0：文件名模板。三个格式共用一套模板，{项目名}/{日期}/{格式}/{张数} 四个占位符。
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FILE_NAME_TEMPLATE,
  FILE_NAME_TOKENS,
  FORMAT_LABEL,
  formatDateStamp,
  renderFileName,
  sameBase,
  sanitizeFilePart,
  unknownTokens,
} from '@/lib/export/file-name';

const date = new Date(2026, 2, 5, 21, 30); // 本地时间 2026-03-05 21:30

describe('renderFileName', () => {
  it('默认模板渲染成「项目名_日期.扩展名」', () => {
    const name = renderFileName({
      template: DEFAULT_FILE_NAME_TEMPLATE,
      projectName: '雨后的旧城',
      date,
      format: 'pdf',
      photoCount: 24,
    });
    expect(name).toBe('雨后的旧城_2026-03-05.pdf');
  });

  it('模板为空时退回默认模板', () => {
    expect(
      renderFileName({ template: '   ', projectName: '川西', date, format: 'docx', photoCount: 3 }),
    ).toBe('川西_2026-03-05.docx');
  });

  it('{格式} 与 {张数} 都按当前格式渲染', () => {
    const name = renderFileName({
      template: '{项目名}_{日期}_{格式}_{张数}张',
      projectName: '雪线',
      date,
      format: 'pptx',
      photoCount: 18,
    });
    expect(name).toBe('雪线_2026-03-05_PPT_18张.pptx');
    expect(FORMAT_LABEL.docx).toBe('Word');
  });

  it('项目名里的非法字符换成「-」，路径分隔符不会把文件名撕开', () => {
    const name = renderFileName({
      template: '{项目名}.{日期}',
      projectName: 'A/B:C*D?"E"<F>|G',
      date,
      format: 'pdf',
      photoCount: 1,
    });
    expect(name).toBe('A-B-C-D-E-F-G.2026-03-05.pdf');
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });

  it('模板只写着符号时退回默认，不会产出空文件名', () => {
    const name = renderFileName({
      template: '—·—',
      projectName: '黄河',
      date,
      format: 'pdf',
      photoCount: 2,
    });
    expect(name).toBe('黄河_2026-03-05.pdf');
  });

  it('超长名字截断到 80 字，扩展名保留', () => {
    const name = renderFileName({
      template: '{项目名}_{日期}',
      projectName: '很'.repeat(200),
      date,
      format: 'docx',
      photoCount: 1,
    });
    expect(name.endsWith('.docx')).toBe(true);
    expect(name.length).toBeLessThanOrEqual(85);
  });

  it('项目名全是非法字符或为空时，回落到「照片故事_日期」', () => {
    const name = renderFileName({
      template: '{项目名}_{日期}',
      projectName: '///',
      date,
      format: 'pdf',
      photoCount: 4,
    });
    expect(name).toBe('照片故事_2026-03-05.pdf');
  });

  it('项目名全是空白也不会产出「_.pdf」这种打不开的名字', () => {
    const name = renderFileName({
      template: '{项目名}_{日期}',
      projectName: '   ',
      date,
      format: 'docx',
      photoCount: 2,
    });
    expect(name).toBe('照片故事_2026-03-05.docx');
  });

  it('模板里没写 {项目名} 时就用模板本身，扩展名照旧补上', () => {
    const name = renderFileName({
      template: '画册_{日期}_{格式}',
      projectName: '雨后的旧城',
      date,
      format: 'pptx',
      photoCount: 12,
    });
    expect(name).toBe('画册_2026-03-05_PPT.pptx');
  });

  it('不同格式同一天同项目：只差扩展名（sameBase 为真）', () => {
    const base = { template: DEFAULT_FILE_NAME_TEMPLATE, projectName: '街角', date, photoCount: 9 };
    const pdf = renderFileName({ ...base, format: 'pdf' });
    const docx = renderFileName({ ...base, format: 'docx' });
    expect(sameBase(pdf, docx)).toBe(true);
    expect(pdf).not.toBe(docx);
  });
});

describe('sanitizeFilePart / 日期 / 占位符', () => {
  it('压掉连续空白、去首尾点与空格', () => {
    expect(sanitizeFilePart('  雨后   的  旧城  ')).toBe('雨后 的 旧城');
    expect(sanitizeFilePart('...name...')).toBe('name');
    expect(sanitizeFilePart('a\tb\u0001c')).toBe('a-b-c');
  });

  it('日期用本地时区，晚上导出不会算成前一天', () => {
    expect(formatDateStamp(new Date(2026, 0, 1, 23, 59))).toBe('2026-01-01');
    expect(formatDateStamp(new Date(2026, 11, 31, 0, 1))).toBe('2026-12-31');
  });

  it('不认识的占位符单独报出来，好让 UI 提示', () => {
    expect(unknownTokens('{项目名}_{作者}')).toEqual(['{作者}']);
    expect(unknownTokens('{项目名}_{日期}')).toEqual([]);
    expect(FILE_NAME_TOKENS.map((token) => token.id)).toContain('{格式}');
    expect(FILE_NAME_TOKENS.every((token) => token.label && token.hint)).toBe(true);
  });
});
